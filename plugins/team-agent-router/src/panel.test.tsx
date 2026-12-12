import { assert, hostError, mockHost, mount, test } from 'orca/testing'
import type { MockHost, TestPanel } from 'orca/testing'
import type { PluginRequestInput, PluginRequestOutput } from 'orca'
import * as panel from './panel'
import type {
  LiveAgentInfo,
  OrcaAgentCatalog,
  RegressionAlert,
  RouterConfigData,
  RouterStatusSnapshot,
  TrackedDispatch,
} from './protocol'

// `view.tree()` holds every Tab's subtree; KeyValue values live in props.items, so collect
// every string a person could read instead of walking children only.
function textsOf(node: unknown, out: string[] = []): string[] {
  if (typeof node === 'string') {
    out.push(node)
    return out
  }
  if (Array.isArray(node)) {
    for (const child of node) textsOf(child, out)
    return out
  }
  if (node && typeof node === 'object') {
    const n = node as { children?: unknown[]; props?: Record<string, unknown> }
    for (const child of n.children || []) textsOf(child, out)
    for (const value of Object.values(n.props || {})) {
      if (typeof value === 'string') out.push(value)
    }
  }
  return out
}

function record(partial: Partial<TrackedDispatch> = {}): TrackedDispatch {
  return {
    liveState: 'launched',
    id: 'd1',
    dispatchedAt: Date.now(),
    memberKey: 'builtin/reviewer',
    memberName: '代码评审专家',
    track: 'balanced',
    agent: 'claude',
    model: 'glm-5.4[1m]',
    effort: 'medium',
    mode: 'launch',
    workspaceId: 'ws-1',
    terminalId: 'term-1',
    taskSummary: '审查',
    status: 'launched',
    ...partial,
  }
}

type FixtureOptions = {
  dispatch?: (input: PluginRequestInput<'router.dispatch'>) => PluginRequestOutput<'router.dispatch'>
  apply?: (input: PluginRequestInput<'router.skilloptApply'>) => PluginRequestOutput<'router.skilloptApply'>
  dispatches?: TrackedDispatch[]
  liveAgents?: LiveAgentInfo[]
  regression?: RegressionAlert
  proposalStatus?: string
}

const UNCERTAIN_NOTICE = '派发结果不确定，请先核对状态，勿盲目重复派发'

