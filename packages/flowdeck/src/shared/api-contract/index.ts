/**
 * src/shared/api-contract/index.ts — Single source of truth for Orca FlowDeck v1.0
 * cross-process IPC, engine WEB_ROUTES, and MCP tool contracts.
 *
 * Strictly zero external imports and zero same-layer imports so `gen-contract.mjs`
 * can emit `plugins/flowdeck/src/flowdeck-contract.d.ts` and `plugins/flowdeck/src/protocol.ts`
 * cleanly with SHA-256 provenance verification.
 */

// ---------------------------------------------------------------------------
// 1. Frozen Error Codes & Unified Response Envelope
// ---------------------------------------------------------------------------

export const API_ERROR_CODES = Object.freeze([
  'invalid_input',
  'workspace_not_found',
  'backend_unselected',
  'backend_unsupported',
  'rate_limited',
  'auth_required',
  'conflict',
  'timeout',
  'runtime_unavailable',
  'internal',
] as const)

export type ApiErrorCode = (typeof API_ERROR_CODES)[number]

const API_ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(API_ERROR_CODES)

export function isApiErrorCode(value: unknown): value is ApiErrorCode {
  return typeof value === 'string' && API_ERROR_CODE_SET.has(value)
}

export interface ApiMeta {
  rev?: number
  latencyMs?: number
  degraded?: boolean
}

export interface ApiError {
  code: ApiErrorCode
  message: string
  retryable?: boolean
  detail?: Record<string, unknown>
}

export interface ApiOk<T> {
  ok: true
  data: T
  meta?: ApiMeta
}

export interface ApiErr {
  ok: false
  error: ApiError
}

export type ApiResult<T> = ApiOk<T> | ApiErr

export function apiOk<T>(data: T, meta?: ApiMeta): ApiOk<T> {
  return meta !== undefined ? { ok: true, data, meta } : { ok: true, data }
}

export function apiErr(
  code: ApiErrorCode,
  message: string,
  opts?: { retryable?: boolean; detail?: Record<string, unknown> },
): ApiErr {
  const error: ApiError = { code, message }
  if (opts?.retryable !== undefined) error.retryable = opts.retryable
  if (opts?.detail !== undefined) error.detail = opts.detail
  return { ok: false, error }
}

export const DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE = 'runtime-sqlite-unavailable' as const

// ---------------------------------------------------------------------------
// 2. IPC Discovery File Contract (`<dataDir>/flowdeck-ipc.json`)
// ---------------------------------------------------------------------------

export const DISCOVERY_SCHEMA_VERSION = 1 as const
export const DISCOVERY_FILE_NAME = 'flowdeck-ipc.json' as const

export interface DiscoveryFile {
  schemaVersion: 1
  pid: number
  instanceId: string
  startedAt: number
  host: '127.0.0.1'
  port: number
  token: string
  pluginVersion: string
}

const TOKEN_HEX_64_RE = /^[0-9a-f]{64}$/i

export function isDiscoveryFile(value: unknown): value is DiscoveryFile {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  if (rec.schemaVersion !== DISCOVERY_SCHEMA_VERSION) return false
  if (typeof rec.pid !== 'number' || !Number.isInteger(rec.pid) || rec.pid <= 0) return false
  if (typeof rec.instanceId !== 'string' || rec.instanceId.trim().length === 0) return false
  if (typeof rec.startedAt !== 'number' || !Number.isFinite(rec.startedAt) || rec.startedAt <= 0) return false
  if (rec.host !== '127.0.0.1') return false
  if (typeof rec.port !== 'number' || !Number.isInteger(rec.port) || rec.port < 1 || rec.port > 65535) return false
  if (typeof rec.token !== 'string' || !TOKEN_HEX_64_RE.test(rec.token)) return false
  if (typeof rec.pluginVersion !== 'string' || rec.pluginVersion.trim().length === 0) return false
  return true
}

export interface SidecarUnreachablePayload {
  status: 'unavailable'
  reason: 'sidecar-unreachable'
  message: string
  hints: string[]
}

// ---------------------------------------------------------------------------
// 3. Route Descriptor & Runtime Health Summary
// ---------------------------------------------------------------------------

