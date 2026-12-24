/**
 * plugins/flowdeck/src/rpc-router.ts — Unified `flowdeck.*` RPC Router (94 typed handlers).
 *
 * Bridges:
 *   - 35 engine WEB_ROUTES (`flowdeck.health` .. `flowdeck.desktop.openFile`)
 *   - 30 workbench, delivery, worktree, skills, onboarding, WorkRoute & orchestration RPCs
 *   - 17 unified config, Workspace Dispatch Preset, Smart Routing, cooldown, Role Roster & demand auto-dispatch RPCs
 *   - 6 rules opt-in (`optIn`, `leanCoding.{status,sync,remove}`), legacy migration & coexistence RPCs
 *   - 2 Lean Coding L4 Code Hygiene RPCs (`hygiene.get`, `hygiene.refresh`)
 *   - 4 navigation intent & bidirectional chunking RPCs
 *
 * Strictly zero `node:child_process` imports.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { PluginRequests } from 'orca'
import type { Disposable, OrcaWorkerApi, PanelRequestContext } from 'orca/worker'
import type { ChatRegistry } from './chat-registry.ts'
import { buildDepartmentRolePrompt } from './routing/department-assignment.ts'
import type { DeckCoreModule, DeckCoreRuntime } from './core-facade.ts'
import {
  DeliveryError,
  executeChatSend,
  executeDelivery,
  FLOWDECK_WS_PREF_PREFIX,
  focusTerminal,
  LEGACY_DISPATCH_OVERRIDE_PREF_PREFIX,
  legacyWorkspacePresetPrefKeyForPath,
  mergeWorkspaceDispatchPreset,
  parseWorkspaceDispatchPreset,
  readWorkspaceDispatchPreset,
  resolveDeliveryTargets,
  serializeWorkspaceDispatchPreset,
  workspacePresetPrefKeyForPath,
  type DeliveryOptions,
  type DeliveryTracker,
} from './delivery.ts'
import {
  createUnobservedSnapshot,
  type HygieneService,
  type TestStateTracker,
} from './hygiene/index.ts'
import type {
  ApiErr,
  ApiMeta,
  ApiResult,
  ChecksRequest,
  DesktopOpenFileData,
  LogsBatchRequest,
  LogsClearRequest,
  LogsExportRequest,
  LogsSwitchSetRequest,
  NotificationsAckRequest,
  NotificationsListRequest,
  PrefsRemoveRequest,
  PrefsSetRequest,
  SettingsSetRequest,
  SkillsReadDocRequest,
  SnapshotChangesRequest,
  SnapshotReadRequest,
  SnapshotRefreshRequest,
  TicketsCommentsRequest,
  TicketsCreateRequest,
  TicketsDetailRequest,
  TicketsHandoverRequest,
  TicketsMapDetailRequest,
  TicketsPatchRequest,
  TicketsWorkRouteRequest,
  WorkspaceAttentionRequest,
  WorkspaceDetectRequest,
  WorkspaceLabelColorsSaveRequest,
  WorkspaceScopedRequest,
  WorkspaceSelectBackendRequest,
} from './flowdeck-contract.d.ts'
import { appendFlowDeckEvent } from './flowdeck-log.ts'
import { buildSmartRoutingDisabledRefusal } from './mcp-sync.ts'
import {
  cleanLegacySkillManifests,
  detectExternalPonytailCoexistence,
  getFlowDeckMigrationStatus,
  getLeanCodingRulesStatus,
  handleRulesOptIn,
  inspectAgentSkillReadiness,
  installSkills,
  isSkillTargetId,
  listSkillStatuses,
  listSkillTargets,
  loadOptionalSkillPackCatalog,
  locateInstalledSkill,
  PONYTAIL_INCLUDED_SKILL_NAMES,
  PONYTAIL_PACK_ID,
  readOptionalSkillPackDoc,
  removeLeanCodingRules,
  resolveEffectiveSkillLang,
  shouldProjectPonytailPack,
  SkillProjectionError,
  syncLeanCodingRules,
  syncOptionalSkillPacks,
  withSkillsWriteLock,
  canonicalSkillRootFor,
  readFlowDeckSkillsManifest,
} from './migration/index.ts'
import type { NavigationIntentController } from './navigation-intent.ts'
import {
  evaluateOnboardingState,
  isPostMigrationConfirmed,
  markPostMigrationConfirmed,
  setOnboardingDismissed,
  type OnboardingDeps,
  type OnboardingFileWatcher,
} from './onboarding.ts'
import {
  getAgentCatalog,
  getConcurrencySnapshot,
  invalidateAgentCatalog,
} from './orca-compat/catalog-and-concurrency.ts'
import { classifyHostKind, type OrcaCliTransportDeps } from './orca-compat/cli-transport.ts'
import {
  attachReference,
  runVmEnvDoctor,
  summarizeVmEnvDoctor,
  type SessionActionDeps,
} from './orca-compat/session-actions.ts'
import type {
  AgentCatalogData,
  AgentCatalogRequest,
  AgentSetDefaultRequest,
  AgentSetDefaultResult,
  AgentSkillReadinessRequest,
  AvailableAgentHealth,
  ChangedDomain,
  ChatSendRequest,
  CooldownClearRequest,
  CooldownSetRequest,
  DeliverFocusRequest,
  DeliverSendRequest,
  DemandDispatchRequest,
  DemandDispatchResult,
  DemandPlanRequest,
  ExternalPonytailCoexistenceStatus,
  FlowDeckBootstrapData,
  FlowDeckConfigGetRequest,
  FlowDeckConfigSetRequest,
  FlowDeckConfigV1,
  FlowDeckMigrationStatusData,
  HygieneGetRequest,
  HygieneGetResult,
  HygieneRefreshRequest,
  HygieneRefreshResult,
  LeanCodingRulesRemoveRequest,
  LeanCodingRulesRemoveResult,
  LeanCodingRulesStatusRequest,
  LeanCodingRulesStatusResult,
  LeanCodingRulesSyncRequest,
  LeanCodingRulesSyncResult,
  LegacyCoexistenceStatus,
  LocalOrcaWorkspace,
  MaybeChunkedInput,
  MaybeChunkedOutput,
  OnboardingDismissRequest,
  OnboardingStateRequest,
  OpenChecksRequest,
  OpenChecksResult,
  OrcaAgentCatalog,
  OrchestrationLaunchRequest,
  OrchestrationSnapshotData,
  OrchestrationSnapshotRequest,
  OrchestrationSteerRequest,
  OrchestrationWorkerActionRequest,
  OrchestrationWorkerReadRequest,
  ReferenceAttachRequest,
  RosterDetailRequest,
  RosterManageRequest,
  RosterSearchRequest,
  RoutingAutoRecommendRequest,
  RoutingHealthRequest,
  RoutingHealthResult,
  RoutingProbeRequest,
  RulesOptInRequest,
  SkillsInstallRequest,
  UsageKeyGetResult,
  UsageKeySetRequest,
  UsageKeySetResult,
  VmEnvDoctorRequest,
  WorkRouteDismissRequest,
  WorkRouteFocusRequest,
  WorkRouteReleaseRequest,
  WorkRouteReopenRequest,
  WorkRouteResumeRequest,
  WorkRouteSnapshotRequest,
  WorkspaceDispatchPresetPatch,
  WorkspaceDispatchPresetV1,
  WorkspacePresetEffectiveValues,
  WorkspacePresetGetRequest,
  WorkspacePresetGetResult,
  WorkspacePresetSetRequest,
  WorkspacePresetSetResult,
  WorktreeCreateRequest,
  WorktreeOpenRequest,
} from './orca-types.ts'
import type { OrchestrationService } from './orchestration.ts'
import { readUsageKey, writeUsageKey } from './usage-quota.ts'
import {
  isLeanCodingLevel,
  resolveDispatchConfig,
  resolveEffectiveLeanCoding,
  resolveEffectiveLeanCodingLevel,
  resolveEffectiveSmartRouting,
  suggestDefaultTracksFromCatalog,
  type CooldownStore,
  type FlowDeckConfigStore,
  type PromptRegistry,
  type RoleClassificationController,
} from './routing/index.ts'
import { FlowDeckChunkError, resolveChunkedInput, type RpcChunkStore } from './rpc-chunk.ts'
import type { StatusBarLocale } from './status-bar.ts'
import type { WorkRouteRuntime } from './work-route-runtime.ts'
import { getActiveHygieneService, getActiveTestStateTracker } from './worker.ts'
import type { WorkspaceSyncController } from './workspace-sync.ts'
import { createTicketWorktree, openTicketWorktree } from './worktree.ts'

export const LOCALE_PREF_KEY = 'flowdeck:locale'
export const LEGACY_LOCALE_PREF_KEY = 'matt-deck:locale'
export const FLOWDECK_RPC_HANDLER_COUNT = 96

const EDITOR_OPEN_MAX_PATH_LENGTH = 1_024
const ROOT_DOC_FILES: ReadonlySet<string> = new Set(['AGENTS.md', 'CLAUDE.md', 'GLOSSARY.md'])
const DOCS_DIRS: ReadonlySet<string> = new Set(['agents', 'adr'])
const WORKSPACE_SKILL_DIRS: ReadonlySet<string> = new Set(['.claude', '.agents', '.agent'])
const SKILL_DIR_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const WINDOWS_DRIVE = /^[A-Za-z]:/
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export interface InFlightTracker {
  track<T>(work: () => Promise<T>): Promise<T>
  whenIdle(timeoutMs: number): Promise<boolean>
}

export function createInFlightTracker(): InFlightTracker {
  let running = 0
  let idleWaiters: Array<() => void> = []
  return {
    track<T>(work: () => Promise<T>): Promise<T> {
      running += 1
      return work().finally(() => {
        running -= 1
        if (running === 0) {
          const waiters = idleWaiters
          idleWaiters = []
          for (const waiter of waiters) waiter()
        }
      })
    },
    whenIdle(timeoutMs: number): Promise<boolean> {
      return new Promise<boolean>((resolve) => {
        if (running === 0) {
          resolve(true)
          return
        }
        let timer: NodeJS.Timeout | undefined
        const settle = (idle: boolean): void => {
          clearTimeout(timer)
          idleWaiters = idleWaiters.filter((waiter) => waiter !== wake)
          resolve(idle)
        }
        const wake = (): void => settle(true)
        timer = setTimeout(() => settle(false), Math.max(0, timeoutMs))
        timer.unref?.()
        idleWaiters.push(wake)
      })
    },
  }
}

export class FlowDeckInvalidParamsError extends Error {
  code: 'invalid_params'
  retryable: false

  constructor(message: string) {
    super(message)
    this.name = 'FlowDeckInvalidParamsError'
    this.code = 'invalid_params'
    this.retryable = false
  }
}

export function normalizeHostLocale(raw: unknown): StatusBarLocale | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim().toLowerCase()
  if (!trimmed) return null
  if (trimmed === 'en' || trimmed.startsWith('en-') || trimmed.startsWith('en_')) return 'en'
  if (trimmed === 'zh' || trimmed.startsWith('zh-') || trimmed.startsWith('zh_')) return 'zh'
  return 'en'
}

export interface RpcRouterDeps {
  readonly orca: Pick<OrcaWorkerApi, 'host' | 'panels'> & {
    readonly settings?: Pick<OrcaWorkerApi, 'settings'>['settings']
    readonly grantedCapabilities?: readonly string[]
  }
  readonly inFlight: InFlightTracker
  readonly core: DeckCoreModule
  readonly runtime: DeckCoreRuntime
  readonly workspaceSync: WorkspaceSyncController
  readonly workRouteRuntime: WorkRouteRuntime
  readonly deliveryTracker: DeliveryTracker
  readonly navigationIntent: NavigationIntentController
  readonly chunkStore: RpcChunkStore
  readonly configStore: FlowDeckConfigStore
  readonly cooldownStore: CooldownStore
  readonly promptRegistry: PromptRegistry
  readonly roleClassification?: RoleClassificationController | null
  readonly chatRegistry: ChatRegistry
  readonly orchestration: OrchestrationService
  readonly onboardingWatcher: OnboardingFileWatcher
  readonly dataDir: string
  readonly pluginRoot: string
  readonly pluginVersion: string
  readonly coreVersion: string
  readonly realHomeDir: string
  readonly log: (message: string) => void
  readonly readDeliveryOptions: () => Promise<DeliveryOptions>
  readonly refreshStatusBar: () => Promise<void>
  readonly onRoutingUpdated?: (reason: string) => Promise<void> | void
  readonly onCooldownMutated?: (reason: string) => Promise<void> | void
  readonly onOrchestrationSnapshotRead?: (snapshot: OrchestrationSnapshotData) => void
  readonly getCoexistenceStatus?: () => Promise<LegacyCoexistenceStatus>
  readonly dismissCoexistenceForSession?: () => Promise<LegacyCoexistenceStatus>
  readonly cliDeps?: SessionActionDeps & OrcaCliTransportDeps
  readonly enableCliLaunch?: boolean
  readonly onHostLocale?: (locale: StatusBarLocale) => void
  readonly onboardingOverrides?: Partial<Pick<OnboardingDeps, 'isIpcReady' | 'isSqliteAvailable' | 'probeBackendCli' | 'now'>>
  readonly hygieneService?: HygieneService | null
  readonly testStateTracker?: TestStateTracker | null
}

type LooseHandler = (input: unknown, context: PanelRequestContext) => Promise<unknown>
type LooseHandle = (name: string, handler: LooseHandler) => Disposable

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function isEditorOpenPath(relativePath: string): boolean {
  if (!relativePath || relativePath.length > EDITOR_OPEN_MAX_PATH_LENGTH) return false
  if (CONTROL_CHARS.test(relativePath) || relativePath.includes('\\') || relativePath.startsWith('/') || WINDOWS_DRIVE.test(relativePath)) {
    return false
  }
  const segments = relativePath.split('/')
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return false
  if (segments.slice(1).some((s) => s.startsWith('.'))) return false
  const last = segments[segments.length - 1]!
  const isMd = last.toLowerCase().endsWith('.md')
  if (segments.length === 1) return ROOT_DOC_FILES.has(segments[0]!)
  const [head, second, third, fourth] = segments as [string, string, string?, string?]
  if (head === 'docs' && DOCS_DIRS.has(second)) return segments.length >= 3 && isMd
  if (head === '.scratch') return segments.length >= 2 && isMd
  if (WORKSPACE_SKILL_DIRS.has(head)) {
    return segments.length === 4 && second === 'skills' && SKILL_DIR_NAME.test(third ?? '') && fourth === 'SKILL.md'
  }
  return false
}

function isInsideDir(rootDir: string, candidate: string): boolean {
  return candidate !== rootDir && candidate.startsWith(rootDir.endsWith(path.sep) ? rootDir : rootDir + path.sep)
}

async function openFileInEditor(
  deps: {
    readonly orca: Pick<OrcaWorkerApi, 'host'>
    readonly core: DeckCoreModule
    readonly canonicalKey: (raw: string) => Promise<string>
  },
  req: unknown,
): Promise<ApiResult<DesktopOpenFileData>> {
  const rec = asRecord(req)
  const cwd = typeof rec.cwd === 'string' ? rec.cwd.trim() : ''
  const relativePath = typeof rec.path === 'string' ? rec.path : ''
  if (!cwd) return deps.core.apiErr('invalid_input', '缺少工作区目录（cwd）')
  if (!relativePath) return deps.core.apiErr('invalid_input', '缺少要打开的文件路径（path）')
  if (!isEditorOpenPath(relativePath)) {
    return deps.core.apiErr('invalid_input', `不允许在编辑器中打开「${relativePath}」`, { detail: { path: relativePath } })
  }
  let realCwd: string
  try {
    realCwd = await fs.realpath(cwd)
  } catch {
    return deps.core.apiErr('workspace_not_found', `工作区目录不存在：${cwd}`, { detail: { path: relativePath } })
  }
  let realTarget: string
  try {
    realTarget = await fs.realpath(path.join(realCwd, ...relativePath.split('/')))
  } catch {
    return deps.core.apiErr('invalid_input', `文件不存在：${relativePath}`, { detail: { path: relativePath } })
  }
  if (!isInsideDir(realCwd, realTarget)) {
    return deps.core.apiErr('invalid_input', `「${relativePath}」指向工作区之外，已被拒绝`, { detail: { path: relativePath } })
  }
  if (!(await fs.stat(realTarget).catch(() => null))?.isFile()) {
    return deps.core.apiErr('invalid_input', `「${relativePath}」不是普通文件`, { detail: { path: relativePath } })
  }
  if (!deps.orca.host.has('editor.open') || !deps.orca.host.has('workspace.list')) {
    return deps.core.apiErr('runtime_unavailable', '当前宿主不支持 editor.open', { detail: { path: relativePath } })
  }
  try {
    const listed = await deps.orca.host.call('workspace.list')
    const rows = Array.isArray(listed?.workspaces) ? listed.workspaces : []
    const cwdKey = await deps.canonicalKey(realCwd).catch(() => realCwd)
    let matchedId = ''
    let matchedRootReal = realCwd
    for (const row of rows) {
      if (!row || typeof row.id !== 'string' || typeof row.path !== 'string') continue
      if (classifyHostKind(row.hostId) !== 'local') continue
      const rowReal = await fs.realpath(row.path).catch(() => null)
      const rowKey = await deps.canonicalKey(row.path).catch(() => rowReal ?? row.path)
      if (rowReal === realCwd || rowKey === cwdKey) {
        matchedId = row.id
        matchedRootReal = rowReal ?? realCwd
        break
      }
    }
    if (!matchedId) {
      return deps.core.apiErr('workspace_not_found', `工作区未在 Orca 中打开：${cwd}`, { detail: { path: relativePath } })
    }
    const editorPath = isInsideDir(matchedRootReal, realTarget)
      ? path.relative(matchedRootReal, realTarget).split(path.sep).join('/')
      : relativePath
    await deps.orca.host.call('editor.open', { workspaceId: matchedId, path: editorPath })
    return deps.core.apiOk<DesktopOpenFileData>({ opened: true, path: editorPath })
  } catch (err) {
    return deps.core.apiErr('internal', `打开文件失败：${describeError(err)}`, { detail: { path: relativePath } })
  }
}

async function openOrcaChecksPanel(
  deps: {
    readonly orca: Pick<OrcaWorkerApi, 'host'> & { readonly grantedCapabilities?: readonly string[] }
    readonly workspaces: readonly LocalOrcaWorkspace[]
    readonly focusedWorkspaceId: string | null
  },
  req?: OpenChecksRequest,
): Promise<OpenChecksResult> {
  if (
    !deps.orca.host.has('commands.run')
    || (Array.isArray(deps.orca.grantedCapabilities) && !deps.orca.grantedCapabilities.includes('workspace:write'))
  ) {
    return { ok: false, status: 'unavailable', message: '当前宿主不支持切换 PR Checks 面板（commands.run 不可用）' }
  }
  let targetWorkspaceId = typeof req?.workspaceId === 'string' && req.workspaceId.trim() ? req.workspaceId.trim() : undefined
  if (!targetWorkspaceId && typeof req?.cwd === 'string' && req.cwd.trim()) {
    const resolved = path.resolve(req.cwd.trim())
    targetWorkspaceId = deps.workspaces.find((w) => path.resolve(w.path) === resolved)?.id
  }
  if (targetWorkspaceId && targetWorkspaceId !== deps.focusedWorkspaceId && deps.orca.host.has('workspace.open')) {
    await deps.orca.host.call('workspace.open', { workspaceId: targetWorkspaceId }).catch(() => {})
  }
  try {
    await deps.orca.host.call('commands.run', { action: 'sidebar.checks.toggle' })
    return {
      ok: true,
      status: 'opened',
      ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
      message: '已切换 Orca 右侧栏 PR Checks 面板',
    }
  } catch (err) {
    return { ok: false, status: 'failed', message: describeError(err) }
  }
}

function buildAvailableAgentsHealth(
  catalog: OrcaAgentCatalog | null,
  concurrency: { byAgent: Record<string, { cap: number | null; remaining: number | null }> } | null,
  cooldownEntries: ReadonlyArray<{ scope: 'agent' | 'model'; agent: string }>,
): AvailableAgentHealth[] {
  const cooledAgents = new Set<string>()
  const cooledModelAgents = new Set<string>()
  for (const entry of cooldownEntries) {
    if (entry.scope === 'agent') cooledAgents.add(entry.agent)
    else if (entry.scope === 'model') cooledModelAgents.add(entry.agent)
  }
  const byAgent = concurrency?.byAgent ?? {}
  return (catalog?.agents ?? []).map((agent) => {
    let health: AvailableAgentHealth['health'] = 'ready'
    if (!agent.available) health = 'unavailable'
    else if (cooledAgents.has(agent.id)) health = 'cooled'
    else {
      const st = byAgent[agent.id]
      if (st && st.cap !== null && st.remaining !== null && st.remaining <= 0) health = 'cap_full'
      else if (cooledModelAgents.has(agent.id)) health = 'partially_cooled'
    }
    return { id: agent.id, available: agent.available, health }
  })
}

export function registerFlowDeckRpcHandlers(deps: RpcRouterDeps): Disposable[] {
  const { orca, core, runtime, workspaceSync, workRouteRuntime, chunkStore, configStore, cooldownStore, promptRegistry, log } = deps
  const { services, assembly } = runtime
  const handle = orca.panels.handle as unknown as LooseHandle
  const disposables: Disposable[] = []

  function on(name: Extract<keyof PluginRequests, string>, handler: LooseHandler): void {
    disposables.push(handle(name, (input, context) => deps.inFlight.track(() => handler(input, context))))
  }

  function apiFailure(err: unknown): ApiErr {
    if (
      err instanceof FlowDeckChunkError
      || err instanceof FlowDeckInvalidParamsError
      || err instanceof SkillProjectionError
      || err instanceof DeliveryError
      || err instanceof SyntaxError
    ) {
      return core.apiErr('invalid_input', describeError(err))
    }
    log(`[rpc] ${describeError(err)}`)
    return core.apiErr('internal', `flowdeck worker: ${describeError(err)}`)
  }

  function pack<T>(value: T): MaybeChunkedOutput<T> {
    return chunkStore.packResponse(value)
  }

  function packApi<T>(value: ApiResult<T>): MaybeChunkedOutput<ApiResult<T>> {
    try {
      return chunkStore.packResponse(value)
    } catch (err) {
      if (err instanceof FlowDeckChunkError) return core.apiErr('invalid_input', err.message)
      throw err
    }
  }

  function inputOf(raw: unknown): unknown {
    if (raw === undefined || raw === null) return undefined
    try {
      return resolveChunkedInput(chunkStore, raw as MaybeChunkedInput<unknown>)
    } catch (err) {
      if (err instanceof SyntaxError) throw new FlowDeckInvalidParamsError(`chunked input is not valid JSON: ${err.message}`)
      throw err
    }
  }

  function passthrough<T = unknown, D = unknown>(
    name: Extract<keyof PluginRequests, string>,
    call: (req: T) => Promise<ApiResult<D>>,
    onOk?: (req: T, data: D, meta: ApiMeta | undefined) => void | Promise<void>,
  ): void {
    on(name, async (input) => {
      let req: T
      try {
        req = inputOf(input) as T
      } catch (err) {
        return apiFailure(err)
      }
      let result: ApiResult<D>
      try {
        result = await call(req)
      } catch (err) {
        return apiFailure(err)
      }
      if (result.ok && onOk) {
        try {
          await onOk(req, result.data, result.meta)
        } catch (err) {
          log(`[rpc] ${String(name)} follow-up failed: ${describeError(err)}`)
        }
      }
      return packApi(result)
    })
  }

  const refreshStatusBar = (): void => {
    deps.refreshStatusBar().catch(() => {})
  }
  const announceChange = (cwd: string | null | undefined, rev: number, domains: readonly ChangedDomain[]): void => {
    if (typeof cwd === 'string' && cwd !== '') workspaceSync.notifyChanged(cwd, rev, domains)
  }

  async function readPrefsMap(): Promise<Record<string, string>> {
    const res = await services.settingsLogs.getPrefs().catch(() => null)
    return res?.ok ? res.data.prefs : {}
  }

  async function resolveSmartRoutingForCwd(
    config: FlowDeckConfigV1,
    cwd?: string | null,
  ): Promise<{ enabled: boolean; scope: 'global' | 'workspace' }> {
    const prefs = await readPrefsMap()
    const targetCwd = (typeof cwd === 'string' && cwd.trim()) || workspaceSync.getFocusedCwd()
    const preset = readWorkspaceDispatchPreset(prefs, targetCwd)
    const res = resolveEffectiveSmartRouting(config, preset)
    return { enabled: res.enabled, scope: res.scope === 'workspace' ? 'workspace' : 'global' }
  }

  function resolveWorkspacePathFromReq(
    req?: { workspacePath?: string; cwd?: string; workspaceId?: string },
  ): string {
    if (typeof req?.workspacePath === 'string' && req.workspacePath.trim()) {
      return req.workspacePath.trim()
    }
    if (typeof req?.cwd === 'string' && req.cwd.trim()) {
      return req.cwd.trim()
    }
    if (typeof req?.workspaceId === 'string' && req.workspaceId.trim()) {
      const id = req.workspaceId.trim()
      const local = workspaceSync.getWorkspaces().find((w) => w.id === id)
      if (local?.path) return local.path
      const remote = workspaceSync.findRemoteWorkspace(id)
      if (remote?.path) return remote.path
    }
    return workspaceSync.getFocusedCwd() ?? ''
  }

  function collectWorkspacePresets(prefs: Readonly<Record<string, string>>): WorkspaceDispatchPresetV1[] {
    const byPath = new Map<string, WorkspaceDispatchPresetV1>()
    for (const [k, v] of Object.entries(prefs)) {
      if (!k.startsWith(LEGACY_DISPATCH_OVERRIDE_PREF_PREFIX)) continue
      const parsed = parseWorkspaceDispatchPreset(v)
      if (parsed) byPath.set(parsed.workspacePath, parsed)
    }
    for (const [k, v] of Object.entries(prefs)) {
      if (!k.startsWith(FLOWDECK_WS_PREF_PREFIX)) continue
      const parsed = parseWorkspaceDispatchPreset(v)
      if (parsed) byPath.set(parsed.workspacePath, parsed)
    }
    return [...byPath.values()]
  }

  function refreshLeanCodingMemoryShutter(
    config: FlowDeckConfigV1,
    prefs: Readonly<Record<string, string>>,
  ): void {
    const enabledKeys: string[] = []
    const workspaces = workspaceSync.getWorkspaces()
    for (const ws of workspaces) {
      const preset = readWorkspaceDispatchPreset(prefs, ws.path)
      if (resolveEffectiveLeanCoding(config, preset).enabled) {
        enabledKeys.push(ws.id, ws.path)
      }
    }
    if (config.modules.leanCoding === true && workspaces.length === 0) {
      enabledKeys.push('*')
    }
    workRouteRuntime.setLeanCodingWorkspaces(enabledKeys)
  }

  async function reconcileLeanCodingAfterMutation(
    config: FlowDeckConfigV1,
    reason: string,
  ): Promise<boolean> {
    const prefs = await readPrefsMap()
    refreshLeanCodingMemoryShutter(config, prefs)
    const hygiene = deps.hygieneService ?? getActiveHygieneService()
    hygiene?.invalidate()

    // Best-effort optional skill pack sync (NEVER silently edits AGENTS.md)
    let skillsMutated = false
    try {
      const allPresets = collectWorkspacePresets(prefs)
      const shouldProject = shouldProjectPonytailPack(config, allPresets)
      const canonicalRoot = canonicalSkillRootFor(deps.realHomeDir)
      const manifest = await readFlowDeckSkillsManifest(canonicalRoot).catch(() => null)
      const langRes = resolveEffectiveSkillLang({ prefs, manifestLang: manifest?.lang })
      const coexistence = deps.getCoexistenceStatus ? await deps.getCoexistenceStatus().catch(() => null) : null
      const syncRes = await syncOptionalSkillPacks({
        pluginRoot: deps.pluginRoot,
        realHomeDir: deps.realHomeDir,
        pluginVersion: deps.pluginVersion,
        packId: PONYTAIL_PACK_ID,
        shouldProject,
        config,
        workspacePresets: allPresets,
        lang: langRes.effectiveLang,
        background: true,
        coexistence,
      })
      skillsMutated =
        syncRes.copiedSkills.length > 0
        || syncRes.updatedSkills.length > 0
        || syncRes.removedSkills.length > 0
      if (skillsMutated) {
        assembly.skills.invalidate({ reason: `flowdeck.optional-pack.${reason}` })
      }
    } catch (err) {
      log(`[rpc] optional skill pack sync (${reason}) warning: ${describeError(err)}`)
    }
    return skillsMutated
  }

  async function buildHygieneResponse(
    req: HygieneGetRequest | HygieneRefreshRequest | undefined,
    forceRefresh: boolean,
  ): Promise<HygieneGetResult> {
    const workspacePath = resolveWorkspacePathFromReq(req)
    const [config, prefs, coexistence] = await Promise.all([
      configStore.load(),
      readPrefsMap(),
      detectExternalPonytailCoexistence({ homeDir: deps.realHomeDir }).catch(
        (): ExternalPonytailCoexistenceStatus => ({
          detected: false,
          unmanagedSkills: [],
          claudeHooksDetected: false,
          bandDirDetected: false,
          bandDirPath: null,
          checkedAt: Date.now(),
        }),
      ),
    ])
    const preset = readWorkspaceDispatchPreset(prefs, workspacePath || null)
    const resolved = resolveEffectiveLeanCodingLevel({ config, workspacePreset: preset })
    const normalizedWs = workspacePath
      ? (path.isAbsolute(workspacePath) ? path.resolve(workspacePath) : workspacePath)
      : ''

    if (!resolved.enabled) {
      return {
        ok: true,
        enabled: false,
        level: 'off',
        snapshot: createUnobservedSnapshot(normalizedWs, 'module_disabled', 'off', Date.now()),
        coexistence,
        bandDirDetected: coexistence.bandDirDetected,
      }
    }

    const hygiene = deps.hygieneService ?? getActiveHygieneService()
    const snapshot = hygiene
      ? (forceRefresh ? await hygiene.refresh(normalizedWs) : await hygiene.getSnapshot(normalizedWs))
      : createUnobservedSnapshot(normalizedWs, 'non_git_workspace', resolved.level, Date.now())

    return {
      ok: true,
      enabled: true,
      level: resolved.level,
      snapshot,
      coexistence,
      bandDirDetected: coexistence.bandDirDetected,
    }
  }

  function resolveWorkspacePathForDispatch(dispatchId: string): string | null {
    const snap = deps.orchestration.getCachedSnapshot()
    if (snap && Array.isArray(snap.runs)) {
      const localWorkspaces = workspaceSync.getWorkspaces()
      for (const run of snap.runs) {
        const worker = run.workers.find((w) => w.dispatchId === dispatchId)
        if (!worker) continue
        if (typeof worker.workspace === 'string' && worker.workspace.trim()) {
          const wRef = worker.workspace.trim()
          const matched = localWorkspaces.find(
            (ws) => ws.id === wRef || ws.name === wRef || path.resolve(ws.path) === path.resolve(wRef),
          )
          if (matched?.path) return matched.path
          if (path.isAbsolute(wRef)) return path.resolve(wRef)
        }
        if (typeof run.coordinatorWorkspaceId === 'string' && run.coordinatorWorkspaceId.trim()) {
          const coordWs = localWorkspaces.find((ws) => ws.id === run.coordinatorWorkspaceId)
          if (coordWs?.path) return coordWs.path
        }
      }
    }
    return workspaceSync.getFocusedCwd()
  }

  async function buildRoutingHealth(req?: RoutingHealthRequest): Promise<RoutingHealthResult> {
    const config = await configStore.load()
    const targetCwd = (typeof req?.cwd === 'string' && req.cwd.trim()) || workspaceSync.getFocusedCwd()
    const hostKind = workspaceSync.resolveHostKindForWorkspace(targetCwd)
    const sr = await resolveSmartRoutingForCwd(config, targetCwd)
    if (!sr.enabled) {
      const refusal = buildSmartRoutingDisabledRefusal(sr.scope)
      return {
        ok: false,
        disabled: true,
        module: 'smartRouting',
        scope: refusal.scope,
        probedAt: Date.now(),
        hostKind,
        smartRoutingEffective: false,
        message: refusal.message,
      }
    }
    const [catalog, concurrency, cooldowns] = await Promise.all([
      getAgentCatalog({ workspacePath: targetCwd, hostId: hostKind === 'local' ? 'local' : hostKind, forceRefresh: req?.forceRefresh === true }, deps.cliDeps).catch(() => null),
      getConcurrencySnapshot({ forceRefresh: req?.forceRefresh === true, config }, deps.cliDeps).catch(() => null),
      cooldownStore.getSnapshot(),
    ])
    return {
      ok: true,
      probedAt: concurrency?.probedAt ?? Date.now(),
      hostKind,
      smartRoutingEffective: true,
      ...(concurrency ? { concurrency } : {}),
      cooldowns: {
        activeCount: cooldowns.activeCount,
        earliestExpiresAt: cooldowns.earliestExpiresAt,
        entries: cooldowns.entries,
      },
      availableAgents: buildAvailableAgentsHealth(catalog, concurrency, cooldowns.entries),
    }
  }

  async function buildMigrationStatus(): Promise<FlowDeckMigrationStatusData> {
    const coexistence = deps.getCoexistenceStatus
      ? await deps.getCoexistenceStatus()
      : {
          legacyDeckInstalled: false,
          legacyTarInstalled: false,
          detectedPlugins: [],
          uninstallCommands: [],
          dismissedForSession: false,
          canCleanLegacySkillManifests: false,
          legacySkillManifestPaths: [],
        }
    const confirmed = await isPostMigrationConfirmed(runtime)
    return getFlowDeckMigrationStatus({
      flowdeckDataDir: deps.dataDir,
      homeDir: deps.realHomeDir,
      coexistence,
      confirmationDismissed: confirmed,
    })
  }

  // =========================================================================
  // 1. 35 Engine WEB_ROUTES
  // =========================================================================
  passthrough('flowdeck.health', () => services.health.getHealth())

  on('flowdeck.workspace.list', async (input) => {
    try {
      const record = asRecord(inputOf(input))
      const requested: string[] = []
      for (const uri of Array.isArray(record.workspaceUris) ? record.workspaceUris : []) {
        if (typeof uri === 'string' && uri.trim() !== '') requested.push(uri)
      }
      const snapshot = workspaceSync.getSnapshot()
      const workspaceUris = [
        ...(snapshot.focusedCwd ? [snapshot.focusedCwd] : []),
        ...requested,
        ...snapshot.workspaces.map((workspace) => workspace.path),
      ]
      return packApi(await services.workspace.list({ workspaceUris }))
    } catch (err) {
      return apiFailure(err)
    }
  })

  passthrough('flowdeck.workspace.detect', (req: WorkspaceDetectRequest) => services.workspace.detect(req))

  passthrough(
    'flowdeck.workspace.selectBackend',
    (req: WorkspaceSelectBackendRequest) => services.workspace.selectBackend(req),
    (req, data, meta) => {
      announceChange(data.cwd || req.cwd, meta?.rev ?? 0, ['snapshot', 'checks'])
      refreshStatusBar()
    },
  )

  passthrough('flowdeck.workspace.labelColors.list', (req: WorkspaceScopedRequest) => services.workspace.listLabelColors(req))

  passthrough(
    'flowdeck.workspace.labelColors.save',
    (req: WorkspaceLabelColorsSaveRequest) => services.workspace.saveLabelColors(req),
    (req) => {
      announceChange(req.cwd, 0, ['labelColors'])
    },
  )

  passthrough('flowdeck.workspace.attention', (req: WorkspaceAttentionRequest) => services.workspace.reportAttention(req))
  passthrough('flowdeck.snapshot.read', (req: SnapshotReadRequest) => services.snapshot.read(req))

  on('flowdeck.snapshot.changes', async (input) => {
    try {
      const { _backgroundPoll, ...cleanReq } = asRecord(inputOf(input))
      return packApi(
        await services.snapshot.changes(cleanReq as unknown as SnapshotChangesRequest, {
          backgroundPoll: _backgroundPoll === true,
        }),
      )
    } catch (err) {
      return apiFailure(err)
    }
  })

  passthrough(
    'flowdeck.snapshot.refresh',
    (req: SnapshotRefreshRequest) => services.snapshot.refresh(req),
    (req, data) => {
      announceChange(req.cwd, data.rev, ['snapshot'])
      refreshStatusBar()
    },
  )

  passthrough('flowdeck.notifications.list', (req: NotificationsListRequest) => services.snapshot.listNotifications(req))

  passthrough(
    'flowdeck.notifications.ack',
    (req: NotificationsAckRequest) => services.snapshot.ackNotifications(req),
    (req) => {
      announceChange(req.cwd, 0, ['notifications'])
    },
  )

  passthrough('flowdeck.tickets.detail', (req: TicketsDetailRequest) => services.tickets.detail(req))
  passthrough(
    'flowdeck.tickets.create',
    (req: TicketsCreateRequest) => services.tickets.create(req),
    (req) => {
      announceChange(req.cwd, 0, ['snapshot'])
      refreshStatusBar()
    },
  )
  passthrough(
    'flowdeck.tickets.patch',
    (req: TicketsPatchRequest) => services.tickets.patch(req),
    (req) => {
      announceChange(req.cwd, 0, ['snapshot'])
      refreshStatusBar()
    },
  )
  passthrough('flowdeck.tickets.comments', (req: TicketsCommentsRequest) => services.tickets.comments(req))
  passthrough('flowdeck.tickets.mapDetail', (req: TicketsMapDetailRequest) => services.tickets.mapDetail(req))
  passthrough('flowdeck.tickets.handover', (req: TicketsHandoverRequest) => services.tickets.handover(req))
  passthrough('flowdeck.tickets.workRoute', (req: TicketsWorkRouteRequest) => services.tickets.workRoute(req))

  passthrough('flowdeck.checks.list', (req: ChecksRequest) => services.checksSkills.listChecks(req))
  passthrough(
    'flowdeck.checks.run',
    (req: ChecksRequest) => services.checksSkills.runChecks(req),
    (req) => {
      announceChange(req.cwd, 0, ['checks'])
      refreshStatusBar()
    },
  )

  on('flowdeck.skills.list', async (input) => {
    try {
      const req = asRecord(inputOf(input))
      const cwd = typeof req.cwd === 'string' && req.cwd.trim() ? req.cwd.trim() : workspaceSync.getFocusedCwd()
      const [config, prefs, manifest] = await Promise.all([
        configStore.load(),
        readPrefsMap(),
        readFlowDeckSkillsManifest(canonicalSkillRootFor(deps.realHomeDir)).catch(() => null),
      ])
      const langRes = resolveEffectiveSkillLang({
        explicitLang: req.lang === 'en' || req.lang === 'zh' ? req.lang : undefined,
        prefs,
        manifestLang: manifest?.lang,
      })
      const listed = await listSkillStatuses({
        pluginRoot: deps.pluginRoot,
        realHomeDir: deps.realHomeDir,
        cwd,
        lang: langRes.effectiveLang,
      })
      const preset = readWorkspaceDispatchPreset(prefs, cwd)
      const leanEnabled = resolveEffectiveLeanCoding(config, preset).enabled
      const skills: Array<Record<string, unknown>> = [...listed.skills]

      if (leanEnabled) {
        const packCatalog = await loadOptionalSkillPackCatalog(deps.pluginRoot, PONYTAIL_PACK_ID).catch(() => null)
        if (packCatalog) {
          const orderedNames = [
            ...PONYTAIL_INCLUDED_SKILL_NAMES.filter((n) => packCatalog.names.includes(n)),
            ...packCatalog.names.filter((n) => !PONYTAIL_INCLUDED_SKILL_NAMES.includes(n)),
          ]
          for (const name of orderedNames) {
            const located = await locateInstalledSkill(name, {
              cwd,
              realHomeDir: deps.realHomeDir,
            }).catch(() => null)
            const installed = located !== null
            const tracked = manifest?.skills[name]
            const info = packCatalog.skills[listed.lang][name] ?? packCatalog.skills.en[name]
            skills.push({
              name,
              installed,
              source: located?.source ?? null,
              path: located?.path ?? null,
              status: installed ? 'ready' : 'missing',
              installedLang: installed ? (tracked?.lang ?? listed.lang) : null,
              installedVersion: installed ? (tracked?.version ?? packCatalog.version) : null,
              bundledVersion: packCatalog.version,
              packId: PONYTAIL_PACK_ID,
              optionalPack: true,
              disableModelInvocation: info?.disableModelInvocation ?? true,
            })
          }
        }
      }

      return packApi(
        core.apiOk({
          cwd: cwd ?? '',
          skills,
          lang: listed.lang,
          bundledVersion: manifest?.skillsVersion ?? '1.0.0',
        }),
      )
    } catch (err) {
      return apiFailure(err)
    }
  })

  on('flowdeck.skills.readDoc', async (input) => {
    try {
      const req = inputOf(input) as SkillsReadDocRequest
      const skillName = typeof req?.skillName === 'string' ? req.skillName.trim() : ''
      if (skillName && PONYTAIL_INCLUDED_SKILL_NAMES.includes(skillName)) {
        const docLang = req.lang === 'en' || req.lang === 'zh' || req.lang === 'both' ? req.lang : 'both'
        const packDoc = await readOptionalSkillPackDoc(deps.pluginRoot, PONYTAIL_PACK_ID, skillName, docLang)
        if (packDoc) {
          return packApi(
            core.apiOk({
              skillName: packDoc.skillName,
              ...(packDoc.en !== undefined ? { en: packDoc.en } : {}),
              ...(packDoc.zh !== undefined ? { zh: packDoc.zh } : {}),
              ...(packDoc.path !== undefined ? { path: packDoc.path } : {}),
              ...(packDoc.pathZh !== undefined ? { pathZh: packDoc.pathZh } : {}),
            }),
          )
        }
      }
      return packApi(await services.checksSkills.readSkillDoc(req))
    } catch (err) {
      return apiFailure(err)
    }
  })
  passthrough('flowdeck.settings.get', () => services.settingsLogs.getSettings())
  passthrough(
    'flowdeck.settings.set',
    (req: SettingsSetRequest) => services.settingsLogs.setSettings(req),
    () => {
      announceChange(workspaceSync.getFocusedCwd(), 0, ['config'])
      refreshStatusBar()
    },
  )
  passthrough('flowdeck.prefs.get', () => services.settingsLogs.getPrefs())
  passthrough(
    'flowdeck.prefs.set',
    (req: PrefsSetRequest) => services.settingsLogs.setPrefs(req),
    async (req) => {
      if (req.key === LOCALE_PREF_KEY || req.key === LEGACY_LOCALE_PREF_KEY) {
        refreshStatusBar()
      }
      if (req.key.startsWith(FLOWDECK_WS_PREF_PREFIX) || req.key.startsWith(LEGACY_DISPATCH_OVERRIDE_PREF_PREFIX)) {
        const config = await configStore.load().catch(() => null)
        const skillsMutated = config
          ? await reconcileLeanCodingAfterMutation(config, 'workspace_preset_updated')
          : false
        announceChange(
          workspaceSync.getFocusedCwd(),
          0,
          skillsMutated ? ['config', 'routing', 'skills'] : ['config', 'routing'],
        )
        await Promise.resolve(deps.onRoutingUpdated?.('workspace_preset_updated')).catch(() => {})
        refreshStatusBar()
      }
    },
  )
  passthrough(
    'flowdeck.prefs.remove',
    (req: PrefsRemoveRequest) => services.settingsLogs.removePrefs(req),
    async (req) => {
      if (req.key.startsWith(FLOWDECK_WS_PREF_PREFIX) || req.key.startsWith(LEGACY_DISPATCH_OVERRIDE_PREF_PREFIX)) {
        const config = await configStore.load().catch(() => null)
        const skillsMutated = config
          ? await reconcileLeanCodingAfterMutation(config, 'workspace_preset_removed')
          : false
        announceChange(
          workspaceSync.getFocusedCwd(),
          0,
          skillsMutated ? ['config', 'routing', 'skills'] : ['config', 'routing'],
        )
        await Promise.resolve(deps.onRoutingUpdated?.('workspace_preset_removed')).catch(() => {})
      }
      refreshStatusBar()
    },
  )
  passthrough('flowdeck.logs.status', () => services.settingsLogs.logsStatus())
  passthrough('flowdeck.logs.export', (req: LogsExportRequest) => services.settingsLogs.logsExport(req))
  passthrough('flowdeck.logs.openDir', () => services.settingsLogs.logsOpenDir())
  passthrough('flowdeck.logs.switch.set', (req: LogsSwitchSetRequest) => services.settingsLogs.logsSwitchSet(req))
  passthrough('flowdeck.logs.clear', (req: LogsClearRequest) => services.settingsLogs.logsClear(req))
  passthrough('flowdeck.logs.batch', (req: LogsBatchRequest) => services.settingsLogs.logsBatch(req))

  on('flowdeck.desktop.openFile', async (input) => {
    try {
      const req = inputOf(input)
      return packApi(
        await openFileInEditor(
          { orca, core, canonicalKey: (raw) => assembly.canonicalKey(raw) },
          req,
        ),
      )
    } catch (err) {
      return apiFailure(err)
    }
  })

  // =========================================================================
  // 2. Workbench, Delivery, Worktree, Skills, Onboarding, WorkRoute & Orchestration
  // =========================================================================
  on('flowdeck.bootstrap', async (input) => {
    try {
      const rec = asRecord(input)
      const hostLocale = normalizeHostLocale(rec.locale)
      if (hostLocale && deps.onHostLocale) {
        deps.onHostLocale(hostLocale)
      }
      const [config, deliveryOpts, migration] = await Promise.all([
        configStore.load(),
        deps.readDeliveryOptions(),
        buildMigrationStatus(),
      ])
      const focusedCwd = workspaceSync.getFocusedCwd()
      const [delivery, skills, routingHealth] = await Promise.all([
        resolveDeliveryTargets(orca, { ...deliveryOpts, cwd: focusedCwd }),
        listSkillTargets({
          pluginRoot: deps.pluginRoot,
          realHomeDir: deps.realHomeDir,
          cwd: focusedCwd,
        }),
        config.modules.smartRouting ? buildRoutingHealth({ cwd: focusedCwd ?? undefined }).catch(() => null) : Promise.resolve(null),
      ])
      const pendingNavigationIntent = deps.navigationIntent.consumeForBootstrap()
      const data: FlowDeckBootstrapData = {
        pluginVersion: deps.pluginVersion,
        coreVersion: deps.coreVersion,
        ipcReady: runtime.ipcServer !== null,
        sqliteAvailable: assembly.runtime?.sqliteAvailable !== false,
        dataDir: deps.dataDir,
        workspaces: [...workspaceSync.getWorkspaces()],
        focusedCwd,
        config,
        delivery,
        skills,
        migration,
        routingHealth,
        pendingNavigationIntent,
      }
      return pack(data)
    } catch (err) {
      log(`[rpc] flowdeck.bootstrap failed: ${describeError(err)}`)
      throw err
    }
  })

  on('flowdeck.deliver.targets', async (input) => {
    const rec = asRecord(input)
    const cwd = typeof rec.cwd === 'string' && rec.cwd.trim() ? rec.cwd.trim() : workspaceSync.getFocusedCwd()
    const deliveryOpts = await deps.readDeliveryOptions()
    return resolveDeliveryTargets(orca, { ...deliveryOpts, cwd })
  })

  on('flowdeck.deliver.send', async (input) => {
    const rawReq = inputOf(input) as DeliverSendRequest
    const req: DeliverSendRequest = {
      ...rawReq,
      ...(isLeanCodingLevel(rawReq?.leanCodingLevel)
        ? { leanCodingLevel: rawReq.leanCodingLevel }
        : { leanCodingLevel: undefined }),
    }
    const deliveryOpts = await deps.readDeliveryOptions()
    const result = await executeDelivery(orca, req, deliveryOpts)
    if (result.ok) {
      refreshStatusBar()
    }
    return result
  })

  on('flowdeck.deliver.focus', async (input) => {
    const req = asRecord(input) as unknown as DeliverFocusRequest
    return focusTerminal(orca, req.terminalId, {
      workspaceId: req.workspaceId,
      onTerminalExited: (terminalId) => {
        runtime.workRoute.markTerminalExited(terminalId)
      },
    })
  })

  on('flowdeck.worktree.create', async (input) => {
    const req = inputOf(input) as WorktreeCreateRequest
    const deliveryOpts = await deps.readDeliveryOptions()
    const res = await createTicketWorktree(orca, req, {
      ...deliveryOpts,
      remoteWorkspaces: workspaceSync.getRemoteWorkspaces(),
      refreshWorkspaces: async () => {
        const snap = await workspaceSync.refreshFromHost()
        await workRouteRuntime.syncAndReconcile().catch(() => {})
        return snap.workspaces
      },
    })
    if (res.ok) refreshStatusBar()
    return res
  })

  on('flowdeck.worktree.open', async (input) => {
    const req = inputOf(input) as WorktreeOpenRequest
    const deliveryOpts = await deps.readDeliveryOptions()
    return openTicketWorktree(orca, req, deliveryOpts)
  })

  on('flowdeck.skills.targets', async (input) => {
    const rec = asRecord(input)
    const cwd = typeof rec.cwd === 'string' && rec.cwd.trim() ? rec.cwd.trim() : workspaceSync.getFocusedCwd()
    return listSkillTargets({
      pluginRoot: deps.pluginRoot,
      realHomeDir: deps.realHomeDir,
      cwd,
    })
  })

  on('flowdeck.skills.install', async (input) => {
    const req = asRecord(input) as unknown as SkillsInstallRequest
    if (!isSkillTargetId(req.targetId)) {
      throw new FlowDeckInvalidParamsError(`invalid skill targetId: ${String(req.targetId)}`)
    }
    const coexistence = deps.getCoexistenceStatus ? await deps.getCoexistenceStatus() : undefined
    const canonicalRoot = canonicalSkillRootFor(deps.realHomeDir)
    const res = await withSkillsWriteLock(canonicalRoot, async () =>
      installSkills(
        {
          skills: Array.isArray(req.skills) ? req.skills : [],
          targetId: req.targetId,
          cwd: req.cwd ?? workspaceSync.getFocusedCwd() ?? undefined,
          lang: req.lang,
          overwrite: req.overwrite === true,
          updateOutdated: req.updateOutdated === true,
          syncAgents: req.syncAgents,
        },
        {
          pluginRoot: deps.pluginRoot,
          realHomeDir: deps.realHomeDir,
          pluginVersion: deps.pluginVersion,
          coexistence,
        },
      ),
    )
    assembly.skills.invalidate({ reason: 'flowdeck.skills.install' })
    announceChange(req.cwd ?? workspaceSync.getFocusedCwd(), 0, ['skills', 'checks'])
    refreshStatusBar()
    return res
  })

  on('flowdeck.skills.agentReadiness', async (input) => {
    const req = asRecord(input) as AgentSkillReadinessRequest
    const cwd = req.cwd ?? workspaceSync.getFocusedCwd()
    const config = await configStore.load()
    const prefs = await readPrefsMap()
    const preset = readWorkspaceDispatchPreset(prefs, cwd)
    const resolved = resolveDispatchConfig({ config, workspacePreset: preset })
    const agent = (typeof req.agent === 'string' && req.agent.trim()) || resolved.agent || 'claude'
    return inspectAgentSkillReadiness({
      agent,
      defaultAgent: config.dispatch.agent || 'claude',
      workspaceOverrideAgent: preset?.agent ?? null,
      effectiveSource: preset?.agent ? 'workspace-override' : 'global-default',
      pluginRoot: deps.pluginRoot,
      realHomeDir: deps.realHomeDir,
      cwd,
    })
  })

  on('flowdeck.skills.cleanLegacyManifests', async () => {
    const coexistence = deps.getCoexistenceStatus ? await deps.getCoexistenceStatus() : undefined
    const canonicalRoot = canonicalSkillRootFor(deps.realHomeDir)
    return withSkillsWriteLock(canonicalRoot, async () =>
      cleanLegacySkillManifests({
        realHomeDir: deps.realHomeDir,
        coexistence,
      }),
    )
  })

  on('flowdeck.onboarding.state', async (input) => {
    const req = (inputOf(input) ?? {}) as OnboardingStateRequest
    const config = await configStore.load()
    const prefs = await readPrefsMap()
    const data = await evaluateOnboardingState(
      {
        core,
        runtime,
        workspaceSync,
        realHomeDir: deps.realHomeDir,
        pluginRoot: deps.pluginRoot,
        resolveEffectiveAgent: async (cwd) => {
          const preset = readWorkspaceDispatchPreset(prefs, cwd)
          return resolveDispatchConfig({ config, workspacePreset: preset }).agent || 'claude'
        },
        ...deps.onboardingOverrides,
      },
      req,
    )
    return pack(data)
  })

  on('flowdeck.onboarding.dismiss', async (input) => {
    const req = inputOf(input) as OnboardingDismissRequest
    if (req.dismiss) {
      await markPostMigrationConfirmed(runtime)
    }
    return setOnboardingDismissed({ core, runtime, workspaceSync, now: deps.onboardingOverrides?.now }, req)
  })

  on('flowdeck.workroute.snapshot', async (input) => {
    const req = (input ?? {}) as WorkRouteSnapshotRequest
    if (req.reconcile) {
      await workRouteRuntime.reconcileScope(req.cwd ?? null).catch(() => {})
    }
    return pack(await workRouteRuntime.getSnapshot(req.cwd ?? null))
  })

  on('flowdeck.workroute.focus', async (input) => {
    const req = input as WorkRouteFocusRequest
    return workRouteRuntime.focusTerminal(req)
  })

  on('flowdeck.workroute.reopen', async (input) => {
    const req = input as WorkRouteReopenRequest
    const config = await configStore.load()
    return workRouteRuntime.reopenTicket(req, {
      defaultAgent: config.dispatch.agent || 'claude',
      autoFocus: (await deps.readDeliveryOptions()).dispatchAutoFocus,
    })
  })

  on('flowdeck.workroute.dismiss', async (input) => {
    const req = input as WorkRouteDismissRequest
    return workRouteRuntime.dismissTicket(req.ticketKey, req.cwd)
  })

  on('flowdeck.workroute.release', async (input) => {
    const req = input as WorkRouteReleaseRequest
    return workRouteRuntime.releaseTicket(req.ticketKey, req.cwd)
  })

  on('flowdeck.workroute.resume', async (input) => {
    const req = input as WorkRouteResumeRequest
    return workRouteRuntime.resumeTicket(req, {
      autoFocus: (await deps.readDeliveryOptions()).dispatchAutoFocus,
    })
  })

  on('flowdeck.agents.catalog', async (input) => {
    const req = (input ?? {}) as AgentCatalogRequest
    const cwd = req.cwd ?? workspaceSync.getFocusedCwd()
    const hostId = workspaceSync.resolveHostIdForWorkspace(cwd)
    const config = await configStore.load()
    const prefs = await readPrefsMap()
    const preset = readWorkspaceDispatchPreset(prefs, cwd)
    const catalog = await getAgentCatalog(
      { workspacePath: cwd, hostId, forceRefresh: false },
      deps.cliDeps,
    ).catch(() => null)
    const resolved = resolveDispatchConfig({ config, workspacePreset: preset, agentCatalog: catalog })
    const selectedAgent = (typeof req.agent === 'string' && req.agent.trim()) || resolved.agent || 'claude'
    const selectedInfo = catalog?.agents.find((a) => a.id === selectedAgent)
    const data: AgentCatalogData = {
      available: Boolean(catalog && catalog.agents.length > 0),
      agents: (catalog?.agents ?? []).map((a) => ({ id: a.id, name: a.name, isDefault: a.isDefault })),
      selectedAgent,
      models: (selectedInfo?.models ?? []).map((m) => ({
        id: m.id,
        label: m.label,
        description: m.description,
        isDefault: m.isDefault,
        efforts: m.efforts,
        ...(m.chatEfforts ? { chatEfforts: m.chatEfforts } : {}),
        ...(m.defaultEffort ? { defaultEffort: m.defaultEffort } : {}),
      })),
      origin: catalog?.source ?? 'unavailable',
      defaultAgent: config.dispatch.agent || 'claude',
      workspaceOverrideAgent: preset?.agent ?? null,
      effectiveAgent: resolved.agent || 'claude',
      effectiveSource: preset?.agent ? 'workspace-override' : 'global-default',
    }
    return data
  })

  on('flowdeck.agents.setDefault', async (input) => {
    const req = asRecord(input) as unknown as AgentSetDefaultRequest
    const agent = typeof req.agent === 'string' ? req.agent.trim() : ''
    if (!agent) {
      return {
        ok: false,
        defaultAgent: 'claude',
        effectiveAgent: 'claude',
        effectiveSource: 'fallback',
        workspaceOverrideAgent: null,
        message: 'agent is required',
      } satisfies AgentSetDefaultResult
    }
    const patched = await configStore.patch({ dispatch: { agent } })
    if (!patched.ok) {
      return {
        ok: false,
        defaultAgent: 'claude',
        effectiveAgent: 'claude',
        effectiveSource: 'fallback',
        workspaceOverrideAgent: null,
        message: patched.errors.join('; '),
      } satisfies AgentSetDefaultResult
    }
    const updated = patched.config
    await appendFlowDeckEvent(deps.dataDir, { event: 'config_updated', field: 'dispatch.agent', agent }).catch(() => {})
    const prefs = await readPrefsMap()
    const cwd = req.cwd ?? workspaceSync.getFocusedCwd()
    const preset = readWorkspaceDispatchPreset(prefs, cwd)
    const resolved = resolveDispatchConfig({ config: updated, workspacePreset: preset })
    announceChange(cwd, 0, ['config', 'skills'])
    refreshStatusBar()
    return {
      ok: true,
      defaultAgent: updated.dispatch.agent || agent,
      effectiveAgent: resolved.agent || agent,
      effectiveSource: preset?.agent ? 'workspace-override' : 'global-default',
      workspaceOverrideAgent: preset?.agent ?? null,
    } satisfies AgentSetDefaultResult
  })

  on('flowdeck.chat.send', async (input) => {
    const req = inputOf(input) as ChatSendRequest
    return executeChatSend(req, {
      chatRegistry: deps.chatRegistry,
      workspaces: workspaceSync.getWorkspaces(),
      dataDir: deps.dataDir,
      cliDeps: deps.cliDeps,
    })
  })

  on('flowdeck.orchestration.launch', async (input) => {
    try {
      const req = inputOf(input) as OrchestrationLaunchRequest
      const res = await deps.orchestration.launch(req)
      if (res.ok) {
        log(
          `[rpc] orchestration.launch ok plan=${res.planId ?? '-'} branch=${res.integrationBranch ?? '-'} chat=${res.chatRef ?? '-'} kind=${res.launchKind ?? '-'}`,
        )
        refreshStatusBar()
      } else if (res.status === 'plan_blocked') {
        log(
          `[rpc] orchestration.launch blocked by plan principles plan=${res.planId ?? '-'} blocking=${res.principleChecklist?.blockingCount ?? 0}: ${res.message ?? ''}`,
        )
      } else {
        log(`[rpc] orchestration.launch failed status=${res.status}: ${res.message ?? ''}`)
      }
      return res
    } catch (err) {
      const message = describeError(err)
      log(`[rpc] orchestration.launch threw: ${message}`)
      return {
        ok: false,
        status: 'relay_failed',
        message,
      }
    }
  })

  on('flowdeck.orchestration.snapshot', async (input) => {
    const req = (input ?? {}) as OrchestrationSnapshotRequest
    const snap = await deps.orchestration.snapshot(req)
    deps.onOrchestrationSnapshotRead?.(snap)
    return pack(snap)
  })

  on('flowdeck.orchestration.workerRead', async (input) => {
    const req = input as OrchestrationWorkerReadRequest
    const res = await deps.orchestration.workerRead(req)
    if (res.ok && Array.isArray(res.messages) && res.messages.length > 0) {
      try {
        const wsPath = resolveWorkspacePathForDispatch(req.dispatchId)
        if (wsPath) {
          const [config, prefs] = await Promise.all([configStore.load(), readPrefsMap()])
          const preset = readWorkspaceDispatchPreset(prefs, wsPath)
          if (resolveEffectiveLeanCoding(config, preset).enabled) {
            const tracker = deps.testStateTracker ?? getActiveTestStateTracker()
            if (tracker) {
              const ingested = tracker.ingestWorkerReadMessages(
                wsPath,
                res.messages as unknown as readonly Record<string, unknown>[],
              )
              if (ingested.changed) {
                const hygiene = deps.hygieneService ?? getActiveHygieneService()
                hygiene?.notifyTestStateChanged(wsPath)
              }
            }
          }
        }
      } catch {
        // fail-open: never affect workerRead response
      }
    }
    return pack(res)
  })

  on('flowdeck.orchestration.workerStop', async (input) => {
    const req = input as OrchestrationWorkerActionRequest
    return deps.orchestration.workerStop(req.dispatchId)
  })

  on('flowdeck.orchestration.workerRelease', async (input) => {
    const req = input as OrchestrationWorkerActionRequest
    return deps.orchestration.workerRelease(req.dispatchId)
  })

  on('flowdeck.orchestration.steer', async (input) => {
    const req = inputOf(input) as OrchestrationSteerRequest
    const res = await deps.orchestration.steer(req)
    if (
      req.kind === 'redispatch_assignment'
      || req.kind === 'skill_followup'
      || req.kind === 'pin_coordinator_engine'
      || req.kind === 'handover_coordinator_now'
    ) {
      if (res.ok) {
        log(
          `[rpc] orchestration.steer kind=${req.kind} ok run=${res.runId} mode=${res.mode ?? '-'} ticket=${req.ticketKey ?? '-'}`,
        )
        if (req.kind === 'pin_coordinator_engine' || req.kind === 'handover_coordinator_now') {
          deps.workRouteRuntime.notifyOrchestrationChanged()
          refreshStatusBar()
        }
      } else {
        log(
          `[rpc] orchestration.steer kind=${req.kind} failed status=${res.status} run=${res.runId}: ${res.message ?? ''}`,
        )
      }
    }
    return res
  })

  on('flowdeck.reference.attach', async (input) => {
    const req = asRecord(input) as unknown as ReferenceAttachRequest
    const url = typeof req.url === 'string' ? req.url.trim() : ''
    if (!/^https?:\/\//i.test(url)) {
      return { ok: false, status: 'invalid_url', url, message: 'URL 必须以 http:// 或 https:// 开头' }
    }
    const cwd = req.cwd ?? workspaceSync.getFocusedCwd()
    const hostId = workspaceSync.resolveHostIdForWorkspace(req.workspaceId ?? cwd)
    if (classifyHostKind(hostId) !== 'local') {
      return { ok: false, status: 'remote_host', url, message: `非本机宿主（${String(hostId)}）不支持本机挂载参考链接` }
    }
    const selector = req.workspaceId || (cwd ? `path:${cwd}` : '')
    if (!selector) {
      return { ok: false, status: 'relay_failed', url, message: '缺少目标工作区' }
    }
    const res = await attachReference({ worktreeSelector: selector, url, hostId }, deps.cliDeps)
    return res.ok
      ? { ok: true, status: 'attached', url }
      : { ok: false, status: 'relay_failed', url, message: res.message }
  })

  on('flowdeck.desktop.openChecks', async (input) => {
    const req = (input ?? {}) as OpenChecksRequest
    return openOrcaChecksPanel(
      { orca, workspaces: workspaceSync.getWorkspaces(), focusedWorkspaceId: workspaceSync.getFocusedWorkspaceId() },
      req,
    )
  })

  on('flowdeck.checks.vmDoctor', async (input) => {
    const req = (input ?? {}) as VmEnvDoctorRequest
    const cwd = req.cwd ?? workspaceSync.getFocusedCwd()
    const hostId = workspaceSync.resolveHostIdForWorkspace(cwd)
    const res = await runVmEnvDoctor({ cwd, hostId }, deps.cliDeps)
    if (!res.ok) {
      return {
        ok: false,
        status: res.reason === 'cli_not_found' ? 'unavailable' : 'failed',
        summary: res.message,
      }
    }
    const summary = summarizeVmEnvDoctor(res.result)
    return {
      ok: true,
      status: summary.status,
      summary: summary.summary,
      checks: summary.checks,
      raw: res.result,
    }
  })

  // =========================================================================
  // 3. Unified Config, Smart Routing, Cooldowns, Role Roster & Demand Dispatch
  // =========================================================================
  const handleConfigGet = async (input: unknown) => {
    const req = (input ?? {}) as FlowDeckConfigGetRequest
    const cwd = workspaceSync.getFocusedCwd()
    const hostId = workspaceSync.resolveHostIdForWorkspace(cwd)
    const [config, agentCatalog] = await Promise.all([
      configStore.load(),
      getAgentCatalog({ workspacePath: cwd, hostId, forceRefresh: req.forceRefresh === true }, deps.cliDeps),
    ])
    return { ok: true, config, agentCatalog }
  }

  const handleConfigSet = async (input: unknown) => {
    try {
      const req = inputOf(input) as FlowDeckConfigSetRequest
      const patched = await configStore.patch(req.patch ?? {})
      if (!patched.ok) {
        return { ok: false, error: patched.errors.join('; ') }
      }
      const next = patched.config
      const smartRoutingToggledOff = patched.smartRoutingToggledOff
      await appendFlowDeckEvent(deps.dataDir, {
        event: 'config_updated',
        smartRouting: next.modules.smartRouting,
        smartRoutingToggledOff,
      }).catch(() => {})
      await markPostMigrationConfirmed(runtime)
      const skillsMutated = await reconcileLeanCodingAfterMutation(next, 'config_updated')
      announceChange(
        workspaceSync.getFocusedCwd(),
        0,
        skillsMutated ? ['config', 'routing', 'skills'] : ['config', 'routing'],
      )
      await Promise.resolve(deps.onRoutingUpdated?.('config_updated')).catch(() => {})
      refreshStatusBar()
      return { ok: true, config: next, smartRoutingToggledOff }
    } catch (err) {
      return { ok: false, error: describeError(err) }
    }
  }

  function buildWorkspacePresetEffective(
    config: FlowDeckConfigV1,
    preset: WorkspaceDispatchPresetV1 | null,
  ): WorkspacePresetEffectiveValues {
    const sr = resolveEffectiveSmartRouting(config, preset)
    const lean = resolveEffectiveLeanCodingLevel({ config, workspacePreset: preset })
    const dispatch = resolveDispatchConfig({ config, workspacePreset: preset })
    const leanCodingLevelSource: WorkspacePresetEffectiveValues['leanCodingLevelSource'] =
      lean.levelSource === 'workspace-override'
        ? 'workspace'
        : lean.levelSource === 'global-default'
          ? 'global'
          : 'disabled'
    return {
      smartRouting: sr.enabled,
      smartRoutingSource: sr.scope,
      leanCoding: lean.enabled,
      leanCodingSource: lean.enabledScope,
      leanCodingLevel: lean.level,
      leanCodingLevelSource,
      agent: dispatch.agent,
      agentSource: dispatch.effectiveSource,
      model: dispatch.model,
      effort: dispatch.effort,
      launchSurface: dispatch.launchSurface,
      deliveryMode: dispatch.deliveryMode,
      workspaceIsolation: dispatch.workspaceIsolation,
    }
  }

  on('flowdeck.config.get', handleConfigGet)
  on('flowdeck.config.set', handleConfigSet)

  // W2-6 (#180): 智谱用量 API Key 专用存取。密钥只落 usage-key.json（0600），
  // 响应只带 hasKey 布尔，绝不回传明文，也不进入 flowdeck.config.* 的任何回显。
  on('flowdeck.usageKey.get', async (): Promise<UsageKeyGetResult> => {
    const apiKey = await readUsageKey(deps.dataDir)
    return { ok: true, hasKey: apiKey.length > 0 }
  })

  on('flowdeck.usageKey.set', async (input): Promise<UsageKeySetResult> => {
    const req = inputOf(input) as UsageKeySetRequest
    const raw = typeof req?.key === 'string' ? req.key : null
    const clean = raw ? raw.trim() : ''
    if (typeof raw === 'string' && raw.length > 0 && !clean) {
      return { ok: false, hasKey: (await readUsageKey(deps.dataDir)).length > 0, error: 'invalid_key' }
    }
    if (clean.length > 512) {
      return { ok: false, hasKey: (await readUsageKey(deps.dataDir)).length > 0, error: 'key_too_long' }
    }
    await writeUsageKey(deps.dataDir, clean || null)
    return { ok: true, hasKey: clean.length > 0 }
  })

  on('flowdeck.workspace.preset.get', async (input): Promise<WorkspacePresetGetResult> => {
    const req = (input ?? {}) as WorkspacePresetGetRequest
    const [config, prefs] = await Promise.all([configStore.load(), readPrefsMap()])
    const targetCwd = resolveWorkspacePathFromReq(req)
    if (!targetCwd) {
      return {
        ok: false,
        cwd: '',
        prefKey: '',
        preset: null,
        effective: buildWorkspacePresetEffective(config, null),
        error: '缺少目标工作区目录（cwd）',
      }
    }
    const prefKey = workspacePresetPrefKeyForPath(targetCwd)
    const preset = readWorkspaceDispatchPreset(prefs, targetCwd)
    return {
      ok: true,
      cwd: targetCwd,
      prefKey,
      preset,
      effective: buildWorkspacePresetEffective(config, preset),
    }
  })

  on('flowdeck.workspace.preset.set', async (input): Promise<WorkspacePresetSetResult> => {
    try {
      const req = (inputOf(input) ?? {}) as WorkspacePresetSetRequest
      const [config, prefs] = await Promise.all([configStore.load(), readPrefsMap()])
      const targetCwd = resolveWorkspacePathFromReq(req)
      const prefKey = workspacePresetPrefKeyForPath(targetCwd)
      if (!targetCwd || !prefKey) {
        return {
          ok: false,
          cwd: targetCwd,
          prefKey,
          preset: null,
          deleted: false,
          effective: buildWorkspacePresetEffective(config, null),
          error: '缺少目标工作区目录（cwd）',
        }
      }

      const prev = readWorkspaceDispatchPreset(prefs, targetCwd)
      const patch = (req.patch && typeof req.patch === 'object' ? req.patch : {}) as WorkspaceDispatchPresetPatch
      const next = mergeWorkspaceDispatchPreset(prev, targetCwd, patch)
      const legacyKey = legacyWorkspacePresetPrefKeyForPath(targetCwd)

      if (next === null) {
        const removed = await services.settingsLogs.removePrefs({ key: prefKey })
        if (!removed.ok) {
          return {
            ok: false,
            cwd: targetCwd,
            prefKey,
            preset: prev,
            deleted: false,
            effective: buildWorkspacePresetEffective(config, prev),
            error: removed.error.message,
          }
        }
        if (legacyKey && Object.prototype.hasOwnProperty.call(prefs, legacyKey)) {
          await services.settingsLogs.removePrefs({ key: legacyKey }).catch(() => {})
        }
      } else {
        const saved = await services.settingsLogs.setPrefs({
          key: prefKey,
          value: serializeWorkspaceDispatchPreset(next),
        })
        if (!saved.ok) {
          return {
            ok: false,
            cwd: targetCwd,
            prefKey,
            preset: prev,
            deleted: false,
            effective: buildWorkspacePresetEffective(config, prev),
            error: saved.error.message,
          }
        }
        if (legacyKey && Object.prototype.hasOwnProperty.call(prefs, legacyKey)) {
          await services.settingsLogs.removePrefs({ key: legacyKey }).catch(() => {})
        }
      }

      const deleted = next === null
      const reason = deleted ? 'workspace_preset_removed' : 'workspace_preset_updated'
      const skillsMutated = await reconcileLeanCodingAfterMutation(config, reason)
      announceChange(
        targetCwd,
        0,
        skillsMutated ? ['config', 'routing', 'skills'] : ['config', 'routing'],
      )
      await Promise.resolve(deps.onRoutingUpdated?.(reason)).catch(() => {})
      refreshStatusBar()

      return {
        ok: true,
        cwd: targetCwd,
        prefKey,
        preset: next,
        deleted,
        effective: buildWorkspacePresetEffective(config, next),
      }
    } catch (err) {
      const config = await configStore.load().catch(() => null)
      return {
        ok: false,
        cwd: '',
        prefKey: '',
        preset: null,
        deleted: false,
        effective: config
          ? buildWorkspacePresetEffective(config, null)
          : {
              smartRouting: true,
              smartRoutingSource: 'global',
              leanCoding: false,
              leanCodingSource: 'global',
              leanCodingLevel: 'off',
              leanCodingLevelSource: 'disabled',
              agent: 'claude',
              agentSource: 'fallback',
              model: '',
              effort: '',
              launchSurface: 'auto',
              deliveryMode: 'auto',
              workspaceIsolation: 'current',
            },
        error: describeError(err),
      }
    }
  })

  on('flowdeck.routing.get', handleConfigGet)
  on('flowdeck.routing.set', handleConfigSet)

  on('flowdeck.routing.probe', async (input) => {
    const req = (input ?? {}) as RoutingProbeRequest
    const cwd = workspaceSync.getFocusedCwd()
    const hostId = workspaceSync.resolveHostIdForWorkspace(cwd)
    if (req.forceRefresh) invalidateAgentCatalog(cwd, hostId)
    const agentCatalog = await getAgentCatalog(
      { workspacePath: cwd, hostId, forceRefresh: req.forceRefresh === true },
      deps.cliDeps,
    )
    const recommendedTracks = suggestDefaultTracksFromCatalog(agentCatalog)
    return { ok: true, agentCatalog, recommendedTracks }
  })

  on('flowdeck.routing.autoRecommend', async (input) => {
    try {
      const req = (input ?? {}) as RoutingAutoRecommendRequest
      const cwd = workspaceSync.getFocusedCwd()
      const hostId = workspaceSync.resolveHostIdForWorkspace(cwd)
      const agentCatalog = await getAgentCatalog(
        { workspacePath: cwd, hostId, forceRefresh: req.forceRefresh === true },
        deps.cliDeps,
      )
      const recommendedTracks = suggestDefaultTracksFromCatalog(agentCatalog)
      const patched = await configStore.patch({
        routing: {
          autoInitialized: true,
          tracks: recommendedTracks,
        },
      })
      if (!patched.ok) {
        return { ok: false, error: patched.errors.join('; ') }
      }
      const config = patched.config
      await appendFlowDeckEvent(deps.dataDir, { event: 'config_updated', action: 'auto_recommend' }).catch(() => {})
      announceChange(cwd, 0, ['config', 'routing'])
      await Promise.resolve(deps.onRoutingUpdated?.('auto_recommend')).catch(() => {})
      refreshStatusBar()
      return { ok: true, config, agentCatalog }
    } catch (err) {
      return { ok: false, error: describeError(err) }
    }
  })

  on('flowdeck.routing.health', async (input) => {
    const req = (input ?? {}) as RoutingHealthRequest
    return buildRoutingHealth(req)
  })

  on('flowdeck.cooldown.set', async (input) => {
    const req = asRecord(input) as unknown as CooldownSetRequest
    const config = await configStore.load()
    const sr = await resolveSmartRoutingForCwd(config, req.cwd)
    if (!sr.enabled) {
      const refusal = buildSmartRoutingDisabledRefusal(sr.scope)
      return {
        ok: false,
        disabled: true,
        module: 'smartRouting' as const,
        scope: refusal.scope,
        applied: false,
        entry: null,
        activeCooldownCount: 0,
        message: refusal.message,
      }
    }
    const isManual = req.preset !== undefined || req.reasonKind === 'manual' || typeof req.ttlMs === 'number'
    const res = isManual
      ? await cooldownStore.setCooldown({
          agent: req.agent,
          model: req.model ?? null,
          reasonKind: 'manual',
          scope: req.scope,
          preset: req.preset,
          ttlMs: req.ttlMs,
          message: req.message ?? null,
          source: 'manual',
        })
      : await cooldownStore.setCooldown({
          agent: req.agent,
          model: req.model ?? null,
          failureKind: req.failureKind ?? null,
          detailText: req.detailText ?? null,
          httpStatus: req.httpStatus ?? null,
          resetsAt: req.resetsAt ?? null,
          dispatchId: req.dispatchId ?? null,
          planId: req.planId ?? null,
          message: req.message ?? null,
          source: 'auto_structured',
        })
    if (res.applied) {
      await appendFlowDeckEvent(deps.dataDir, {
        event: 'cooldown_set',
        key: res.entry?.key,
        agent: res.entry?.agent,
        reasonKind: res.entry?.reasonKind,
        source: res.entry?.source,
      }).catch(() => {})
      await Promise.resolve(deps.onCooldownMutated?.('cooldown_set')).catch(() => {})
      refreshStatusBar()
    }
    return res
  })

  on('flowdeck.cooldown.clear', async (input) => {
    const req = asRecord(input) as unknown as CooldownClearRequest
    const config = await configStore.load()
    const sr = await resolveSmartRoutingForCwd(config, req.cwd)
    if (!sr.enabled) {
      const refusal = buildSmartRoutingDisabledRefusal(sr.scope)
      return {
        ok: false,
        disabled: true,
        module: 'smartRouting' as const,
        scope: refusal.scope,
        clearedKeys: [],
        remainingCount: 0,
        message: refusal.message,
      }
    }
    const res = await cooldownStore.clearCooldown({
      key: req.key ?? null,
      agent: req.agent ?? null,
      model: req.model ?? null,
      includeModels: req.includeModels === true,
      all: req.all === true,
    })
    if (res.clearedKeys.length > 0) {
      await appendFlowDeckEvent(deps.dataDir, {
        event: 'cooldown_cleared',
        clearedKeys: res.clearedKeys,
        remainingCount: res.remainingCount,
      }).catch(() => {})
      await Promise.resolve(deps.onCooldownMutated?.('cooldown_clear')).catch(() => {})
      refreshStatusBar()
    }
    return res
  })

  on('flowdeck.roster.search', async (input) => {
    const req = (input ?? {}) as RosterSearchRequest
    const config = await configStore.load()
    const loaded = await promptRegistry.loadRoster({
      config,
      workspaceDir: workspaceSync.getFocusedCwd(),
      forceReload: req.forceReload === true,
    })
    const query = typeof req.query === 'string' ? req.query.trim() : ''
    const division = typeof req.division === 'string' && req.division.trim() ? req.division.trim() : null
    const limit = typeof req.limit === 'number' && req.limit > 0 ? Math.min(500, Math.floor(req.limit)) : 30
    const matched = query
      ? loaded.index.search(query, { ...(division ? { division } : {}), limit }).members
      : loaded.members
          .filter((m) => !division || m.division === division)
          .slice(0, limit)
    return {
      ok: true,
      query,
      division,
      totalCatalogMembers: loaded.members.length,
      divisions: loaded.divisions,
      members: matched.map((m) => promptRegistry.toMemberSummary(m, config)),
      memberSkills: promptRegistry.toMemberSkillSummaries(loaded),
      departmentIndex: loaded.departmentIndex,
    }
  })

  on('flowdeck.roster.detail', async (input) => {
    const req = asRecord(input) as unknown as RosterDetailRequest
    const roleKey = typeof req.roleKey === 'string' ? req.roleKey.trim() : ''
    if (!roleKey) return { ok: false, error: 'roleKey is required' }
    const config = await configStore.load()
    const loaded = await promptRegistry.loadRoster({ config, workspaceDir: workspaceSync.getFocusedCwd() })
    const member =
      loaded.byKey.get(roleKey) ??
      loaded.members.find((m) => m.slug === roleKey) ??
      loaded.memberSkillsByKey.get(roleKey) ??
      loaded.memberSkills.find((m) => m.slug === roleKey)
    if (member) {
      const persona = await promptRegistry.readPersonaMarkdown(member)
      return {
        ok: true,
        member: promptRegistry.toMemberSummary(member, config),
        personaMarkdown: persona.markdown,
      }
    }
    const dept = loaded.departmentIndex.departments.find(
      (d) => d.roleKey === roleKey || d.id === roleKey,
    )
    if (dept) {
      const promptText = buildDepartmentRolePrompt(dept)
      return {
        ok: true,
        member: {
          key: dept.roleKey,
          roleKey: dept.roleKey,
          slug: dept.id,
          name: dept.name,
          division: dept.id,
          description: dept.scopeTerms.join('、'),
          origin: 'department',
          layer: 'department',
          implementation: true,
          recommendedTrack: 'balanced',
          recommendedAgent: config.dispatch.agent || 'claude',
          recommendedModel: config.dispatch.model || 'auto',
          recommendedEffort: config.dispatch.effort || 'auto',
          workspaceIsolation: config.dispatch.workspaceIsolation,
          writeTools: true,
          personaBytes: Buffer.byteLength(promptText, 'utf8'),
        },
        personaMarkdown: promptText,
      }
    }
    return { ok: false, error: `Role not found: ${roleKey}` }
  })

  on('flowdeck.roster.manage', async (input) => {
    try {
      const req = inputOf(input) as RosterManageRequest
      const config = await configStore.load()
      if (req.action === 'list') {
        const loaded = await promptRegistry.loadRoster({ config, workspaceDir: workspaceSync.getFocusedCwd() })
        return { ok: true, sources: config.prompts.sources, totalMembers: loaded.members.length }
      }
      if (req.action === 'reload') {
        const loaded = await promptRegistry.loadRoster({ config, workspaceDir: workspaceSync.getFocusedCwd(), forceReload: true })
        return { ok: true, sources: config.prompts.sources, totalMembers: loaded.members.length }
      }
      if (req.action === 'import') {
        if (!req.path) return { ok: false, error: 'path is required' }
        const imported = await promptRegistry.importSource({
          sourcePath: req.path,
          mode: req.mode === 'link' ? 'link' : 'snapshot',
          namespace: req.namespace,
          label: req.label,
          config,
        })
        if (!imported.ok) return { ok: false, error: imported.error || 'import failed' }
        const nextConfig = await configStore.load()
        const loaded = await promptRegistry.loadRoster({ config: nextConfig, workspaceDir: workspaceSync.getFocusedCwd(), forceReload: true })
        const clsRes = deps.roleClassification
          ? await deps.roleClassification.checkAndDispatch('import').catch(() => null)
          : null
        return {
          ok: true,
          sources: imported.sources ?? nextConfig.prompts.sources,
          totalMembers: loaded.members.length,
          departmentIndex: loaded.departmentIndex,
          memberSkills: promptRegistry.toMemberSkillSummaries(loaded),
          ...(clsRes
            ? {
                classificationDispatched: clsRes.dispatched,
                unclassifiedCount: clsRes.unclassifiedKeys.length,
              }
            : {}),
        }
      }
      if (req.action === 'toggle') {
        if (!req.sourceId) return { ok: false, error: 'sourceId is required' }
        const toggled = await promptRegistry.toggleSource({
          sourceId: req.sourceId,
          enabled: req.enabled !== false,
          config,
        })
        if (!toggled.ok) return { ok: false, error: toggled.error || 'toggle failed' }
        const nextConfig = await configStore.load()
        const loaded = await promptRegistry.loadRoster({ config: nextConfig, workspaceDir: workspaceSync.getFocusedCwd(), forceReload: true })
        return { ok: true, sources: toggled.sources ?? nextConfig.prompts.sources, totalMembers: loaded.members.length }
      }
      if (req.action === 'remove') {
        if (!req.sourceId) return { ok: false, error: 'sourceId is required' }
        const removed = await promptRegistry.removeSource({ sourceId: req.sourceId, config })
        if (!removed.ok) return { ok: false, error: removed.error || 'remove failed' }
        const nextConfig = await configStore.load()
        const loaded = await promptRegistry.loadRoster({ config: nextConfig, workspaceDir: workspaceSync.getFocusedCwd(), forceReload: true })
        return { ok: true, sources: removed.sources ?? nextConfig.prompts.sources, totalMembers: loaded.members.length }
      }
      if (req.action === 'export_override') {
        if (!req.roleKey || typeof req.content !== 'string') {
          return { ok: false, error: 'roleKey and content are required' }
        }
        const exported = await promptRegistry.exportOverride({
          roleKey: req.roleKey,
          content: req.content,
          workspaceDir: workspaceSync.getFocusedCwd(),
        })
        if (!exported.ok) return { ok: false, error: exported.error || 'export_override failed' }
        const loaded = await promptRegistry.loadRoster({ config, workspaceDir: workspaceSync.getFocusedCwd(), forceReload: true })
        const clsRes = deps.roleClassification
          ? await deps.roleClassification.checkAndDispatch('import').catch(() => null)
          : null
        return {
          ok: true,
          sources: config.prompts.sources,
          totalMembers: loaded.members.length,
          departmentIndex: loaded.departmentIndex,
          memberSkills: promptRegistry.toMemberSkillSummaries(loaded),
          ...(clsRes
            ? {
                classificationDispatched: clsRes.dispatched,
                unclassifiedCount: clsRes.unclassifiedKeys.length,
              }
            : {}),
        }
      }
      if (req.action === 'rename_department') {
        if (!req.departmentId || !req.name) {
          return { ok: false, error: 'departmentId and name are required' }
        }
        const cwd = workspaceSync.getFocusedCwd()
        const renamed = await promptRegistry.renameDepartment({
          departmentId: req.departmentId,
          name: req.name,
          config,
          workspaceDir: cwd,
        })
        if (!renamed.ok) return { ok: false, error: renamed.error || 'rename_department failed' }
        const loaded = await promptRegistry.loadRoster({ config, workspaceDir: cwd, forceReload: true })
        await Promise.resolve(deps.onRoutingUpdated?.('department_renamed')).catch(() => {})
        return {
          ok: true,
          sources: config.prompts.sources,
          totalMembers: loaded.members.length,
          departmentIndex: loaded.departmentIndex,
          memberSkills: promptRegistry.toMemberSkillSummaries(loaded),
        }
      }
      if (req.action === 'dissolve_department') {
        if (!req.departmentId) {
          return { ok: false, error: 'departmentId is required' }
        }
        const cwd = workspaceSync.getFocusedCwd()
        const dissolved = await promptRegistry.dissolveDepartment({
          departmentId: req.departmentId,
          config,
          workspaceDir: cwd,
        })
        if (!dissolved.ok) return { ok: false, error: dissolved.error || 'dissolve_department failed' }
        const loaded = await promptRegistry.loadRoster({ config, workspaceDir: cwd, forceReload: true })
        await Promise.resolve(deps.onRoutingUpdated?.('department_dissolved')).catch(() => {})
        return {
          ok: true,
          sources: config.prompts.sources,
          totalMembers: loaded.members.length,
          departmentIndex: loaded.departmentIndex,
          memberSkills: promptRegistry.toMemberSkillSummaries(loaded),
        }
      }
      if (req.action === 'set_department_scope') {
        if (!req.departmentId) {
          return { ok: false, error: 'departmentId is required' }
        }
        if (!Array.isArray(req.scopeTerms) || !Array.isArray(req.scopeTermsEn)) {
          return { ok: false, error: 'scopeTerms and scopeTermsEn are required' }
        }
        const cwd = workspaceSync.getFocusedCwd()
        const scoped = await promptRegistry.setDepartmentScope({
          departmentId: req.departmentId,
          scopeTerms: req.scopeTerms,
          scopeTermsEn: req.scopeTermsEn,
          config,
          workspaceDir: cwd,
        })
        if (!scoped.ok) return { ok: false, error: scoped.error || 'set_department_scope failed' }
        const loaded = await promptRegistry.loadRoster({ config, workspaceDir: cwd, forceReload: true })
        await Promise.resolve(deps.onRoutingUpdated?.('department_scope_updated')).catch(() => {})
        return {
          ok: true,
          sources: config.prompts.sources,
          totalMembers: loaded.members.length,
          departmentIndex: loaded.departmentIndex,
          memberSkills: promptRegistry.toMemberSkillSummaries(loaded),
        }
      }
      if (req.action === 'move_member') {
        if (!req.memberKey) {
          return { ok: false, error: 'memberKey is required' }
        }
        const cwd = workspaceSync.getFocusedCwd()
        const moved = await promptRegistry.moveMemberSkill({
          memberKey: req.memberKey,
          targetDepartmentId: req.targetDepartmentId ?? null,
          config,
          workspaceDir: cwd,
        })
        if (!moved.ok) return { ok: false, error: moved.error || 'move_member failed' }
        const loaded = await promptRegistry.loadRoster({ config, workspaceDir: cwd, forceReload: true })
        await Promise.resolve(deps.onRoutingUpdated?.('department_member_moved')).catch(() => {})
        return {
          ok: true,
          sources: config.prompts.sources,
          totalMembers: loaded.members.length,
          departmentIndex: loaded.departmentIndex,
          memberSkills: promptRegistry.toMemberSkillSummaries(loaded),
        }
      }
      if (req.action === 'classify_roles') {
        const clsRes = deps.roleClassification
          ? await deps.roleClassification.checkAndDispatch('manual')
          : null
        const loaded = await promptRegistry.loadRoster({ config, workspaceDir: workspaceSync.getFocusedCwd(), forceReload: true })
        return {
          ok: true,
          sources: config.prompts.sources,
          totalMembers: loaded.members.length,
          departmentIndex: loaded.departmentIndex,
          memberSkills: promptRegistry.toMemberSkillSummaries(loaded),
          ...(clsRes
            ? {
                classificationDispatched: clsRes.dispatched,
                unclassifiedCount: clsRes.unclassifiedKeys.length,
              }
            : { classificationDispatched: false, unclassifiedCount: 0 }),
        }
      }
      return { ok: false, error: `Unsupported roster.manage action: ${String(req.action)}` }
    } catch (err) {
      return { ok: false, error: describeError(err) }
    }
  })

  on('flowdeck.roster.reload', async () => {
    try {
      const config = await configStore.load()
      const loaded = await promptRegistry.loadRoster({
        config,
        workspaceDir: workspaceSync.getFocusedCwd(),
        forceReload: true,
      })
      return { ok: true, reloaded: true, totalMembers: loaded.members.length }
    } catch (err) {
      return { ok: false, error: describeError(err) }
    }
  })

  on('flowdeck.demand.plan', async (input) => {
    const rawReq = inputOf(input) as DemandPlanRequest
    const req: DemandPlanRequest = {
      ...rawReq,
      ...(isLeanCodingLevel(rawReq?.leanCodingLevel)
        ? { leanCodingLevel: rawReq.leanCodingLevel }
        : { leanCodingLevel: undefined }),
    }
    return pack(await deps.orchestration.planDemand(req, { materialize: false }))
  })

  async function hydrateThinDemandTickets(req: DemandDispatchRequest): Promise<DemandDispatchRequest> {
    if (!Array.isArray(req.tickets) || req.tickets.length !== 1) return req
    const single = req.tickets[0]!
    if (typeof single.body === 'string' && single.body.trim().length > 0) return req
    const cwd = req.cwd ?? workspaceSync.getFocusedCwd()
    const key = typeof single.ticketKey === 'string' ? single.ticketKey.trim().replace(/^#/, '') : ''
    if (!cwd || !key || typeof services?.tickets?.detail !== 'function') return req
    try {
      const detail = await services.tickets.detail({ cwd, key, includeComments: false })
      if (!detail.ok || !detail.data?.ticket) return req
      const rec = detail.data.ticket
      const fullBody = typeof rec.body === 'string' && rec.body.trim().length > 0 ? rec.body : undefined
      const fullTitle = typeof rec.title === 'string' && rec.title.trim().length > 0 ? rec.title : undefined
      const fullUrl = typeof rec.url === 'string' && rec.url.trim().length > 0 ? rec.url : undefined
      const rawLabels = Array.isArray(rec.labels) ? rec.labels : []
      const fullLabels = rawLabels
        .map((item) => {
          if (typeof item === 'string') return item.trim()
          if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
            return (item as { name: string }).name.trim()
          }
          return ''
        })
        .filter((s) => s.length > 0)
      if (!fullBody && !fullUrl && fullLabels.length === 0 && !fullTitle) return req
      return {
        ...req,
        tickets: [{
          ...single,
          ...(fullBody ? { body: fullBody } : {}),
          ...(!single.title?.trim() && fullTitle ? { title: fullTitle } : {}),
          ...(!single.url && fullUrl ? { url: fullUrl } : {}),
          ...((!single.labels || single.labels.length === 0) && fullLabels.length > 0 ? { labels: fullLabels } : {}),
        }],
      }
    } catch {
      return req
    }
  }

  on('flowdeck.demand.dispatch', async (input) => {
    const rawReq = inputOf(input) as DemandDispatchRequest
    const normalizedReq: DemandDispatchRequest = {
      ...rawReq,
      ...(isLeanCodingLevel(rawReq?.leanCodingLevel)
        ? { leanCodingLevel: rawReq.leanCodingLevel }
        : { leanCodingLevel: undefined }),
    }
    const req = await hydrateThinDemandTickets(normalizedReq)
    const plan = await deps.orchestration.planDemand(req, { materialize: false })
    if (!plan.ok) {
      const failRes: DemandDispatchResult = {
        ok: false,
        status: plan.status === 'cycle_detected' ? 'cycle_detected' : plan.status === 'fail_closed_remote' ? 'fail_closed_remote' : 'failed',
        executionPath: plan.executionPath,
        message: plan.message,
      }
      return pack(failRes)
    }

    if (plan.executionPath === 'path_b' && req.tickets.length === 1) {
      const ticket = req.tickets[0]!
      const plannedTask = plan.tasks?.[0]
      const deliveryOpts = await deps.readDeliveryOptions()
      const effectiveIso = plannedTask?.workspaceIsolation ?? ticket.workspaceIsolation ?? req.workspaceIsolation
      const deliv = await executeDelivery(
        orca,
        {
          cwd: req.cwd ?? workspaceSync.getFocusedCwd() ?? undefined,
          workspaceId: req.workspaceId,
          ticketKey: ticket.ticketKey,
          title: ticket.title,
          text: plan.pathBBrief?.markdown || ticket.body || ticket.title,
          agent: ticket.agent ?? plannedTask?.selectedAgent,
          model: ticket.model ?? (plannedTask?.selectedModel !== 'auto' ? plannedTask?.selectedModel : undefined),
          effort: (ticket.effort ?? (plannedTask?.selectedEffort !== 'auto' ? plannedTask?.selectedEffort : undefined)) as DeliverSendRequest['effort'],
          ...(req.surface ? { surface: req.surface } : {}),
          track: ticket.track ?? plannedTask?.track,
          roleKey: ticket.roleKey || plannedTask?.roleKey || undefined,
          ...(effectiveIso ? { workspaceIsolation: effectiveIso } : {}),
          ...(isLeanCodingLevel(req.leanCodingLevel) ? { leanCodingLevel: req.leanCodingLevel } : {}),
          issueUrl: ticket.url,
          autoFocus: req.autoFocus,
          bypassAutoFailover: req.bypassAutoFailover,
          forceBypassConcurrency: req.forceBypassConcurrency,
          clearCooldownBeforeLaunch: req.clearCooldownBeforeLaunch,
          strategy: effectiveIso === 'new-child' ? 'ticket-worktree' : 'auto',
        },
        deliveryOpts,
      )
      const res: DemandDispatchResult = {
        ok: deliv.ok,
        status: deliv.ok
          ? 'dispatched'
          : deliv.status === 'uncertain_halted'
            ? 'uncertain_halted'
            : deliv.confirmRequired
              ? 'requires_confirmation'
              : 'failed',
        executionPath: 'path_b',
        chatRef: deliv.chatRef,
        chatTitle: deliv.chatTitle,
        terminalId: deliv.terminalId,
        workspaceId: deliv.workspaceId,
        launchKind: deliv.launchKind,
        failoverDisclosure: deliv.failoverDisclosure,
        escalatedWorktreeNotice: deliv.escalatedWorktreeNotice ?? plan.escalatedWorktreeNotice ?? null,
        requiresConfirmation: deliv.confirmRequired,
        uncertain: deliv.uncertain,
        attemptedHops: deliv.attemptedHops,
        candidatesStatus: deliv.candidatesStatus,
        message: deliv.detail,
      }
      return pack(res)
    }

    // Path A: Orchestration Coordinator launch
    const launched = await deps.orchestration.launch({
      cwd: req.cwd,
      workspaceId: req.workspaceId,
      objective: req.objective,
      tickets: req.tickets.map((t) => ({
        ticketKey: t.ticketKey,
        title: t.title,
        deps: t.deps ?? t.blockedBy,
        url: t.url,
        ...(t.body ? { body: t.body, summary: t.body } : {}),
        ...(t.labels && t.labels.length > 0 ? { labels: t.labels } : {}),
        ...(t.files && t.files.length > 0 ? { files: t.files } : {}),
        ...(t.declaredChecks !== undefined ? { declaredChecks: t.declaredChecks } : {}),
        ...(t.installDepsCommand ? { installDepsCommand: t.installDepsCommand } : {}),
        ...(typeof t.activeTaskCount === 'number' ? { activeTaskCount: t.activeTaskCount } : {}),
        ...(t.ticketKind ? { ticketKind: t.ticketKind } : {}),
        ...(typeof t.enableWriteTools === 'boolean' ? { enableWriteTools: t.enableWriteTools } : {}),
        agent: t.agent,
        track: t.track,
        roleKey: t.roleKey,
      })),
      ...(req.integrationBranch ? { integrationBranch: req.integrationBranch } : {}),
      ...(req.baseCommit ? { baseCommit: req.baseCommit } : {}),
      ...(req.concurrencyCeiling !== undefined ? { concurrencyCeiling: req.concurrencyCeiling } : {}),
      ...(req.installDepsCommand ? { installDepsCommand: req.installDepsCommand } : {}),
      ...(req.activeTasksByTicket ? { activeTasksByTicket: req.activeTasksByTicket } : {}),
      agent: req.coordinatorAgent,
      model: req.coordinatorModel,
      effort: req.coordinatorEffort as OrchestrationLaunchRequest['effort'],
      workspaceIsolation: req.workspaceIsolation,
      autoFocus: req.autoFocus,
      bypassAutoFailover: req.bypassAutoFailover,
    })
    const res: DemandDispatchResult = {
      ok: launched.ok,
      status: launched.ok
        ? 'launched'
        : launched.status === 'plan_blocked'
          ? 'plan_blocked'
          : launched.status === 'uncertain_halted'
            ? 'uncertain_halted'
            : launched.status === 'requires_confirmation'
              ? 'requires_confirmation'
              : launched.status === 'cycle_detected'
                ? 'cycle_detected'
                : launched.status === 'remote_host'
                  ? 'fail_closed_remote'
                  : 'failed',
      executionPath: 'path_a',
      planId: launched.planId,
      coordinatorPackPath: launched.coordinatorPackPath,
      integrationBranch: launched.integrationBranch,
      baseCommit: launched.baseCommit,
      runJsonPath: launched.runJsonPath,
      principleChecklist: launched.principleChecklist,
      chatRef: launched.chatRef,
      chatTitle: launched.chatTitle,
      workspaceId: launched.workspaceId,
      launchKind: launched.launchKind,
      failoverDisclosure: launched.failoverDisclosure,
      requiresConfirmation: launched.requiresConfirmation,
      uncertain: launched.uncertain,
      message: launched.message,
    }
    return pack(res)
  })

  // =========================================================================
  // 4. Rules Opt-In, Legacy Migration & Coexistence
  // =========================================================================
  on('flowdeck.rules.optIn', async (input) => {
    const req = asRecord(input) as unknown as RulesOptInRequest
    const config = await configStore.load()
    const targetCwd = req.workspacePath || req.cwd || workspaceSync.getFocusedCwd() || ''
    const sr = await resolveSmartRoutingForCwd(config, targetCwd)
    return handleRulesOptIn(
      { ...req, workspacePath: targetCwd },
      { smartRouting: sr.enabled },
    )
  })

  on('flowdeck.rules.leanCoding.status', async (input): Promise<LeanCodingRulesStatusResult> => {
    const req = asRecord(input) as unknown as LeanCodingRulesStatusRequest
    const targetCwd = resolveWorkspacePathFromReq(req)
    const [config, prefs] = await Promise.all([configStore.load(), readPrefsMap()])
    const preset = readWorkspaceDispatchPreset(prefs, targetCwd || null)
    const resolved = resolveEffectiveLeanCodingLevel({ config, workspacePreset: preset })
    const report = await getLeanCodingRulesStatus(targetCwd, resolved.enabled, resolved.level)
    return {
      ok: report.ok,
      status: report.status,
      ...(report.filePath ? { filePath: report.filePath } : {}),
      blockLevel: report.blockLevel,
      effectiveLevel: report.effectiveLevel,
      effectiveEnabled: report.effectiveEnabled,
      ...(report.message ? { message: report.message } : {}),
    }
  })

  on('flowdeck.rules.leanCoding.sync', async (input): Promise<LeanCodingRulesSyncResult> => {
    const req = asRecord(input) as unknown as LeanCodingRulesSyncRequest
    const targetCwd = resolveWorkspacePathFromReq(req)
    const [config, prefs] = await Promise.all([configStore.load(), readPrefsMap()])
    const preset = readWorkspaceDispatchPreset(prefs, targetCwd || null)
    const resolved = resolveEffectiveLeanCodingLevel({ config, workspacePreset: preset })
    const report = await syncLeanCodingRules(targetCwd, resolved.enabled, resolved.level)
    if (report.ok && report.changed && targetCwd) {
      announceChange(targetCwd, 0, ['checks'])
    }
    return {
      ok: report.ok,
      status: report.status,
      ...(report.filePath ? { filePath: report.filePath } : {}),
      blockLevel: report.blockLevel,
      effectiveLevel: report.effectiveLevel,
      effectiveEnabled: report.effectiveEnabled,
      changed: report.changed,
      ...(report.message ? { message: report.message } : {}),
    }
  })

  on('flowdeck.rules.leanCoding.remove', async (input): Promise<LeanCodingRulesRemoveResult> => {
    const req = asRecord(input) as unknown as LeanCodingRulesRemoveRequest
    const targetCwd = resolveWorkspacePathFromReq(req)
    const report = await removeLeanCodingRules(targetCwd)
    if (report.ok && report.changed && targetCwd) {
      announceChange(targetCwd, 0, ['checks'])
    }
    return {
      ok: report.ok,
      status: report.status,
      ...(report.filePath ? { filePath: report.filePath } : {}),
      removed: report.removed,
      ...(report.message ? { message: report.message } : {}),
    }
  })

  on('flowdeck.migration.status', async () => buildMigrationStatus())

  on('flowdeck.migration.dismissCoexistence', async () => {
    const coexistence = deps.dismissCoexistenceForSession
      ? await deps.dismissCoexistenceForSession()
      : null
    if (coexistence) {
      orca.panels.post('flowdeck.migration.updated', { coexistence, at: Date.now() })
    }
    return { ok: true, dismissedForSession: true }
  })

  // =========================================================================
  // 5. Lean Coding L4 Code Hygiene (ADR-0013)
  // =========================================================================
  on('flowdeck.hygiene.get', async (input): Promise<HygieneGetResult> => {
    const req = asRecord(input) as unknown as HygieneGetRequest
    return buildHygieneResponse(req, false)
  })

  on('flowdeck.hygiene.refresh', async (input): Promise<HygieneRefreshResult> => {
    const req = asRecord(input) as unknown as HygieneRefreshRequest
    return buildHygieneResponse(req, true)
  })

  // =========================================================================
  // 6. Navigation Intent & Bidirectional Chunking
  // =========================================================================
  on('flowdeck.intent.ack', async (input) => {
    const rec = asRecord(input)
    const id = typeof rec.id === 'string' ? rec.id : ''
    return { acked: deps.navigationIntent.ack(id), id }
  })

  on('flowdeck.chunk.read', async (input) => {
    try {
      return chunkStore.readChunk(input as { id: string; index: number })
    } catch {
      return null
    }
  })

  on('flowdeck.chunk.begin', async (input) => chunkStore.beginInput(input as { bytes: number }))
  on('flowdeck.chunk.append', async (input) => chunkStore.appendInput(input as { id: string; index: number; text: string }))

  return disposables
}