function makeFixture(opts: FixtureOptions = {}) {
  let teamEnabled = false
  let proposalStatus = opts.proposalStatus ?? 'staged'
  const agentCatalog: OrcaAgentCatalog = {
    probedAt: Date.now(),
    source: 'orca-cli',
    agents: [
      {
        id: 'claude',
        name: 'Claude',
        isDefault: true,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'glm-5.4[1m]',
            resolvedModel: 'glm-5.4[1m]',
            label: 'Glm 5.4 (1M)',
            description: 'Custom Opus model',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
              { value: 'xhigh', label: 'Extra high' },
            ],
          },
          {
            id: 'glm-5.3-flash[1m]',
            resolvedModel: 'glm-5.3-flash[1m]',
            label: 'Glm 5.3 Flash (1M)',
            description: 'Fast model',
            isDefault: false,
            defaultEffort: 'low',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
          },
        ],
      },
      {
        id: 'codex',
        name: 'Codex',
        isDefault: false,
        available: false,
        unavailableReason: 'notSignedIn',
        supportsModel: true,
        models: [],
      },
    ],
  }

  const config: RouterConfigData = {
    version: 4,
    prompts: { fallbackMode: 'always-include', sources: [] },
    selection: { mode: 'self-judge', fallback: 'reject', defaultAgent: 'builtin/implementer', rulesFile: null },
    routing: {
      autoInitialized: true,
      defaultAgent: 'claude',
      tracks: {
        deep: { agent: 'claude', model: 'glm-5.4[1m]', effort: 'xhigh', worktreeMode: 'current' },
        balanced: { agent: 'claude', model: 'glm-5.4[1m]', effort: 'medium', worktreeMode: 'current' },
        execution: { agent: 'claude', model: 'glm-5.3-flash[1m]', effort: 'low', worktreeMode: 'new-child' },
      },
      divisions: {},
      agents: {},
    },
  }

  const members = [
    {
      key: 'builtin/reviewer',
      slug: 'reviewer',
      name: '代码评审专家',
      division: 'builtin',
      description: '专注正确性与安全评审',
      origin: 'builtin',
      implementation: false,
      recommendedTrack: 'balanced' as const,
      recommendedAgent: 'claude',
      recommendedModel: 'glm-5.4[1m]',
      recommendedEffort: 'medium',
      worktreeMode: 'current' as const,
      workspaceStrategy: 'inherit' as const,
      writeTools: false,
    },
    {
      key: 'builtin/implementer',
      slug: 'implementer',
      name: '工程实现专家',
      division: 'builtin',
      description: '专注代码落地与验证',
      origin: 'builtin',
      implementation: true,
      recommendedTrack: 'execution' as const,
      recommendedAgent: 'claude',
      recommendedModel: 'glm-5.3-flash[1m]',
      recommendedEffort: 'low',
      worktreeMode: 'new-child' as const,
      workspaceStrategy: 'worktree' as const,
      writeTools: true,
    },
  ]

  const dispatched: Array<{ agentKey: string; taskDescription: string }> = []
  const savedPatches: Array<Record<string, unknown>> = []
  const appliedActions: Array<{ action: string; proposalId: string }> = []

  const statusSnapshot = (): RouterStatusSnapshot => ({
    ok: true,
    pluginVersion: '0.3.0',
    dataDir: '/tmp/tar',
    ipcPort: 19999,
    focusedWorkspace: {
      workspaceId: 'ws-1',
      projectId: 'proj-1',
      hostId: 'local',
      name: 'Orca-plugin',
      branch: 'main',
      path: '/tmp/orca-plugin',
    },
    mode: { enabled: teamEnabled, source: 'workspace' },
    globalDefaultEnabled: false,
    catalogSummary: {
      totalMembers: members.length,
      divisions: [{ name: 'builtin', label: '内置角色', labelEn: 'Builtin', tagline: null, count: 2 }],
      sourceCount: 0,
    },
    routing: config.routing,
    agentCatalog,
    manifestCacheSize: 0,
    recentStats: {},
    liveAgents: opts.liveAgents ?? [],
    dispatches: opts.dispatches ?? [],
    skilloptSummary: {
      stagedCount: proposalStatus === 'staged' ? 1 : 0,
      adoptedCount: proposalStatus === 'adopted' ? 1 : 0,
      totalProposals: 1,
      regressionAlerts: opts.regression ? [opts.regression] : [],
      modelMismatchSuggestions: [
        {
          priority: 'P2',
          code: 'TARGET_MODEL_MISMATCH',
          targetKey: 'prompt:builtin/implementer',
          recommendedTrack: 'balanced',
          recommendedAgent: 'claude',
          triggers: 5,
          healthScore: 0.4,
          recommendation: '建议升轨至 balanced → claude',
        },
      ],
      lastHarvestAt: '2026-12-12T00:00:00.000Z',
    },
  })

  const proposalSummary = () => ({
    proposalId: 'prop-1',
    runId: 'run-1',
    status: proposalStatus,
    proposalKind: 'refinement',
    targetType: 'prompt',
    memberKey: 'builtin/reviewer',
    evalJudge: {
      rubricVersion: 'skilllens-3dim-v1',
      baselineScores: { failureMechanismEncoding: 2, actionableSpecificity: 2, highRiskBlacklist: 2 },
      candidateScores: { failureMechanismEncoding: 4, actionableSpecificity: 4, highRiskBlacklist: 4 },
      abOrderWinner: 'candidate_better',
      baOrderWinner: 'candidate_better',
    },
  })

  const host = mockHost({
    requests: {
      'router.bootstrap': ({ query = '' } = {}) => ({
        ok: true,
        status: statusSnapshot(),
        catalog: {
          ok: true,
          query,
          division: null,
          totalCatalogMembers: members.length,
          divisions: [{ name: 'builtin', label: '内置角色', labelEn: 'Builtin', tagline: null, count: 2 }],
          members: members.filter((m) => !query || m.name.includes(query) || m.key.includes(query)),
        },
        config,
        agentCatalog,
        proposals: [proposalSummary()],
        activeProposalDetail: {
          ...proposalSummary(),
          diff: '--- a/reviewer.md\n+++ b/reviewer.md\n@@ -1 +1,2 @@\n+# Manifest guardrail',
        },
      }),
      'router.status': () => statusSnapshot(),
      'router.catalogSearch': ({ query = '' } = {}) => ({
        ok: true,
        query,
        division: null,
        totalCatalogMembers: members.length,
        divisions: [{ name: 'builtin', label: '内置角色', labelEn: 'Builtin', tagline: null, count: 2 }],
        members: members.filter((m) => !query || m.name.includes(query) || m.key.includes(query)),
      }),
      'router.configGet': () => ({ ok: true, config, agentCatalog }),
      'router.sessionMode': ({ action }) => {
        teamEnabled = action === 'on'
        return { ok: true, enabled: teamEnabled, scope: 'workspace' }
      },
      'router.dispatch': (input) => {
        if (opts.dispatch) return opts.dispatch(input)
        dispatched.push({ agentKey: input.agentKey, taskDescription: input.taskDescription })
        return {
          ok: true,
          dispatch: {
            id: 'd1',
            dispatchedAt: Date.now(),
            memberKey: input.agentKey,
            memberName: '代码评审专家',
            track: 'balanced',
            agent: input.agent || 'claude',
            model: input.model || 'glm-5.4[1m]',
            effort: input.effort || 'medium',
            mode: 'launch',
            workspaceId: 'ws-1',
            terminalId: 'term-1',
            taskSummary: input.taskDescription,
            status: 'launched',
            liveState: 'working',
          },
        }
      },
      'router.configSet': ({ patch }) => {
        savedPatches.push(patch)
        return { ok: true, config }
      },
      'router.configAutoRecommend': () => ({ ok: true, config, agentCatalog }),
      'router.skillopt': ({ action }) => {
        if (action === 'list_proposals') return { ok: true, total: 1, proposals: [proposalSummary()] }
        return { ok: true }
      },
      'router.skilloptApply': (input) => {
        if (opts.apply) return opts.apply(input)
        const { action, proposalId } = input
        appliedActions.push({ action, proposalId })
        if (action === 'adopt') proposalStatus = 'adopted'
        return { ok: true, adopted: action === 'adopt' }
      },
    },
  })

  return {
    host,
    getDispatched: () => dispatched,
    getSavedPatches: () => savedPatches,
    getAppliedActions: () => appliedActions,
  }
}

