// bundle/core.mjs 的唯一入口：进程内承载引擎，不起 Web 端口、不碰 sidecar_sdk、不装信号处理器。
//
// 数据目录经装配点原生注入（spec §2.2）：快照库落 <dataDir>/snapshots/<wsHash>/<backend>.sqlite，
// plan cursor 落 <dataDir>/deck-plans/<wsHash>/，沙箱家目录落 <dataDir>/home；工作区里不写任何缓存。
// 这三处注入不随 dispose() 撤回：停掉之后还在飞的写也要落在数据目录里。
import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync } from 'node:fs'
import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  IPC_FLOWDECK_CORE_TOOLS,
  IPC_FLOWDECK_ROUTING_TOOL,
  IPC_FLOWDECK_TOOLS,
  isApiErrorCode,
  isWriteDeckTool,
  isWriteFlowDeckTool,
  normalizeFlowDeckToolName,
  toEngineDeckToolName,
  WEB_ROUTES,
  type ApiResult,
  type IpcDeckExecData,
  type IpcDeckExecRequest,
  type IpcRoutingExecRequest,
} from '../shared/api-contract/index.ts'
import {
  createSidecarAssembly,
  type SidecarAssembly,
} from './assembly.ts'
import {
  createSidecarServices,
  type SidecarServices,
} from './services/index.ts'
import {
  startInternalIpcServer,
  type InternalIpcServer,
} from './ipc-server.ts'
import {
  pickMostUrgentTicket,
  ticketKeyFromWorktreeName,
  type WorkRouteEngine,
} from './deck/shell/work-route-engine.ts'
import { workspaceKeyOf } from './refresh/contract/workspace-keys.ts'
import {
  ONBOARDING_STEPS,
  onboardingStageOrder,
  type OnboardingStageId,
  type OnboardingStepDef,
} from '../shared/tracker/guide-steps.ts'
import {
  onboardingPrefKey,
  onboardingProjectPrefKey,
  onboardingWorkspacePrefKey,
} from '../shared/pref-keys.ts'

export {
  WEB_ROUTES,
  IPC_FLOWDECK_CORE_TOOLS,
  IPC_FLOWDECK_ROUTING_TOOL,
  IPC_FLOWDECK_TOOLS,
  ONBOARDING_STEPS,
  onboardingStageOrder,
  onboardingPrefKey,
  onboardingProjectPrefKey,
  onboardingWorkspacePrefKey,
  apiErr,
  apiOk,
  isApiErrorCode,
  isWriteDeckTool,
  isWriteFlowDeckTool,
  normalizeFlowDeckToolName,
  toEngineDeckToolName,
  pickMostUrgentTicket,
  ticketKeyFromWorktreeName,
}
export type { OnboardingStageId, OnboardingStepDef }

export interface CreateDeckCoreOptions {
  readonly pluginRoot: string
  readonly dataDir: string
  readonly pluginVersion: string
  readonly env?: Record<string, string | undefined>
  readonly disableIpc?: boolean
  readonly stderrWrite?: (line: string) => void
  readonly onDeckToolMutated?: (info: { tool: string; cwd: string }) => void
  /** WorkRoute 变更回调（§6.7 / AUD-14 / M22）：`deck_issue_report` 与 4 个写工具成功时触发，前者绝不触发远端快照刷新。 */
  readonly onWorkRouteMutated?: (info: { cwd: string; tool: string }) => void
  /** 真实家目录（§8.2）：用于 WorkRoute 账本一次性只读探测 v0.1 `<realHome>/.dsh/mattskillsdeck/work-path` 存档。 */
  readonly realHomeDir?: string
  /** 可选 `flowdeck_routing` 运行期容灾执行回调，挂接至内部 IPC `/ipc/v1/routing.exec`。 */
  readonly onRoutingExec?: (req: IpcRoutingExecRequest) => Promise<IpcDeckExecData | ApiResult<IpcDeckExecData>>
  // Test/headless only (ORCA_FLOWDECK_DISABLE_OS_OPEN=1); production omits this.
  readonly openLogDir?: (dirPath: string) => Promise<{ opened: boolean }>
}

/** How long dispose() waits for work that entered through the IPC port before it tears the core down. */
const DISPOSE_SETTLE_MS = 600

export interface DeckCoreRuntime {
  readonly assembly: SidecarAssembly
  readonly services: SidecarServices
  readonly workRoute: WorkRouteEngine
  readonly ipcServer: InternalIpcServer | null
  readonly dataDir: string
  readonly sandboxHomeDir: string
  readonly snapshotRootDir: string
  readonly planCursorRootDir: string
  readStatusBar(req: StatusBarReadRequest): Promise<ApiResult<StatusBarReadData>>
  execDeckTool(req: IpcDeckExecRequest): Promise<ApiResult<IpcDeckExecData>>
  dispose(): Promise<void>
}

