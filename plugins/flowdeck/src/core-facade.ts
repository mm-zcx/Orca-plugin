// Typed facade over the prebuilt bundle/core.mjs for Orca FlowDeck v1.0.
import type {
  ApiErr,
  ApiErrorCode,
  ApiMeta,
  ApiOk,
  ApiResult,
  ChecksData,
  ChecksRequest,
  IpcDeckExecData,
  IpcDeckExecRequest,
  IpcRoutingExecRequest,
  LogsBatchData,
  LogsBatchRequest,
  LogsClearData,
  LogsClearRequest,
  LogsExportData,
  LogsExportRequest,
  LogsOpenDirData,
  LogsStatusData,
  LogsSwitchSetData,
  LogsSwitchSetRequest,
  NotificationsAckData,
  NotificationsAckRequest,
  NotificationsListData,
  NotificationsListRequest,
  PrefsGetData,
  PrefsRemoveRequest,
  PrefsSetRequest,
  RuntimeHealthInfo,
  SettingsGetData,
  SettingsSetData,
  SettingsSetRequest,
  SkillsListData,
  SkillsListRequest,
  SkillsReadDocData,
  SkillsReadDocRequest,
  SnapshotChangesData,
  SnapshotChangesRequest,
  SnapshotReadData,
  SnapshotReadRequest,
  SnapshotRefreshData,
  SnapshotRefreshRequest,
  TicketsCommentsData,
  TicketsCommentsRequest,
  TicketsCreateData,
  TicketsCreateRequest,
  TicketsDetailData,
  TicketsDetailRequest,
  TicketsHandoverData,
  TicketsHandoverRequest,
  TicketsMapDetailData,
  TicketsMapDetailRequest,
  TicketsPatchData,
  TicketsPatchRequest,
  TicketsWorkRouteData,
  TicketsWorkRouteRequest,
  WebHealthData,
  WebRouteKey,
  WorkspaceAttentionData,
  WorkspaceAttentionRequest,
  WorkspaceDetectData,
  WorkspaceDetectRequest,
  WorkspaceLabelColorsListData,
  WorkspaceLabelColorsSaveData,
  WorkspaceLabelColorsSaveRequest,
  WorkspaceListData,
  WorkspaceListRequest,
  WorkspaceScopedRequest,
  WorkspaceSelectBackendData,
  WorkspaceSelectBackendRequest,
  WorkRouteCallerMeta,
  WriteDeckToolName,
} from './flowdeck-contract.d.ts'
import type {
  TicketLiveBinding,
  WorkRouteIdleTerminal,
  WorkRouteSnapshotData,
  WorkRouteSnapshotTicket,
} from './orca-types.ts'

export interface CreateDeckCoreOptions {
  readonly pluginRoot: string
  readonly dataDir: string
  readonly pluginVersion: string
  readonly env?: Record<string, string | undefined>
  readonly disableIpc?: boolean
  readonly stderrWrite?: (line: string) => void
  readonly onDeckToolMutated?: (info: { tool: string; cwd: string }) => void
  readonly onWorkRouteMutated?: (info: { cwd: string; tool: string }) => void
  readonly onRoutingExec?: (req: IpcRoutingExecRequest) => Promise<IpcDeckExecData | ApiResult<IpcDeckExecData>>
  readonly realHomeDir?: string
  readonly openLogDir?: (dirPath: string) => Promise<{ opened: boolean }>
}

export interface DeckSnapshotChangesInput {
  readonly backgroundPoll?: boolean
}