test('panel covers 4 tabs with dynamic (agent, model, effort) 3-track routing, SkillOpt adopt, and P2 prefill', async () => {
  const { host, getDispatched, getSavedPatches, getAppliedActions } = makeFixture()
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /Team Agent Router/ }))
  assert.ok(view.find({ text: /glm-5\.4\[1m\]/ }))

  await view.toggle({ label: '本仓库常开团队模式' })
  assert.ok(view.find({ text: 'ON' }))

  await view.type({ label: '子任务描述' }, '审查路由配置实现')
  await view.press({ text: '立即派发' })
  assert.equal(getDispatched().length, 1)

  await view.select({ type: 'Tabs' }, 'skillopt')
  assert.ok(view.find({ text: /skilllens-3dim-v1/ }))
  await view.press({ text: '采纳落盘 (Adopt)' })
  assert.equal(getAppliedActions().length, 1)

  const patchesBeforePrefill = getSavedPatches().length
  await view.press({ text: '去路由页预填升轨' })
  assert.equal(view.valueOf({ type: 'Tabs' }), 'routing')
  assert.equal(getSavedPatches().length, patchesBeforePrefill)
  assert.ok(view.find({ text: /本机 Orca 模型目录探针/ }))

  await view.press({ text: '保存成员覆写' })
  assert.equal(getSavedPatches().length, patchesBeforePrefill + 1)

  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

