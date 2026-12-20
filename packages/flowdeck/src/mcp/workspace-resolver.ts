/**
 * src/mcp/workspace-resolver.ts — Stateless per-call workspace resolver for the FlowDeck thin MCP proxy.
 *
 * Strictly zero domain imports (`mcp-no-domain-import`): depends only on Node built-ins
 * and `src/shared/plugin-data-dir.js`. Resolves target workspace in 3 deterministic steps:
 *   1. Explicit `cwd` tool argument
 *   2. Live MCP client `roots` (`file://` URI -> normalized local directory)
 *   3. `<dataDir>/host-workspace.json` synchronized by the FlowDeck Worker
 */

import * as fsSync from 'node:fs'
import * as fsp from 'node:fs/promises'
import * as os from 'node:os'
import * as path from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  resolveHostWorkspaceFilePath,
  resolvePluginDataDir,
  type EnvLookup,
} from '../shared/plugin-data-dir.js'

interface HostWorkspaceConversationEntry {
  cwd?: string
  workspacePaths?: string[]
  updatedAt?: number
}

interface HostWorkspaceFile {
  cwd?: string
  workspacePaths?: string[]
  conversationId?: string
  updatedAt?: number
  byConversation?: Record<string, HostWorkspaceConversationEntry>
}

export interface ThinWorkspaceResolverOptions {
  dataDir?: string
  hostWorkspaceFilePath?: string
  env?: EnvLookup | null
  homeDir?: string | null
}

export interface ThinWorkspaceResolver {
  readonly hostWorkspacePath: string
  setMcpRoots(roots: ReadonlyArray<{ uri: string; name?: string }>): void
  getMcpRoots(): readonly string[]
  resolveCwd(explicitCwd?: unknown, opts?: { conversationId?: string }): Promise<string>
}

function normalizePath(raw: string): string {
  const trimmed = String(raw || '').trim()
  if (!trimmed) return ''
  try {
    return path.resolve(trimmed)
  } catch {
    return trimmed
  }
}

function samePath(a: string, b: string): boolean {
  if (!a || !b) return false
  const na = normalizePath(a)
  const nb = normalizePath(b)
  return process.platform === 'win32' ? na.toLowerCase() === nb.toLowerCase() : na === nb
}

function isExistingDir(dirPath: string): boolean {
  if (!dirPath) return false
  try {
    return fsSync.statSync(dirPath).isDirectory()
  } catch {
    return false
  }
}

export function fileUriToLocalPath(uri: string): string {
  const raw = String(uri || '').trim()
  if (!raw) return ''
  if (/^file:\/\//i.test(raw)) {
    try {
      return normalizePath(fileURLToPath(raw))
    } catch {
      return ''
    }
  }
  return normalizePath(raw)
}

export function createThinWorkspaceResolver(
  options: ThinWorkspaceResolverOptions = {},
): ThinWorkspaceResolver {
  const explicitHookPath = options.hostWorkspaceFilePath?.trim() || ''
  const resolvedDataDir =
    options.dataDir?.trim() ||
    (explicitHookPath ? path.dirname(explicitHookPath) : '') ||
    resolvePluginDataDir({
      env: options.env ?? process.env,
      homeDir: options.homeDir ?? os.homedir(),
    })

  const hostWorkspacePath = explicitHookPath || resolveHostWorkspaceFilePath(resolvedDataDir)

  let mcpRoots: string[] = []
  let cachedHookState: HostWorkspaceFile | null = null
  let cachedMtimeMs = -1

  const readHookWorkspace = async (conversationId?: string): Promise<string> => {
    if (!hostWorkspacePath) return ''
    try {
      const st = await fsp.stat(hostWorkspacePath)
      if (st.mtimeMs !== cachedMtimeMs || !cachedHookState) {
        const raw = await fsp.readFile(hostWorkspacePath, 'utf8')
        const parsed = JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown
        cachedHookState =
          parsed && typeof parsed === 'object' && !Array.isArray(parsed)
            ? (parsed as HostWorkspaceFile)
            : null
        cachedMtimeMs = st.mtimeMs
      }
    } catch {
      cachedHookState = null
      cachedMtimeMs = -1
      return ''
    }

    const state = cachedHookState
    if (!state) return ''

    if (conversationId && state.byConversation && typeof state.byConversation === 'object') {
      const entry = state.byConversation[conversationId]
      if (entry && typeof entry.cwd === 'string') {
        const convDir = normalizePath(entry.cwd)
        if (convDir && isExistingDir(convDir)) return convDir
      }
    }

    if (typeof state.cwd === 'string') {
      const primary = normalizePath(state.cwd)
      if (primary && isExistingDir(primary)) return primary
    }

    if (Array.isArray(state.workspacePaths)) {
      for (const candidate of state.workspacePaths) {
        if (typeof candidate !== 'string') continue
        const norm = normalizePath(candidate)
        if (norm && isExistingDir(norm)) return norm
      }
    }

    return ''
  }

  return {
    hostWorkspacePath,

    setMcpRoots(roots: ReadonlyArray<{ uri: string; name?: string }>): void {
      const next: string[] = []
      for (const r of roots || []) {
        const local = fileUriToLocalPath(r?.uri ?? '')
        if (local && isExistingDir(local) && !next.some((existing) => samePath(existing, local))) {
          next.push(local)
        }
      }
      mcpRoots = next
    },

    getMcpRoots(): readonly string[] {
      return [...mcpRoots]
    },

    async resolveCwd(explicitCwd?: unknown, opts?: { conversationId?: string }): Promise<string> {
      if (typeof explicitCwd === 'string' && explicitCwd.trim().length > 0) {
        const norm = normalizePath(explicitCwd)
        if (norm) return norm
      }

      for (const rootDir of mcpRoots) {
        if (isExistingDir(rootDir)) return rootDir
      }

      const hookCwd = await readHookWorkspace(opts?.conversationId)
      if (hookCwd) return hookCwd

      return ''
    },
  }
}