export type HttpRouteMethod = 'GET' | 'POST'

export interface RouteDescriptor {
  readonly path: string
  readonly method: HttpRouteMethod
}

export interface RuntimeHealthInfo {
  nodeVersion: string
  electronVersion: string | null
  sqliteAvailable: boolean
  sqliteError?: string
  diagnosticCode?: typeof DIAGNOSTIC_RUNTIME_SQLITE_UNAVAILABLE
}

// ---------------------------------------------------------------------------
// 4. Internal IPC Routes & Converged `flowdeck_*` MCP Tool Names (ADR-0010)
// ---------------------------------------------------------------------------

/** 10 unconditional core issue/map/workroute tools (ADR-0010 Q1=A, Q2=A). */
export const IPC_FLOWDECK_CORE_TOOLS = Object.freeze([
  'flowdeck_context',
  'flowdeck_issue_get',
  'flowdeck_map_snapshot',
  'flowdeck_issue_list',
  'flowdeck_issue_create',
  'flowdeck_map_plan_create',
  'flowdeck_map_link',
  'flowdeck_issue_patch',
  'flowdeck_issue_report',
  'flowdeck_work_route',
] as const)

/** 1 conditional runtime failover tool (registered only when `modules.smartRouting === true`). */
export const IPC_FLOWDECK_ROUTING_TOOL = 'flowdeck_routing' as const

/** All 11 converged FlowDeck MCP tools. */
export const IPC_FLOWDECK_TOOLS = Object.freeze([
  ...IPC_FLOWDECK_CORE_TOOLS,
  IPC_FLOWDECK_ROUTING_TOOL,
] as const)

/** Legacy 10 `deck_*` names retained for engine normalization and hook compatibility. */
export const IPC_DECK_TOOLS = Object.freeze([
  'deck_context',
  'deck_issue_get',
  'deck_map_snapshot',
  'deck_issue_list',
  'deck_issue_create',
  'deck_map_plan_create',
  'deck_map_link',
  'deck_issue_patch',
  'deck_issue_report',
  'deck_work_route',
] as const)

export type FlowDeckCoreToolName = (typeof IPC_FLOWDECK_CORE_TOOLS)[number]
export type FlowDeckRoutingToolName = typeof IPC_FLOWDECK_ROUTING_TOOL
export type FlowDeckToolName = (typeof IPC_FLOWDECK_TOOLS)[number]
export type DeckToolName = (typeof IPC_DECK_TOOLS)[number] | FlowDeckCoreToolName

/** Core write tools that must never be auto-retried after IPC disconnect once sent. */
export const IPC_WRITE_FLOWDECK_TOOLS = Object.freeze([
  'flowdeck_issue_create',
  'flowdeck_map_plan_create',
  'flowdeck_issue_patch',
  'flowdeck_map_link',
] as const)

export const IPC_WRITE_DECK_TOOLS = Object.freeze([
  'deck_issue_create',
  'deck_map_plan_create',
  'deck_issue_patch',
  'deck_map_link',
] as const)

export type WriteFlowDeckToolName = (typeof IPC_WRITE_FLOWDECK_TOOLS)[number]
export type WriteDeckToolName = (typeof IPC_WRITE_DECK_TOOLS)[number] | WriteFlowDeckToolName

const WRITE_TOOL_SET: ReadonlySet<string> = new Set<string>([
  ...IPC_WRITE_FLOWDECK_TOOLS,
  ...IPC_WRITE_DECK_TOOLS,
])

const FLOWDECK_TO_ENGINE_TOOL: Readonly<Record<string, string>> = Object.freeze({
  flowdeck_context: 'deck_context',
  flowdeck_issue_get: 'deck_issue_get',
  flowdeck_map_snapshot: 'deck_map_snapshot',
  flowdeck_issue_list: 'deck_issue_list',
  flowdeck_issue_create: 'deck_issue_create',
  flowdeck_map_plan_create: 'deck_map_plan_create',
  flowdeck_map_link: 'deck_map_link',
  flowdeck_issue_patch: 'deck_issue_patch',
  flowdeck_issue_report: 'deck_issue_report',
  flowdeck_work_route: 'deck_work_route',
})