type PluginCall = { name: string; input: Record<string, unknown>; timeoutMs?: number }

function requestCalls(host: MockHost, name: string): PluginCall[] {
  return host.callsOf('plugin.request').filter((call) => (call as PluginCall).name === name) as PluginCall[]
}

function expectCleanPanel(view: TestPanel): void {
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])
}

async function dispatchFromMembersTab(view: TestPanel): Promise<void> {
  await view.type({ label: '子任务描述' }, '审查路由')
  await view.press({ text: '立即派发' })
}

test('observe tab renders worker facts, live agents and flagged dispatch records', async () => {
  const { host } = makeFixture({
    dispatches: [
      record({ id: 'a', taskSummary: '压缩过的审查', promptWarning: 'prompt shortened', remoteHost: null }),
      record({
        id: 'b',
        taskSummary: '结果待核对',
        status: 'uncertain',
        liveState: 'uncertain',
        uncertain: true,
        dispatchId: 'ctx_b',
        surfaceKind: 'terminal',
      }),
      record({ id: 'c', taskSummary: '正常的派发' }),
      // No terminal of its own and no outcome yet: only the live state says how this dispatch is doing
      record({ id: 'd', taskSummary: '等待领队答复', terminalId: null, status: 'launched', liveState: 'blocked' }),
    ],
    liveAgents: [
      {
        terminalId: 'term-live-1',
        title: 'Claude Code',
        agent: 'claude',
        state: 'working',
        stateStartedAt: Date.now() - 90_000,
        sessionId: 'sess-live-1',
        task: { title: '审查路由配置' },
      },
    ],
  })
  const view = await mount(panel, { host })

  await view.select({ type: 'Tabs' }, 'observe')
  assert.equal(view.valueOf({ type: 'Tabs' }), 'observe')

  assert.equal(view.findAll({ type: 'Table' }).length, 2)
  const liveAgentTable = view.find({ label: '当前工作区 Agent' })
  const dispatchTable = view.find({ label: '已派发任务记录' })
  assert.ok(liveAgentTable)
  assert.ok(dispatchTable)
  assert.deepEqual(view.rowsOf(liveAgentTable), ['term-live-1'])
  assert.deepEqual(view.rowsOf(dispatchTable), ['a', 'b', 'c', 'd'])
  // The "开始" column is a RelativeTimeCell: it has to reach the page as words, like every other cell
  assert.match(liveAgentTable.text, /^claude working Claude Code \S/)
  for (const expected of ['claude/glm-5.4[1m] (medium)', '压缩过的审查', '结果待核对', '正常的派发']) {
    assert.ok(dispatchTable.text.includes(expected), `dispatch table does not show: ${expected}`)
  }
  // The state column shows the live state, not the status the dispatch was recorded with
  assert.ok(dispatchTable.text.includes('blocked'), `a blocked dispatch must be shown as blocked: ${dispatchTable.text}`)

  const facts = view.findAll({ type: 'KeyValue' })
  assert.equal(facts.length, 1)
  for (const expected of ['插件版本 0.3.0', '就绪 Agent 1 / 2', 'Loopback IPC 127.0.0.1:19999', '数据目录 /tmp/tar']) {
    assert.ok(facts[0].text.includes(expected), `worker facts do not show: ${expected}`)
  }

  const flagged = view.findAll({ type: 'Callout' })
  assert.deepEqual(flagged.map((c) => c.props.tone), ['warning', 'danger'])
  assert.ok(flagged[0].text.includes('代码评审专家：Prompt 提示词警告'))
  assert.ok(flagged[0].text.includes('prompt shortened'))
  assert.ok(flagged[1].text.includes('代码评审专家：派发结果不确定，请先核对状态，勿盲目重复派发'))
  assert.ok(!flagged.some((c) => c.text.includes('正常的派发')), 'a clean dispatch must not be flagged')

  expectCleanPanel(view)
  await view.unmount()
})

