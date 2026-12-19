import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { OrcaWorkerApi } from 'orca/worker'
import { atomicWriteText } from './core/atomic-fs.js'
import { loadConfig, normalizeWorkspaceIsolation } from './core/config.js'
import {
  createIpcServer,
  expandDataDirSetting,
  getDefaultDataDir,
  resolveEndpointDir,
  resolveRealHomeDir,
  syncDataDirPointer,
} from './core/ipc-server.js'
import {
  dismissLegacyWeeklyAutomationNotice,
  runV04Migration,
} from './core/migration.js'
import { probeOrcaAgentCatalog } from './core/orca-catalog.js'
import { dispatchViaOrcaCli } from './core/orca-dispatcher.js'
import { createRouterService } from './core/router-service.js'
import type {
  FocusedWorkspaceInfo,
  SkillOptHarvestReport,
  SkillOptProposalDetail,
  WorkspaceIsolation,
} from './protocol'

const PLUGIN_VERSION = '0.4.0'
const MAX_TRACKED_AGENT_PANES = 500

type CliDispatchMode = 'launch' | 'worktree' | 'refused'
type CliDispatchSuccess = {
  ok: true
  mode: CliDispatchMode
  surface: string | null
  focusHint: string | null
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
  agent: string
  model: string
  effort: string
  workspaceIsolation: 'current' | 'new-child'
  worktreeMode: 'current' | 'new-child'
  workspacePath: string
  hostId: string | null
  workspaceKind: string | null
  branchName: string
  prompt: string
  supervised: boolean
  surface: string | null
  effortSurface: string | null
  focus: boolean
  focusTerminal?: ((params: { terminalId: string }) => Promise<unknown>) | null
  openWorkspace?: ((params: { workspaceId: string }) => Promise<unknown>) | null
}

// orca-dispatcher.js declares no parameter types, so the part of its contract the worker relies on is restated here
const dispatchViaCli = dispatchViaOrcaCli as unknown as (
  options: CliDispatchOptions,
) => Promise<CliDispatchSuccess | CliDispatchFailure>

type IpcExecRequest = { tool: string; args: Record<string, unknown> }

let activeIpcServer: { stop(): Promise<void>; ensureDiscoveryFile(): Promise<void>; port: number | null } | null = null

function resolvePluginRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..')
}

type DataDirResolution = { dataDir: string; source: 'env' | 'setting' | 'default' }

