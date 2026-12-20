/**
 * src/server/http/ipc-server.ts —— 唯一 Sidecar 守护进程的独立内部 IPC HTTP 服务端
 *
 * 为什么单独起一条 `127.0.0.1:0` 服务而不复用 `SidecarApp` 端口：
 *   1. `SidecarApp` 仅服务右侧辅助面板的 Web 视图且不透传请求头/流控制；MCP 工具转发必须拥有
 *      独立鉴权、独立超时与防重绑定边界，绝不混用 Web 令牌（ADR 20261209 §2.1）。
 *      v0.2 §6.7 起只有 `GET /ipc/v1/health` 与 `POST /ipc/v1/deck.exec` 两条路由；
 *      v0.1 的状态条读取与偏好读写两条路由已下线（改由 Worker 进程内直调 runtime 与偏好服务）。
 *   2. 监听就绪后将 `{ pid, instanceId, startedAt, host, port, token, pluginVersion }` 原子写入
 *      `${dataDir}/sidecar-ipc.json`；优雅退出时先关服务再核对磁盘 `instanceId === 自身`，
 *      避免旧进程晚退误删新拉起实例的发现文件。
 *   3. 256 位 Bearer 令牌仅存于内存与 `0o600` 发现文件，任何诊断日志与错误响应中严禁出现令牌原文。
 */

import * as crypto from 'node:crypto'
import * as fsp from 'node:fs/promises'
import * as http from 'node:http'
import * as path from 'node:path'

import {
  apiErr,
  apiOk,
  DISCOVERY_SCHEMA_VERSION,
  IPC_ROUTES,
  type ApiErrorCode,
  type ApiResult,
  type DiscoveryFile,
  type IpcDeckExecData,
  type IpcDeckExecRequest,
  type IpcHealthData,
  type IpcRoutingExecRequest,
  type RuntimeHealthInfo,
} from '../shared/api-contract/index.js'
import { resolveDiscoveryFilePath } from '../shared/plugin-data-dir.js'

const DEFAULT_PLUGIN_VERSION = '1.0.0'
const DEFAULT_MAX_BODY_BYTES = 16 * 1024 * 1024
const DEFAULT_REQUEST_TIMEOUT_MS = 5 * 60 * 1000
const WINDOWS_RENAME_RETRY_DELAYS_MS = [20, 30, 40, 50, 50] as const
const LOOPBACK_HOST_HEADER_RE = /^(127\.0\.0\.1|localhost)(?::(\d{1,5}))?$/i

export type IpcHandlerReturn<T> = T | ApiResult<T>

export interface InternalIpcHandlers {
  /** 运行时自检回调（返回 Node/Electron 版本与内置 SQLite 可用性摘要）。 */
  health?: () => Promise<RuntimeHealthInfo> | RuntimeHealthInfo
  /** 10 个核心工单/地图/WorkRoute 工具统一转发执行回调（自动兼容 `flowdeck_*` 与 `deck_*`）。 */
  deckExec: (
    req: IpcDeckExecRequest,
  ) => Promise<IpcHandlerReturn<IpcDeckExecData>> | IpcHandlerReturn<IpcDeckExecData>
  /** 可选 `flowdeck_routing` 运行期容灾转发回调（`/ipc/v1/routing.exec`）。 */
  routingExec?: (
    req: IpcRoutingExecRequest,
  ) => Promise<IpcHandlerReturn<IpcDeckExecData>> | IpcHandlerReturn<IpcDeckExecData>
}

export interface IpcDiagnosticEvent {
  event: string
  level: 'info' | 'warn' | 'error'
  message: string
  detail?: Record<string, unknown>
}

