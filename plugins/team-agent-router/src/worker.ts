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
import * as rulesOptIn from './core/rules-opt-in.js'
import {
  adoptSkillOwnership,
  inspectSkillProjections,
  syncBundledSkills,
} from './core/skill-projection.js'
import {
  DEFAULT_MAX_DISPATCHES_PER_TICK,
  buildSanitizedToolAfterEvent,
  readWatermark,
  updateWatermarkNotifiedKeys,
} from './core/skillopt/harvester.js'
import type {
  FocusedWorkspaceInfo,
  NavigationIntent,
  SkillOptAttentionSnapshot,
  SkillOptHarvestReport,
  SkillOptProposalDetail,
  StatusBarPriority,
  WorkspaceIsolation,
} from './protocol'

const PLUGIN_VERSION = '0.4.0'
const APPROVAL_TOKEN_TTL_MS = 120_000
const MAX_APPROVAL_TOKENS = 50
const MAX_TRACKED_AGENT_PANES = 500
const DEFAULT_HARVEST_SETTLE_DELAY_MS = 30_000
const DEFAULT_HARVEST_COOLDOWN_MS = 15 * 60_000
const DEFAULT_HARVEST_PERIODIC_MS = 6 * 60 * 60_000
const DEFAULT_NAVIGATION_INTENT_TTL_MS = 15_000
const DEFAULT_NAVIGATION_ACK_TIMEOUT_MS = 300
const PRIVILEGED_APPROVAL_REQUIRED_MESSAGE =
  'tar_skillopt_apply 的 adopt/rollback 禁止自动化或未授权 MCP 直接调用，请在 Team Agent Router 面板确认操作，或传入面板签发的一次性 approvalToken。'

const VIEW_LABELS: Record<string, string> = {
  roster: '角色名录',
  routing: '三轨路由',
  skillopt: 'SkillOpt 工作台',
  skills: '技能投影',
  status: '编排态势',
}

export type TarStatusBarInput = {
  attentionSnapshot: SkillOptAttentionSnapshot
  skillIssueCount: number
  activeWorkers: number
  workspaceName: string
  rosterCount: number
  bundledReadyCount: number
  bundledTotalCount: number
  guideOverride?: { text: string; view: string; expiresAt: number } | null
  nowMs?: number
}

export type TarStatusBarState = {
  priority: StatusBarPriority
  text: string
  icon: string
  tone: 'danger' | 'warning' | 'accent' | 'neutral'
  tooltip: string
  target: { view: 'roster' | 'routing' | 'skillopt' | 'skills' | 'status'; filter?: string }
  guideActive: boolean
}

/**
 * Pure 5-level priority state machine for the single `tar-status` status bar item:
 * P0 danger (regressions) > P1 warning (staged/drift) > P2 warning (skills) > P3 accent (active workers) > P4 neutral (ready),
 * with temporary 15s accent guide override when clicked while panel is closed.
 */
export function computeTarStatusBarState(input: TarStatusBarInput): TarStatusBarState {
  const nowMs = Number.isFinite(input.nowMs) ? Number(input.nowMs) : Date.now()
  const snap = input.attentionSnapshot || {
    regressionCount: 0,
    stagedProposalCount: 0,
    driftCount: 0,
    activeRegressionKeys: [],
    stagedProposalIds: [],
  }
  const wsLabel = input.workspaceName || 'global'
  const rosterPart = `角色 ${input.rosterCount}`
  const skillsPart = `技能投影 ${input.bundledReadyCount}/${input.bundledTotalCount}`

  let priority: StatusBarPriority = 'P4'
  let text = 'TAR: 就绪'
  let icon = 'bot'
  let tone: 'danger' | 'warning' | 'accent' | 'neutral' = 'neutral'
  let target: { view: 'roster' | 'routing' | 'skillopt' | 'skills' | 'status'; filter?: string } = { view: 'roster' }
  let statusDetail = '当前无待处理告警'

  if (snap.regressionCount > 0) {
    priority = 'P0'
    text = `TAR: 回归(${snap.regressionCount})`
    icon = 'warning'
    tone = 'danger'
    target = { view: 'skillopt', filter: 'regressions' }
    statusDetail = `检测到 ${snap.regressionCount} 项采纳后回归，请前往面板一键回滚`
  } else if (snap.stagedProposalCount > 0) {
    priority = 'P1'
    text = `TAR: 待审(${snap.stagedProposalCount})`
    icon = 'lightbulb'
    tone = 'warning'
    target = { view: 'skillopt', filter: 'staged' }
    statusDetail = `${snap.stagedProposalCount} 项 SkillOpt 待审提案`
  } else if (snap.driftCount > 0) {
    priority = 'P1'
    text = `TAR: 漂移(${snap.driftCount})`
    icon = 'warning'
    tone = 'warning'
    target = { view: 'skillopt', filter: 'drift' }
    statusDetail = `${snap.driftCount} 项已采纳资产发生上游或本地漂移`
  } else if (input.skillIssueCount > 0) {
    priority = 'P2'
    text = 'TAR: 技能待处理'
    icon = 'warning'
    tone = 'warning'
    target = { view: 'skills' }
    statusDetail = `${input.skillIssueCount} 项技能投影存在缺失、冲突或非托管软链`
  } else if (input.activeWorkers > 0) {
    priority = 'P3'
    text = `TAR: 运行中(${input.activeWorkers})`
    icon = 'bot'
    tone = 'accent'
    target = { view: 'status' }
    statusDetail = `${input.activeWorkers} 个活跃工作会话运行中`
  }

  const guide = input.guideOverride && input.guideOverride.expiresAt > nowMs ? input.guideOverride : null
  const tooltip = `Team Agent Router (${wsLabel}) · ${rosterPart} · ${skillsPart} · ${statusDetail}`

  if (guide) {
    return {
      priority,
      text: guide.text,
      icon: 'bot',
      tone: 'accent',
      tooltip,
      target,
      guideActive: true,
    }
  }

  return {
    priority,
    text,
    icon,
    tone,
    tooltip,
    target,
    guideActive: false,
  }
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
let activeCleanupCallbacks: Array<() => void | Promise<void>> = []

function resolvePluginRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url))
  return path.resolve(here, '..')
}