const ENGINE_TO_FLOWDECK_TOOL: Readonly<Record<string, FlowDeckCoreToolName>> = Object.freeze({
  deck_context: 'flowdeck_context',
  deck_issue_get: 'flowdeck_issue_get',
  deck_map_snapshot: 'flowdeck_map_snapshot',
  deck_issue_list: 'flowdeck_issue_list',
  deck_issue_create: 'flowdeck_issue_create',
  deck_map_plan_create: 'flowdeck_map_plan_create',
  deck_map_link: 'flowdeck_map_link',
  deck_issue_patch: 'flowdeck_issue_patch',
  deck_issue_report: 'flowdeck_issue_report',
  deck_work_route: 'flowdeck_work_route',
})

/** Maps `flowdeck_*` to the internal engine tool name (`deck_*`); unknown names pass through. */
export function toEngineDeckToolName(toolName: string): string {
  return FLOWDECK_TO_ENGINE_TOOL[toolName] ?? toolName
}

/** Normalizes both `flowdeck_*` and legacy `deck_*` names (plus optional `mcp__<server>__` prefix) to canonical `flowdeck_*`. */
export function normalizeFlowDeckToolName(toolName: string): string {
  const raw = typeof toolName === 'string' ? toolName.trim() : ''
  if (!raw) return ''
  const stripped = raw.replace(/^mcp__[^_]+(?:_[^_]+)*__/, '')
  return ENGINE_TO_FLOWDECK_TOOL[stripped] ?? stripped
}

/**
 * Returns true if the tool call mutates state and must never be blindly re-sent after IPC disconnect.
 * Per ADR-0010 §1.2, `flowdeck_routing` is read-only for `action === 'health'` and write for `cooldown_set` / `cooldown_clear`.
 */
export function isWriteDeckTool(toolName: string, args?: Record<string, unknown>): toolName is WriteDeckToolName {
  if (toolName === IPC_FLOWDECK_ROUTING_TOOL) {
    const action = typeof args?.action === 'string' ? args.action.trim() : ''
    return action === 'cooldown_set' || action === 'cooldown_clear'
  }
  return WRITE_TOOL_SET.has(toolName)
}

export const isWriteFlowDeckTool = isWriteDeckTool

export const IPC_ROUTES = Object.freeze({
  health: Object.freeze({ path: '/ipc/v1/health', method: 'GET' as const }),
  deckExec: Object.freeze({ path: '/ipc/v1/deck.exec', method: 'POST' as const }),
  routingExec: Object.freeze({ path: '/ipc/v1/routing.exec', method: 'POST' as const }),
} as const satisfies Record<string, RouteDescriptor>)

export type IpcRouteKey = keyof typeof IPC_ROUTES
export type IpcRoutePath = (typeof IPC_ROUTES)[IpcRouteKey]['path']

export interface IpcHealthData {
  pid: number
  instanceId: string
  startedAt: number
  pluginVersion: string
  runtime: RuntimeHealthInfo
}

export interface WorkRouteCallerMeta {
  processSessionId?: string | null
  terminalHandle?: string | null
  paneKey?: string | null
  orcaAgentSessionId?: string | null
  providerSessionId?: string | null
  workspaceId?: string | null
}

export interface IpcDeckExecRequest {
  tool: DeckToolName
  args?: Record<string, unknown>
  cwd?: string
  sessionId?: string
  conversationId?: string
  callerMeta?: WorkRouteCallerMeta
}

export interface IpcDeckExecData {
  content: Array<{ type: 'text'; text: string }>
  structuredContent?: Record<string, unknown>
  isError?: boolean
}

export type FlowDeckRoutingAction = 'health' | 'cooldown_set' | 'cooldown_clear'

export interface IpcRoutingExecRequest {
  action: FlowDeckRoutingAction
  args?: Record<string, unknown>
  cwd?: string
  sessionId?: string
  callerMeta?: WorkRouteCallerMeta
}