export interface DeckCoreServices {
  readonly assembly: DeckCoreAssembly
  readonly health: {
    getHealth(): Promise<ApiResult<WebHealthData>>
  }
  readonly workspace: {
    list(req: WorkspaceListRequest): Promise<ApiResult<WorkspaceListData>>
    detect(req: WorkspaceDetectRequest): Promise<ApiResult<WorkspaceDetectData>>
    selectBackend(req: WorkspaceSelectBackendRequest): Promise<ApiResult<WorkspaceSelectBackendData>>
    listLabelColors(req: WorkspaceScopedRequest): Promise<ApiResult<WorkspaceLabelColorsListData>>
    saveLabelColors(req: WorkspaceLabelColorsSaveRequest): Promise<ApiResult<WorkspaceLabelColorsSaveData>>
    reportAttention(req: WorkspaceAttentionRequest): Promise<ApiResult<WorkspaceAttentionData>>
  }
  readonly snapshot: {
    read(req: SnapshotReadRequest): Promise<ApiResult<SnapshotReadData>>
    changes(req: SnapshotChangesRequest, ctx?: DeckSnapshotChangesInput): Promise<ApiResult<SnapshotChangesData>>
    refresh(req: SnapshotRefreshRequest): Promise<ApiResult<SnapshotRefreshData>>
    listNotifications(req: NotificationsListRequest): Promise<ApiResult<NotificationsListData>>
    ackNotifications(req: NotificationsAckRequest): Promise<ApiResult<NotificationsAckData>>
  }
  readonly tickets: {
    detail(req: TicketsDetailRequest): Promise<ApiResult<TicketsDetailData>>
    create(req: TicketsCreateRequest): Promise<ApiResult<TicketsCreateData>>
    patch(req: TicketsPatchRequest): Promise<ApiResult<TicketsPatchData>>
    comments(req: TicketsCommentsRequest): Promise<ApiResult<TicketsCommentsData>>
    mapDetail(req: TicketsMapDetailRequest): Promise<ApiResult<TicketsMapDetailData>>
    handover(req: TicketsHandoverRequest): Promise<ApiResult<TicketsHandoverData>>
    workRoute(req: TicketsWorkRouteRequest): Promise<ApiResult<TicketsWorkRouteData>>
  }
  readonly checksSkills: {
    listChecks(req: ChecksRequest): Promise<ApiResult<ChecksData>>
    runChecks(req: ChecksRequest): Promise<ApiResult<ChecksData>>
    listSkills(req: SkillsListRequest): Promise<ApiResult<SkillsListData>>
    readSkillDoc(req: SkillsReadDocRequest): Promise<ApiResult<SkillsReadDocData>>
  }
  readonly settingsLogs: {
    getSettings(): Promise<ApiResult<SettingsGetData>>
    setSettings(req: SettingsSetRequest): Promise<ApiResult<SettingsSetData>>
    getPrefs(): Promise<ApiResult<PrefsGetData>>
    setPrefs(req: PrefsSetRequest): Promise<ApiResult<PrefsGetData>>
    removePrefs(req: PrefsRemoveRequest): Promise<ApiResult<PrefsGetData>>
    logsStatus(): Promise<ApiResult<LogsStatusData>>
    logsExport(req: LogsExportRequest): Promise<ApiResult<LogsExportData>>
    logsOpenDir(): Promise<ApiResult<LogsOpenDirData>>
    logsSwitchSet(req: LogsSwitchSetRequest): Promise<ApiResult<LogsSwitchSetData>>
    logsClear(req: LogsClearRequest): Promise<ApiResult<LogsClearData>>
    logsBatch(req: LogsBatchRequest): Promise<ApiResult<LogsBatchData>>
  }
}

export interface DeckLocatedSkill {
  readonly name: string
  readonly path: string
  readonly dir: string
  readonly source: 'workspace-agents' | 'workspace-agent' | 'plugin-bundled' | 'user-plugin' | 'user-global'
}

export interface DeckExecResult {
  status: string
  text: string
  reason?: string
}

export interface DeckCoreIpcServer {
  readonly pid: number
  readonly instanceId: string
  readonly startedAt: number
  readonly host: '127.0.0.1'
  readonly port: number
  readonly pluginVersion: string
  readonly discoveryPath: string
  close(): Promise<void>
}

export interface DeckWorkRouteHostAgent {
  terminalId: string | null
  title?: string | null
  agent?: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done' | string
  stateStartedAt?: number | null
  sessionId?: string | null
  task?: { title?: string | null } | null
  taskTitle?: string | null
}

export interface DeckWorkRouteAgentEvent {
  workspaceId: string | null
  workspaceListId?: string
  paneKey?: string
  terminalId?: string | null
  title?: string | null
  state: 'working' | 'blocked' | 'waiting' | 'done' | string
  receivedAt?: number
  sessionId?: string | null
  mainAgent?: { state?: 'working' | 'blocked' | 'waiting' | 'done' | string; outcome?: string | null; stateStartedAt?: number | null } | null
}

export interface DeckWorkRouteHostWorkspace {
  id: string
  kind?: string
  name: string
  projectId?: string | null
  path: string
  branch?: string | null
  hostId?: string | null
}

export interface DeckResolvedWorkRouteSession {
  sessionKey: string
  level: 1 | 2 | 3
  correlation?: 'single-active'
  terminalId: string | null
  workspaceId: string | null
  paneKey: string | null
  reason: string
}