function readEnvMs(name: string, fallback: number): number {
  const raw = process.env[name]
  if (!raw) return fallback
  const n = Number(raw)
  return Number.isFinite(n) && n >= 0 ? n : fallback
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
  const globalSkillsDir = process.env.ORCA_TAR_SKILLS_DIR || ''
  const dataDirResolution = await resolveDataDir(orca, realHome)
  const { dataDir } = dataDirResolution
  await fs.mkdir(dataDir, { recursive: true }).catch(() => {})
  await syncDataDirPointer(dataDirResolution, realHome)

  let deactivated = false
  let focusedWorkspaceCache: FocusedWorkspaceInfo | null = null
  let cachedRosterCount = 7
  let skillProjectionSnapshot: Record<string, unknown> | null = null
  let pendingNavigationIntent: NavigationIntent | null = null
  let statusBarGuideOverride: { text: string; view: string; expiresAt: number } | null = null
  let navAckTimer: ReturnType<typeof setTimeout> | null = null
  let navExpiryTimer: ReturnType<typeof setTimeout> | null = null
  let harvestDebounceTimer: ReturnType<typeof setTimeout> | null = null
  let harvestPeriodicTimer: ReturnType<typeof setInterval> | null = null
  let harvestInFlight: Promise<SkillOptHarvestReport> | null = null
  let activationSyncPromise: Promise<unknown> | null = null
  let lastAutoHarvestAtMs = 0

  const harvestSettleMs = readEnvMs('ORCA_TAR_HARVEST_SETTLE_MS', DEFAULT_HARVEST_SETTLE_DELAY_MS)
  const harvestCooldownMs = readEnvMs('ORCA_TAR_HARVEST_COOLDOWN_MS', DEFAULT_HARVEST_COOLDOWN_MS)
  const harvestPeriodicMs = readEnvMs('ORCA_TAR_HARVEST_PERIODIC_MS', DEFAULT_HARVEST_PERIODIC_MS)
  const navAckTimeoutMs = readEnvMs('ORCA_TAR_NAV_ACK_MS', DEFAULT_NAVIGATION_ACK_TIMEOUT_MS)
  const navIntentTtlMs = readEnvMs('ORCA_TAR_NAV_TTL_MS', DEFAULT_NAVIGATION_INTENT_TTL_MS)

  const clearNavTimers = (): void => {
    if (navAckTimer) {
      clearTimeout(navAckTimer)
      navAckTimer = null
    }
    if (navExpiryTimer) {
      clearTimeout(navExpiryTimer)
      navExpiryTimer = null
    }
  }

  activeCleanupCallbacks.push(async () => {
    deactivated = true
    clearNavTimers()
    if (harvestDebounceTimer) {
      clearTimeout(harvestDebounceTimer)
      harvestDebounceTimer = null
    }
    if (harvestPeriodicTimer) {
      clearInterval(harvestPeriodicTimer)
      harvestPeriodicTimer = null
    }
    if (activationSyncPromise) {
      await activationSyncPromise.catch(() => {})
      activationSyncPromise = null
    }
  })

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
      const res = await orca.host.call('agent.listSessions', { limit: 200 })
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
      globalSkillsDir,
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
    globalSkillsDir,
    homeDir: realHome,
    hostBridge: {
      getFocusedWorkspace: resolveFocusedWorkspace,
      listAgents: listWorkspaceAgents,
      listSessions: listOrcaSessions,
      probeAgentCatalog,
      getDefaultWorkspaceIsolation: () => defaultWorkspaceIsolation,
      dispatch: async (req) => {
        const focused = await resolveFocusedWorkspace()
        const targetWorkspaceId = req.workspaceId || focused?.workspaceId || ''
        const targetPath = req.workspacePath || focused?.path || ''
        const effectiveWorktreeMode = req.worktreeMode || (req.mode === 'worktree' ? 'new-child' : 'current')
        const remoteHost = await resolveHostForWorkspace(targetWorkspaceId, targetPath)
        const isRemote = remoteHost !== null && remoteHost !== 'local'

        if (isRemote) {
          return {
            ok: false,
            code: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
            uncertain: false,
            dispatchId: null,
            error: `远程主机 ${remoteHost} 禁用本机 CLI Quick Dispatch，请在本机 Coordinator 使用 orca orchestration --on 编排。`,
            workspaceId: targetWorkspaceId || null,
          }
        }

        if (process.env.ORCA_TAR_DISABLE_CLI_DISPATCH === '1') {
          return {
            ok: false,
            code: req.supervised ? 'SUPERVISED_DISPATCH_UNAVAILABLE' : 'CLI_DISPATCH_UNAVAILABLE',
            uncertain: false,
            dispatchId: null,
            error: req.supervised
              ? '受监管派发（supervised / dependsOn）只能经 Orca CLI 执行，当前环境已禁用 CLI 派发。'
              : '当前环境已禁用本机 Orca CLI 派发（v0.4 已移除 agent:launch / workspace:create 宿主回落）。',
            workspaceId: targetWorkspaceId || null,
          }
        }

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

        orca.log(`[dispatch] orca CLI dispatch failed (${cliRes.errorCode || 'DISPATCH_UNCERTAIN'}; uncertain=${cliRes.uncertain}); not falling back`)
        return {
          ok: false,
          code: cliRes.errorCode || (req.supervised ? 'SUPERVISED_DISPATCH_REFUSED' : 'CLI_DISPATCH_FAILED'),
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

  function resolveConfiguredInstalledAgents(): string[] | undefined {
    const raw = process.env.ORCA_TAR_INSTALLED_AGENTS
    if (typeof raw === 'string' && raw.trim()) {
      return raw.split(',').map((s) => s.trim()).filter(Boolean)
    }
    if (process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1') {
      return ['dsh']
    }
    return undefined
  }

  async function refreshSkillProjectionInspection(): Promise<Record<string, unknown> | null> {
    try {
      const snap = await inspectSkillProjections({
        homeDir: realHome,
        canonicalRoot: globalSkillsDir || undefined,
        pluginSkillsDir: path.join(pluginRoot, 'skills'),
        installedAgents: resolveConfiguredInstalledAgents(),
        skipDynamicReservedLookup: process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1',
      })
      skillProjectionSnapshot = snap as unknown as Record<string, unknown>
      return skillProjectionSnapshot
    } catch {
      return skillProjectionSnapshot
    }
  }

  async function runSkillSync(trigger: 'activate' | 'manual', overwriteConflicts = false): Promise<Record<string, unknown>> {
    const report = await syncBundledSkills({
      trigger,
      overwriteConflicts,
      homeDir: realHome,
      canonicalRoot: globalSkillsDir || undefined,
      pluginSkillsDir: path.join(pluginRoot, 'skills'),
      pluginVersion: PLUGIN_VERSION,
      installedAgents: resolveConfiguredInstalledAgents(),
      skipDynamicReservedLookup: process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1',
    })
    await refreshSkillProjectionInspection()
    return report as unknown as Record<string, unknown>
  }

  let lastStatusBarKey = ''
  let lastPanelPostAt = 0
  let lastComputedStatusBarState: TarStatusBarState | null = null
  const lastAgentStateByPane = new Map<string, string>()

  async function computeCurrentStatusBarState(focused: FocusedWorkspaceInfo | null): Promise<TarStatusBarState> {
    const [attentionSnapshot, liveAgents] = await Promise.all([
      service.getAttentionSnapshot(),
      listWorkspaceAgents().catch(() => []),
    ])
    const activeWorkers = (Array.isArray(liveAgents) ? liveAgents : []).filter(
      (a) => a && (a.state === 'working' || a.state === 'blocked'),
    ).length
    const proj = skillProjectionSnapshot as {
      issueCount?: number
      readyCount?: number
      totalBundledCount?: number
    } | null
    const state = computeTarStatusBarState({
      attentionSnapshot,
      skillIssueCount: Number(proj?.issueCount ?? 0),
      activeWorkers,
      workspaceName: focused?.name || 'global',
      rosterCount: cachedRosterCount,
      bundledReadyCount: Number(proj?.readyCount ?? 3),
      bundledTotalCount: Number(proj?.totalBundledCount ?? 3),
      guideOverride: statusBarGuideOverride,
    })
    lastComputedStatusBarState = state
    return state
  }

  async function syncStatusBar(reason: string, { forcePost = true, postPanel = true } = {}): Promise<TarStatusBarState | null> {
    if (deactivated) return lastComputedStatusBarState
    const focused = reason === 'event:workspace.changed' || reason === 'activate' || !focusedWorkspaceCache
      ? await resolveFocusedWorkspace()
      : focusedWorkspaceCache

    const state = await computeCurrentStatusBarState(focused)
    const nextBarKey = `${state.text}|${state.tone}|${state.icon}|${state.tooltip}`
    if (nextBarKey !== lastStatusBarKey && orca.host.has('statusBar.update')) {
      lastStatusBarKey = nextBarKey
      await orca.host.call('statusBar.update', {
        id: 'tar-status',
        text: state.text,
        icon: state.icon,
        tone: state.tone,
        tooltip: state.tooltip,
      }).catch(() => {})
    }

    if (!postPanel || deactivated) return state
    const now = Date.now()
    if (forcePost || now - lastPanelPostAt >= 2000) {
      lastPanelPostAt = now
      const regCount = service.getRegressionCount ? service.getRegressionCount() : 0
      orca.panels.post('router.updated', {
        reason,
        workspaceName: focused?.name || null,
        regressionCount: regCount,
      })
    }
    return state
  }

  /**
   * Low-noise deduplicated desktop notification budget persisted in `watermark.json.notifiedKeys`:
   * ONLY newly detected P1 regressions and newly staged SkillOpt proposals trigger passive notifications.
   */
  async function maybeNotifyAttentionDeltas(attention: SkillOptAttentionSnapshot): Promise<void> {
    if (deactivated || !orca.host.has('notifications.show')) return
    const wm = await readWatermark(dataDir)
    const nowIso = new Date().toISOString()
    const newRegressions: Record<string, string> = {}
    const newProposals: Record<string, string> = {}

    const unseenRegressions = attention.activeRegressionKeys.filter(
      (key) => !wm.notifiedKeys.regressions[key],
    )
    const unseenProposals = attention.stagedProposalIds.filter(
      (id) => !wm.notifiedKeys.proposals[id],
    )

    if (unseenRegressions.length > 0) {
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router · 回归告警',
        body: `检测到 ${unseenRegressions.length} 项 SkillOpt 采纳后 P1 回归，请打开面板一键无损回滚。`,
      }).catch(() => {})
      for (const key of unseenRegressions) {
        newRegressions[key] = nowIso
      }
    }

    if (unseenProposals.length > 0) {
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router · SkillOpt 待审提案',
        body: `新增 ${unseenProposals.length} 项 SkillOpt 待审提案，可前往面板审阅 Diff 并决定是否采纳。`,
      }).catch(() => {})
      for (const id of unseenProposals) {
        newProposals[id] = nowIso
      }
    }

    if (Object.keys(newRegressions).length > 0 || Object.keys(newProposals).length > 0) {
      await updateWatermarkNotifiedKeys(dataDir, {
        regressions: newRegressions,
        proposals: newProposals,
      }).catch(() => {})
    }
  }

  /**
   * Single-flight $0 harvest runner shared by background debounced ticks, 6h periodic sweep, and manual triggers.
   */
  async function runSingleFlightHarvest(options: {
    trigger: 'background_debounce' | 'background_periodic' | 'manual'
    windowDays?: number
    minTriggers?: number
    maxTargets?: number
    includeFreeSessions?: boolean
  }): Promise<SkillOptHarvestReport> {
    if (harvestInFlight) {
      return harvestInFlight
    }
    const task = (async () => {
      const report = await service.skilloptAction({
        action: 'harvest',
        windowDays: options.windowDays ?? 7,
        minTriggers: options.minTriggers ?? 3,
        maxTargets: options.maxTargets ?? 2,
        maxDispatches: DEFAULT_MAX_DISPATCHES_PER_TICK,
        includeFreeSessions: Boolean(options.includeFreeSessions),
      }) as SkillOptHarvestReport
      if (options.trigger !== 'manual') {
        lastAutoHarvestAtMs = Date.now()
      }
      if (!deactivated) {
        const attention = await service.getAttentionSnapshot()
        await maybeNotifyAttentionDeltas(attention)
        await syncStatusBar(`harvest:${options.trigger}`)
      }
      return report
    })()

    harvestInFlight = task
    try {
      return await task
    } finally {
      if (harvestInFlight === task) {
        harvestInFlight = null
      }
    }
  }

  function scheduleDebouncedBackgroundHarvest(reason: string): void {
    if (deactivated || process.env.ORCA_TAR_DISABLE_BG_HARVEST === '1') return
    if (harvestDebounceTimer) return
    const now = Date.now()
    const sinceLast = lastAutoHarvestAtMs > 0 ? now - lastAutoHarvestAtMs : Infinity
    const remainingCooldown = sinceLast < harvestCooldownMs ? harvestCooldownMs - sinceLast : 0
    const delayMs = Math.max(harvestSettleMs, remainingCooldown)

    harvestDebounceTimer = setTimeout(() => {
      harvestDebounceTimer = null
      if (deactivated) return
      void runSingleFlightHarvest({ trigger: 'background_debounce' }).catch((err) => {
        orca.log(`[harvest:bg:${reason}] error: ${err instanceof Error ? err.message : String(err)}`)
      })
    }, delayMs)
    if (typeof (harvestDebounceTimer as { unref?: () => void }).unref === 'function') {
      (harvestDebounceTimer as { unref: () => void }).unref()
    }
  }

  // 6-hour periodic fallback $0 sweep
  if (process.env.ORCA_TAR_DISABLE_BG_HARVEST !== '1' && harvestPeriodicMs > 0) {
    harvestPeriodicTimer = setInterval(() => {
      if (deactivated) return
      void runSingleFlightHarvest({ trigger: 'background_periodic' }).catch((err) => {
        orca.log(`[harvest:periodic] error: ${err instanceof Error ? err.message : String(err)}`)
      })
    }, harvestPeriodicMs)
    if (typeof (harvestPeriodicTimer as { unref?: () => void }).unref === 'function') {
      (harvestPeriodicTimer as { unref: () => void }).unref()
    }
  }

  // One-time, single-use tokens for legacy IPC compatibility (kept until T3 drops tar_skillopt_apply)
  const approvalTokens = new Map<string, ApprovalTokenEntry>()

  function pruneExpiredApprovalTokens(): void {
    const now = Date.now()
    for (const [token, entry] of approvalTokens) {
      if (entry.expiresAt <= now) approvalTokens.delete(token)
    }
  }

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
    if (entry) approvalTokens.delete(token)
    if (!entry) return 'approvalToken 缺失或无效'
    if (entry.expiresAt <= Date.now()) return 'approvalToken 已过期'
    const proposalId = typeof args.proposalId === 'string' ? args.proposalId.trim() : ''
    if (entry.action !== action || !proposalId || entry.proposalId !== proposalId) {
      return 'approvalToken 与本次 action / proposalId 不匹配'
    }
    const runId = typeof args.runId === 'string' ? args.runId.trim() : ''
    const proposal = await readProposalIdentity(runId, proposalId)
    if (!proposal) return `提案 ${proposalId} 不存在，approvalToken 无从校验`
    if (proposal.runId !== entry.runId || proposal.candidateSha256 !== entry.candidateSha256) {
      return 'approvalToken 与提案当前内容不匹配：签发后该提案已被重新暂存，请回面板重新确认'
    }
    return null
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
              const { force: _force, ...withoutForce } = args
              execArgs = withoutForce
            }
          } else if (tool === 'tar_prompt_manage' && String(args.action ?? '').trim().toLowerCase() === 'export_override') {
            const { content: _content, workspace: _workspace, ...exportOnly } = args
            execArgs = exportOnly
          }
          const result = await service.executeTool(tool, execArgs)
          if (tool === 'tar_skillopt' && String(args.action ?? '').trim().toLowerCase() === 'stage_proposal' && result?.ok) {
            const attention = await service.getAttentionSnapshot()
            await maybeNotifyAttentionDeltas(attention)
          }
          if (
            tool === 'tar_dispatch'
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

  async function inspectWorkspaceRulesOptIn(workspacePathOverride = ''): Promise<Record<string, unknown>> {
    const focused = await resolveFocusedWorkspace()
    const isRemote = Boolean(focused?.hostId && focused.hostId !== 'local')
    if (isRemote) {
      return {
        ok: true,
        remoteReadOnly: true,
        state: 'remote-readonly',
        hostId: focused?.hostId || null,
        snippet: rulesOptIn.getSnippet(),
      }
    }
    const targetPath = workspacePathOverride || focused?.path || ''
    if (!targetPath) {
      return {
        ok: false,
        state: 'no-workspace',
        snippet: rulesOptIn.getSnippet(),
      }
    }
    return (await rulesOptIn.status(targetPath)) as unknown as Record<string, unknown>
  }

  // =========================================================================
  // Panel ↔ Worker Internal RPC Handlers (§6.2 + legacy aliases)
  // =========================================================================
  orca.panels.handle('router.bootstrap', async (input) => {
    await activeIpcServer?.ensureDiscoveryFile()
    if (input?.forceProbe) {
      await service.getAgentCatalog({ forceRefresh: true })
    }
    const [snap, catalog, configRes, listRes, attentionSnapshot, rulesState] = await Promise.all([
      service.status({}),
      service.catalogSearch({
        query: input?.query || '',
        division: input?.division || '',
        limit: input?.limit || 30,
        forceReload: Boolean(input?.forceReload),
      }),
      service.loadEffectiveConfig(),
      service.skilloptAction({ action: 'list_proposals' }),
      service.getAttentionSnapshot(),
      inspectWorkspaceRulesOptIn().catch(() => null),
    ])
    cachedRosterCount = Number(catalog?.totalCatalogMembers ?? cachedRosterCount)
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

    // Cold-start one-shot consumption of pendingNavigationIntent
    let consumedIntent: NavigationIntent | null = null
    if (pendingNavigationIntent && Date.now() < pendingNavigationIntent.expiresAt) {
      consumedIntent = pendingNavigationIntent
      pendingNavigationIntent = null
      statusBarGuideOverride = null
      clearNavTimers()
      await syncStatusBar('bootstrap:intentConsumed', { postPanel: false })
    } else if (pendingNavigationIntent) {
      pendingNavigationIntent = null
      statusBarGuideOverride = null
      clearNavTimers()
    }

    return {
      ok: true,
      status: {
        ...snap,
        ipcPort: activeIpcServer?.port ?? null,
        attentionSnapshot,
        skillProjection: skillProjectionSnapshot,
      },
      catalog,
      config: configRes.config,
      agentCatalog: configRes.agentCatalog,
      proposals,
      activeProposalDetail,
      pendingNavigationIntent: consumedIntent,
      attentionSnapshot,
      skillProjection: skillProjectionSnapshot,
      rulesOptIn: rulesState,
    }
  })

  orca.panels.handle('router.intent.ack', async (input) => {
    const id = typeof input?.id === 'string' ? input.id.trim() : ''
    if (id && pendingNavigationIntent && pendingNavigationIntent.id === id) {
      pendingNavigationIntent = null
      statusBarGuideOverride = null
      clearNavTimers()
      await syncStatusBar('intent:ack', { postPanel: false })
      return { ok: true, acknowledged: true }
    }
    return { ok: true, acknowledged: false }
  })

  // §6.2 router.roster.*
  orca.panels.handle('router.roster.search', async (input) => {
    const res = await service.catalogSearch(input || {})
    cachedRosterCount = Number(res?.totalCatalogMembers ?? cachedRosterCount)
    return res
  })
  orca.panels.handle('router.roster.detail', async (input) => {
    return service.promptManage({ action: 'read_persona', agentKey: input.agentKey })
  })
  orca.panels.handle('router.roster.manage', async (input) => {
    const res = await service.promptManage(input)
    if (typeof res?.totalMembers === 'number') cachedRosterCount = res.totalMembers
    await syncStatusBar('panel:roster.manage')
    return res
  })
  orca.panels.handle('router.roster.reload', async () => {
    const res = await service.promptManage({ action: 'reload' })
    if (typeof res?.totalMembers === 'number') cachedRosterCount = res.totalMembers
    await syncStatusBar('panel:roster.reload')
    return res
  })

  // §6.2 router.routing.*
  orca.panels.handle('router.routing.get', async (input) => {
    const { config, agentCatalog } = await service.loadEffectiveConfig({ forceProbe: Boolean(input?.forceRefresh) })
    return { ok: true, config, agentCatalog }
  })
  orca.panels.handle('router.routing.set', async (input) => {
    const res = await service.configAction({ action: 'set', patch: input.patch })
    await syncStatusBar('panel:routing.set')
    return res
  })
  orca.panels.handle('router.routing.probe', async () => {
    const res = await service.configAction({ action: 'discover' }) as {
      ok: boolean
      agentCatalog: import('./protocol').OrcaAgentCatalog
      recommendedTracks?: Record<string, unknown>
    }
    await syncStatusBar('panel:routing.probe')
    return res
  })
  orca.panels.handle('router.routing.autoRecommend', async (input) => {
    const res = await service.configAction({ action: 'auto_recommend', forceRefresh: Boolean(input?.forceRefresh) })
    await syncStatusBar('panel:routing.autoRecommend')
    return res
  })

  // §6.2 router.quickDispatch (zero noisy success desktop notifications per ADR-0003 §3.3)
  orca.panels.handle('router.quickDispatch', async (input) => {
    const res = await service.dispatchMember({ ...input, supervised: false })
    await syncStatusBar('panel:quickDispatch')
    return res
  })

  // §6.2 router.focusSession (Terminal -> terminal.focus; pure Chat -> workspace.open + honest hint)
  orca.panels.handle('router.focusSession', async (input) => {
    const terminalId = typeof input?.terminalId === 'string' ? input.terminalId.trim() : ''
    const workspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId.trim() : ''
    if (terminalId) {
      if (!orca.host.has('terminal.focus')) {
        return { ok: false, focused: false, mode: 'none' as const, error: 'terminal.focus is unavailable on this host.' }
      }
      try {
        const res = await orca.host.call('terminal.focus', { terminalId }) as { focused?: boolean } | null
        return { ok: true, focused: res?.focused !== false, mode: 'terminal' as const }
      } catch (err) {
        return { ok: false, focused: false, mode: 'none' as const, error: err instanceof Error ? err.message : String(err) }
      }
    }
    if (workspaceId) {
      if (!orca.host.has('workspace.open')) {
        return { ok: false, focused: false, mode: 'none' as const, error: 'workspace.open is unavailable on this host.' }
      }
      try {
        await orca.host.call('workspace.open', { workspaceId })
        return {
          ok: true,
          focused: true,
          mode: 'workspace' as const,
          hint: '已切换到对应工作区；Orca Host API 1.10 暂不支持直接聚焦纯 Chat 窗格',
        }
      } catch (err) {
        return { ok: false, focused: false, mode: 'none' as const, error: err instanceof Error ? err.message : String(err) }
      }
    }
    return { ok: false, focused: false, mode: 'none' as const, error: 'terminalId or workspaceId is required.' }
  })

  // §6.2 router.skilloptHarvest
  orca.panels.handle('router.skilloptHarvest', async (input) => {
    return runSingleFlightHarvest({
      trigger: 'manual',
      windowDays: input?.windowDays,
      minTriggers: input?.minTriggers,
      maxTargets: input?.maxTargets,
      includeFreeSessions: input?.includeFreeSessions,
    })
  })

  // §6.2 router.skillsSync
  orca.panels.handle('router.skillsSync', async (input) => {
    const action = input?.action || 'inspect'
    if (action === 'adoptOwnership') {
      const skillName = typeof input?.skillName === 'string' ? input.skillName.trim() : ''
      if (!skillName) {
        return { ok: false, code: 'SKILL_NAME_REQUIRED', error: 'skillName is required' }
      }
      try {
        const res = await adoptSkillOwnership(skillName, {
          homeDir: realHome,
          canonicalRoot: globalSkillsDir || undefined,
          pluginVersion: PLUGIN_VERSION,
          installedAgents: resolveConfiguredInstalledAgents(),
          skipDynamicReservedLookup: process.env.ORCA_TAR_DISABLE_CLI_PROBE === '1',
        })
        await refreshSkillProjectionInspection()
        await syncStatusBar('panel:skillsSync:adoptOwnership')
        return { ok: true, ...res, snapshot: skillProjectionSnapshot }
      } catch (err) {
        return {
          ok: false,
          code: (err as { code?: string })?.code || 'ADOPT_OWNERSHIP_FAILED',
          error: err instanceof Error ? err.message : String(err),
        }
      }
    }
    if (action === 'sync') {
      const report = await runSkillSync('manual', Boolean(input?.overwriteConflicts))
      await syncStatusBar('panel:skillsSync:sync')
      return { ok: true, report, snapshot: skillProjectionSnapshot }
    }
    const snapshot = await refreshSkillProjectionInspection()
    await syncStatusBar('panel:skillsSync:inspect', { postPanel: false })
    return { ok: true, snapshot }
  })

  // §6.2 router.rulesOptIn (strictly manual, never runs automatically)
  orca.panels.handle('router.rulesOptIn', async (input) => {
    const action = input?.action || 'status'
    const focused = await resolveFocusedWorkspace()
    const isRemote = Boolean(focused?.hostId && focused.hostId !== 'local')
    if (isRemote) {
      return {
        ok: action === 'status',
        remoteReadOnly: true,
        state: 'remote-readonly',
        hostId: focused?.hostId || null,
        snippet: rulesOptIn.getSnippet(),
        ...(action !== 'status'
          ? { error: '远端工作区不支持直接写入 AGENTS.md，请复制下方规则片段手工粘贴。' }
          : {}),
      }
    }
    const targetPath = (typeof input?.workspacePath === 'string' && input.workspacePath.trim())
      ? input.workspacePath.trim()
      : (focused?.path || '')
    if (!targetPath) {
      return {
        ok: false,
        errorCode: 'NO_WORKSPACE',
        error: '当前未聚焦任何本机工作区。',
        snippet: rulesOptIn.getSnippet(),
      }
    }
    if (action === 'write') {
      return (await rulesOptIn.write(targetPath)) as unknown as Record<string, unknown>
    }
    if (action === 'remove') {
      return (await rulesOptIn.remove(targetPath)) as unknown as Record<string, unknown>
    }
    return (await rulesOptIn.status(targetPath)) as unknown as Record<string, unknown>
  })

  // §6.2 router.statusRefresh (and legacy router.status)
  const handleStatusRequest = async (input: { workspace?: string } | undefined) => {
    await activeIpcServer?.ensureDiscoveryFile()
    const [snap, attentionSnapshot] = await Promise.all([
      service.status(input || {}),
      service.getAttentionSnapshot(),
    ])
    cachedRosterCount = Number(snap.catalogSummary?.totalMembers ?? cachedRosterCount)
    return {
      ...snap,
      ipcPort: activeIpcServer?.port ?? null,
      attentionSnapshot,
      skillProjection: skillProjectionSnapshot,
    }
  }
  orca.panels.handle('router.statusRefresh', handleStatusRequest)
  orca.panels.handle('router.status', handleStatusRequest)

  // Legacy/transitional RPCs kept for current panel.tsx & worker.test.ts compatibility
  orca.panels.handle('router.catalogSearch', async (input) => {
    const res = await service.catalogSearch(input || {})
    cachedRosterCount = Number(res?.totalCatalogMembers ?? cachedRosterCount)
    return res
  })

  orca.panels.handle('router.persona', async (input) => {
    return service.promptManage({ action: 'read_persona', agentKey: input.agentKey })
  })

  orca.panels.handle('router.dispatch', async (input) => {
    const res = await service.dispatchMember(input)
    await syncStatusBar('panel:dispatch')
    return res
  })

  orca.panels.handle('router.promptManage', async (input) => {
    const res = await service.promptManage(input)
    if (typeof res?.totalMembers === 'number') cachedRosterCount = res.totalMembers
    await syncStatusBar('panel:promptManage')
    return res
  })

  orca.panels.handle('router.configGet', async (input) => {
    const { config, agentCatalog } = await service.loadEffectiveConfig({ forceProbe: Boolean(input?.forceRefresh) })
    return { ok: true, config, agentCatalog }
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
    if (input.action === 'stage_proposal' && res?.ok) {
      const attention = await service.getAttentionSnapshot()
      await maybeNotifyAttentionDeltas(attention)
    }
    await syncStatusBar(`panel:skillopt:${input.action}`)
    return res
  })

  // Panel-only privileged SkillOpt mutations (`adopt` / `rollback` / `reject` / `adoptOwnership` / `check_drift`)
  orca.panels.handle('router.skilloptApply', async (input) => {
    const res = await service.skilloptApplyAction({ ...input, force: Boolean((input as { force?: boolean }).force) })
    if (input.action === 'adoptOwnership' || input.action === 'adopt' || input.action === 'rollback') {
      await refreshSkillProjectionInspection()
    }
    await syncStatusBar(`panel:skilloptApply:${input.action}`)
    return res
  })

  orca.panels.handle('router.skilloptApprovalToken', async (input) => {
    const proposalId = typeof input?.proposalId === 'string' ? input.proposalId.trim() : ''
    const action = input?.action
    if ((action !== 'adopt' && action !== 'rollback') || !proposalId) {
      return { ok: false, error: 'skilloptApprovalToken 需要 action（adopt | rollback）与非空 proposalId。' }
    }
    pruneExpiredApprovalTokens()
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

  orca.panels.handle('router.dismissMigrationNotice', async () => {
    const migrationState = await dismissLegacyWeeklyAutomationNotice(dataDir)
    return { ok: true, migrationState }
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

  // =========================================================================
  // Commands (with 300ms ACK Navigation Intent Handshake & Low-Noise Feedback)
  // =========================================================================
  orca.commands.register('team-router.openStatusTarget', async () => {
    const focused = await resolveFocusedWorkspace()
    const currentState = await computeCurrentStatusBarState(focused)
    const now = Date.now()

    const intent: NavigationIntent = {
      id: crypto.randomUUID(),
      view: currentState.target.view,
      ...(currentState.target.filter ? { filter: currentState.target.filter } : {}),
      createdAt: now,
      expiresAt: now + navIntentTtlMs,
    }

    clearNavTimers()
    pendingNavigationIntent = intent
    statusBarGuideOverride = null

    orca.panels.post('router.navigate', intent)

    // 300ms liveness ACK handshake: if panel is closed, enter 15s accent guide + 1 concise guide notification
    navAckTimer = setTimeout(() => {
      navAckTimer = null
      if (deactivated) return
      if (!pendingNavigationIntent || pendingNavigationIntent.id !== intent.id) return

      const viewTitle = VIEW_LABELS[intent.view] || intent.view
      const shortTag = currentState.text.replace(/^TAR:\s*/, '')
      statusBarGuideOverride = {
        text: `打开右侧 TAR 面板 · ${shortTag}`,
        view: intent.view,
        expiresAt: intent.expiresAt,
      }
      void syncStatusBar('guide:openStatusTarget', { postPanel: false })

      if (orca.host.has('notifications.show')) {
        void orca.host.call('notifications.show', {
          title: 'Team Agent Router',
          body: `请点击右侧栏 Team Agent Router 图标打开面板，已为您定位到「${viewTitle}」`,
        }).catch(() => {})
      }

      const remainingMs = Math.max(0, intent.expiresAt - Date.now())
      navExpiryTimer = setTimeout(() => {
        navExpiryTimer = null
        if (deactivated) return
        if (pendingNavigationIntent?.id === intent.id) {
          pendingNavigationIntent = null
        }
        if (statusBarGuideOverride?.expiresAt === intent.expiresAt) {
          statusBarGuideOverride = null
          void syncStatusBar('guide:expired', { postPanel: false })
        }
      }, remainingMs)
      if (typeof (navExpiryTimer as { unref?: () => void }).unref === 'function') {
        (navExpiryTimer as { unref: () => void }).unref()
      }
    }, navAckTimeoutMs)
    if (typeof (navAckTimer as { unref?: () => void }).unref === 'function') {
      (navAckTimer as { unref: () => void }).unref()
    }

    return `Navigation target: ${intent.view}`
  })

  orca.commands.register('team-router.syncSkills', async () => {
    await runSkillSync('manual', false)
    const proj = skillProjectionSnapshot as { readyCount?: number; totalBundledCount?: number; issueCount?: number } | null
    const summary = `Skill sync complete: ${proj?.readyCount ?? 0}/${proj?.totalBundledCount ?? 3} 就绪，待处理 ${proj?.issueCount ?? 0}`
    await syncStatusBar('command:syncSkills')
    if (orca.host.has('notifications.show')) {
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router',
        body: summary,
      }).catch(() => {})
    }
    return summary
  })

  orca.commands.register('team-router.reloadCatalog', async () => {
    const res = await service.promptManage({ action: 'reload' })
    cachedRosterCount = Number(res.totalMembers ?? cachedRosterCount)
    const summary = `Role roster reloaded (${res.totalMembers ?? 0} members)`
    await syncStatusBar('command:reloadCatalog')
    if (orca.host.has('notifications.show')) {
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router',
        body: `角色名录已重载（共 ${res.totalMembers ?? 0} 位成员）`,
      }).catch(() => {})
    }
    return summary
  })

  orca.commands.register('team-router.runSkilloptHarvest', async () => {
    const report = await runSingleFlightHarvest({ trigger: 'manual' })
    const summary = `SkillLens $0 诊断完成：${report.status}（有效会话 ${report.validSessions}，回归告警 ${report.diagnostics.regressionAlerts.length}）`
    if (orca.host.has('notifications.show')) {
      await orca.host.call('notifications.show', {
        title: 'Team Agent Router · SkillLens',
        body: summary,
      }).catch(() => {})
    }
    return summary
  })

  // =========================================================================
  // Observe-only Hook (broadened O(1) sanitized metadata)
  // =========================================================================
  orca.hooks.on('agent.tool.after', async (event) => {
    const workspaceDirs = focusedWorkspaceCache?.path ? [focusedWorkspaceCache.path] : []
    const sanitized = buildSanitizedToolAfterEvent(event, { workspaceDirs })
    if (!sanitized) return
    const tracked = service.findTrackedDispatch({
      terminalId: sanitized.terminalId,
      sessionId: sanitized.sessionId,
      workspaceId: sanitized.workspaceId,
    })
    void service.recordToolEvent({
      ...sanitized,
      ...(tracked ? { memberKey: tracked.memberKey, dispatchId: tracked.id } : {}),
    })
  })

  // =========================================================================
  // Host Events
  // =========================================================================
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
      paneKey: payload.paneKey || null,
      outcome,
      ...(tracked ? { memberKey: tracked.memberKey, dispatchId: tracked.id } : {}),
    })
    if (
      payload.state === 'done'
      || outcome === 'success'
      || outcome === 'failure'
      || outcome === 'cancellation'
    ) {
      scheduleDebouncedBackgroundHarvest('agent_status_terminal')
    }
    await syncStatusBar('event:agent.status.changed', { forcePost: false })
  })

  await syncStatusBar('activate', { postPanel: false })

  // Async silent activation auto-projection (Q1=B: never blocks activate, zero startup desktop notifications)
  if (process.env.ORCA_TAR_DISABLE_SKILL_SYNC !== '1') {
    activationSyncPromise = runSkillSync('activate', false)
      .then(() => {
        if (!deactivated) return syncStatusBar('activate:skillsSynced', { postPanel: false })
        return null
      })
      .catch((err) => {
        if (!deactivated) {
          orca.log(`[skills-sync:activate] skipped: ${err instanceof Error ? err.message : String(err)}`)
        }
      })
  }
}

export async function deactivate(): Promise<void> {
  const callbacks = activeCleanupCallbacks
  activeCleanupCallbacks = []
  for (const fn of callbacks) {
    try {
      await fn()
    } catch {
      // Ignore cleanup errors
    }
  }
  if (activeIpcServer) {
    const srv = activeIpcServer
    activeIpcServer = null
    await srv.stop()
  }
}