/**
 * 状态栏计数读取（进程内直调，不是 IPC 契约）：Worker 用它喂 Orca 原生状态栏。
 * v0.1 的 `statusBar.read` 内部 IPC 路由与回执里的旧宿主偏好字段已随内联状态条一起下线（规格 §6.7 / §3.12）。
 */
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

function collectIssueLabels(issue: Record<string, unknown>): Set<string> {
  const out = new Set<string>()
  const raw = issue.labels
  const list = Array.isArray(raw)
    ? raw
    : (raw && typeof raw === 'object' && Array.isArray((raw as { nodes?: unknown[] }).nodes)
        ? (raw as { nodes: unknown[] }).nodes
        : [])

  for (const item of list) {
    if (typeof item === 'string' && item.trim()) {
      out.add(item.trim().toLowerCase())
    } else if (item && typeof item === 'object' && typeof (item as { name?: unknown }).name === 'string') {
      const name = String((item as { name: string }).name).trim().toLowerCase()
      if (name) out.add(name)
    }
  }
  return out
}

function summarizeSnapshotOpenCounts(snapshot: Record<string, unknown> | null): {
  ready: number
  bugs: number
  diagnostics: number
} {
  if (!snapshot) return { ready: 0, bugs: 0, diagnostics: 0 }

  const seen = new Set<string>()
  const openRows: Record<string, unknown>[] = []

  const pushRow = (row: unknown): void => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) return
    const rec = row as Record<string, unknown>
    const state = String(rec.state ?? rec.status ?? 'OPEN').toUpperCase()
    if (state === 'CLOSED') return
    const key = String(rec.effortId ?? '') + ':' + String(rec.key ?? rec.number ?? openRows.length)
    if (seen.has(key)) return
    seen.add(key)
    openRows.push(rec)
  }

  if (Array.isArray(snapshot.issues)) {
    for (const iss of snapshot.issues) pushRow(iss)
  }
  if (Array.isArray(snapshot.maps)) {
    for (const m of snapshot.maps) {
      if (m && typeof m === 'object' && Array.isArray((m as { tickets?: unknown[] }).tickets)) {
        for (const t of (m as { tickets: unknown[] }).tickets) pushRow(t)
      }
    }
  }

  let ready = 0
  let bugs = 0
  let diagnostics = 0

  for (const row of openRows) {
    const labels = collectIssueLabels(row)
    const isBug = labels.has('bug')
    const isDiagnostic = labels.has('needs-triage') || labels.has('needs-info')
    if (isBug) bugs += 1
    if (isDiagnostic) diagnostics += 1
    if (
      labels.has('ready-for-agent')
      || (!isBug && !isDiagnostic && !labels.has('ready-for-human') && !labels.has('wontfix'))
    ) {
      ready += 1
    }
  }

  return { ready, bugs, diagnostics }
}

/**
 * Worker 侧的会话身份（spec §6.6 Level 3）：每个运行时一份，进程号 + 4 字节随机数；
 * 面板经 Worker 发来的调用没带 sessionId 时用它。跨会话的固定常量会让撞单检测失效，禁止回退成常量。
 */
export function createWorkerSessionId(): string {
  return 'orca-worker:' + process.pid + '-' + randomBytes(4).toString('hex')
}