export interface DeckWorkRouteEngine {
  note(input: Record<string, unknown>): Promise<Record<string, unknown>>
  recordDispatch(input: {
    rootKey?: string | null
    cwd?: string | null
    workspaceId?: string | null
    terminalId?: string | null
    orcaSessionId?: string | null
    sessionKey?: string | null
    ticketKey?: string | null
    agent?: string | null
    title?: string | null
    backend?: string | null
    action?: 'dispatch' | 'worktree'
    at?: number
  }): Promise<{ ok: boolean; recorded: boolean; ticketKey?: string; reason?: string }>
  release(input: Record<string, unknown>): Promise<Record<string, unknown>>
  dismiss(input: { rootKey?: string; cwd?: string | null; focusedWorkspaceId?: string | null; ticketKey: string }): Promise<{
    ok: boolean
    ticketKey: string
    dismissed: boolean
    reason?: string
  }>
  releaseTicket(input: { rootKey?: string; cwd?: string | null; focusedWorkspaceId?: string | null; ticketKey: string }): Promise<{
    ok: boolean
    ticketKey: string
    released: boolean
    releasedCount: number
    blocked?: 'has-work'
    reason?: string
  }>
  markTerminalExited(terminalId: string, at?: number): boolean
  read(input: { rootKey: string; sessionId?: string; at?: number; detail?: string }): Promise<Record<string, unknown>>
  runningLabels(input: { rootKey: string; sessionId?: string; at?: number }): Promise<string[]>
  resolveSessionKey(input: { processSessionId: string; callerMeta?: WorkRouteCallerMeta | null; rootKey: string }): DeckResolvedWorkRouteSession
  bindSession(input: {
    sessionKey: string
    terminalId: string | null
    workspaceId: string | null
    rootKey?: string | null
    source: 'hook' | 'runtime-bind' | 'level1' | 'worktree' | 'session'
    correlation?: 'single-active'
  }): number
  bind(input: {
    ticketKey: string
    terminalId: string | null
    workspaceId: string | null
    sessionKey?: string | null
    agent?: string | null
    title?: string | null
    rootKey?: string | null
    source: 'hook' | 'runtime-bind' | 'level1' | 'worktree' | 'session'
    correlation?: 'single-active'
    at?: number
  }): boolean
  bindReport(input: { ticketKey: string; terminalId: string | null; workspaceId: string | null; agent?: string | null; at?: number }): boolean
  bindFromToolOutput(input: {
    tool: string
    input: unknown
    output: unknown
    terminalId: string | null
    workspaceId: string | null
    agent?: string | null
    at?: number
  }): number
  flushBindings(): Promise<number>
  observeAgents(workspaceId: string, agents: readonly DeckWorkRouteHostAgent[] | null, at?: number): void
  agentEvent(event: DeckWorkRouteAgentEvent, at?: number): void
  syncWorkspaces(list: readonly DeckWorkRouteHostWorkspace[]): Promise<void>
  removeWorkspace(workspaceId: string): void
  touchDeck(terminalId: string | null, at?: number): void
  liveAvailable(workspaceId: string | null): boolean
  agentsOf(workspaceId: string | null): Array<Record<string, unknown>>
  snapshot(input: { rootKey?: string; cwd?: string | null; focusedWorkspaceId?: string | null }): Promise<WorkRouteSnapshotData>
  getTicketLiveBinding(workspaceId: string | null, ticketKey: string): Promise<TicketLiveBinding | null>
  listIdleAgentTerminals(workspaceId: string | null): WorkRouteIdleTerminal[]
  dispose(): void
}

export interface DeckCoreAssembly {
  readonly instanceId: string
  readonly startedAt: number
  readonly runtime: RuntimeHealthInfo
  readonly ports: {
    readonly env: {
      readonly pluginRoot: string
      readonly dataDir: string
      readonly cacheDir: string
      readonly pluginVersion: string
    }
  }
  readonly platform: {
    readonly path: { join(...parts: string[]): string }
    openFolder(dir: string, cwd?: string): Promise<{ ok: boolean; opener?: string; error?: string }>
  }
  readonly skills: {
    readonly probeNames: readonly string[]
    locate(skillName: string, opts?: { cwd?: string }): Promise<DeckLocatedSkill | null>
    getMattSkillProbeNames(): Promise<string[]>
    getChainSkillNames(): Promise<string[]>
    invalidate(detail?: unknown): void
  }
  readonly deckTools: {
    readonly names: readonly string[]
    exec(tool: string, args: Record<string, unknown>, session: { cwd: string; sessionId?: string }): Promise<DeckExecResult>
  }
  readonly snapshotOps: {
    handleRefresh(args: Record<string, unknown>): Promise<unknown>
  }
  readonly ticketOps: unknown
  canonicalKey(raw: string): Promise<string>
  dispose(): Promise<void>
  readonly trackerRegistry: unknown
  readonly snapshotLibrary: unknown
  readonly ledger: unknown
  readonly gate: unknown
  readonly attention: unknown
  readonly notifications: unknown
  readonly settings: unknown
  readonly workspace: unknown
  readonly repoKeys: unknown
  readonly sessionLifecycle: unknown
  readonly issuePage: unknown
  readonly mapTickets: unknown
  readonly checks: unknown
  readonly hostAccess: unknown
  readonly workRoute: DeckWorkRouteEngine
  readonly settingsBus: unknown
  readonly logger: unknown
  readonly logCtx: unknown
}