test('dispatch request carries a 120s timeout and the result block shows the new dispatch facts', async () => {
  const { host } = makeFixture({
    dispatch: () => ({
      ok: true,
      dispatch: record({
        promptWarning: 'prompt was truncated',
        readOnlyEnforced: false,
        dispatchId: 'ctx_abc',
        surfaceKind: 'terminal',
      }),
    }),
  })
  const view = await mount(panel, { host })

  await dispatchFromMembersTab(view)

  const calls = requestCalls(host, 'router.dispatch')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].timeoutMs, 120_000)

  const drawn = String(JSON.stringify(view.tree()))
  for (const expected of [
    '最近一次派发结果',
    'Prompt 提示词警告',
    'prompt was truncated',
    '只读为提示词护栏（非宿主强制禁写）',
    '"label":"Dispatch ID","value":"ctx_abc"',
    '"label":"派发面","value":"terminal"',
    '已派发 @builtin/reviewer',
  ]) {
    assert.ok(drawn.includes(expected), `missing text: ${expected}`)
  }

  expectCleanPanel(view)
  await view.unmount()
})

test('an uncertain dispatch result is flagged and never reported as dispatched', async () => {
  const { host } = makeFixture({
    dispatch: () => ({
      ok: false,
      code: 'DISPATCH_UNCERTAIN',
      error: 'timed out',
      uncertain: true,
      dispatch: record({ status: 'uncertain', uncertain: true }),
    }),
  })
  const view = await mount(panel, { host })

  await dispatchFromMembersTab(view)

  assert.equal(requestCalls(host, 'router.dispatch').length, 1)
  const uncertainCallouts = view.findAll({ type: 'Callout' }).filter((c) => c.text.includes(UNCERTAIN_NOTICE))
  assert.equal(uncertainCallouts.length, 2, 'both the banner and the last-dispatch block must warn')
  assert.deepEqual(uncertainCallouts.map((c) => c.props.tone), ['warning', 'danger'])
  assert.ok(uncertainCallouts.some((c) => c.text.includes('timed out')))
  assert.ok(!textsOf(view.tree()).some((t) => t.startsWith('已派发 @')))

  expectCleanPanel(view)
  await view.unmount()
})

test('a timed-out dispatch request is reported as uncertain, without an unhandled rejection', async () => {
  let attempts = 0
  const { host } = makeFixture({
    dispatch: () => {
      attempts += 1
      throw hostError('timeout', 'request timed out')
    },
  })
  const unhandled: unknown[] = []
  const onUnhandled = (reason: unknown) => {
    unhandled.push(reason)
  }
  process.on('unhandledRejection', onUnhandled)
  const view = await mount(panel, { host })
  try {
    await dispatchFromMembersTab(view)
    await view.settled()

    assert.equal(attempts, 1, 'a timed-out dispatch must not be retried behind the person\'s back')
    const notices = textsOf(view.tree()).filter((t) => t.includes(UNCERTAIN_NOTICE))
    assert.equal(notices.length, 1)
    assert.ok(notices[0].includes('面板等待超时，Worker 可能仍在派发'))
    assert.equal(view.findAll({ type: 'Callout' }).find((c) => c.text.includes(UNCERTAIN_NOTICE))?.props.tone, 'warning')
    assert.ok(!textsOf(view.tree()).some((t) => t.startsWith('已派发 @')))

    await new Promise((resolve) => setTimeout(resolve, 20))
    assert.deepEqual(unhandled, [])
    expectCleanPanel(view)
  } finally {
    process.off('unhandledRejection', onUnhandled)
    await view.unmount()
  }
})

const FORCE_ROLLBACK_BUTTON = '强制回滚（覆盖手工修改）'

// The service refuses to roll back a target edited after adoption until the panel asks with force
function handEditedTargetResponder(seen: PluginRequestInput<'router.skilloptApply'>[]) {
  return (input: PluginRequestInput<'router.skilloptApply'>): PluginRequestOutput<'router.skilloptApply'> => {
    seen.push(input)
    return input.force === true
      ? { ok: true, rolledBack: true }
      : { ok: false, code: 'TARGET_MODIFIED_SINCE_ADOPT', error: 'modified' }
  }
}