export interface InternalIpcServerOptions {
  /** 插件持久化数据根目录（`${PLUGIN_DATA}`），发现文件写入 `${dataDir}/sidecar-ipc.json`。 */
  dataDir: string
  /** 插件版本号（默认 `2.0.0`）。 */
  pluginVersion?: string
  /** 2 条精确路径路由回调集合（health 与 deck.exec）。 */
  handlers: InternalIpcHandlers
  /** 单次 JSON 请求体最大字节数（默认 16 MiB）。 */
  maxBodyBytes?: number
  /** 服务端单次请求超时（毫秒，默认 5 分钟对齐 TOOL_TIMEOUT_MS）。 */
  requestTimeoutMs?: number
  /** 可选结构化诊断事件回调（所有字段均保证不含令牌原文）。 */
  onDiagnostic?: (entry: IpcDiagnosticEvent) => void
  /** 可选 stderr 文本输出回调。 */
  stderrWrite?: (line: string) => void
}

export interface InternalIpcServer {
  readonly pid: number
  readonly instanceId: string
  readonly startedAt: number
  readonly host: '127.0.0.1'
  readonly port: number
  readonly token: string
  readonly pluginVersion: string
  readonly discoveryPath: string
  readonly discovery: DiscoveryFile
  close(): Promise<void>
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms)
    timer.unref?.()
  })
}

/**
 * 校验 HTTP `Host` 头是否严格属于本机回环地址（`127.0.0.1[:port]` 或 `localhost[:port]`），
 * 防止外部网页通过 DNS Rebinding 攻击访问本地 Sidecar IPC 端口。
 */
export function isAllowedLoopbackHostHeader(hostHeader: string | undefined): boolean {
  if (typeof hostHeader !== 'string') return false
  const trimmed = hostHeader.trim()
  const match = LOOPBACK_HOST_HEADER_RE.exec(trimmed)
  if (!match) return false
  if (match[2] !== undefined) {
    const port = Number(match[2])
    if (!Number.isInteger(port) || port < 1 || port > 65535) return false
  }
  return true
}

/**
 * 使用恒定时间比对校验 `Authorization: Bearer <token>` 请求头；
 * 长度不同在进入 `crypto.timingSafeEqual` 前先判拒，防止抛出异常或泄露长度时序。
 */
export function verifyTimingSafeBearer(authHeader: string | undefined, expectedToken: string): boolean {
  if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return false
  const presented = authHeader.slice('Bearer '.length)
  if (presented.length === 0) return false
  const gotBuf = Buffer.from(presented, 'utf8')
  const expectedBuf = Buffer.from(expectedToken, 'utf8')
  if (gotBuf.length !== expectedBuf.length) return false
  return crypto.timingSafeEqual(gotBuf, expectedBuf)
}

function mapErrorCodeToHttpStatus(code: ApiErrorCode): number {
  switch (code) {
    case 'invalid_input':
    case 'backend_unselected':
    case 'backend_unsupported':
      return 400
    case 'auth_required':
      return 401
    case 'workspace_not_found':
      return 404
    case 'conflict':
      return 409
    case 'rate_limited':
      return 429
    case 'runtime_unavailable':
      return 503
    case 'timeout':
      return 504
    case 'internal':
    default:
      return 500
  }
}

function isApiResultEnvelope<T>(value: unknown): value is ApiResult<T> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const rec = value as Record<string, unknown>
  if (rec.ok === true) return 'data' in rec
  if (rec.ok === false) return 'error' in rec
  return false
}

