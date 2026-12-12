import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { atomicWriteText } from './core/atomic-fs.js'
import { createIpcServer, resolveEndpointDir } from './core/ipc-server.js'
import { probeOrcaAgentCatalog } from './core/orca-catalog.js'
import { dispatchViaOrcaCli } from './core/orca-dispatcher.js'
import { evaluatePromptGate, shouldBypassPromptGate } from './core/prompt-gate.js'
import { createRouterService } from './core/router-service.js'
import type {
  DispatchMode,
  FocusedWorkspaceInfo,
  SkillOptHarvestReport,
  SkillOptProposalDetail,
} from './protocol'

const PLUGIN_VERSION = '0.3.0'
const APPROVAL_TOKEN_TTL_MS = 120_000
const MAX_APPROVAL_TOKENS = 50
const MAX_TRACKED_AGENT_PANES = 500
const PRIVILEGED_APPROVAL_REQUIRED_MESSAGE =
  'tar_skillopt_apply 的 adopt/rollback 禁止自动化或未授权 MCP 直接调用，请在 Team Agent Router 面板确认操作，或传入面板签发的一次性 approvalToken。'

type WeeklyAutomationSpec = {
  name: string
  prompt: string
  agent: string
  schedule: string
  timezone: string
  projectId?: string
  workspaceId?: string
}

type CliDispatchMode = 'launch' | 'worktree' | 'supervised'
type CliDispatchSuccess = {
  ok: true
  mode: CliDispatchMode
  workspaceId: string | null
  workspacePath: string | null
  terminalId: string | null
  dispatchId: string | null
  taskId: string | null
  runId: string | null
  surfaceKind: string | null
  outcomeKind: string | null
  sessionHandle: string | null
  promptDelivered: boolean | null
  promptWarning: string | null
  warnings: string[]
}
type CliDispatchFailure = {
  ok: false
  fallbackAllowed: boolean
  uncertain: boolean
  errorCode: string | null
  error: string
  dispatchId: string | null
  terminalId: string | null
  workspaceId: string | null
  surfaceKind: string | null
  sessionHandle: string | null
}

type CliDispatchOptions = {
  dataDir: string
  agent: string
  model: string
  effort: string
  worktreeMode: 'current' | 'new-child'
  workspacePath: string
  branchName: string
  prompt: string
  supervised: boolean
  fromHandle: string
  taskTitle: string
  dependsOn: string[]
  environment: string
}

// orca-dispatcher.js declares no parameter types, so the part of its contract the worker relies on is restated here
const dispatchViaCli = dispatchViaOrcaCli as unknown as (
  options: CliDispatchOptions,
) => Promise<CliDispatchSuccess | CliDispatchFailure>

type ApprovalAction = 'adopt' | 'rollback'
type ApprovalTokenEntry = {
  proposalId: string
  runId: string
  candidateSha256: string
  action: ApprovalAction
  expiresAt: number
}
type StagedProposalIdentity = { runId?: string; candidateSha256?: string } | null

type IpcExecRequest = { tool: string; args: Record<string, unknown> }

let activeIpcServer: { stop(): Promise<void>; ensureDiscoveryFile(): Promise<void>; port: number | null } | null = null

function resolvePluginRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..')
}

async function resolveDataDir(orca: OrcaWorkerApi): Promise<string> {
  if (process.env.ORCA_TAR_DATA_DIR && process.env.ORCA_TAR_DATA_DIR.trim()) {
    return process.env.ORCA_TAR_DATA_DIR.trim()
  }
  try {
    const custom = await orca.settings.get('dataDir')
    if (typeof custom === 'string' && custom.trim()) {
      const trimmed = custom.trim()
      return trimmed.startsWith('~/') ? path.join(os.homedir(), trimmed.slice(2)) : path.resolve(trimmed)
    }
  } catch {
    // Ignore settings read failures when capability is absent
  }
  return path.join(os.homedir(), '.orca', 'team-agent-router')
}

async function syncMcpServerEntry(pluginRoot: string, endpointDir: string, log: (msg: string) => void): Promise<void> {
  const srcFile = path.join(pluginRoot, 'src', 'mcp', 'mcp-server.mjs')
  const dstFile = path.join(endpointDir, 'mcp-server.mjs')
  try {
    const content = await fs.readFile(srcFile, 'utf8')
    const existing = await fs.readFile(dstFile, 'utf8').catch(() => '')
    if (existing !== content) {
      await atomicWriteText(dstFile, content, { dirMode: 0o700 })
    }
  } catch (err) {
    log(`[mcp-sync] skipped: ${err instanceof Error ? err.message : String(err)}`)
  }
}