export interface DeckCoreRuntime {
  readonly assembly: DeckCoreAssembly
  readonly services: DeckCoreServices
  readonly workRoute: DeckWorkRouteEngine
  readonly ipcServer: DeckCoreIpcServer | null
  readonly dataDir: string
  readonly sandboxHomeDir: string
  readonly snapshotRootDir: string
  readonly planCursorRootDir: string
  readStatusBar(req: StatusBarReadRequest): Promise<ApiResult<StatusBarReadData>>
  execDeckTool(req: IpcDeckExecRequest): Promise<ApiResult<IpcDeckExecData>>
  dispose(): Promise<void>
}

export interface StatusBarReadRequest {
  cwd?: string
  forceRefresh?: boolean
}

export interface StatusBarCounts {
  ready: number
  bugs: number
  diagnostics: number
  checksPassed: number
  checksTotal: number
}

export interface StatusBarReadData {
  cwd: string
  workspaceName: string
  backendId: string | null
  counts: StatusBarCounts
  updatedAt: number
  degraded?: boolean
}

export type UrgentTicketCandidate = Pick<
  WorkRouteSnapshotTicket,
  'ticketKey' | 'state' | 'live' | 'workspaceIds' | 'terminalIds' | 'lastActivityAt'
>

export interface FlowDeckCoreModule {
  createDeckCoreRuntime(options: CreateDeckCoreOptions): Promise<DeckCoreRuntime>
  apiOk<T>(data: T, meta?: ApiMeta): ApiOk<T>
  apiErr(code: ApiErrorCode, message: string, opts?: { retryable?: boolean; detail?: Record<string, unknown> }): ApiErr
  isApiErrorCode(value: unknown): value is ApiErrorCode
  isWriteDeckTool(toolName: string, args?: Record<string, unknown>): toolName is WriteDeckToolName
  isWriteFlowDeckTool(toolName: string, args?: Record<string, unknown>): toolName is WriteDeckToolName
  normalizeFlowDeckToolName(toolName: string): string
  toEngineDeckToolName(toolName: string): string
  pickMostUrgentTicket<T extends UrgentTicketCandidate>(
    tickets: readonly T[],
    focusedWorkspaceId: string | null,
    opts?: { requireTerminal?: boolean },
  ): T | null
  ticketKeyFromWorktreeName(name: string | null | undefined, branch: string | null | undefined): string
  onboardingPrefKey?(projectId: unknown, workspacePath?: unknown, os?: unknown): string
  WEB_ROUTES: Record<WebRouteKey, { readonly path: string; readonly method: 'GET' | 'POST' }>
}

export type DeckCoreModule = FlowDeckCoreModule

const MODULE_EXPORTS = [
  'createDeckCoreRuntime',
  'apiOk',
  'apiErr',
  'isApiErrorCode',
  'isWriteDeckTool',
  'isWriteFlowDeckTool',
  'normalizeFlowDeckToolName',
  'toEngineDeckToolName',
  'pickMostUrgentTicket',
  'ticketKeyFromWorktreeName',
] as const

function isFlowDeckCoreModule(value: unknown): value is FlowDeckCoreModule {
  if (!value || typeof value !== 'object') return false
  const mod = value as Record<string, unknown>
  if (!mod.WEB_ROUTES || typeof mod.WEB_ROUTES !== 'object') return false
  return MODULE_EXPORTS.every((name) => typeof mod[name] === 'function')
}

export async function loadFlowDeckCoreModule(): Promise<FlowDeckCoreModule> {
  const loaded: unknown = await import(new URL('../bundle/core.mjs', import.meta.url).href)
  if (!isFlowDeckCoreModule(loaded)) {
    throw new Error('bundle/core.mjs does not export the FlowDeck core API (createDeckCoreRuntime, apiOk, apiErr, WEB_ROUTES)')
  }
  return loaded
}

export const loadDeckCoreModule = loadFlowDeckCoreModule

export async function loadFlowDeckCoreRuntime(options: CreateDeckCoreOptions): Promise<DeckCoreRuntime> {
  const core = await loadFlowDeckCoreModule()
  return await core.createDeckCoreRuntime(options)
}

export const loadDeckCoreRuntime = loadFlowDeckCoreRuntime
