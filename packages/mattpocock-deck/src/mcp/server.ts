/**
 * src/mcp/server.ts —— 无状态薄 MCP 代理总入口
 *
 * 单核架构职责边界（ADR 20261209 §2.3）：
 *   1. 不在进程内启动任何宿主引擎、后端房间或 SQLite 快照连接（100% 遵守 mcp-no-domain-import）。
 *   2. 工具面精简到 11 个（v0.2 §6.7）：10 个 `deck_*` 工单工具 + `suggest_next_steps`（纯内存本地直出）。
 *      v0.1 的 `deck_status_bar` 与应用内窄转发口 `deck_status_refresh` / `deck_status_prefs` 已随内联状态条
 *      下线；Orca 不提供 MCP Resources（上游的 ui:// 应用界面与工具 `_meta` 已下线）。
 *      握手名固定为 `orca-mattpocock-deck`；`tools/list` 的完整形状冻结在
 *      `plugins/mattpocock-deck/src/__tests__/fixtures/mcp-tools-v0.2.json`。
 *   2b. 会话标识（spec §6.6 Level 3）：每次 `createThinMcpServer()` 生成一个进程内唯一的
 *      `orca-mcp:<pid>-<hex8>`，所有转发到核心的调用都带它；Level 1/2 与 callerMeta 由后续切片实现。
 *   3. 所有业务工具经 `createThinMcpIpcClient` 通过本机 `127.0.0.1` 内部 IPC 通道转发至唯一 Sidecar
 *      守护进程；超过 4 秒不可达时诚实返回 `SidecarUnreachablePayload`，写操作断连绝不重发。
 *   4. Stdio 纯净性：CLI 模式下启动即把 `console.log/info/warn/debug` 重定向至 `stderr`。
 */

import { randomBytes } from 'node:crypto'
import * as fsSync from 'node:fs'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js'
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  RootsListChangedNotificationSchema,
} from '@modelcontextprotocol/sdk/types.js'

import { definition as deckContextDef } from '../engine/deck/tools/context.js'
import { definition as deckIssueGetDef } from '../engine/deck/tools/issue-get.js'
import { definition as deckMapSnapshotDef } from '../engine/deck/tools/map-snapshot.js'
import { definition as deckIssueListDef } from '../engine/deck/tools/issue-list.js'
import { definition as deckIssueCreateDef } from '../engine/deck/tools/issue-create.js'
import { definition as deckMapPlanCreateDef } from '../engine/deck/tools/map-plan-create.js'
import { definition as deckMapLinkDef } from '../engine/deck/tools/map-link.js'
import { definition as deckIssuePatchDef } from '../engine/deck/tools/issue-patch.js'
import { definition as deckIssueReportDef } from '../engine/deck/tools/issue-report.js'
import { definition as deckWorkRouteDef } from '../engine/deck/tools/work-route.js'
import {
  definition as suggestNextStepsDef,
  resolveSuggestItems,
} from '../engine/deck/tools/suggest-next-steps.js'

import {
  type DeckToolName,
  type SidecarUnreachablePayload,
  type WorkRouteCallerMeta,
} from '../shared/api-contract/index.js'
import { resolveDeckDataDir, type EnvLookup } from '../shared/plugin-data-dir.js'
import { readDeckDataDirPointer } from './data-dir-pointer.js'
import {
  createThinMcpIpcClient,
  isSidecarUnreachablePayload,
  SidecarWriteDisconnectedError,
  type ThinMcpIpcClient,
  type ThinMcpIpcClientOptions,
} from './ipc-client.js'
import {
  createThinWorkspaceResolver,
  type ThinWorkspaceResolver,
} from './workspace-resolver.js'

interface RawToolDef {
  name: string
  description: string
  parameters: Record<string, unknown>
}

const DECK_TOOL_DEFS: readonly RawToolDef[] = [
  deckContextDef,
  deckIssueGetDef,
  deckMapSnapshotDef,
  deckIssueListDef,
  deckIssueCreateDef,
  deckMapPlanCreateDef,
  deckMapLinkDef,
  deckIssuePatchDef,
  deckIssueReportDef,
  deckWorkRouteDef,
] as unknown as RawToolDef[]

const DECK_TOOL_NAMES = new Set<string>(DECK_TOOL_DEFS.map((d) => d.name))

/** 握手名（v0.2 §6.7）：`initialize` 返回的 serverInfo.name，测试夹具逐字比对。 */
export const MCP_SERVER_NAME = 'orca-mattpocock-deck'

/** 精简后的工具总数（10 个 deck_* + suggest_next_steps），供测试断言。 */
export const MCP_TOOL_COUNT = DECK_TOOL_DEFS.length + 1

export interface ThinMcpCliConfig {
  pluginRoot: string
  dataDir: string
}

