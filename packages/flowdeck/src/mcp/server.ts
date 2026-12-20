/**
 * src/mcp/server.ts — Converged Orca FlowDeck v1.0 Thin MCP Proxy (`orca-flowdeck`).
 *
 * Architectural boundaries (ADR-0010, spec §5):
 *   1. Zero domain imports (`mcp-no-domain-import`): never imports `src/engine/`, never launches
 *      trackers or SQLite in-process.
 *   2. Converged 11 / 10-tool `flowdeck_*` namespace (`serverInfo.name = "orca-flowdeck"`,
 *      `capabilities.tools.listChanged = true`, zero MCP resources):
 *      - 10 core issue / map / work-route tools (always registered)
 *      - 1 conditional runtime failover tool `flowdeck_routing` (registered ONLY when
 *        `modules.smartRouting !== false`)
 *      - Permanently removed: `suggest_next_steps`, `tar_plan_team`, `tar_catalog_search`, `tar_prompt_manage`.
 *   3. Three-layer zero-routing-token gate:
 *      - Layer 1: Synchronous `<1 ms` read of `<dataDir>/config.json` (0 IPC) on `tools/list`.
 *      - Layer 2: Debounced (`500 ms`) watcher on `<dataDir>/config.json` emitting
 *        `notifications/tools/list_changed` whenever `modules.smartRouting` flips.
 *      - Layer 3: Call-time refusal for stale sessions (`scope: "global"`) and per-workspace
 *        `ui-prefs.json` `smartRouting: false` overrides (`scope: "workspace"`) with 0 IPC & 0 writes.
 *   4. Stdio purity: CLI mode redirects `console.log/info/warn/debug` to `stderr`.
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

import {
  IPC_FLOWDECK_ROUTING_TOOL,
  type DeckToolName,
  type FlowDeckRoutingAction,
  type SidecarUnreachablePayload,
  type WorkRouteCallerMeta,
} from '../shared/api-contract/index.js'
import {
  FLOWDECK_REAL_HOME_ENV,
  resolveFlowDeckDataDir,
  type EnvLookup,
} from '../shared/plugin-data-dir.js'
import { readFlowDeckDataDirPointer } from './data-dir-pointer.js'
import {
  createThinMcpIpcClient,
  isSidecarUnreachablePayload,
  SidecarWriteDisconnectedError,
  type ThinMcpIpcClient,
  type ThinMcpIpcClientOptions,
} from './ipc-client.js'
import {
  createConfigSmartRoutingWatcher,
  DEFAULT_CONFIG_WATCH_DEBOUNCE_MS,
  evaluateSmartRoutingGateSync,
  readSmartRoutingEnabledSync,
  type ConfigSmartRoutingWatcher,
} from './smart-routing-gate.js'
import {
  FLOWDECK_CORE_TOOL_DEFS,
  FLOWDECK_CORE_TOOL_NAMES,
  getFlowDeckToolDefs,
} from './tool-schemas.js'
import {
  createThinWorkspaceResolver,
  type ThinWorkspaceResolver,
} from './workspace-resolver.js'

/** Canonical MCP handshake server name (ADR-0010 §1.2). */
export const MCP_SERVER_NAME = 'orca-flowdeck'
export const MCP_DEFAULT_VERSION = '1.0.0'
export const MCP_CORE_TOOL_COUNT = FLOWDECK_CORE_TOOL_DEFS.length
export const MCP_ROUTING_ON_TOOL_COUNT = FLOWDECK_CORE_TOOL_DEFS.length + 1
export const MCP_ROUTING_OFF_TOOL_COUNT = FLOWDECK_CORE_TOOL_DEFS.length

const VALID_ROUTING_ACTIONS = new Set<FlowDeckRoutingAction>([
  'health',
  'cooldown_set',
  'cooldown_clear',
])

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
  ipcClient?: ThinMcpIpcClient
  ipcClientOptions?: Omit<ThinMcpIpcClientOptions, 'dataDir' | 'env' | 'homeDir'>
  /** Optional override for Layer 2 `config.json` watch debounce (defaults to 500 ms). */
  configWatchDebounceMs?: number
  /** Disable filesystem watcher (useful for isolated unit tests). */
  disableConfigWatch?: boolean
  stderrWrite?: (line: string) => void
}

export interface ThinMcpServer {
  readonly server: Server
  readonly ipcClient: ThinMcpIpcClient
  readonly workspaces: ThinWorkspaceResolver
  readonly configWatcher: ConfigSmartRoutingWatcher | null
  readonly pluginRoot: string
  readonly dataDir: string
  readonly version: string
  readonly sessionId: string
  readonly callerMeta: WorkRouteCallerMeta
  connectStdio(): Promise<void>
  close(): Promise<void>
}