test('rollback of a hand-edited target stops first, then forces only after a second confirmation', async () => {
  const applyInputs: PluginRequestInput<'router.skilloptApply'>[] = []
  const { host } = makeFixture({ proposalStatus: 'adopted', apply: handEditedTargetResponder(applyInputs) })
  const view = await mount(panel, { host })

  await view.select({ type: 'Tabs' }, 'skillopt')
  assert.equal(view.find({ text: FORCE_ROLLBACK_BUTTON }), null)

  await view.press({ text: '无损回滚 (Rollback)' })
  const stopped = textsOf(view.tree()).find((t) => t.includes('回滚已中止'))
  assert.ok(stopped?.includes('目标文件在采纳后已被手工修改，未覆盖'), textsOf(view.tree()).join(' | ').slice(0, 300))
  assert.ok(view.find({ text: FORCE_ROLLBACK_BUTTON }))
  assert.equal(applyInputs.length, 1)
  assert.equal(applyInputs[0].action, 'rollback')
  assert.equal(applyInputs[0].proposalId, 'prop-1')
  assert.equal('force' in applyInputs[0], false)

  await view.press({ text: FORCE_ROLLBACK_BUTTON })
  assert.equal(applyInputs.length, 2)
  assert.equal(applyInputs[1].action, 'rollback')
  assert.equal(applyInputs[1].force, true)
  assert.equal(view.find({ text: FORCE_ROLLBACK_BUTTON }), null)
  assert.ok(textsOf(view.tree()).includes('提案 prop-1 已逐字节无损回滚'))

  expectCleanPanel(view)
  await view.unmount()
})

test('the one-click rollback on a P1 regression card asks the same question; cancel keeps the edits', async () => {
  const applyInputs: PluginRequestInput<'router.skilloptApply'>[] = []
  const { host } = makeFixture({
    proposalStatus: 'adopted',
    regression: {
      priority: 'P1',
      code: 'POST_ADOPT_REGRESSION',
      targetKey: 'prompt:builtin/reviewer',
      runId: 'run-1',
      proposalId: 'prop-1',
      baselineHealth: 0.9,
      currentHealth: 0.5,
      failureRate: 0.5,
      recommendation: '采纳后观测健康度下降，建议人工一键无损回滚。',
    },
    apply: handEditedTargetResponder(applyInputs),
  })
  const view = await mount(panel, { host })

  await view.select({ type: 'Tabs' }, 'skillopt')
  assert.ok(view.find({ label: 'P1 采纳后回归：prompt:builtin/reviewer' }))

  await view.press({ text: '一键逐字节无损回滚' })
  assert.ok(view.find({ text: FORCE_ROLLBACK_BUTTON }))
  assert.equal(applyInputs.length, 1)

  await view.press({ text: '取消' })
  assert.equal(view.find({ text: FORCE_ROLLBACK_BUTTON }), null)
  assert.equal(applyInputs.length, 1)

  await view.press({ text: '一键逐字节无损回滚' })
  await view.press({ text: FORCE_ROLLBACK_BUTTON })
  assert.equal(applyInputs.length, 3)
  assert.equal(applyInputs[2].action, 'rollback')
  assert.equal(applyInputs[2].proposalId, 'prop-1')
  assert.equal(applyInputs[2].runId, 'run-1')
  assert.equal(applyInputs[2].force, true)

  expectCleanPanel(view)
  await view.unmount()
})

test('no tab names the /skillopt-review slash command, and team mode is described as a gate on Orca-submitted prompts', async () => {
  const { host } = makeFixture()
  const view = await mount(panel, { host })

  assert.ok(view.find({ text: /团队模式门控作用于 Orca 触发或提交的 prompt/ }))
  assert.ok(view.find({ text: /不拦截人工在终端内直接键入的 prompt/ }))

  for (const tab of ['members', 'routing', 'skillopt', 'observe']) {
    await view.select({ type: 'Tabs' }, tab)
    assert.equal(view.valueOf({ type: 'Tabs' }), tab)
    const texts = textsOf(view.tree())
    assert.ok(!texts.some((t) => t.includes('/skillopt-review')), `${tab} still names the slash command`)
    expectCleanPanel(view)
  }

  await view.unmount()
})