export interface IpcRouteMap {
  '/ipc/v1/health': { req: undefined; res: IpcHealthData }
  '/ipc/v1/deck.exec': { req: IpcDeckExecRequest; res: IpcDeckExecData }
  '/ipc/v1/routing.exec': { req: IpcRoutingExecRequest; res: IpcDeckExecData }
}

// ---------------------------------------------------------------------------
// 5. Engine Web/RPC Routes (`/api/v1/<domain>.<action>`, 35 exact routes)
// ---------------------------------------------------------------------------

export const WEB_ROUTES = Object.freeze({
  // Domain 1: Health & runtime diagnostics
  health: Object.freeze({ path: '/api/v1/health', method: 'GET' as const }),

  // Domain 2: Workspaces, backend selection & label colors
  workspaceList: Object.freeze({ path: '/api/v1/workspace.list', method: 'POST' as const }),
  workspaceDetect: Object.freeze({ path: '/api/v1/workspace.detect', method: 'POST' as const }),
  workspaceSelectBackend: Object.freeze({ path: '/api/v1/workspace.selectBackend', method: 'POST' as const }),
  workspaceLabelColorsList: Object.freeze({ path: '/api/v1/workspace.labelColors.list', method: 'POST' as const }),
  workspaceLabelColorsSave: Object.freeze({ path: '/api/v1/workspace.labelColors.save', method: 'POST' as const }),
  workspaceAttention: Object.freeze({ path: '/api/v1/workspace.attention', method: 'POST' as const }),

  // Domain 3: Snapshots, incremental changes, refresh & notifications
  snapshotRead: Object.freeze({ path: '/api/v1/snapshot.read', method: 'POST' as const }),
  snapshotChanges: Object.freeze({ path: '/api/v1/snapshot.changes', method: 'POST' as const }),
  snapshotRefresh: Object.freeze({ path: '/api/v1/snapshot.refresh', method: 'POST' as const }),
  notificationsList: Object.freeze({ path: '/api/v1/notifications.list', method: 'POST' as const }),
  notificationsAck: Object.freeze({ path: '/api/v1/notifications.ack', method: 'POST' as const }),

  // Domain 4: Tickets, Map projection, handover & work route
  ticketsDetail: Object.freeze({ path: '/api/v1/tickets.detail', method: 'POST' as const }),
  ticketsCreate: Object.freeze({ path: '/api/v1/tickets.create', method: 'POST' as const }),
  ticketsPatch: Object.freeze({ path: '/api/v1/tickets.patch', method: 'POST' as const }),
  ticketsComments: Object.freeze({ path: '/api/v1/tickets.comments', method: 'POST' as const }),
  ticketsMapDetail: Object.freeze({ path: '/api/v1/tickets.mapDetail', method: 'POST' as const }),
  ticketsHandover: Object.freeze({ path: '/api/v1/tickets.handover', method: 'POST' as const }),
  ticketsWorkRoute: Object.freeze({ path: '/api/v1/tickets.workRoute', method: 'POST' as const }),

  // Domain 5: Checks & bilingual skills
  checksList: Object.freeze({ path: '/api/v1/checks.list', method: 'POST' as const }),
  checksRun: Object.freeze({ path: '/api/v1/checks.run', method: 'POST' as const }),
  skillsList: Object.freeze({ path: '/api/v1/skills.list', method: 'POST' as const }),
  skillsReadDoc: Object.freeze({ path: '/api/v1/skills.readDoc', method: 'POST' as const }),

  // Domain 6: Local settings, prefs & diagnostic logs
  settingsGet: Object.freeze({ path: '/api/v1/settings.get', method: 'POST' as const }),
  settingsSet: Object.freeze({ path: '/api/v1/settings.set', method: 'POST' as const }),
  prefsGet: Object.freeze({ path: '/api/v1/prefs.get', method: 'POST' as const }),
  prefsSet: Object.freeze({ path: '/api/v1/prefs.set', method: 'POST' as const }),
  prefsRemove: Object.freeze({ path: '/api/v1/prefs.remove', method: 'POST' as const }),
  logsStatus: Object.freeze({ path: '/api/v1/logs.status', method: 'POST' as const }),
  logsExport: Object.freeze({ path: '/api/v1/logs.export', method: 'POST' as const }),
  logsOpenDir: Object.freeze({ path: '/api/v1/logs.openDir', method: 'POST' as const }),
  logsSwitchSet: Object.freeze({ path: '/api/v1/logs.switch.set', method: 'POST' as const }),
  logsClear: Object.freeze({ path: '/api/v1/logs.clear', method: 'POST' as const }),
  logsBatch: Object.freeze({ path: '/api/v1/logs.batch', method: 'POST' as const }),

  // Domain 7: Desktop allowlisted editor open
  desktopOpenFile: Object.freeze({ path: '/api/v1/desktop.openFile', method: 'POST' as const }),
} as const satisfies Record<string, RouteDescriptor>)