function sendJson(res: http.ServerResponse, statusCode: number, payload: ApiResult<unknown>): void {
  if (res.writableEnded) return
  const body = JSON.stringify(payload)
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

class RequestBodyError extends Error {
  readonly statusCode: number
  constructor(statusCode: number, message: string) {
    super(message)
    this.statusCode = statusCode
  }
}

async function readOptionalJsonObject(
  req: http.IncomingMessage,
  maxBodyBytes: number,
  allowEmpty: boolean,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let totalBytes = 0

  await new Promise<void>((resolve, reject) => {
    req.on('data', (chunk: Buffer | string) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk
      totalBytes += buf.length
      if (totalBytes > maxBodyBytes) {
        req.destroy()
        reject(new RequestBodyError(413, `请求体超过大小上限（${maxBodyBytes} 字节）`))
        return
      }
      chunks.push(buf)
    })
    req.on('end', () => resolve())
    req.on('error', (err) => reject(err))
  })

  if (totalBytes === 0) {
    if (allowEmpty) return {}
    throw new RequestBodyError(400, '请求体不能为空，期望 JSON 对象')
  }

  let parsed: unknown
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new RequestBodyError(400, '请求体不是合法的 JSON 格式')
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new RequestBodyError(400, '请求体必须是 JSON 对象')
  }
  return parsed as Record<string, unknown>
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function validateDeckExecBody(raw: Record<string, unknown>): IpcDeckExecRequest {
  if (typeof raw.tool !== 'string' || raw.tool.trim().length === 0) {
    throw new RequestBodyError(400, 'deck.exec 请求必须提供非空字符串 tool')
  }
  if (raw.args !== undefined && !isPlainRecord(raw.args)) {
    throw new RequestBodyError(400, 'deck.exec 的 args 字段若提供必须是 JSON 对象')
  }
  if (raw.cwd !== undefined && typeof raw.cwd !== 'string') {
    throw new RequestBodyError(400, 'deck.exec 的 cwd 字段必须是字符串')
  }
  if (raw.sessionId !== undefined && typeof raw.sessionId !== 'string') {
    throw new RequestBodyError(400, 'deck.exec 的 sessionId 字段必须是字符串')
  }
  if (raw.conversationId !== undefined && typeof raw.conversationId !== 'string') {
    throw new RequestBodyError(400, 'deck.exec 的 conversationId 字段必须是字符串')
  }
  if (raw.callerMeta !== undefined) {
    if (!isPlainRecord(raw.callerMeta)) {
      throw new RequestBodyError(400, 'deck.exec 的 callerMeta 字段若提供必须是 JSON 对象')
    }
    const meta = raw.callerMeta
    for (const field of ['processSessionId', 'terminalHandle', 'paneKey', 'orcaAgentSessionId', 'providerSessionId', 'workspaceId'] as const) {
      const value = meta[field]
      if (value !== undefined && value !== null && typeof value !== 'string') {
        throw new RequestBodyError(400, `deck.exec 的 callerMeta.${field} 必须是字符串或 null`)
      }
    }
  }
  return raw as unknown as IpcDeckExecRequest
}

function validateRoutingExecBody(raw: Record<string, unknown>): IpcRoutingExecRequest {
  const action = typeof raw.action === 'string' ? raw.action.trim() : ''
  if (action !== 'health' && action !== 'cooldown_set' && action !== 'cooldown_clear') {
    throw new RequestBodyError(400, 'routing.exec 请求必须提供合法 action（health | cooldown_set | cooldown_clear）')
  }
  if (raw.args !== undefined && !isPlainRecord(raw.args)) {
    throw new RequestBodyError(400, 'routing.exec 的 args 字段若提供必须是 JSON 对象')
  }
  if (raw.cwd !== undefined && typeof raw.cwd !== 'string') {
    throw new RequestBodyError(400, 'routing.exec 的 cwd 字段必须是字符串')
  }
  if (raw.sessionId !== undefined && typeof raw.sessionId !== 'string') {
    throw new RequestBodyError(400, 'routing.exec 的 sessionId 字段必须是字符串')
  }
  return { ...raw, action } as unknown as IpcRoutingExecRequest
}

export interface AtomicWriteDiscoveryOptions {
  /** 可选自定义 rename 实现（供测试模拟 Windows EPERM/EACCES 重试）。 */
  renameFn?: (oldPath: string, newPath: string) => Promise<void>
  /** 可选自定义退避间隔序列（毫秒），默认 5 次 20–50ms。 */
  retryDelaysMs?: readonly number[]
}

