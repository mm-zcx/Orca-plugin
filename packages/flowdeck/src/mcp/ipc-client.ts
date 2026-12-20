/**
 * src/mcp/ipc-client.ts — Resilient internal loopback IPC client for the FlowDeck thin MCP proxy.
 *
 * Strictly zero domain imports (`mcp-no-domain-import`): imports only Node built-ins,
 * `src/shared/api-contract`, and `src/shared/plugin-data-dir`.
 *
 * Semantics:
 *   1. Two-step PID reuse protection: validate `<dataDir>/flowdeck-ipc.json` -> `process.kill(pid, 0)`
 *      -> `GET /ipc/v1/health` confirming exact `pid` + `instanceId`.
 *   2. 4s exponential backoff (`[150, 300, 600, 1200, 1750]` ms) re-reading discovery on each hop.
 *   3. Write anti-duplication: `isWriteFlowDeckTool(tool, args)` calls (the 4 core write tools, plus
 *      `flowdeck_routing` for `cooldown_set` / `cooldown_clear`; NEVER for `action === 'health'`)
 *      are NEVER retried after the request is sent; disconnect throws `SidecarWriteDisconnectedError`.
 */

import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as os from 'node:os'
import * as path from 'node:path'

import {
  isApiErrorCode,
  isDiscoveryFile,
  isWriteFlowDeckTool,
  IPC_FLOWDECK_ROUTING_TOOL,
  IPC_ROUTES,
  type ApiResult,
  type DiscoveryFile,
  type IpcDeckExecData,
  type IpcDeckExecRequest,
  type IpcHealthData,
  type IpcRoutingExecRequest,
  type SidecarUnreachablePayload,
} from '../shared/api-contract/index.js'
import {
  resolveDiscoveryFilePath,
  resolvePluginDataDir,
  type EnvLookup,
} from '../shared/plugin-data-dir.js'

export const DEFAULT_IPC_BACKOFF_SCHEDULE_MS: readonly number[] = Object.freeze([
  150,
  300,
  600,
  1200,
  1750,
])

export const DEFAULT_MAX_CONNECT_WAIT_MS = 4000
export const DEFAULT_IPC_REQUEST_TIMEOUT_MS = 5 * 60 * 1000
export const DEFAULT_HEALTH_CHECK_TIMEOUT_MS = 800

export class SidecarWriteDisconnectedError extends Error {
  readonly code = 'write_disconnected_after_send' as const
  readonly tool: string
  readonly reason: string

  constructor(tool: string, reason: string, cause?: unknown) {
    super(
      `写操作 ${tool} 请求发出后与 FlowDeck Worker 断开，请先查询确认状态（${reason}；严禁自动重发以防重复副作用）。`,
      cause !== undefined ? { cause } : undefined,
    )
    this.name = 'SidecarWriteDisconnectedError'
    this.tool = tool
    this.reason = reason
  }
}

export class SidecarIpcProtocolError extends Error {
  readonly statusCode?: number

  constructor(message: string, statusCode?: number, cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined)
    this.name = 'SidecarIpcProtocolError'
    this.statusCode = statusCode
  }
}

export interface IpcClientDiagnosticEvent {
  event: string
  message: string
  detail?: Record<string, unknown>
}

export interface ThinMcpIpcClientOptions {
  dataDir?: string
  discoveryFilePath?: string
  env?: EnvLookup | null
  homeDir?: string | null
  backoffScheduleMs?: readonly number[]
  maxConnectWaitMs?: number
  requestTimeoutMs?: number
  healthTimeoutMs?: number
  isProcessAlive?: (pid: number) => boolean
  onDiagnostic?: (entry: IpcClientDiagnosticEvent) => void
}

export type ThinMcpResult<T> = ApiResult<T> | SidecarUnreachablePayload

export interface ThinMcpIpcClient {
  readonly discoveryPath: string
  checkHealth(): Promise<ThinMcpResult<IpcHealthData>>
  execDeckTool(req: IpcDeckExecRequest): Promise<ThinMcpResult<IpcDeckExecData>>
  execRoutingTool(req: IpcRoutingExecRequest): Promise<ThinMcpResult<IpcDeckExecData>>
}

export function isSidecarUnreachablePayload(value: unknown): value is SidecarUnreachablePayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  return rec.status === 'unavailable' && rec.reason === 'sidecar-unreachable'
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

function defaultIsProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | undefined)?.code
    if (code === 'ESRCH') return false
    if (code === 'EPERM') return true
    return false
  }
}

function isPreConnectErrorCode(code: string | undefined): boolean {
  return (
    code === 'ECONNREFUSED' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'EADDRNOTAVAIL' ||
    code === 'ENOENT'
  )
}

interface HttpTransportError {
  readonly connected: boolean
  readonly timedOut: boolean
  readonly code?: string
  readonly message: string
  readonly cause: unknown
}

function makeTransportError(
  connected: boolean,
  timedOut: boolean,
  err: unknown,
): HttpTransportError {
  const e = err as { code?: unknown; message?: unknown } | undefined
  const code = typeof e?.code === 'string' ? e.code : undefined
  const message =
    typeof e?.message === 'string' && e.message.length > 0
      ? e.message
      : String(err)
  return { connected, timedOut, code, message, cause: err }
}

function isHttpTransportError(value: unknown): value is HttpTransportError {
  return (
    value !== null &&
    typeof value === 'object' &&
    'connected' in value &&
    'timedOut' in value &&
    'cause' in value
  )
}

function isValidApiResult(value: unknown): value is ApiResult<unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  if (rec.ok === true) return 'data' in rec
  if (rec.ok === false) {
    const err = rec.error as Record<string, unknown> | undefined
    return (
      Boolean(err) &&
      typeof err === 'object' &&
      isApiErrorCode(err.code) &&
      typeof err.message === 'string'
    )
  }
  return false
}

async function sendLoopbackJsonRequest(opts: {
  discovery: DiscoveryFile
  method: 'GET' | 'POST'
  routePath: string
  body?: unknown
  timeoutMs: number
}): Promise<{ statusCode: number; payload: ApiResult<unknown> }> {
  const payloadText = opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  const payloadBuf = payloadText !== undefined ? Buffer.from(payloadText, 'utf8') : undefined

  const headers: Record<string, string | number> = {
    Authorization: `Bearer ${opts.discovery.token}`,
    Accept: 'application/json',
    Connection: 'close',
  }
  if (payloadBuf !== undefined) {
    headers['Content-Type'] = 'application/json; charset=utf-8'
    headers['Content-Length'] = payloadBuf.length
  }

  const raw = await new Promise<{ statusCode: number; text: string }>((resolve, reject) => {
    let connected = false
    let timedOut = false
    let settled = false

    const fail = (err: unknown) => {
      if (settled) return
      settled = true
      reject(makeTransportError(connected, timedOut, err))
    }

    const req = http.request(
      {
        host: opts.discovery.host,
        port: opts.discovery.port,
        path: opts.routePath,
        method: opts.method,
        headers,
        agent: false,
      },
      (res) => {
        connected = true
        const chunks: Buffer[] = []
        let ended = false

        res.on('data', (chunk: Buffer | string) => {
          chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk)
        })
        res.on('aborted', () => fail(new Error('HTTP 响应流被服务端中止 (aborted)')))
        res.on('error', (err) => fail(err))
        res.on('end', () => {
          ended = true
          if (!res.complete) {
            fail(new Error('HTTP 响应在完整接收前被截断 (premature close)'))
            return
          }
          if (settled) return
          settled = true
          resolve({
            statusCode: res.statusCode ?? 0,
            text: Buffer.concat(chunks).toString('utf8'),
          })
        })
        res.on('close', () => {
          if (!ended && !settled) {
            fail(new Error('HTTP 响应连接在结束前关闭 (premature close)'))
          }
        })
      },
    )

    req.on('socket', (socket) => {
      if (!socket.connecting) {
        connected = true
      } else {
        socket.once('connect', () => {
          connected = true
        })
      }
    })

    req.setTimeout(opts.timeoutMs, () => {
      timedOut = true
      req.destroy(new Error(`内部 IPC 请求超时（${opts.timeoutMs}ms）`))
    })

    req.on('error', (err) => fail(err))

    if (payloadBuf !== undefined) {
      req.end(payloadBuf)
    } else {
      req.end()
    }
  })

  let parsed: unknown
  try {
    parsed = JSON.parse(raw.text)
  } catch (err) {
    throw makeTransportError(true, false, new SidecarIpcProtocolError('FlowDeck Worker 返回了非 JSON 响应', raw.statusCode, err))
  }

  if (!isValidApiResult(parsed)) {
    throw makeTransportError(
      true,
      false,
      new SidecarIpcProtocolError(`FlowDeck Worker 返回了不符合 ApiResult 契约的响应（HTTP ${raw.statusCode}）`, raw.statusCode),
    )
  }

  return { statusCode: raw.statusCode, payload: parsed }
}