// 引擎的 IPC 处理器在这里组装：上游的 buildIpcHandlers 住在会起 Web 端口的 sidecar-main.ts 里，不能直接引。
function buildIpcHandlers(
  assembly: SidecarAssembly,
  services: SidecarServices,
  workerSessionId: string,
  onDeckToolMutated?: (info: { tool: string; cwd: string }) => void,
  onWorkRouteMutated?: (info: { cwd: string; tool: string }) => void,
  isDisposed: () => boolean = () => false,
  stderrWrite: (line: string) => void = (line) => process.stderr.write(line),
) {
  return {
    health: () => assembly.runtime,

    async deckExec(req: IpcDeckExecRequest): Promise<IpcDeckExecData> {
      const rawCwd = typeof req.cwd === 'string' ? req.cwd.trim() : ''
      const canonicalCwd = rawCwd ? await assembly.canonicalKey(rawCwd).catch(() => rawCwd) : ''
      const rootKey = canonicalCwd ? workspaceKeyOf(canonicalCwd) : ''
      const processSessionId =
        (typeof req.callerMeta?.processSessionId === 'string' && req.callerMeta.processSessionId.trim()) ||
        (typeof req.sessionId === 'string' && req.sessionId.trim()) ||
        workerSessionId
      const resolvedSession = assembly.workRoute.resolveSessionKey({
        processSessionId,
        callerMeta: req.callerMeta ?? null,
        rootKey,
      })

      const engineTool = toEngineDeckToolName(req.tool)
      const canonicalTool = normalizeFlowDeckToolName(req.tool)
      const res = await assembly.deckTools.exec(engineTool, req.args ?? {}, {
        cwd: req.cwd ?? '',
        sessionId: resolvedSession.sessionKey,
      })
      // A write that outlived the teardown budget must not start a refresh that lands outside dataDir.
      if (!isDisposed() && (res.status === 'ok' || res.status === 'partial')) {
        if (isWriteDeckTool(canonicalTool)) {
          if (canonicalCwd) {
            try {
              const refRes = (await assembly.snapshotOps?.handleRefresh({
                cwd: canonicalCwd,
                force: true,
                reason: 'write',
              })) as { ok?: boolean; error?: string } | null | undefined
              if (refRes && refRes.ok === false) {
                stderrWrite(
                  `[flowdeck] post-write snapshot refresh failed (${canonicalTool}): ${refRes.error || 'unknown'}\n`,
                )
              }
            } catch (err) {
              stderrWrite(
                `[flowdeck] post-write snapshot refresh error (${canonicalTool}): ${err instanceof Error ? err.message : String(err)}\n`,
              )
            }
            try {
              onDeckToolMutated?.({ tool: canonicalTool, cwd: canonicalCwd })
            } catch {
              // 监听方异常同样不能改写已成功执行的写工具回包
            }
            if (res.status === 'ok') {
              try {
                onWorkRouteMutated?.({ tool: canonicalTool, cwd: canonicalCwd })
              } catch {
                // 监听方异常不掩盖已成功执行的写工具回包
              }
            }
          }
        } else if (canonicalTool === 'flowdeck_issue_report') {
          // flowdeck_issue_report 只更新 WorkRoute 与状态栏，绝不触发远端快照刷新或 onDeckToolMutated。
          if (canonicalCwd) {
            try {
              onWorkRouteMutated?.({ tool: canonicalTool, cwd: canonicalCwd })
            } catch {
              // 监听方异常不掩盖已成功执行的工具回包
            }
          }
        }
      }
      const rawData = (res as { data?: unknown }).data
      const summary = typeof res.text === 'string' ? res.text : ''
      let text = summary
      if (rawData !== undefined && rawData !== null) {
        const dataJson = JSON.stringify(rawData, null, 2)
        text = summary ? `${summary}\n\n${dataJson}` : dataJson
      }
      if (!text) {
        text = JSON.stringify(res)
      }
      return {
        content: [{ type: 'text', text }],
        structuredContent: res as unknown as Record<string, unknown>,
      }
    },

    async statusBarRead(req: StatusBarReadRequest): Promise<StatusBarReadData> {
      const rawCwd = typeof req.cwd === 'string' ? req.cwd.trim() : ''
      const cwd = rawCwd ? await assembly.canonicalKey(rawCwd).catch(() => rawCwd) : ''

      if (!cwd || !existsSync(cwd)) {
        return {
          cwd: '',
          workspaceName: '',
          backendId: null,
          counts: {
            ready: 0,
            bugs: 0,
            diagnostics: 0,
            checksPassed: 0,
            checksTotal: 0,
          },
          updatedAt: Date.now(),
        }
      }

      let degraded = !assembly.runtime.sqliteAvailable
      if (req.forceRefresh === true && assembly.runtime.sqliteAvailable) {
        await services.snapshot.refresh({ cwd, force: true, reason: 'manual' }).catch(() => {
          degraded = true
        })
      }

      const [snapRes, checksRes] = await Promise.all([
        services.snapshot.read({ cwd }).catch(() => null),
        (req.forceRefresh === true
          ? services.checksSkills.runChecks({ cwd, force: true })
          : services.checksSkills.listChecks({ cwd })
        ).catch(() => null),
      ])

      let backendId: string | null = null
      let issueCounts = { ready: 0, bugs: 0, diagnostics: 0 }
      let updatedAt = Date.now()

      if (snapRes && snapRes.ok) {
        backendId = snapRes.data.backendId
        issueCounts = summarizeSnapshotOpenCounts(snapRes.data.snapshot)
        if (typeof snapRes.data.updatedAt === 'number' && snapRes.data.updatedAt > 0) {
          updatedAt = snapRes.data.updatedAt
        }
        if (snapRes.meta?.degraded) degraded = true
      } else {
        degraded = true
      }

      let checksPassed = 0
      let checksTotal = 0
      if (checksRes && checksRes.ok) {
        checksPassed = checksRes.data.passed
        checksTotal = checksRes.data.total
        if (!backendId && checksRes.data.backendId) {
          backendId = checksRes.data.backendId
        }
      } else {
        degraded = true
      }

      const counts: StatusBarCounts = {
        ready: issueCounts.ready,
        bugs: issueCounts.bugs,
        diagnostics: issueCounts.diagnostics,
        checksPassed,
        checksTotal,
      }

      return {
        cwd,
        workspaceName: path.basename(cwd) || cwd,
        backendId,
        counts,
        updatedAt,
        ...(degraded ? { degraded: true } : {}),
      }
    },
  }
}