export type WebRouteKey = keyof typeof WEB_ROUTES
export type WebRoutePath = (typeof WEB_ROUTES)[WebRouteKey]['path']

export interface WorkspaceScopedRequest {
  cwd: string
}

export interface WebHealthData {
  pluginVersion: string
  instanceId: string
  startedAt: number
  runtime: RuntimeHealthInfo
}

export interface WorkspaceSummaryItem {
  cwd: string
  name: string
  backendId: string | null
  active: boolean
}

export interface WorkspaceListRequest {
  conversationId?: string
  workspaceUris?: string[]
}

export interface WorkspaceListData {
  workspaces: WorkspaceSummaryItem[]
  resolvedCwd: string | null
}

export interface WorkspaceDetectRequest extends WorkspaceScopedRequest {
  force?: boolean
}

export interface WorkspaceDetectData {
  cwd: string
  backendId: string | null
  source: string
  candidates: Array<{ id: string; available: boolean; reason?: string }>
}

export interface WorkspaceSelectBackendRequest extends WorkspaceScopedRequest {
  backendId: string | null
}

export interface WorkspaceSelectBackendData {
  cwd: string
  backendId: string | null
}

export interface LabelColorEntry {
  name: string
  color: string
  description?: string
}

export interface WorkspaceLabelColorsListData {
  cwd: string
  backendId: string | null
  rows: LabelColorEntry[]
}

export interface WorkspaceLabelColorsSaveRequest extends WorkspaceScopedRequest {
  changes: Array<{ name: string; color: string }>
}

export interface WorkspaceLabelColorsSaveData {
  cwd: string
  updated: number
  skipped: number
}

export interface WorkspaceAttentionRequest {
  windowId: string
  cwd: string | null
  visible: boolean
}

export interface WorkspaceAttentionData {
  activeRoots: string[]
  maxActiveRoots: number
}

export interface SnapshotReadRequest extends WorkspaceScopedRequest {
  view?: 'board' | 'maps' | 'summary'
}

export interface SnapshotReadData {
  cwd: string
  backendId: string | null
  rev: number
  snapshot: Record<string, unknown> | null
  updatedAt: number | null
}

export interface SnapshotChangesRequest extends WorkspaceScopedRequest {
  sinceRev: number
  etag?: string
}

export interface SnapshotChangesData {
  cwd: string
  rev: number
  changed: boolean
  etag?: string
  unchanged?: boolean
  full?: boolean
  snapshot?: Record<string, unknown> | null
}

export interface SnapshotRefreshRequest extends WorkspaceScopedRequest {
  reason?: 'manual' | 'focus' | 'write'
  force?: boolean
}

export interface SnapshotRefreshData {
  cwd: string
  accepted: boolean
  rev: number
}

export interface NotificationsListRequest {
  cwd?: string
  limit?: number
}

export interface NotificationsListData {
  items: Array<Record<string, unknown>>
  unreadCount: number
}

export interface NotificationsAckRequest {
  ids?: string[]
  all?: boolean
  cwd?: string
}

export interface NotificationsAckData {
  acknowledged: number
}

export interface TicketsDetailRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  includeComments?: boolean
}

export interface TicketsDetailData {
  ticket: Record<string, unknown>
}

export interface TicketsCreateRequest extends WorkspaceScopedRequest {
  kind: 'map' | 'map-ticket' | 'spec' | 'spec-ticket' | 'bug' | 'issue'
  title: string
  body?: string
  parentKey?: string
  effort?: string
  feature?: string
  label?: string
  labels?: string[]
  blockedBy?: string[]
}