function buildSidecarUnreachablePayload(
  discoveryPath: string,
  dataDir: string,
): SidecarUnreachablePayload {
  const resolvedDir = dataDir || path.dirname(discoveryPath)
  const logDirHint = path.join(resolvedDir, 'logs')
  return {
    status: 'unavailable',
    reason: 'sidecar-unreachable',
    message: '在 4 秒建连退避窗口内未能连接到 Orca FlowDeck Worker，请检查插件运行状态。',
    hints: [
      '请在 Orca 中确认 Orca FlowDeck 插件已启用且面板处于激活状态',
      `请确认发现文件是否存在且有效：${discoveryPath}`,
      `请检查诊断日志目录：${logDirHint}`,
    ],
  }
}

export function createThinMcpIpcClient(options: ThinMcpIpcClientOptions = {}): ThinMcpIpcClient {
  const explicitDiscovery = options.discoveryFilePath?.trim() || ''
  const resolvedDataDir =
    options.dataDir?.trim() ||
    (explicitDiscovery ? path.dirname(explicitDiscovery) : '') ||
    resolvePluginDataDir({
      env: options.env ?? process.env,
      homeDir: options.homeDir ?? os.homedir(),
    })

  const discoveryPath = explicitDiscovery || resolveDiscoveryFilePath(resolvedDataDir)
  if (!discoveryPath) {
    throw new Error('创建薄 MCP IPC 客户端失败：无法解析发现文件路径（请提供 dataDir 或 discoveryFilePath）')
  }

  const backoffSchedule = options.backoffScheduleMs ?? DEFAULT_IPC_BACKOFF_SCHEDULE_MS
  const maxConnectWaitMs = Math.max(0, options.maxConnectWaitMs ?? DEFAULT_MAX_CONNECT_WAIT_MS)
  const requestTimeoutMs = Math.max(1, options.requestTimeoutMs ?? DEFAULT_IPC_REQUEST_TIMEOUT_MS)
  const healthTimeoutMs = Math.max(1, options.healthTimeoutMs ?? DEFAULT_HEALTH_CHECK_TIMEOUT_MS)
  const isProcessAlive = options.isProcessAlive ?? defaultIsProcessAlive

  const emitDiagnostic = (entry: IpcClientDiagnosticEvent): void => {
    try {
      options.onDiagnostic?.(entry)
    } catch {
      // Ignore diagnostic callback exceptions
    }
  }

  const readAndValidateDiscovery = async (): Promise<DiscoveryFile | null> => {
    let raw: string
    try {
      raw = await fsp.readFile(discoveryPath, 'utf8')
    } catch {
      return null
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
    } catch {
      return null
    }
    return isDiscoveryFile(parsed) ? parsed : null
  }

  const verifyHealth = async (
    disc: DiscoveryFile,
    timeoutCapMs: number,
  ): Promise<ApiResult<IpcHealthData> | null> => {
    if (!isProcessAlive(disc.pid)) {
      emitDiagnostic({
        event: 'ipc_discovery_stale_pid',
        message: '发现文件对应的进程已不存在（ESRCH），判定陈旧并等待重试',
        detail: { pid: disc.pid, instanceId: disc.instanceId },
      })
      return null
    }

    try {
      const res = await sendLoopbackJsonRequest({
        discovery: disc,
        method: IPC_ROUTES.health.method,
        routePath: IPC_ROUTES.health.path,
        timeoutMs: Math.max(50, Math.min(healthTimeoutMs, timeoutCapMs)),
      })
      if (res.statusCode !== 200 || !res.payload.ok) {
        return null
      }
      const health = res.payload.data as IpcHealthData | undefined
      if (!health || health.pid !== disc.pid || health.instanceId !== disc.instanceId) {
        emitDiagnostic({
          event: 'ipc_health_identity_mismatch',
          message: '健康检查返回的 pid/instanceId 与发现文件不一致，判定陈旧或 PID 复用',
          detail: {
            expectedPid: disc.pid,
            expectedInstanceId: disc.instanceId,
            actualPid: health?.pid ?? null,
            actualInstanceId: health?.instanceId ?? null,
          },
        })
        return null
      }
      return res.payload as ApiResult<IpcHealthData>
    } catch {
      return null
    }
  }

  const runWithConnectBackoff = async <T>(params: {
    routePath: string
    body?: unknown
    allowPostSendRetry: boolean
    toolLabel: string
    healthOnly?: boolean
  }): Promise<ThinMcpResult<T>> => {
    const startMs = Date.now()
    let backoffIndex = 0

    const waitNextBackoff = async (): Promise<boolean> => {
      const elapsed = Date.now() - startMs
      if (backoffIndex >= backoffSchedule.length || elapsed >= maxConnectWaitMs) {
        return false
      }
      const rawDelay = Math.max(0, backoffSchedule[backoffIndex++] ?? 0)
      const remaining = Math.max(0, maxConnectWaitMs - elapsed)
      const delay = Math.min(rawDelay, remaining)
      if (delay > 0) await sleep(delay)
      return true
    }

    while (true) {
      const elapsed = Date.now() - startMs
      const remainingBudget = maxConnectWaitMs > 0 ? Math.max(50, maxConnectWaitMs - elapsed + 50) : healthTimeoutMs

      const disc = await readAndValidateDiscovery()
      if (!disc) {
        if (!(await waitNextBackoff())) {
          return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
        }
        continue
      }

      const healthRes = await verifyHealth(disc, remainingBudget)
      if (!healthRes) {
        if (!(await waitNextBackoff())) {
          return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
        }
        continue
      }

      if (params.healthOnly) {
        return healthRes as unknown as ThinMcpResult<T>
      }

      try {
        const res = await sendLoopbackJsonRequest({
          discovery: disc,
          method: 'POST',
          routePath: params.routePath,
          body: params.body,
          timeoutMs: requestTimeoutMs,
        })

        if ((res.statusCode === 401 || res.statusCode === 403) && params.allowPostSendRetry) {
          if (await waitNextBackoff()) continue
          return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
        }

        return res.payload as ApiResult<T>
      } catch (err) {
        if (isHttpTransportError(err)) {
          if (!err.connected && isPreConnectErrorCode(err.code)) {
            if (await waitNextBackoff()) continue
            return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
          }

          if (!params.allowPostSendRetry) {
            throw new SidecarWriteDisconnectedError(
              params.toolLabel,
              err.timedOut ? `请求超时（${requestTimeoutMs}ms）` : err.message,
              err.cause,
            )
          }

          if (await waitNextBackoff()) continue
          return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
        }

        if (!params.allowPostSendRetry) {
          const msg = err instanceof Error ? err.message : String(err)
          throw new SidecarWriteDisconnectedError(params.toolLabel, msg, err)
        }
        if (await waitNextBackoff()) continue
        return buildSidecarUnreachablePayload(discoveryPath, resolvedDataDir)
      }
    }
  }

  return {
    discoveryPath,

    checkHealth(): Promise<ThinMcpResult<IpcHealthData>> {
      return runWithConnectBackoff<IpcHealthData>({
        routePath: IPC_ROUTES.health.path,
        allowPostSendRetry: true,
        toolLabel: 'health',
        healthOnly: true,
      })
    },

    execDeckTool(req: IpcDeckExecRequest): Promise<ThinMcpResult<IpcDeckExecData>> {
      const isWrite = isWriteFlowDeckTool(req.tool, req.args)
      return runWithConnectBackoff<IpcDeckExecData>({
        routePath: IPC_ROUTES.deckExec.path,
        body: req,
        allowPostSendRetry: !isWrite,
        toolLabel: req.tool,
      })
    },

    execRoutingTool(req: IpcRoutingExecRequest): Promise<ThinMcpResult<IpcDeckExecData>> {
      const isWrite = isWriteFlowDeckTool(IPC_FLOWDECK_ROUTING_TOOL, { action: req.action })
      return runWithConnectBackoff<IpcDeckExecData>({
        routePath: IPC_ROUTES.routingExec.path,
        body: req,
        allowPostSendRetry: !isWrite,
        toolLabel: `${IPC_FLOWDECK_ROUTING_TOOL}(${req.action})`,
      })
    },
  }
}