export interface ThinMcpServerOptions {
  pluginRoot?: string
  dataDir?: string
  version?: string
  env?: EnvLookup | null
  homeDir?: string | null
  /** 可选注入自定义 IPC 客户端（单元测试用）。 */
  ipcClient?: ThinMcpIpcClient
  /** 可选透传给 `createThinMcpIpcClient` 的参数（如缩短测试退避窗口）。 */
  ipcClientOptions?: Omit<ThinMcpIpcClientOptions, 'dataDir' | 'env' | 'homeDir'>
  /** 可选诊断输出函数，默认写入 `process.stderr`。 */
  stderrWrite?: (line: string) => void
}

export interface ThinMcpServer {
  readonly server: Server
  readonly ipcClient: ThinMcpIpcClient
  readonly workspaces: ThinWorkspaceResolver
  readonly pluginRoot: string
  readonly dataDir: string
  readonly version: string
  /** 进程内唯一的会话标识（`orca-mcp:<pid>-<hex8>`），转发到核心的每次调用都带它。 */
  readonly sessionId: string
  /** 启动时只读采集的宿主环境变量 + 进程会话标识（spec §6.6 Level 1/3）。 */
  readonly callerMeta: WorkRouteCallerMeta
  connectStdio(): Promise<void>
  close(): Promise<void>
}

/** 保护 MCP Stdio stdout：将所有 `console` 非协议输出统一重定向到 `stderr`。 */
export function redirectConsoleToStderr(): void {
  const write = (tag: string, args: unknown[]) => {
    try {
      const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
      process.stderr.write(`[matt-deck:${tag}] ${line}\n`)
    } catch {
      // 忽略序列化或 stderr 异常
    }
  }
  console.log = (...args: unknown[]) => write('log', args)
  console.info = (...args: unknown[]) => write('info', args)
  console.warn = (...args: unknown[]) => write('warn', args)
  console.debug = (...args: unknown[]) => write('debug', args)
}

function detectDefaultPluginRoot(): string {
  const selfDir = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(selfDir, '..'), // 编译后 dist/mcp-server.mjs 的上一级
    path.resolve(selfDir, '..', '..'), // 源码 src/mcp/server.ts 的上两级
  ]
  for (const dir of candidates) {
    if (fsSync.existsSync(path.join(dir, 'plugin.json'))) {
      return dir
    }
  }
  return candidates[0]
}

/**
 * Worker 没有传 `--data-dir` 时的解析（v0.2 §8.1）：`ORCA_MPD_DATA_DIR` → Worker 写下的指针文件
 * （代表设置 `dataDir` 这一级，MCP 进程读不到宿主设置）→ `<home>/.orca/mattpocock-deck`。
 * 与 manifest 的 MCP 启动行、`plugins/mattpocock-deck/src/data-dir.ts` 逐步一致。
 */
export function resolveThinMcpDataDir(env: EnvLookup | null, homeDir: string | null): string {
  const home = typeof homeDir === 'string' && homeDir.trim() !== '' ? homeDir.trim() : ''
  const pointer = home ? readDeckDataDirPointer(home) : null
  const resolved = resolveDeckDataDir({ env, setting: pointer ? pointer.dataDir : null, homeDir: home })
  return resolved.dataDir ? path.resolve(resolved.dataDir) : ''
}

/** 解析命令行 `--plugin-root` 与 `--data-dir` 参数；`--data-dir` 缺省时按 `resolveThinMcpDataDir` 推导。 */
export function parseThinMcpCliArgs(
  argv: string[],
  env: EnvLookup | null = process.env,
  homeDir: string | null = os.homedir(),
): ThinMcpCliConfig {
  let pluginRoot = detectDefaultPluginRoot()
  let dataDir = resolveThinMcpDataDir(env, homeDir)

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg.startsWith('--plugin-root=')) {
      pluginRoot = path.resolve(arg.slice('--plugin-root='.length))
    } else if (arg === '--plugin-root' && argv[i + 1]) {
      pluginRoot = path.resolve(argv[++i])
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = path.resolve(arg.slice('--data-dir='.length))
    } else if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = path.resolve(argv[++i])
    }
  }

  return { pluginRoot, dataDir }
}

function readPluginVersion(pluginRoot: string): string {
  for (const name of ['plugin.json', 'package.json']) {
    try {
      const raw = fsSync.readFileSync(path.join(pluginRoot, name), 'utf8')
      const parsed = JSON.parse(raw) as { version?: string }
      if (parsed && typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim()
      }
    } catch {
      // 继续尝试下一个清单文件
    }
  }
  return '2.0.0'
}