/**
 * 将发现文件通过同目录唯一临时文件 `sidecar-ipc.<pid>.<instanceId>.tmp` 原子写入目标路径。
 *
 * POSIX 下父目录权限收紧为 `0o700`、临时文件权限收紧为 `0o600`；
 * Windows 下遇读锁 `EPERM`/`EACCES` 时执行 5 次 20–50ms 短重试，绝不原地截断目标文件。
 */
export async function atomicWriteDiscoveryFile(
  discoveryPath: string,
  discovery: DiscoveryFile,
  opts?: AtomicWriteDiscoveryOptions,
): Promise<string> {
  const dataDir = path.dirname(discoveryPath)
  const tmpPath = path.join(dataDir, `flowdeck-ipc.${discovery.pid}.${discovery.instanceId}.tmp`)
  const renameImpl = opts?.renameFn ?? fsp.rename
  const retryDelays = opts?.retryDelaysMs ?? WINDOWS_RENAME_RETRY_DELAYS_MS

  await fsp.mkdir(dataDir, { recursive: true, mode: 0o700 })
  if (process.platform !== 'win32') {
    await fsp.chmod(dataDir, 0o700).catch(() => {})
  }

  const payloadText = JSON.stringify(discovery, null, 2) + '\n'
  await fsp.writeFile(tmpPath, payloadText, { encoding: 'utf8', mode: 0o600 })
  if (process.platform !== 'win32') {
    await fsp.chmod(tmpPath, 0o600).catch(() => {})
  }

  let lastErr: unknown
  for (let attempt = 0; attempt <= retryDelays.length; attempt++) {
    try {
      await renameImpl(tmpPath, discoveryPath)
      return tmpPath
    } catch (err) {
      lastErr = err
      const code = (err as NodeJS.ErrnoException | undefined)?.code
      const isLockErr = code === 'EPERM' || code === 'EACCES'
      if (!isLockErr || attempt >= retryDelays.length) {
        break
      }
      await delayMs(retryDelays[attempt])
    }
  }

  await fsp.unlink(tmpPath).catch(() => {})
  throw lastErr
}

/**
 * 启动唯一 Sidecar 守护进程的独立内部 IPC HTTP 服务（固定绑定 `127.0.0.1:0`），
 * 监听就绪后立即原子写出发现文件 `${dataDir}/sidecar-ipc.json`。
 */