export interface TicketsCreateData {
  key: string
  ticket: Record<string, unknown>
}

export interface TicketsPatchRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  patch: Record<string, unknown>
}

export interface TicketsPatchData {
  key: string
  ticket: Record<string, unknown>
}

export interface TicketsCommentsRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  action: 'list' | 'add'
  body?: string
}

export interface TicketsCommentsData {
  comments: Array<Record<string, unknown>>
}

export type TicketsMapDetailMode = 'projection' | 'live' | 'auto'
export type TicketsMapFeedSource = 'projection' | 'live' | 'snapshot-fallback'

export interface TicketsMapFeedMeta {
  source: TicketsMapFeedSource
  partial?: boolean
  truncated?: boolean
  totalCount?: number
  loadedCount?: number
  stats?: Record<string, unknown>
  stale?: boolean
  fetchedAt?: number
  reason?: string
}

export interface TicketsMapDetailRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  mode?: TicketsMapDetailMode
}

export interface TicketsMapDetailData {
  map: Record<string, unknown>
  children: Array<Record<string, unknown>>
  feedMeta?: TicketsMapFeedMeta
}

export interface TicketsHandoverRequest extends WorkspaceScopedRequest {
  key: string
  effort?: string
  feature?: string
  action: 'read' | 'write'
  note?: string
}

export interface TicketsHandoverData {
  handover: Record<string, unknown> | null
}

export interface TicketsWorkRouteRequest {
  cwd?: string
  includeStale?: boolean
}

export interface TicketsWorkRouteData {
  routes: Array<Record<string, unknown>>
}

export interface ChecksRequest extends WorkspaceScopedRequest {
  lang?: 'zh' | 'en'
  force?: boolean
}

export interface ChecksData {
  cwd: string
  backendId: string | null
  items: Array<Record<string, unknown>>
  passed: number
  total: number
}

export interface SkillsListRequest {
  cwd?: string
  lang?: 'zh' | 'en'
  targetId?: string
  agent?: string
}

export type SkillLang = 'en' | 'zh'
export type SkillInstallStatus = 'missing' | 'ready' | 'outdated' | 'conflict' | 'symlink-blocked'

export type SkillListEntry = {
  name: string
  installed: boolean
  source: 'workspace-claude' | 'workspace-agents' | 'workspace-agent' | 'global-claude' | 'global-agents' | 'global-gemini' | null
  path: string | null
  status: SkillInstallStatus
  installedLang: SkillLang | null
  installedVersion: string | null
  bundledVersion: string
  diffFiles?: string[]
  diffCount?: number
  needsSync?: boolean
  pendingAgents?: string[]
}

export interface SkillsListData {
  skills: Array<Record<string, unknown>>
  lang?: SkillLang
}

export interface SkillsReadDocRequest {
  skillName: string
  cwd?: string
  lang?: 'zh' | 'en' | 'both'
}

export interface SkillsReadDocData {
  skillName: string
  en?: string
  zh?: string
  path?: string
  pathZh?: string
}

export interface SettingsGetData {
  settings: Record<string, unknown>
}

export interface SettingsSetRequest {
  patch: Record<string, unknown>
}

export interface SettingsSetData {
  settings: Record<string, unknown>
}

export interface PrefsGetData {
  prefs: Record<string, string>
}

export interface PrefsSetRequest {
  key: string
  value: string
}

export interface PrefsRemoveRequest {
  key: string
}

export interface LogsStatusData {
  enabled: boolean
  level: string
  logDir: string
  fileCount: number
}

export interface LogsExportRequest {
  cwd?: string
  days?: number
  includeContent?: boolean
}

export interface LogsExportData {
  exportPath: string
  sizeBytes: number
  content?: string
  suggestedName?: string
  contentOmitted?: boolean
}

export interface LogsOpenDirData {
  opened: boolean
  dirPath: string
}

export interface LogsSwitchSetRequest {
  enabled: boolean
}

export interface LogsSwitchSetData {
  ok: boolean
  enabled: boolean
}