function withOptionalCwdSchema(parameters: Record<string, unknown>): Record<string, unknown> {
  const props =
    parameters && typeof parameters.properties === 'object' && parameters.properties !== null
      ? { ...(parameters.properties as Record<string, unknown>) }
      : {}
  if (!('cwd' in props)) {
    props.cwd = {
      type: 'string',
      description: '可选：目标工作区目录绝对路径；省略时自动解析当前工作区。',
    }
  }
  return {
    ...parameters,
    type: 'object',
    properties: props,
  }
}

function formatUnreachableToolResult(payload: SidecarUnreachablePayload) {
  const hintsText = payload.hints.map((h) => `- ${h}`).join('\n')
  return {
    isError: true,
    content: [
      {
        type: 'text' as const,
        text: `${payload.message}\n${hintsText}`,
      },
    ],
    structuredContent: payload as unknown as Record<string, unknown>,
  }
}

function readEnvString(env: EnvLookup | null | undefined, name: string): string | undefined {
  if (!env) return undefined
  let raw: string | undefined | null
  if (typeof (env as { get?: unknown }).get === 'function') {
    raw = (env as { get(key: string): string | undefined | null }).get(name)
  } else {
    raw = (env as Record<string, string | undefined>)[name]
  }
  if (typeof raw !== 'string') return undefined
  const trimmed = raw.trim()
  return trimmed.length > 0 ? trimmed : undefined
}

/**
 * 启动时只读采集三级身份链 Level 1 环境变量与 Level 3 进程会话标识（spec §6.6）。
 * 四个环境变量因运行模式不同各自独立出现或缺失，绝不假设同时存在。
 */
export function collectCallerMeta(env: EnvLookup | null | undefined, processSessionId: string): WorkRouteCallerMeta {
  const terminalHandle = readEnvString(env, 'ORCA_TERMINAL_HANDLE')
  const paneKey = readEnvString(env, 'ORCA_PANE_KEY')
  const orcaAgentSessionId = readEnvString(env, 'ORCA_AGENT_SESSION_ID')
  const providerSessionId = readEnvString(env, 'CLAUDE_CODE_SESSION_ID')
  return {
    processSessionId,
    ...(terminalHandle ? { terminalHandle } : {}),
    ...(paneKey ? { paneKey } : {}),
    ...(orcaAgentSessionId ? { orcaAgentSessionId } : {}),
    ...(providerSessionId ? { providerSessionId } : {}),
  }
}

/**
 * 创建无状态薄 MCP 代理服务器实例。
 */