function refusedDisposed(): Promise<never> {
  return Promise.reject(new Error('deck core is disposed'))
}

// Every handler call is registered until it settles, so dispose() can tell whether any is still running.
function createCallTracker(): { run: <T>(fn: () => Promise<T>) => Promise<T>; idle: () => Promise<boolean>; size: () => number } {
  const inFlight = new Set<Promise<unknown>>()
  return {
    run<T>(fn: () => Promise<T>): Promise<T> {
      const pending = fn().finally(() => {
        inFlight.delete(pending)
      })
      inFlight.add(pending)
      return pending
    },
    idle(): Promise<boolean> {
      if (inFlight.size === 0) return Promise.resolve(true)
      return new Promise<boolean>((resolve) => {
        const timer = setTimeout(() => resolve(false), DISPOSE_SETTLE_MS)
        timer.unref?.()
        void Promise.allSettled([...inFlight]).then(() => {
          clearTimeout(timer)
          resolve(true)
        })
      })
    },
    size: () => inFlight.size,
  }
}

async function asApiResult<T>(fn: () => Promise<T>): Promise<ApiResult<T>> {
  try {
    return apiOk(await fn())
  } catch (err) {
    return apiErr('internal', err instanceof Error ? err.message : String(err))
  }
}

export async function createDeckCoreRuntime(options: CreateDeckCoreOptions): Promise<DeckCoreRuntime> {
  const pluginRoot = path.resolve(options.pluginRoot)
  const dataDir = path.resolve(options.dataDir)
  const sandboxHomeDir = path.join(dataDir, 'home')
  const snapshotRootDir = path.join(dataDir, 'snapshots')
  const planCursorRootDir = path.join(dataDir, 'deck-plans')
  mkdirSync(sandboxHomeDir, { recursive: true })
  mkdirSync(snapshotRootDir, { recursive: true })
  mkdirSync(planCursorRootDir, { recursive: true })

  const stderrWrite = options.stderrWrite ?? ((line: string) => process.stderr.write(line))
  const assembly = await createSidecarAssembly({
    pluginRoot,
    dataDir,
    homeDir: sandboxHomeDir,
    ...(options.realHomeDir ? { realHomeDir: options.realHomeDir } : {}),
    snapshotRootDir,
    planCursorDir: planCursorRootDir,
    pluginVersion: options.pluginVersion,
    env: options.env,
    stderrWrite,
  })

  const services = createSidecarServices(assembly, {
    ...(options.openLogDir ? { settingsLogs: { openLogDir: options.openLogDir } } : {}),
  })

  let disposed = false
  const calls = createCallTracker()
  // A call that arrives after dispose() started is refused instead of tracked, so it cannot outlive the teardown budget.
  const guard = <T>(fn: () => Promise<T>): Promise<T> => (disposed ? refusedDisposed() : calls.run(fn))
  const handlers = buildIpcHandlers(
    assembly,
    services,
    createWorkerSessionId(),
    options.onDeckToolMutated,
    options.onWorkRouteMutated,
    () => disposed,
    stderrWrite,
  )

  let ipcServer: InternalIpcServer | null = null
  if (options.disableIpc !== true) {
    try {
      ipcServer = await startInternalIpcServer({
        dataDir,
        pluginVersion: options.pluginVersion,
        // The socket may drop before a handler finishes, so the server's own close() says nothing about running work.
        handlers: {
          health: handlers.health,
          deckExec: (req) => guard(() => handlers.deckExec(req)),
          ...(options.onRoutingExec ? { routingExec: (req) => guard(() => options.onRoutingExec!(req)) } : {}),
        },
        stderrWrite,
      })
    } catch (err) {
      disposed = true
      await assembly.dispose().catch(() => {})
      throw err
    }
  }

  // Closes the IPC port, waits (bounded by DISPOSE_SETTLE_MS) for in-flight handler calls, then tears the
  // assembly down. Calls that outlived the budget keep running against the data directory: the injection
  // above is never withdrawn, so a late write can only land under dataDir, never in the workspace.
  const dispose = async (): Promise<void> => {
    if (disposed) return
    disposed = true
    await ipcServer?.close().catch(() => {})
    await calls.idle()
    await assembly.dispose().catch(() => {})
  }

  return {
    assembly,
    services,
    workRoute: assembly.workRoute,
    ipcServer,
    dataDir,
    sandboxHomeDir,
    snapshotRootDir,
    planCursorRootDir,
    readStatusBar: (req) => asApiResult(() => guard(() => handlers.statusBarRead(req))),
    execDeckTool: (req) => asApiResult(() => guard(() => handlers.deckExec(req))),
    dispose,
  }
}