export default async function activate(orca: OrcaWorkerApi): Promise<void> {
  const pluginRoot = resolvePluginRoot()
  const dataDir = await resolveDataDir(orca)
  await fs.mkdir(dataDir, { recursive: true }).catch(() => {})

  let focusedWorkspaceCache: FocusedWorkspaceInfo | null = null

  async function resolveFocusedWorkspace(): Promise<FocusedWorkspaceInfo | null> {
    if (!orca.host.has('workspace.readContext')) return focusedWorkspaceCache
    try {
      const ctx = await orca.host.call('workspace.readContext')
      if (!ctx) {
        focusedWorkspaceCache = null
        return null
      }
      let matchedRow: {
        id: string
        name: string
        path: string
        branch: string | null
        projectId?: string | null
        hostId: string | null
      } | null = null

      if (orca.host.has('workspace.list')) {
        const listRes = await orca.host.call('workspace.list').catch(() => null)
        const rows = listRes?.workspaces || []
        matchedRow = rows.find((w) => ctx.workspaceId && w.id === ctx.workspaceId)
          || rows.find((w) => w.name === ctx.displayName && (w.branch || '') === (ctx.branch || ''))
          || rows.find((w) => w.name === ctx.displayName)
          || null
      }

      focusedWorkspaceCache = {
        workspaceId: ctx.workspaceId || matchedRow?.id || null,
        projectId: matchedRow?.projectId || null,
        hostId: matchedRow?.hostId || null,
        name: ctx.displayName || matchedRow?.name || 'Workspace',
        branch: ctx.branch || matchedRow?.branch || null,
        path: matchedRow?.path || '',
      }
      return focusedWorkspaceCache
    } catch {
      return focusedWorkspaceCache
    }
  }

  async function listWorkspaceAgents() {
    if (!orca.host.has('agents.list')) return []
    try {
      const res = await orca.host.call('agents.list')
      return res?.agents || []
    } catch {
      return []
    }
  }

  async function listOrcaSessions() {
    if (!orca.host.has('agent.listSessions')) return []
    try {
      const res = await orca.host.call('agent.listSessions', { limit: 100 })
      return res?.sessions || []
    } catch {
      return []
    }
  }

  const probeAgentCatalog = process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1'
    ? async () => ({
        probedAt: Date.now(),
        source: 'mock',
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
                description: 'Primary model',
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
                description: 'Fast execution model',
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
            id: 'dsh',
            name: 'DeepSeek Harness',
            isDefault: false,
            available: true,
            unavailableReason: null,
            supportsModel: true,
            models: [
              {
                id: '["deepseek-official","deepseek-v4-flash"]',
                resolvedModel: 'deepseek-v4-flash',
                label: 'deepseek-v4-flash',
                description: '',
                isDefault: false,
                defaultEffort: 'high',
                efforts: [
                  { value: 'off', label: 'Off' },
                  { value: 'low', label: 'Low' },
                  { value: 'high', label: 'High' },
                  { value: 'max', label: 'Max' },
                ],
              },
            ],
          },
        ],
      })
    : (options?: { workspacePath?: string }) => probeOrcaAgentCatalog(options)

  let defaultDispatchMode: DispatchMode = 'launch'
  async function loadDefaultDispatchMode(): Promise<void> {
    try {
      const value = await orca.settings.get('defaultDispatchMode')
      if (value === 'launch' || value === 'worktree') defaultDispatchMode = value
    } catch {
      // Keep the built-in default when settings cannot be read
    }
  }
  await loadDefaultDispatchMode()
  orca.settings.onDidChange((change) => {
    if (change.key === 'defaultDispatchMode') {
      void loadDefaultDispatchMode()
    } else if (change.key === 'dataDir') {
      orca.log('[settings] dataDir changed; reload the plugin for the new directory to take effect')
    }
  })

  async function resolveHostForWorkspace(workspaceId: string, workspacePath: string): Promise<string | null> {
    const focused = await resolveFocusedWorkspace()
    if ((workspaceId && workspaceId === focused?.workspaceId) || (workspacePath && workspacePath === focused?.path)) {
      return focused?.hostId || null
    }
    if (!orca.host.has('workspace.list')) return null
    const listRes = await orca.host.call('workspace.list').catch(() => null)
    const row = listRes?.workspaces?.find((w) => (workspaceId && w.id === workspaceId) || (workspacePath && w.path === workspacePath))
    return row?.hostId || null
  }

  const service = createRouterService({
    pluginRoot,
    dataDir,
    pluginVersion: PLUGIN_VERSION,
    globalSkillsDir: process.env.ORCA_TAR_SKILLS_DIR || '',
    hostBridge: {
      getFocusedWorkspace: resolveFocusedWorkspace,
      listAgents: listWorkspaceAgents,
      listSessions: listOrcaSessions,
      probeAgentCatalog,
      getDefaultDispatchMode: () => defaultDispatchMode,
      dispatch: async (req) => {
        const focused = await resolveFocusedWorkspace()
        const targetWorkspaceId = req.workspaceId || focused?.workspaceId || ''
        const targetPath = req.workspacePath || focused?.path || ''
        const effectiveWorktreeMode = req.worktreeMode || (req.mode === 'worktree' ? 'new-child' : 'current')
        const remoteHost = await resolveHostForWorkspace(targetWorkspaceId, targetPath)
        const isRemote = remoteHost !== null && remoteHost !== 'local'

        if (isRemote && req.supervised) {
          return {
            ok: false,
            code: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
            uncertain: false,
            dispatchId: null,
            error: `远程主机 ${remoteHost} 上的工作区只能经宿主 API 派发，无法承载受监管派发（supervised / dependsOn）。`,
            workspaceId: targetWorkspaceId || null,
          }
        }

        // Only the local CLI honours --model/--effort, --from/--deps and supervised dispatch
        if (!isRemote && process.env.ORCA_TAR_DISABLE_CLI_DISPATCH !== '1') {
          let cliRes: CliDispatchSuccess | CliDispatchFailure
          try {
            const cliOptions = {
              dataDir,
              agent: req.agent,
              model: req.model,
              effort: req.effort,
              worktreeMode: effectiveWorktreeMode,
              workspacePath: targetPath,
              branchName: req.branchName,
              prompt: req.prompt,
              supervised: req.supervised,
              fromHandle: req.fromHandle,
              taskTitle: req.taskTitle,
              dependsOn: req.dependsOn,
              environment: req.environment,
            }
            cliRes = await dispatchViaCli(cliOptions)
          } catch (err) {
            cliRes = {
              ok: false,
              fallbackAllowed: false,
              uncertain: true,
              errorCode: 'DISPATCHER_ERROR',
              error: err instanceof Error ? err.message : String(err),
              dispatchId: null,
              terminalId: null,
              workspaceId: null,
              surfaceKind: null,
              sessionHandle: null,
            }
          }

          if (cliRes.ok) {
            return {
              ok: true,
              mode: cliRes.mode,
              workspaceId: cliRes.workspaceId || targetWorkspaceId || null,
              workspacePath: cliRes.workspacePath || targetPath || null,
              terminalId: cliRes.terminalId,
              dispatchId: cliRes.dispatchId,
              taskId: cliRes.taskId,
              runId: cliRes.runId,
              surfaceKind: cliRes.surfaceKind || cliRes.outcomeKind,
              sessionHandle: cliRes.sessionHandle,
              promptDelivered: cliRes.promptDelivered,
              promptWarning: [cliRes.promptWarning, ...cliRes.warnings].filter(Boolean).join(' ') || null,
              remoteHost: null,
            }
          }

          // A failure that may have started a worker is never retried: a second start would duplicate the agent.
          // A supervised request is not retried either, since the host API cannot carry its dependencies.
          if (!cliRes.fallbackAllowed) {
            orca.log(`[dispatch] orca CLI dispatch failed (${cliRes.errorCode || 'DISPATCH_UNCERTAIN'}; uncertain=${cliRes.uncertain}); not falling back`)
            return {
              ok: false,
              code: cliRes.errorCode || 'DISPATCH_UNCERTAIN',
              uncertain: cliRes.uncertain,
              dispatchId: cliRes.dispatchId,
              error: cliRes.error,
              terminalId: cliRes.terminalId,
              workspaceId: cliRes.workspaceId,
              surfaceKind: cliRes.surfaceKind,
              sessionHandle: cliRes.sessionHandle,
            }
          }
          if (req.supervised) {
            return {
              ok: false,
              code: cliRes.errorCode || 'SUPERVISED_DISPATCH_REFUSED',
              uncertain: false,
              dispatchId: cliRes.dispatchId,
              error: `${cliRes.error} 受监管派发（supervised / dependsOn）无法回落到宿主 API，请修复 Orca CLI 后重试。`,
              terminalId: cliRes.terminalId,
              workspaceId: cliRes.workspaceId,
              surfaceKind: cliRes.surfaceKind,
              sessionHandle: cliRes.sessionHandle,
            }
          }
          orca.log(`[dispatch] orca CLI refused before launch (${cliRes.errorCode || cliRes.error}); falling back to host API`)
        }

        if (req.supervised) {
          return {
            ok: false,
            code: 'SUPERVISED_DISPATCH_UNAVAILABLE',
            uncertain: false,
            dispatchId: null,
            error: '受监管派发（supervised / dependsOn）只能经 Orca CLI 执行，当前环境已禁用 CLI 派发。',
            workspaceId: targetWorkspaceId || null,
          }
        }

        const hostApiReason = isRemote ? `远程主机 ${remoteHost}` : 'Orca CLI 回落'
        const losesRouting = req.model !== 'auto' || req.effort !== 'auto'
        const promptWarning = losesRouting
          ? `经宿主 API 派发（${hostApiReason}）：model/effort 路由未经本机 Orca CLI 生效。`
          : null

        try {
          if (effectiveWorktreeMode === 'new-child') {
            if (!focused?.projectId || !orca.host.has('workspace.create')) {
              throw new Error('workspace.create is unavailable, so an isolated worktree cannot be created for this dispatch.')
            }
            const created = await orca.host.call('workspace.create', {
              projectId: focused.projectId,
              ...(focused.hostId ? { hostId: focused.hostId } : {}),
              name: req.branchName,
              agent: req.agent,
              prompt: req.prompt,
              open: false,
            })
            return {
              ok: true,
              mode: 'worktree',
              workspaceId: created.workspaceId,
              workspacePath: null,
              terminalId: created.terminalId || null,
              dispatchId: null,
              taskId: null,
              runId: null,
              surfaceKind: created.terminalId ? 'terminal' : null,
              sessionHandle: null,
              promptDelivered: null,
              promptWarning,
              remoteHost,
            }
          }

          if (!targetWorkspaceId) {
            throw new Error('No focused Orca workspace available to launch an agent.')
          }
          if (!orca.host.has('agent.launch')) {
            throw new Error('agent.launch capability is not granted on this Orca host.')
          }
          const launched = await orca.host.call('agent.launch', {
            workspaceId: targetWorkspaceId,
            agent: req.agent,
            prompt: req.prompt,
          })
          return {
            ok: true,
            mode: 'launch',
            workspaceId: targetWorkspaceId,
            workspacePath: targetPath || null,
            terminalId: launched.terminalId,
            dispatchId: null,
            taskId: null,
            runId: null,
            surfaceKind: 'terminal',
            sessionHandle: null,
            promptDelivered: null,
            promptWarning,
            remoteHost,
          }
        } catch (err) {
          return {
            ok: false,
            code: 'HOST_DISPATCH_FAILED',
            uncertain: false,
            dispatchId: null,
            error: err instanceof Error ? err.message : String(err),
            workspaceId: targetWorkspaceId || null,
          }
        }
      },
    },
  })

  let lastStatusBarKey = ''
  let lastPanelPostAt = 0
  const lastAgentStateByPane = new Map<string, string>()

  async function syncStatusBar(reason: string, { forcePost = true, postPanel = true } = {}): Promise<void> {
    const focused = reason === 'event:workspace.changed' || reason === 'activate' || !focusedWorkspaceCache
      ? await resolveFocusedWorkspace()
      : focusedWorkspaceCache
    const mode = await service.sessionMode({
      action: 'status',
      workspace: focused?.path || '',
      hostId: focused?.hostId || undefined,
    })
    const enabled = Boolean(mode?.enabled)
    const regCount = service.getRegressionCount ? service.getRegressionCount() : 0
    const wsLabel = focused?.name || 'global'

    const label = regCount > 0
      ? `Team: 回归(${regCount})`
      : (enabled ? 'Team: ON' : 'Team: OFF')
    const tone = regCount > 0 ? 'danger' : (enabled ? 'success' : 'neutral')
    const tooltip = regCount > 0
      ? `SkillOpt 检测到 ${regCount} 项采纳后回归，请前往面板一键回滚`
      : (enabled
          ? `Team Agent Router 已开启 (${wsLabel}) — 点击关闭`
          : `Team Agent Router 已关闭 (${wsLabel}) — 点击开启`)

    const nextBarKey = `${label}|${tone}|${tooltip}`
    if (nextBarKey !== lastStatusBarKey && orca.host.has('statusBar.update')) {
      lastStatusBarKey = nextBarKey
      await orca.host.call('statusBar.update', {
        id: 'team-mode',
        text: label,
        icon: regCount > 0 ? 'warning' : 'bot',
        tone,
        tooltip,
      }).catch(() => {})
    }

    if (!postPanel) return
    const now = Date.now()
    if (forcePost || now - lastPanelPostAt >= 2000) {
      lastPanelPostAt = now
      orca.panels.post('router.updated', {
        reason,
        enabled,
        workspaceName: focused?.name || null,
        regressionCount: regCount,
      })
    }
  }

  // One-time, single-use tokens the panel issues for a privileged adopt or rollback; nothing else may grant them
  const approvalTokens = new Map<string, ApprovalTokenEntry>()

  function pruneExpiredApprovalTokens(): void {
    const now = Date.now()
    for (const [token, entry] of approvalTokens) {
      if (entry.expiresAt <= now) approvalTokens.delete(token)
    }
  }

  // The proposal a later adopt or rollback would act on, looked up the same way that call looks it up
  async function readProposalIdentity(runId: string, proposalId: string): Promise<StagedProposalIdentity> {
    const res = await service.skilloptAction({ action: 'get_proposal', runId, proposalId }) as {
      ok?: boolean
      proposal?: StagedProposalIdentity
    }
    return res?.ok === true && res.proposal ? res.proposal : null
  }

  async function authorizeSkilloptApply(args: Record<string, unknown>, action: ApprovalAction): Promise<string | null> {
    const token = typeof args.approvalToken === 'string' ? args.approvalToken.trim() : ''
    const entry = token ? approvalTokens.get(token) : undefined
    // Presented tokens are spent whether or not they match, so one token never authorizes two calls
    if (entry) approvalTokens.delete(token)
    if (!entry) return 'approvalToken 缺失或无效'
    if (entry.expiresAt <= Date.now()) return 'approvalToken 已过期'
    const proposalId = typeof args.proposalId === 'string' ? args.proposalId.trim() : ''
    if (entry.action !== action || !proposalId || entry.proposalId !== proposalId) {
      return 'approvalToken 与本次 action / proposalId 不匹配'
    }
    // A token approves one text under one run: restaging the same proposalId replaces what an adopt would write
    const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
    const proposal = await readProposalIdentity(runId, proposalId)
    if (!proposal) return `提案 ${proposalId} 不存在，approvalToken 无从校验`
    if (proposal.runId !== entry.runId || proposal.candidateSha256 !== entry.candidateSha256) {
      return 'approvalToken 与提案当前内容不匹配：签发后该提案已被重新暂存，请回面板重新确认'
    }
    return null
  }

  if (process.env.ORCA_TAR_DISABLE_IPC !== '1') {
    const endpointDir = resolveEndpointDir()
    await syncMcpServerEntry(pluginRoot, endpointDir, (m) => orca.log(m))
    try {
      const ipcOptions = {
        dataDir,
        endpointDir,
        pluginVersion: PLUGIN_VERSION,
        onExec: async ({ tool, args }: IpcExecRequest) => {
          let execArgs = args
          if (tool === 'tar_skillopt_apply') {
            const action = String(args.action ?? '').trim().toLowerCase()
            if (action === 'adopt' || action === 'rollback') {
              const denial = await authorizeSkilloptApply(args, action)
              if (denial) {
                orca.log(`[ipc] tar_skillopt_apply ${action} refused: ${denial}`)
                return {
                  ok: false,
                  statusCode: 403,
                  code: 'PRIVILEGED_APPROVAL_REQUIRED',
                  error: PRIVILEGED_APPROVAL_REQUIRED_MESSAGE,
                  detail: denial,
                }
              }
              // Overwriting a target edited after adoption is a decision the panel asks for, not a token carries
              const { force: _force, ...withoutForce } = args
              execArgs = withoutForce
            }
          } else if (tool === 'tar_prompt_manage' && String(args.action ?? '').trim().toLowerCase() === 'export_override') {
            // Over MCP this only exports. Supplied `content`, or a workspace overlay to export from, would write
            // the same override file as a gated adopt; take that to the panel or tar_skillopt_apply
            const { content: _content, workspace: _workspace, ...exportOnly } = args
            execArgs = exportOnly
          }
          const result = await service.executeTool(tool, execArgs)
          if (
            tool === 'tar_session_mode'
            || tool === 'tar_dispatch'
            || tool === 'tar_config'
            || tool === 'tar_prompt_manage'
            || tool === 'tar_skillopt'
            || tool === 'tar_skillopt_apply'
          ) {
            await syncStatusBar(`mcp:${tool}`)
          }
          return result
        },
      }
      const ipc = createIpcServer(ipcOptions)
      await ipc.start()
      activeIpcServer = ipc
      orca.log(`[ipc] listening on 127.0.0.1:${ipc.port} (dataDir=${dataDir}, endpointDir=${endpointDir})`)
    } catch (err) {
      orca.log(`[ipc] failed to start: ${err instanceof Error ? err.message : String(err)}`)
    }
  }

  // Panel RPC handlers
  orca.panels.handle('router.bootstrap', async (input) => {
    await activeIpcServer?.ensureDiscoveryFile()
    if (input?.forceProbe) {
      await service.getAgentCatalog({ forceRefresh: true })
    }
    const [snap, catalog, configRes, listRes] = await Promise.all([
      service.status({}),
      service.catalogSearch({
        query: input?.query || '',
        division: input?.division || '',
        limit: input?.limit || 30,
        forceReload: Boolean(input?.forceReload),
      }),
      service.loadEffectiveConfig(),
      service.skilloptAction({ action: 'list_proposals' }),
    ])
    const proposals = Array.isArray(listRes?.proposals) ? listRes.proposals : []
    const wantedId = input?.selectedProposalId
      && proposals.some((p: { proposalId: string }) => p.proposalId === input.selectedProposalId)
      ? input.selectedProposalId
      : (proposals[0]?.proposalId || '')
    let activeProposalDetail: SkillOptProposalDetail | null = null
    if (wantedId) {
      const target = proposals.find((p: { proposalId: string }) => p.proposalId === wantedId)
      const detailRes = await service.skilloptAction({
        action: 'get_proposal',
        proposalId: wantedId,
        runId: target?.runId || '',
      })
      const proposal = detailRes.proposal
      if (detailRes.ok === true && proposal && typeof proposal === 'object') {
        activeProposalDetail = proposal as SkillOptProposalDetail
      }
    }
    return {
      ok: true,
      status: { ...snap, ipcPort: activeIpcServer?.port ?? null },
      catalog,
      config: configRes.config,
      agentCatalog: configRes.agentCatalog,
      proposals,
      activeProposalDetail,
    }
  })

  orca.panels.handle('router.status', async (input) => {
    await activeIpcServer?.ensureDiscoveryFile()
    const snap = await service.status(input || {})
    return {
      ...snap,
      ipcPort: activeIpcServer?.port ?? null,
    }
  })

  orca.panels.handle('router.sessionMode', async (input) => {
    const res = await service.sessionMode(input || { action: 'status' })
    await syncStatusBar('panel:sessionMode')
    return res
  })

  orca.panels.handle('router.catalogSearch', async (input) => {
    return service.catalogSearch(input || {})
  })

  orca.panels.handle('router.persona', async (input) => {
    return service.promptManage({ action: 'read_persona', agentKey: input.agentKey })
  })

  orca.panels.handle('router.dispatch', async (input) => {
    const res = await service.dispatchMember(input)
    await syncStatusBar('panel:dispatch')
    if (res.ok && orca.host.has('notifications.show')) {
      const { dispatch } = res
      const modelTag = dispatch.model && dispatch.model !== 'auto'
        ? ` / ${dispatch.model}${dispatch.effort && dispatch.effort !== 'auto' ? ` (${dispatch.effort})` : ''}`
        : ''
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router',
        body: `已派发 ${dispatch.memberName} → ${dispatch.agent}${modelTag}`,
      }).catch(() => {})
    }
    return res
  })

  orca.panels.handle('router.promptManage', async (input) => {
    const res = await service.promptManage(input)
    await syncStatusBar('panel:promptManage')
    return res
  })

  orca.panels.handle('router.configGet', async (input) => {
    const { config, agentCatalog } = await service.loadEffectiveConfig({ forceProbe: Boolean(input?.forceRefresh) })
    return {
      ok: true,
      config,
      agentCatalog,
    }
  })

  orca.panels.handle('router.configSet', async (input) => {
    const res = await service.configAction({ action: 'set', patch: input.patch })
    await syncStatusBar('panel:configSet')
    return res
  })

  orca.panels.handle('router.configAutoRecommend', async (input) => {
    const res = await service.configAction({ action: 'auto_recommend', forceRefresh: Boolean(input?.forceRefresh) })
    await syncStatusBar('panel:configAutoRecommend')
    return res
  })

  orca.panels.handle('router.skillopt', async (input) => {
    const res = await service.skilloptAction(input)
    await syncStatusBar(`panel:skillopt:${input.action}`)
    return res
  })

  // The panel asks on a person's confirm; `force` reaches the service only through this handler
  orca.panels.handle('router.skilloptApply', async (input) => {
    const res = await service.skilloptApplyAction({ ...input, force: Boolean((input as { force?: boolean }).force) })
    await syncStatusBar(`panel:skilloptApply:${input.action}`)
    if (res.ok && orca.host.has('notifications.show')) {
      const label = input.action === 'adopt' ? '已采纳落盘' : (input.action === 'rollback' ? '已无损回滚' : '漂移检测完成')
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router · SkillOpt',
        body: `${label} (${input.proposalId})`,
      }).catch(() => {})
    }
    return res
  })

  orca.panels.handle('router.skilloptApprovalToken', async (input) => {
    const proposalId = typeof input?.proposalId === 'string' ? input.proposalId.trim() : ''
    const action = input?.action
    if ((action !== 'adopt' && action !== 'rollback') || !proposalId) {
      return { ok: false, error: 'skilloptApprovalToken 需要 action（adopt | rollback）与非空 proposalId。' }
    }
    pruneExpiredApprovalTokens()
    // The token is bound to the proposal as it is now: its run and the hash of the text an adopt would write
    const proposal = await readProposalIdentity('', proposalId)
    if (!proposal || !proposal.runId || !proposal.candidateSha256) {
      return { ok: false, error: `提案 ${proposalId} 不存在或尚未暂存，无法签发 approvalToken。` }
    }
    while (approvalTokens.size >= MAX_APPROVAL_TOKENS) {
      approvalTokens.delete(approvalTokens.keys().next().value as string)
    }
    const token = crypto.randomBytes(32).toString('hex')
    const expiresAt = Date.now() + APPROVAL_TOKEN_TTL_MS
    approvalTokens.set(token, {
      proposalId,
      runId: proposal.runId,
      candidateSha256: proposal.candidateSha256,
      action,
      expiresAt,
    })
    return { ok: true, token, expiresAt }
  })

  orca.panels.handle('router.automations', async (input) => {
    if (input.action === 'list') {
      if (!orca.host.has('automation.list')) return { ok: false, error: 'automation.list 不可用' }
      const res = await orca.host.call('automation.list')
      return {
        ok: true,
        automations: (res.automations || []).map((a) => ({
          id: a.id,
          name: a.name,
          agent: a.agent,
          schedule: a.schedule,
          enabled: a.enabled,
          createdByThisPlugin: a.createdByThisPlugin,
        })),
      }
    }

    if (input.action === 'create_weekly') {
      if (!orca.host.has('automation.create')) return { ok: false, error: 'automation.create 不可用' }
      const tpl = await service.skilloptAction({
        action: 'automation_template',
        agent: input.agent || 'claude',
        schedule: input.schedule || '0 9 * * 1',
        timezone: input.timezone,
      })
      const spec = tpl.automationSpec as WeeklyAutomationSpec | undefined
      if (!tpl.ok || !spec) return { ok: false, error: 'automation_template 未返回 automationSpec' }
      const created = await orca.host.call('automation.create', {
        name: spec.name,
        prompt: spec.prompt,
        agent: spec.agent,
        schedule: spec.schedule,
        timezone: spec.timezone,
        enabled: false,
        creationKey: `team-agent-router:skillopt-weekly:${spec.projectId || spec.workspaceId || 'global'}`,
        ...(spec.workspaceId
          ? { workspaceId: spec.workspaceId }
          : (spec.projectId ? { projectId: spec.projectId } : {})),
      })
      return { ok: true, automationId: created.automationId }
    }

    return { ok: false, error: `Unsupported automations action: ${input.action}` }
  })

  orca.panels.handle('router.focusTerminal', async () => {
    const result: { ok: boolean; focused: boolean; error?: string } = {
      ok: false,
      focused: false,
      error: 'terminal.focus 需要 workspace:write 能力，当前插件遵循最小权限未启用。',
    }
    return result
  })

  // Commands
  orca.commands.register('team-router.toggleWorkspaceMode', async () => {
    const focused = await resolveFocusedWorkspace()
    const current = await service.sessionMode({
      action: 'status',
      workspace: focused?.path || '',
    })
    const nextAction = current?.enabled ? 'off' : 'on'
    const scope = focused?.path ? 'workspace' : 'global'
    await service.sessionMode({
      action: nextAction,
      scope,
      workspace: focused?.path || '',
      hostId: focused?.hostId || undefined,
    })
    await syncStatusBar('command:toggleWorkspaceMode')
    return `Team Mode ${nextAction.toUpperCase()} (${scope === 'workspace' ? focused?.name || focused?.path : 'global'})`
  })

  orca.commands.register('team-router.reloadCatalog', async () => {
    const res = await service.promptManage({ action: 'reload' })
    await syncStatusBar('command:reloadCatalog')
    return `Prompt roster reloaded (${res.totalMembers ?? 0} members)`
  })

  orca.commands.register('team-router.runSkilloptHarvest', async () => {
    const report = await service.skilloptAction({ action: 'harvest' }) as SkillOptHarvestReport
    await syncStatusBar('command:runSkilloptHarvest')
    return `SkillLens $0 诊断完成：${report.status}（有效会话 ${report.validSessions}，回归告警 ${report.diagnostics.regressionAlerts.length}）`
  })

  // Hooks. Orca stops waiting after 2 s and carries on as if this plugin passed, so nothing here may wait on disk.
  orca.hooks.on('agent.prompt.before', async (event, next) => {
    if (shouldBypassPromptGate(event.prompt, { inputKind: event.inputKind }).bypass) return next()
    const tracked = event.terminalId ? service.findTrackedDispatch({ terminalId: event.terminalId }) : null
    const focused = tracked?.workspacePath ? null : await resolveFocusedWorkspace()
    const mode = await service.sessionMode({
      action: 'status',
      workspace: tracked?.workspacePath || focused?.path || '',
      hostId: focused?.hostId || undefined,
    })
    const gate = evaluatePromptGate({
      prompt: event.prompt,
      teamModeEnabled: Boolean(mode?.enabled),
      inputKind: event.inputKind,
    })
    if (!gate.injected) return next()
    void service.recordToolEvent({
      event: 'prompt_gate',
      reason: gate.reason,
      mentions: gate.mentions,
      agent: event.agent || null,
    })
    return next({ ...event, prompt: gate.prompt })
  })

  orca.hooks.on('agent.tool.after', async (event) => {
    if (typeof event.tool === 'string' && event.tool.includes('tar_')) {
      void service.recordToolEvent({
        event: 'tool_after',
        tool: event.tool,
        agent: event.agent,
        workspaceId: event.workspaceId,
        ...(event.terminalId ? { terminalId: event.terminalId } : {}),
      })
    }
  })

  // Events
  orca.events.on('workspace.changed', async () => {
    await syncStatusBar('event:workspace.changed')
  })

  orca.events.on('agent.status.changed', async (payload) => {
    const paneId = payload.paneKey || payload.terminalId || 'default'
    const outcome = payload.mainAgent?.outcome || null
    const sig = `${payload.state}|${outcome || ''}`
    if (lastAgentStateByPane.get(paneId) === sig) {
      return
    }
    lastAgentStateByPane.delete(paneId)
    lastAgentStateByPane.set(paneId, sig)
    if (lastAgentStateByPane.size > MAX_TRACKED_AGENT_PANES) {
      lastAgentStateByPane.delete(lastAgentStateByPane.keys().next().value as string)
    }
    const tracked = service.findTrackedDispatch({
      terminalId: payload.terminalId,
      sessionId: payload.sessionId,
      workspaceId: payload.workspaceId,
    })
    if (tracked) {
      service.updateTrackedDispatch(tracked.id, { state: payload.state, outcome, sessionId: payload.sessionId })
    }
    void service.recordToolEvent({
      event: 'agent_status',
      state: payload.state,
      terminalId: payload.terminalId || null,
      workspaceId: payload.workspaceId,
      sessionId: payload.sessionId || null,
      outcome,
      ...(tracked ? { memberKey: tracked.memberKey, dispatchId: tracked.id } : {}),
    })
    await syncStatusBar('event:agent.status.changed', { forcePost: false })
  })

  await syncStatusBar('activate', { postPanel: false })
}

export async function deactivate(): Promise<void> {
  if (activeIpcServer) {
    const srv = activeIpcServer
    activeIpcServer = null
    await srv.stop()
  }
}