export function createThinMcpServer(options: ThinMcpServerOptions = {}): ThinMcpServer {
  const env = options.env ?? process.env
  const homeDir = options.homeDir ?? os.homedir()
  const pluginRoot = options.pluginRoot ? path.resolve(options.pluginRoot) : detectDefaultPluginRoot()
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveThinMcpDataDir(env, homeDir)
  const version = options.version?.trim() || readPluginVersion(pluginRoot)
  const stderrWrite = options.stderrWrite ?? ((line: string) => process.stderr.write(line))
  // Level 3 会话标识：每个服务器实例一个，随机后缀保证同一进程里多个实例也不撞（spec §6.6）。
  const sessionId = "orca-mcp:" + process.pid + "-" + randomBytes(4).toString("hex")
  const callerMeta = collectCallerMeta(env, sessionId)

  const workspaces = createThinWorkspaceResolver({ dataDir, env, homeDir })
  const ipcClient =
    options.ipcClient ??
    createThinMcpIpcClient({
      dataDir,
      env,
      homeDir,
      ...options.ipcClientOptions,
    })

  const server = new Server(
    {
      name: MCP_SERVER_NAME,
      version,
    },
    {
      capabilities: {
        tools: {},
      },
    },
  )

  const refreshMcpRoots = async (): Promise<void> => {
    try {
      const caps = server.getClientCapabilities()
      if (!caps?.roots) return
      const res = await server.listRoots()
      if (res && Array.isArray(res.roots)) {
        workspaces.setMcpRoots(res.roots)
      }
    } catch {
      // 客户端未开放 roots 能力时静默跳过
    }
  }

  server.oninitialized = () => {
    void refreshMcpRoots()
  }

  server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
    await refreshMcpRoots()
  })

  // ---------- Tools：11 个（10 个 deck_* + suggest_next_steps），无 Resources ----------
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const deckTools = DECK_TOOL_DEFS.map((def) => ({
      name: def.name,
      description: def.description,
      inputSchema: withOptionalCwdSchema(def.parameters),
    }))

    const suggestTool = {
      name: suggestNextStepsDef.name,
      description: suggestNextStepsDef.description,
      inputSchema: suggestNextStepsDef.parameters as Record<string, unknown>,
    }

    return {
      tools: [...deckTools, suggestTool],
    }
  })

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name
    const rawArgs = (
      request.params.arguments && typeof request.params.arguments === 'object'
        ? request.params.arguments
        : {}
    ) as Record<string, unknown>

    try {
      // 1. suggest_next_steps：纯内存本地直出，不依赖 Sidecar IPC
      if (name === suggestNextStepsDef.name) {
        const resolved = resolveSuggestItems(rawArgs)
        return {
          content: [
            {
              type: 'text',
              text: resolved.text,
            },
          ],
          structuredContent: {
            ok: resolved.accepted,
            reason: resolved.reason,
            items: resolved.items,
            counts: resolved.counts,
            notes: resolved.notes,
          },
        }
      }

      // 2. 10 个 deck_* 工单工具：经 /ipc/v1/deck.exec 转发至唯一 Sidecar（插件 worker）
      if (DECK_TOOL_NAMES.has(name)) {
        const explicitCwd =
          typeof rawArgs.cwd === 'string' && rawArgs.cwd.trim() ? rawArgs.cwd.trim() : undefined
        if (!explicitCwd) {
          await refreshMcpRoots()
        }
        const cwd = await workspaces.resolveCwd(explicitCwd)
        if (!cwd) {
          return {
            content: [
              {
                type: 'text',
                text: '未检测到当前工作区目录，请在调用参数中传入 cwd（工作区绝对路径），或先激活目标工作区后重试。',
              },
            ],
            structuredContent: { status: 'unsupported', reason: 'no-session-context' },
          }
        }

        const toolArgs = { ...rawArgs }
        delete toolArgs.cwd

        const res = await ipcClient.execDeckTool({
          tool: name as DeckToolName,
          args: toolArgs,
          cwd,
          sessionId,
          callerMeta,
        })
        if (isSidecarUnreachablePayload(res)) {
          return formatUnreachableToolResult(res)
        }
        if (!res.ok) {
          return {
            isError: true,
            content: [{ type: 'text', text: res.error.message }],
            structuredContent: { ok: false, error: res.error },
          }
        }

        return {
          content: res.data.content,
          ...(res.data.structuredContent !== undefined
            ? { structuredContent: res.data.structuredContent }
            : {}),
          ...(res.data.isError !== undefined ? { isError: res.data.isError } : {}),
        }
      }

      return {
        isError: true,
        content: [{ type: 'text', text: `未知工具：${name}` }],
      }
    } catch (err) {
      if (err instanceof SidecarWriteDisconnectedError) {
        stderrWrite(`[matt-deck] write disconnected after send (${name}): ${err.message}\n`)
        return {
          isError: true,
          content: [{ type: 'text', text: err.message }],
          structuredContent: {
            ok: false,
            error: {
              code: 'timeout',
              reason: err.code,
              tool: err.tool,
              message: err.message,
            },
          },
        }
      }
      const message = err instanceof Error ? err.message : String(err)
      stderrWrite(`[matt-deck] tool ${name} failed: ${message}\n`)
      return {
        isError: true,
        content: [{ type: 'text', text: `工具 ${name} 执行失败：${message}` }],
        structuredContent: { ok: false, error: message },
      }
    }
  })

  return {
    server,
    ipcClient,
    workspaces,
    pluginRoot,
    dataDir,
    version,
    sessionId,
    callerMeta,
    async connectStdio(): Promise<void> {
      const transport = new StdioServerTransport()
      await server.connect(transport)
      stderrWrite(
        `[matt-deck] Thin MCP Proxy v${version} ready (pluginRoot=${pluginRoot}, dataDir=${dataDir})\n`,
      )
    },
    async close(): Promise<void> {
      await server.close()
    },
  }
}

/** CLI 入口：重定向 `console` 到 `stderr` 并启动 Stdio 薄 MCP 代理服务。 */
export async function runThinMcpCli(argv: string[] = process.argv.slice(2)): Promise<void> {
  redirectConsoleToStderr()
  const config = parseThinMcpCliArgs(argv)
  const thinServer = createThinMcpServer({
    pluginRoot: config.pluginRoot,
    dataDir: config.dataDir,
  })
  await thinServer.connectStdio()
}

function isMainEntry(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  try {
    const selfPath = fileURLToPath(import.meta.url)
    const entryResolved = path.resolve(entry)
    const selfResolved = path.resolve(selfPath)
    if (entryResolved === selfResolved) return true
    try {
      return fsSync.realpathSync(entryResolved) === fsSync.realpathSync(selfResolved)
    } catch {
      return false
    }
  } catch {
    return false
  }
}

if (isMainEntry()) {
  runThinMcpCli().catch((err) => {
    process.stderr.write(`[matt-deck] fatal error: ${String((err as Error)?.stack || err)}\n`)
    process.exit(1)
  })
}