/** Protects MCP stdio stdout by redirecting all console logs to stderr. */
export function redirectConsoleToStderr(): void {
  const write = (tag: string, args: unknown[]) => {
    try {
      const line = args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' ')
      process.stderr.write(`[flowdeck:${tag}] ${line}\n`)
    } catch {
      // Ignore serialization or stderr write failures
    }
  }
  console.log = (...args: unknown[]) => write('log', args)
  console.info = (...args: unknown[]) => write('info', args)
  console.warn = (...args: unknown[]) => write('warn', args)
  console.debug = (...args: unknown[]) => write('debug', args)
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

function resolveRealHome(env: EnvLookup | null | undefined, fallbackHome?: string | null): string {
  const fromEnv = readEnvString(env, FLOWDECK_REAL_HOME_ENV)
  if (fromEnv) return path.resolve(fromEnv)
  if (typeof fallbackHome === 'string' && fallbackHome.trim()) return path.resolve(fallbackHome.trim())
  return os.homedir()
}

function detectDefaultPluginRoot(): string {
  const selfDir = path.dirname(fileURLToPath(import.meta.url))
  const candidates = [
    path.resolve(selfDir, '..'),
    path.resolve(selfDir, '..', '..'),
  ]
  for (const dir of candidates) {
    if (fsSync.existsSync(path.join(dir, 'orca-plugin.json'))) {
      return dir
    }
  }
  return candidates[0]
}

/**
 * Resolves FlowDeck `dataDir` identically to `orca-plugin.json` and `plugins/flowdeck/src/data-dir.ts`:
 *   `ORCA_FLOWDECK_DATA_DIR` -> `<realHome>/.orca/flowdeck/data-dir.json` -> `<realHome>/.orca/flowdeck`
 */
export function resolveThinMcpDataDir(env: EnvLookup | null, homeDir: string | null): string {
  const home = resolveRealHome(env, homeDir)
  const pointer = home ? readFlowDeckDataDirPointer(home) : null
  const resolved = resolveFlowDeckDataDir({ env, setting: pointer ? pointer.dataDir : null, homeDir: home })
  return resolved.dataDir ? path.resolve(resolved.dataDir) : ''
}