export interface LogsClearRequest {
  date?: string
}

export interface LogsClearData {
  ok: boolean
  removed: number
}

export interface LogsBatchRequest {
  entries: Array<Record<string, unknown>>
  droppedCount?: number
}

export interface LogsBatchData {
  ok: boolean
  accepted: number
}

export interface DesktopOpenFileRequest {
  cwd: string
  path: string
}

export interface DesktopOpenFileData {
  opened: boolean
  path: string
}

export interface WebRouteMap {
  '/api/v1/health': { req: undefined; res: WebHealthData }
  '/api/v1/workspace.list': { req: WorkspaceListRequest; res: WorkspaceListData }
  '/api/v1/workspace.detect': { req: WorkspaceDetectRequest; res: WorkspaceDetectData }
  '/api/v1/workspace.selectBackend': { req: WorkspaceSelectBackendRequest; res: WorkspaceSelectBackendData }
  '/api/v1/workspace.labelColors.list': { req: WorkspaceScopedRequest; res: WorkspaceLabelColorsListData }
  '/api/v1/workspace.labelColors.save': { req: WorkspaceLabelColorsSaveRequest; res: WorkspaceLabelColorsSaveData }
  '/api/v1/workspace.attention': { req: WorkspaceAttentionRequest; res: WorkspaceAttentionData }
  '/api/v1/snapshot.read': { req: SnapshotReadRequest; res: SnapshotReadData }
  '/api/v1/snapshot.changes': { req: SnapshotChangesRequest; res: SnapshotChangesData }
  '/api/v1/snapshot.refresh': { req: SnapshotRefreshRequest; res: SnapshotRefreshData }
  '/api/v1/notifications.list': { req: NotificationsListRequest; res: NotificationsListData }
  '/api/v1/notifications.ack': { req: NotificationsAckRequest; res: NotificationsAckData }
  '/api/v1/tickets.detail': { req: TicketsDetailRequest; res: TicketsDetailData }
  '/api/v1/tickets.create': { req: TicketsCreateRequest; res: TicketsCreateData }
  '/api/v1/tickets.patch': { req: TicketsPatchRequest; res: TicketsPatchData }
  '/api/v1/tickets.comments': { req: TicketsCommentsRequest; res: TicketsCommentsData }
  '/api/v1/tickets.mapDetail': { req: TicketsMapDetailRequest; res: TicketsMapDetailData }
  '/api/v1/tickets.handover': { req: TicketsHandoverRequest; res: TicketsHandoverData }
  '/api/v1/tickets.workRoute': { req: TicketsWorkRouteRequest; res: TicketsWorkRouteData }
  '/api/v1/checks.list': { req: ChecksRequest; res: ChecksData }
  '/api/v1/checks.run': { req: ChecksRequest; res: ChecksData }
  '/api/v1/skills.list': { req: SkillsListRequest; res: SkillsListData }
  '/api/v1/skills.readDoc': { req: SkillsReadDocRequest; res: SkillsReadDocData }
  '/api/v1/settings.get': { req: undefined; res: SettingsGetData }
  '/api/v1/settings.set': { req: SettingsSetRequest; res: SettingsSetData }
  '/api/v1/prefs.get': { req: undefined; res: PrefsGetData }
  '/api/v1/prefs.set': { req: PrefsSetRequest; res: PrefsGetData }
  '/api/v1/prefs.remove': { req: PrefsRemoveRequest; res: PrefsGetData }
  '/api/v1/logs.status': { req: undefined; res: LogsStatusData }
  '/api/v1/logs.export': { req: LogsExportRequest; res: LogsExportData }
  '/api/v1/logs.openDir': { req: undefined; res: LogsOpenDirData }
  '/api/v1/logs.switch.set': { req: LogsSwitchSetRequest; res: LogsSwitchSetData }
  '/api/v1/logs.clear': { req: LogsClearRequest; res: LogsClearData }
  '/api/v1/logs.batch': { req: LogsBatchRequest; res: LogsBatchData }
  '/api/v1/desktop.openFile': { req: DesktopOpenFileRequest; res: DesktopOpenFileData }
}