export async function startInternalIpcServer(
  options: InternalIpcServerOptions,
): Promise<InternalIpcServer> {
  const cleanDataDir = String(options.dataDir || '').trim()
  if (!cleanDataDir) {
    throw new Error('启动内部 IPC 服务失败：必须提供非空的 dataDir')
  }
  const discoveryPath = resolveDiscoveryFilePath(cleanDataDir)
  const pluginVersion =
    typeof options.pluginVersion === 'string' && options.pluginVersion.trim().length > 0
      ? options.pluginVersion.trim()
      : DEFAULT_PLUGIN_VERSION
  const maxBodyBytes = options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES
  const requestTimeoutMs = options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS

  const pid = process.pid
  const instanceId = crypto.randomUUID()
  const token = crypto.randomBytes(32).toString('hex')
  const startedAt = Date.now()

  const emitDiagnostic = (entry: IpcDiagnosticEvent): void => {
    try {
      options.onDiagnostic?.(entry)
    } catch {
      // 忽略外部诊断回调异常
    }
    if (options.stderrWrite) {
      try {
        options.stderrWrite(JSON.stringify({ ts: Date.now(), ...entry }) + '\n')
      } catch {
        // 忽略 stderr 输出异常
      }
    }
  }

  const respondWithHandler = async <T>(
    res: http.ServerResponse,
    fn: () => Promise<IpcHandlerReturn<T>> | IpcHandlerReturn<T>,
  ): Promise<void> => {
    const out = await fn()
    if (isApiResultEnvelope<T>(out)) {
      const status = out.ok ? 200 : mapErrorCodeToHttpStatus(out.error.code)
      sendJson(res, status, out)
      return
    }
    sendJson(res, 200, apiOk(out))
  }

  const server = http.createServer(async (req, res) => {
    const method = (req.method || 'GET').toUpperCase()
    let pathname = '/'
    try {
      pathname = new URL(req.url || '/', 'http://127.0.0.1').pathname
    } catch {
      sendJson(res, 400, apiErr('invalid_input', '非法请求路径'))
      return
    }

    // 1. 强制校验 Host 头仅限本机回环地址，防止 DNS Rebinding
    if (!isAllowedLoopbackHostHeader(req.headers.host)) {
      emitDiagnostic({
        event: 'ipc_host_rejected',
        level: 'warn',
        message: '拒绝非本机回环 Host 头的内部 IPC 请求',
        detail: {
          method,
          path: pathname,
          host: typeof req.headers.host === 'string' ? req.headers.host : null,
        },
      })
      sendJson(res, 403, apiErr('auth_required', '禁止来自非本机回环 Host 头的访问'))
      return
    }

    // 2. 强制恒定时间校验 256 位 Bearer 令牌，日志与错误正文严禁记录令牌原文
    if (!verifyTimingSafeBearer(req.headers.authorization, token)) {
      emitDiagnostic({
        event: 'ipc_auth_rejected',
        level: 'warn',
        message: '拒绝缺少或无效 Bearer 令牌的内部 IPC 请求',
        detail: {
          method,
          path: pathname,
          hasAuthorizationHeader: typeof req.headers.authorization === 'string',
        },
      })
      sendJson(res, 401, apiErr('auth_required', '缺少或无效的内部 IPC 访问令牌'))
      return
    }

    // 3. 精确路径路由分发（v0.2 §6.7：仅 health 与 deck.exec 两条）
    try {
      if (pathname === IPC_ROUTES.health.path) {
        if (method !== IPC_ROUTES.health.method) {
          res.setHeader('Allow', IPC_ROUTES.health.method)
          sendJson(res, 405, apiErr('invalid_input', `路由 ${pathname} 仅支持 ${IPC_ROUTES.health.method}`))
          return
        }
        const runtime: RuntimeHealthInfo = options.handlers.health
          ? await options.handlers.health()
          : {
              nodeVersion: process.versions.node,
              electronVersion: process.versions.electron ?? null,
              sqliteAvailable: false,
            }
        const healthData: IpcHealthData = {
          pid,
          instanceId,
          startedAt,
          pluginVersion,
          runtime,
        }
        sendJson(res, 200, apiOk(healthData))
        return
      }

      if (pathname === IPC_ROUTES.deckExec.path) {
        if (method !== IPC_ROUTES.deckExec.method) {
          res.setHeader('Allow', IPC_ROUTES.deckExec.method)
          sendJson(res, 405, apiErr('invalid_input', `路由 ${pathname} 仅支持 ${IPC_ROUTES.deckExec.method}`))
          return
        }
        const rawBody = await readOptionalJsonObject(req, maxBodyBytes, false)
        const parsedReq = validateDeckExecBody(rawBody)
        await respondWithHandler(res, () => options.handlers.deckExec(parsedReq))
        return
      }

      if (pathname === IPC_ROUTES.routingExec.path) {
        if (method !== IPC_ROUTES.routingExec.method) {
          res.setHeader('Allow', IPC_ROUTES.routingExec.method)
          sendJson(res, 405, apiErr('invalid_input', `路由 ${pathname} 仅支持 ${IPC_ROUTES.routingExec.method}`))
          return
        }
        if (!options.handlers.routingExec) {
          sendJson(res, 503, apiErr('runtime_unavailable', 'routing.exec handler is not attached'))
          return
        }
        const rawBody = await readOptionalJsonObject(req, maxBodyBytes, false)
        const parsedReq = validateRoutingExecBody(rawBody)
        await respondWithHandler(res, () => options.handlers.routingExec!(parsedReq))
        return
      }

      sendJson(res, 404, apiErr('invalid_input', `未知的内部 IPC 路由：${pathname}`))
    } catch (err) {
      if (err instanceof RequestBodyError) {
        sendJson(res, err.statusCode, apiErr('invalid_input', err.message))
        return
      }
      const message = err instanceof Error ? err.message : String(err)
      emitDiagnostic({
        event: 'ipc_route_error',
        level: 'error',
        message: '内部 IPC 路由处理发生未捕获异常',
        detail: { method, path: pathname, error: message },
      })
      sendJson(res, 500, apiErr('internal', message || '内部 IPC 处理失败'))
    }
  })

  server.requestTimeout = requestTimeoutMs

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => {
      server.off('listening', onListening)
      reject(err)
    }
    const onListening = () => {
      server.off('error', onError)
      resolve()
    }
    server.once('error', onError)
    server.once('listening', onListening)
    server.listen(0, '127.0.0.1')
  })

  const addr = server.address()
  if (!addr || typeof addr === 'string') {
    await new Promise<void>((r) => server.close(() => r()))
    throw new Error('内部 IPC 服务未能获取到有效的 TCP 监听端口')
  }

  const discovery: DiscoveryFile = {
    schemaVersion: DISCOVERY_SCHEMA_VERSION,
    pid,
    instanceId,
    startedAt,
    host: '127.0.0.1',
    port: addr.port,
    token,
    pluginVersion,
  }

  let tmpPath = ''
  try {
    tmpPath = await atomicWriteDiscoveryFile(discoveryPath, discovery)
  } catch (err) {
    server.closeIdleConnections?.()
    await new Promise<void>((r) => server.close(() => r()))
    throw err
  }

  emitDiagnostic({
    event: 'ipc_server_started',
    level: 'info',
    message: 'Sidecar 内部 IPC 通道已就绪并写出原子发现文件',
    detail: { pid, instanceId, host: '127.0.0.1', port: addr.port, discoveryPath },
  })

  let closePromise: Promise<void> | null = null
  const close = (): Promise<void> => {
    if (closePromise) return closePromise
    closePromise = (async () => {
      await new Promise<void>((resolve) => {
        server.close(() => resolve())
        // 立刻断开空闲与残留的长连接（Keep-Alive / 未决 socket），防止 Node 24 http.Server.close() 挂起
        server.closeIdleConnections?.()
        server.closeAllConnections?.()
      })

      if (tmpPath) {
        await fsp.unlink(tmpPath).catch(() => {})
      }

      // 防旧进程晚退误删新实例：必须重读磁盘并核对 instanceId 完全匹配才 unlink
      try {
        const raw = await fsp.readFile(discoveryPath, 'utf8')
        const parsed = JSON.parse(raw) as unknown
        if (
          parsed &&
          typeof parsed === 'object' &&
          !Array.isArray(parsed) &&
          (parsed as Record<string, unknown>).instanceId === instanceId
        ) {
          await fsp.unlink(discoveryPath)
          emitDiagnostic({
            event: 'ipc_discovery_unlinked',
            level: 'info',
            message: '内部 IPC 服务优雅退出并清理所属发现文件',
            detail: { pid, instanceId },
          })
        } else {
          emitDiagnostic({
            event: 'ipc_discovery_preserved',
            level: 'info',
            message: '发现文件已归属新实例，跳过 unlink 防止误删',
            detail: { pid, instanceId },
          })
        }
      } catch (err) {
        const code = (err as NodeJS.ErrnoException | undefined)?.code
        if (code !== 'ENOENT') {
          emitDiagnostic({
            event: 'ipc_discovery_cleanup_skipped',
            level: 'warn',
            message: '优雅退出读取或清理发现文件失败，已跳过删除',
            detail: { pid, instanceId, code: code ?? 'unknown' },
          })
        }
      }
    })()
    return closePromise
  }

  return {
    pid,
    instanceId,
    startedAt,
    host: '127.0.0.1',
    port: addr.port,
    token,
    pluginVersion,
    discoveryPath,
    discovery,
    close,
  }
}