async function resolveDataDir(orca: OrcaWorkerApi, realHome: string): Promise<DataDirResolution> {
  if (process.env.ORCA_TAR_DATA_DIR && process.env.ORCA_TAR_DATA_DIR.trim()) {
    return { dataDir: path.resolve(process.env.ORCA_TAR_DATA_DIR.trim()), source: 'env' }
  }
  try {
    const custom = await orca.settings.get('dataDir')
    if (typeof custom === 'string' && custom.trim()) {
      const expanded = expandDataDirSetting(custom, realHome)
      if (expanded) return { dataDir: expanded, source: 'setting' }
    }
  } catch {
    // Ignore settings read failures when capability is absent
  }
  return { dataDir: getDefaultDataDir(realHome), source: 'default' }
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
  const realHome = resolveRealHomeDir()
  const dataDirResolution = await resolveDataDir(orca, realHome)
  const { dataDir } = dataDirResolution
  await fs.mkdir(dataDir, { recursive: true }).catch(() => {})
  await syncDataDirPointer(dataDirResolution, realHome)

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
        kind?: string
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
        kind: matchedRow?.kind || null,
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

  async function readSettingString(key: string): Promise<string> {
    try {
      const value = await orca.settings.get(key)
      return typeof value === 'string' ? value.trim() : ''
    } catch {
      return ''
    }
  }

  // Run idempotent v0.3 -> v0.4 data migration before service reads config/watermark/origins
  const [initialFocused, initialIsolationSetting, legacyDispatchModeSetting] = await Promise.all([
    resolveFocusedWorkspace().catch(() => null),
    readSettingString('defaultWorkspaceIsolation'),
    readSettingString('defaultDispatchMode'),
  ])
  try {
    const migrationRes = await runV04Migration({
      dataDir,
      realHome,
      globalSkillsDir: process.env.ORCA_TAR_SKILLS_DIR || '',
      workspacePath: initialFocused?.path || '',
      legacyDefaultDispatchMode: legacyDispatchModeSetting,
      currentDefaultWorkspaceIsolation: initialIsolationSetting,
    })
    if (!migrationRes.alreadyMigrated) {
      orca.log(`[migration] v0.3->v0.4 ${migrationRes.state.status} (upgradedFromV03=${migrationRes.state.upgradedFromV03})`)
    }
  } catch (err) {
    orca.log(`[migration] skipped after error: ${err instanceof Error ? err.message : String(err)}`)
  }

  let defaultWorkspaceIsolation: WorkspaceIsolation = 'current'
  async function loadDefaultWorkspaceIsolation(): Promise<void> {
    const [rawIsolation, rawLegacy] = await Promise.all([
      readSettingString('defaultWorkspaceIsolation'),
      readSettingString('defaultDispatchMode'),
    ])
    const fromNewSetting = normalizeWorkspaceIsolation(rawIsolation)
    if (fromNewSetting) {
      defaultWorkspaceIsolation = fromNewSetting
      return
    }
    const fromLegacySetting = normalizeWorkspaceIsolation(rawLegacy)
    if (fromLegacySetting) {
      defaultWorkspaceIsolation = fromLegacySetting
      return
    }
    const cfg = await loadConfig(dataDir).catch(() => null)
    const fromConfig = normalizeWorkspaceIsolation(cfg?.defaultWorkspaceIsolation)
    defaultWorkspaceIsolation = fromConfig || 'current'
  }
  await loadDefaultWorkspaceIsolation()
  orca.settings.onDidChange((change) => {
    if (change.key === 'defaultWorkspaceIsolation' || change.key === 'defaultDispatchMode') {
      void loadDefaultWorkspaceIsolation()
    } else if (change.key === 'dataDir') {
      void resolveDataDir(orca, realHome).then((res) => syncDataDirPointer(res, realHome))
      orca.log('[settings] dataDir changed; reload the plugin for the new directory to take effect')
    }
  })

  async function resolveHostForWorkspace(workspaceId: string, workspacePath: string): Promise<{ hostId: string | null; kind: string | null }> {
    const focused = await resolveFocusedWorkspace()
    if ((workspaceId && workspaceId === focused?.workspaceId) || (workspacePath && workspacePath === focused?.path)) {
      return { hostId: focused?.hostId || null, kind: focused?.kind || null }
    }
    if (!orca.host.has('workspace.list')) return { hostId: null, kind: null }
    const listRes = await orca.host.call('workspace.list').catch(() => null)
    const row = listRes?.workspaces?.find((w) => (workspaceId && w.id === workspaceId) || (workspacePath && w.path === workspacePath))
    return { hostId: row?.hostId || null, kind: row?.kind || null }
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
      getDefaultWorkspaceIsolation: () => defaultWorkspaceIsolation,
      dispatch: async (req) => {
        const focused = await resolveFocusedWorkspace()
        const targetWorkspaceId = String(req.workspaceId || focused?.workspaceId || '')
        const targetPath = String(req.workspacePath || focused?.path || '')
        const effectiveIsolation: 'current' | 'new-child' = (req.workspaceIsolation || req.worktreeMode) === 'new-child' || req.mode === 'worktree'
          ? 'new-child'
          : 'current'
        const resolvedHost = await resolveHostForWorkspace(targetWorkspaceId, targetPath)
        const targetHostId = (typeof req.hostId === 'string' && req.hostId) ? req.hostId : resolvedHost.hostId
        const targetKind = (typeof req.workspaceKind === 'string' && req.workspaceKind) ? req.workspaceKind : resolvedHost.kind

        if (req.supervised) {
          return {
            ok: false,
            code: 'SUPERVISED_DISPATCH_FORBIDDEN_IN_PLUGIN',
            uncertain: false,
            dispatchId: null,
            error: '受监管 Orchestration Run 禁止由插件进程代调，请调用 tar_plan_team 后在 Coordinator 中直接执行 orca orchestration 命令。',
            workspaceId: targetWorkspaceId || null,
          }
        }

        if (targetHostId !== null && targetHostId !== 'local') {
          return {
            ok: false,
            code: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
            uncertain: false,
            dispatchId: null,
            error: `非本机主机 ${targetHostId} 禁用面板 Quick Dispatch（Q4=B），请在本机 Coordinator 使用 tar_plan_team 配合 orca orchestration 编排。`,
            workspaceId: targetWorkspaceId || null,
          }
        }

        // Local desktop Quick Dispatch runs exclusively via the local Orca CLI (no Host API fallback)
        if (process.env.ORCA_TAR_DISABLE_CLI_DISPATCH === '1') {
          return {
            ok: false,
            code: 'CLI_DISPATCH_UNAVAILABLE',
            uncertain: false,
            dispatchId: null,
            error: '当前环境已禁用本机 Orca CLI 派发（v0.4 已移除 agent:launch / workspace:create 宿主回落）。',
            workspaceId: targetWorkspaceId || null,
          }
        }

        let cliRes: CliDispatchSuccess | CliDispatchFailure
        try {
          const cliOptions: CliDispatchOptions = {
            agent: String(req.agent || 'claude'),
            model: String(req.model || 'auto'),
            effort: String(req.effort || 'auto'),
            workspaceIsolation: effectiveIsolation,
            worktreeMode: effectiveIsolation,
            workspacePath: targetPath,
            hostId: targetHostId,
            workspaceKind: targetKind,
            branchName: String(req.branchName || ''),
            prompt: String(req.prompt || ''),
            supervised: false,
            surface: typeof req.surface === 'string' ? req.surface : null,
            effortSurface: typeof req.effortSurface === 'string' ? req.effortSurface : null,
            focus: req.focus !== false,
            focusTerminal: orca.host.has('terminal.focus')
              ? ({ terminalId }) => orca.host.call('terminal.focus', { terminalId })
              : null,
            openWorkspace: orca.host.has('workspace.open')
              ? ({ workspaceId }) => orca.host.call('workspace.open', { workspaceId })
              : null,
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
            surface: cliRes.surface,
            focusHint: cliRes.focusHint,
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

        // Never retry or degrade failed CLI dispatches (v0.4 has no agent:launch / workspace:create fallback).
        orca.log(`[dispatch] orca CLI dispatch failed (${cliRes.errorCode || 'DISPATCH_UNCERTAIN'}; uncertain=${cliRes.uncertain}); not falling back`)
        return {
          ok: false,
          code: cliRes.errorCode || 'CLI_DISPATCH_FAILED',
          uncertain: cliRes.uncertain,
          dispatchId: cliRes.dispatchId,
          error: cliRes.error,
          terminalId: cliRes.terminalId,
          workspaceId: cliRes.workspaceId || targetWorkspaceId || null,
          surfaceKind: cliRes.surfaceKind,
          sessionHandle: cliRes.sessionHandle,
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
    const regCount = service.getRegressionCount ? service.getRegressionCount() : 0
    const wsLabel = focused?.name || 'global'

    const label = regCount > 0 ? `TAR: 回归(${regCount})` : 'TAR: 就绪'
    const tone = regCount > 0 ? 'danger' : 'neutral'
    const icon = regCount > 0 ? 'warning' : 'bot'
    const tooltip = regCount > 0
      ? `SkillOpt 检测到 ${regCount} 项采纳后回归，请前往面板一键回滚`
      : `Team Agent Router (${wsLabel}) — 点击定位当前最高优先级视图`

    const nextBarKey = `${label}|${tone}|${icon}|${tooltip}`
    if (nextBarKey !== lastStatusBarKey && orca.host.has('statusBar.update')) {
      lastStatusBarKey = nextBarKey
      await orca.host.call('statusBar.update', {
        id: 'tar-status',
        text: label,
        icon,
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
        workspaceName: focused?.name || null,
        regressionCount: regCount,
      })
    }
  }

  if (process.env.ORCA_TAR_DISABLE_IPC !== '1') {
    const endpointDir = resolveEndpointDir({ dataDir, homeDir: realHome })
    await syncMcpServerEntry(pluginRoot, endpointDir, (m) => orca.log(m))
    try {
      const ipcOptions = {
        dataDir,
        endpointDir,
        pluginVersion: PLUGIN_VERSION,
        onExec: async ({ tool, args }: IpcExecRequest) => {
          let execArgs = args
          if (tool === 'tar_prompt_manage' && String(args.action ?? '').trim().toLowerCase() === 'export_override') {
            // Over MCP this only exports. Supplied `content`, or a workspace overlay to export from, would write
            // the same override file as a panel-gated adopt.
            const { content: _content, workspace: _workspace, ...exportOnly } = args
            execArgs = exportOnly
          }
          const result = await service.executeTool(tool, execArgs)
          if (
            tool === 'tar_config'
            || tool === 'tar_prompt_manage'
            || tool === 'tar_skillopt'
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

  orca.panels.handle('router.catalogSearch', async (input) => {
    return service.catalogSearch(input || {})
  })

  orca.panels.handle('router.persona', async (input) => {
    return service.promptManage({ action: 'read_persona', agentKey: input.agentKey })
  })

  const handleQuickDispatch = async (input: Record<string, unknown>) => {
    const res = await service.quickDispatch(input)
    await syncStatusBar('panel:quickDispatch')
    return res
  }

  orca.panels.handle('router.dispatch', async (input) => handleQuickDispatch(input))
  orca.panels.handle('router.quickDispatch', async (input) => handleQuickDispatch(input))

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

  orca.panels.handle('router.dismissMigrationNotice', async () => {
    const migrationState = await dismissLegacyWeeklyAutomationNotice(dataDir)
    return { ok: true, migrationState }
  })

  orca.panels.handle('router.focusSession', async (input) => {
    const terminalId = typeof input?.terminalId === 'string' ? input.terminalId.trim() : ''
    const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
    if (terminalId && orca.host.has('terminal.focus')) {
      try {
        await orca.host.call('terminal.focus', { terminalId })
        return { ok: true, focused: true, mode: 'terminal' }
      } catch (err) {
        return { ok: false, focused: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (workspaceId && orca.host.has('workspace.open')) {
      try {
        await orca.host.call('workspace.open', { workspaceId })
        return {
          ok: true,
          focused: true,
          mode: 'workspace',
          hint: '已切换到对应工作区；Orca Host API 1.10 暂不支持直接聚焦纯 Chat 窗格。',
        }
      } catch (err) {
        return { ok: false, focused: false, error: err instanceof Error ? err.message : String(err) }
      }
    }
    return { ok: false, focused: false, error: 'terminal.focus / workspace.open is unavailable on this host.' }
  })

  orca.panels.handle('router.focusTerminal', async (input) => {
    if (!input?.terminalId || !orca.host.has('terminal.focus')) {
      return { ok: false, focused: false, error: 'terminal.focus is unavailable on this host.' }
    }
    try {
      await orca.host.call('terminal.focus', { terminalId: input.terminalId })
      return { ok: true, focused: true }
    } catch (err) {
      return { ok: false, focused: false, error: err instanceof Error ? err.message : String(err) }
    }
  })

  // Commands
  orca.commands.register('team-router.openStatusTarget', async () => {
    const regCount = service.getRegressionCount ? service.getRegressionCount() : 0
    const now = Date.now()
    const intent = {
      id: crypto.randomUUID(),
      view: regCount > 0 ? 'skillopt' : 'roster',
      ...(regCount > 0 ? { filter: 'regressions' } : {}),
      createdAt: now,
      expiresAt: now + 15_000,
    }
    orca.panels.post('router.navigate', intent)
    await syncStatusBar('command:openStatusTarget')
    return `Navigation target: ${intent.view}`
  })

  orca.commands.register('team-router.syncSkills', async () => {
    await syncStatusBar('command:syncSkills')
    return 'Skill sync triggered'
  })

  orca.commands.register('team-router.reloadCatalog', async () => {
    const res = await service.promptManage({ action: 'reload' })
    await syncStatusBar('command:reloadCatalog')
    return `Role roster reloaded (${res.totalMembers ?? 0} members)`
  })

  orca.commands.register('team-router.runSkilloptHarvest', async () => {
    const report = await service.skilloptAction({ action: 'harvest' }) as SkillOptHarvestReport
    await syncStatusBar('command:runSkilloptHarvest')
    return `SkillLens $0 诊断完成：${report.status}（有效会话 ${report.validSessions}，回归告警 ${report.diagnostics.regressionAlerts.length}）`
  })

  // Hooks (observe-only)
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
    void service.recordToolEvent({
      event: 'agent_status',
      state: payload.state,
      terminalId: payload.terminalId || null,
      workspaceId: payload.workspaceId,
      sessionId: payload.sessionId || null,
      outcome,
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