export function parseThinMcpCliArgs(
  argv: string[],
  env: EnvLookup | null = process.env,
  homeDir: string | null = null,
): ThinMcpCliConfig {
  let pluginRoot = detectDefaultPluginRoot()
  let dataDir = resolveThinMcpDataDir(env, homeDir)

  for (let i = 0; i < argv.length; i += 1) {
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
  for (const name of ['orca-plugin.json', 'plugin.json', 'package.json']) {
    try {
      const raw = fsSync.readFileSync(path.join(pluginRoot, name), 'utf8')
      const parsed = JSON.parse(raw) as { version?: string }
      if (parsed && typeof parsed.version === 'string' && parsed.version.trim()) {
        return parsed.version.trim()
      }
    } catch {
      // Try next manifest file
    }
  }
  return MCP_DEFAULT_VERSION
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

export function createThinMcpServer(options: ThinMcpServerOptions = {}): ThinMcpServer {
  const env = options.env ?? process.env
  const homeDir = resolveRealHome(env, options.homeDir ?? null)
  const pluginRoot = options.pluginRoot ? path.resolve(options.pluginRoot) : detectDefaultPluginRoot()
  const dataDir = options.dataDir ? path.resolve(options.dataDir) : resolveThinMcpDataDir(env, homeDir)
  const version = options.version?.trim() || readPluginVersion(pluginRoot)
  const stderrWrite = options.stderrWrite ?? ((line: string) => process.stderr.write(line))
  const sessionId = `orca-mcp:${process.pid}-${randomBytes(4).toString('hex')}`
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
        tools: {
          listChanged: true,
        },
      },
    },
  )

  let isConnected = false

  // Layer 2: Debounced 500ms config.json watcher emitting `notifications/tools/list_changed`
  const configWatcher: ConfigSmartRoutingWatcher | null =
    options.disableConfigWatch === true
      ? null
      : createConfigSmartRoutingWatcher({
          dataDir,
          debounceMs: options.configWatchDebounceMs ?? DEFAULT_CONFIG_WATCH_DEBOUNCE_MS,
          onFlipped: () => {
            if (!isConnected) return
            void server.sendToolListChanged().catch(() => {
              // Clients that do not support listChanged or already disconnected: degrade silently
            })
          },
        })

  const refreshMcpRoots = async (): Promise<void> => {
    try {
      const caps = server.getClientCapabilities()
      if (!caps?.roots) return
      const res = await server.listRoots()
      if (res && Array.isArray(res.roots)) {
        workspaces.setMcpRoots(res.roots)
      }
    } catch {
      // Client does not expose roots capability
    }
  }

  server.oninitialized = () => {
    isConnected = true
    void refreshMcpRoots()
  }

  server.setNotificationHandler(RootsListChangedNotificationSchema, async () => {
    await refreshMcpRoots()
  })

  // ---------- Layer 1: Synchronous `<1 ms` startup tools/list filter (0 IPC) ----------
  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const smartRoutingEnabled = readSmartRoutingEnabledSync(dataDir)
    configWatcher?.syncObservedState(smartRoutingEnabled)
    const tools = getFlowDeckToolDefs(smartRoutingEnabled).map((def) => ({
      name: def.name,
      description: def.description,
      inputSchema: def.inputSchema as Record<string, unknown>,
    }))
    return { tools }
  })

  // ---------- Tool Dispatch: 10 core `flowdeck_*` + conditional `flowdeck_routing` ----------
  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name
    const rawArgs = (
      request.params.arguments && typeof request.params.arguments === 'object'
        ? request.params.arguments
        : {}
    ) as Record<string, unknown>

    try {
      // 1. Conditional runtime failover tool (`flowdeck_routing`) with Layer 3 zero-write refusal
      if (name === IPC_FLOWDECK_ROUTING_TOOL) {
        // Fast global check before touching roots or IPC
        const globalGate = evaluateSmartRoutingGateSync(dataDir)
        if (!globalGate.enabled) {
          return {
            content: [{ type: 'text', text: JSON.stringify(globalGate.refusal) }],
            structuredContent: globalGate.refusal as unknown as Record<string, unknown>,
          }
        }

        const explicitCwd =
          typeof rawArgs.cwd === 'string' && rawArgs.cwd.trim() ? rawArgs.cwd.trim() : undefined
        if (!explicitCwd) {
          await refreshMcpRoots()
        }
        const cwd = await workspaces.resolveCwd(explicitCwd)

        // Check per-workspace `ui-prefs.json` `smartRouting: false` override before IPC
        if (cwd) {
          const wsGate = evaluateSmartRoutingGateSync(dataDir, cwd)
          if (!wsGate.enabled) {
            return {
              content: [{ type: 'text', text: JSON.stringify(wsGate.refusal) }],
              structuredContent: wsGate.refusal as unknown as Record<string, unknown>,
            }
          }
        }

        const action = typeof rawArgs.action === 'string' ? rawArgs.action.trim() : ''
        if (!VALID_ROUTING_ACTIONS.has(action as FlowDeckRoutingAction)) {
          return {
            isError: true,
            content: [
              {
                type: 'text',
                text: 'flowdeck_routing 需要合法的 action 参数（health | cooldown_set | cooldown_clear）。',
              },
            ],
            structuredContent: {
              ok: false,
              error: { code: 'invalid_input', message: 'Invalid flowdeck_routing action' },
            },
          }
        }

        const toolArgs = { ...rawArgs }
        delete toolArgs.cwd
        delete toolArgs.action

        const res = await ipcClient.execRoutingTool({
          action: action as FlowDeckRoutingAction,
          args: toolArgs,
          ...(cwd ? { cwd } : {}),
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

      // 2. 10 core `flowdeck_*` issue / map / work-route tools
      if (FLOWDECK_CORE_TOOL_NAMES.has(name)) {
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
        content: [{ type: 'text', text: `未知或已退役工具：${name}` }],
      }
    } catch (err) {
      if (err instanceof SidecarWriteDisconnectedError) {
        stderrWrite(`[flowdeck] write disconnected after send (${name}): ${err.message}\n`)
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
      stderrWrite(`[flowdeck] tool ${name} failed: ${message}\n`)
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
    configWatcher,
    pluginRoot,
    dataDir,
    version,
    sessionId,
    callerMeta,
    async connectStdio(): Promise<void> {
      const transport = new StdioServerTransport()
      await server.connect(transport)
      isConnected = true
      stderrWrite(
        `[flowdeck] Thin MCP Proxy v${version} ready (pluginRoot=${pluginRoot}, dataDir=${dataDir})\n`,
      )
    },
    async close(): Promise<void> {
      isConnected = false
      configWatcher?.close()
      await server.close()
    },
  }
}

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
    process.stderr.write(`[flowdeck] fatal error: ${String((err as Error)?.stack || err)}\n`)
    process.exit(1)
  })
}
