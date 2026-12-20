/**
 * plugins/flowdeck/src/workspace-sync.ts — Host workspace list & focus synchronization.
 *
 * Responsibilities:
 *   - Queries `workspace.list` & `workspace.readContext` from Orca host.
 *   - Classifies host kinds via 5-level `classifyHostKind` (local / relayed-wsl / wsl / paired-server / ssh).
 *   - Atomically persists `<dataDir>/host-workspace.json` for the thin MCP server.
 *   - Emits `flowdeck.focus.changed` and debounced `flowdeck.changed` panel events.
 *   - Strictly zero `node:child_process` imports.
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type { OrcaWorkerApi } from 'orca/worker'
import { classifyHostKind, isLocalHostId } from './orca-compat/cli-transport.ts'
import type { ChangedDomain, HostKind, LocalOrcaWorkspace } from './orca-types.ts'
import { atomicWriteJson } from './routing/atomic-fs.ts'

export const HOST_WORKSPACE_FILENAME = 'host-workspace.json'
export const FLOWDECK_CHANGE_DEBOUNCE_MS = 250
export const CHANGED_DOMAINS: readonly ChangedDomain[] = [
  'snapshot',
  'checks',
  'labelColors',
  'notifications',
  'skills',
  'routing',
  'config',
]

export interface HostWorkspaceFile {
  cwd: string
  workspacePaths: string[]
  conversationId: ''
  hookEventName: 'OrcaWorkspaceSync'
  updatedAt: number
  byConversation: Record<string, never>
  byWorkspace: Record<string, never>
}

export interface RemoteOrcaWorkspaceMeta {
  readonly id: string
  readonly name: string
  readonly path: string
  readonly hostId: string
  readonly hostKind: HostKind
}

export interface HostWorkspaceSnapshot {
  readonly workspaces: readonly LocalOrcaWorkspace[]
  readonly focusedCwd: string | null
  readonly changed: boolean
}

export interface WorkspaceSyncDeps {
  readonly orca: Pick<OrcaWorkerApi, 'host' | 'panels'>
  readonly dataDir: string
  readonly log: (message: string) => void
}

export interface WorkspaceSyncController {
  readonly filePath: string
  getSnapshot(): HostWorkspaceSnapshot
  refreshFromHost(): Promise<HostWorkspaceSnapshot>
  getWorkspaces(): readonly LocalOrcaWorkspace[]
  getRemoteWorkspaces(): readonly RemoteOrcaWorkspaceMeta[]
  findRemoteWorkspace(cwdOrId: string | null | undefined): RemoteOrcaWorkspaceMeta | null
  getFocusedRemoteWorkspace(): RemoteOrcaWorkspaceMeta | null
  getFocusedCwd(): string | null
  getFocusedWorkspaceId(): string | null
  resolveHostIdForWorkspace(workspaceIdOrCwd?: string | null): string | null
  resolveHostKindForWorkspace(workspaceIdOrCwd?: string | null): HostKind
  notifyChanged(cwd: string, rev: number, changed: readonly ChangedDomain[]): void
  dispose(): void
}

interface HostList {
  workspaces: LocalOrcaWorkspace[]
  remoteIds: string[]
  remoteWorkspaces: RemoteOrcaWorkspaceMeta[]
}

interface FocusedContext {
  workspaceId: string | null
  displayName: string
  branch: string
}

interface PendingChange {
  rev: number
  changed: Set<ChangedDomain>
  at: number
  timer: NodeJS.Timeout | undefined
}

const EMPTY_WORKSPACES: readonly LocalOrcaWorkspace[] = Object.freeze([])
const EMPTY_REMOTE_WORKSPACES: readonly RemoteOrcaWorkspaceMeta[] = Object.freeze([])
const EMPTY_SNAPSHOT: HostWorkspaceSnapshot = Object.freeze({
  workspaces: EMPTY_WORKSPACES,
  focusedCwd: null,
  changed: false,
})
const DOMAIN_NAMES: readonly string[] = CHANGED_DOMAINS

function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

async function isFile(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isFile()
  } catch {
    return false
  }
}

async function isDirectory(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isDirectory()
  } catch {
    return false
  }
}

async function realPathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target)
  } catch {
    return null
  }
}

function describeError(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

function sameWorkspaces(a: readonly LocalOrcaWorkspace[], b: readonly LocalOrcaWorkspace[]): boolean {
  return a.length === b.length
    && a.every((workspace, index) => {
      const other = b[index]
      return other !== undefined
        && workspace.id === other.id
        && workspace.path === other.path
        && workspace.branch === other.branch
    })
}

function matchFocusedWorkspace(
  context: FocusedContext,
  workspaces: readonly LocalOrcaWorkspace[],
  remoteIds: readonly string[],
): LocalOrcaWorkspace | null {
  const id = context.workspaceId
  if (id && remoteIds.includes(id)) return null
  if (id) {
    const byId = workspaces.find((workspace) => workspace.id === id)
    if (byId) return byId
  }
  if (context.displayName === '') return null
  const sameName = workspaces.filter((workspace) => workspace.name === context.displayName)
  const sameNameAndBranch = sameName.filter((workspace) => (workspace.branch ?? '') === context.branch)
  if (sameNameAndBranch.length === 1) return sameNameAndBranch[0] ?? null
  if (sameName.length === 1 && context.branch === '') return sameName[0] ?? null
  return null
}

function matchFocusedRemoteWorkspace(
  context: FocusedContext,
  remoteWorkspaces: readonly RemoteOrcaWorkspaceMeta[],
): RemoteOrcaWorkspaceMeta | null {
  const id = context.workspaceId
  if (id) {
    const byId = remoteWorkspaces.find((workspace) => workspace.id === id)
    if (byId) return byId
  }
  if (context.displayName === '') return null
  const sameName = remoteWorkspaces.filter((workspace) => workspace.name === context.displayName)
  if (sameName.length === 1) return sameName[0] ?? null
  return null
}

function matchRemoteWorkspaceQuery(
  cwdOrId: string | null | undefined,
  remoteWorkspaces: readonly RemoteOrcaWorkspaceMeta[],
): RemoteOrcaWorkspaceMeta | null {
  if (typeof cwdOrId !== 'string') return null
  const clean = cwdOrId.trim()
  if (!clean) return null
  const byId = remoteWorkspaces.find((workspace) => workspace.id === clean)
  if (byId) return byId
  const resolvedClean = path.resolve(clean)
  const posixClean = path.posix.normalize(clean)
  for (const workspace of remoteWorkspaces) {
    if (!workspace.path) continue
    if (
      workspace.path === clean
      || path.resolve(workspace.path) === resolvedClean
      || path.posix.normalize(workspace.path) === posixClean
    ) {
      return workspace
    }
  }
  return null
}

export function createWorkspaceSync(deps: WorkspaceSyncDeps): WorkspaceSyncController {
  const { orca, log } = deps
  const filePath = path.join(deps.dataDir, HOST_WORKSPACE_FILENAME)
  const pending = new Map<string, PendingChange>()
  const realPaths = new Map<string, string>()
  let snapshot: HostWorkspaceSnapshot = EMPTY_SNAPSHOT
  let remoteWorkspacesList: readonly RemoteOrcaWorkspaceMeta[] = EMPTY_REMOTE_WORKSPACES
  let focusedWorkspaceId: string | null = null
  let focusedRemoteWorkspace: RemoteOrcaWorkspaceMeta | null = null
  let lastContext: FocusedContext | null = null
  let lastList: HostList | null = null
  let lastPersistedKey: string | undefined
  let hostAnswered = false
  let queue: Promise<unknown> = Promise.resolve()
  let disposed = false

  async function listLocalWorkspaces(): Promise<HostList | null> {
    if (!orca.host.has('workspace.list')) return null
    let rows: unknown
    try {
      rows = (await orca.host.call('workspace.list')).workspaces
    } catch (err) {
      log(`[workspace-sync] workspace.list failed (${describeError(err)}); keeping the previous list`)
      return null
    }
    const nextRealPaths = new Map<string, string>()
    const workspaces: LocalOrcaWorkspace[] = []
    const remoteIds: string[] = []
    const remoteWorkspaces: RemoteOrcaWorkspaceMeta[] = []
    for (const row of Array.isArray(rows) ? rows : []) {
      const record = asRecord(row)
      if (typeof record.id !== 'string' || record.id === '') continue
      const rawHostId = typeof record.hostId === 'string' ? record.hostId.trim() : null
      if (!isLocalHostId(rawHostId)) {
        remoteIds.push(record.id)
        if (rawHostId) {
          const rawPath = typeof record.path === 'string' && !record.path.includes('\0') ? record.path.trim() : ''
          const rawName = typeof record.name === 'string' && record.name.trim() !== ''
            ? record.name.trim()
            : (rawPath ? path.posix.basename(rawPath) : record.id)
          remoteWorkspaces.push({
            id: record.id,
            name: rawName,
            path: rawPath,
            hostId: rawHostId,
            hostKind: classifyHostKind(rawHostId),
          })
        }
        continue
      }
      if (typeof record.path !== 'string' || record.path.trim() === '' || record.path.includes('\0')) continue
      const resolved = path.resolve(record.path.trim())
      if (!(await isDirectory(resolved))) continue
      const realPath = await realPathOrNull(resolved)
      if (realPath) nextRealPaths.set(resolved, realPath)
      workspaces.push({
        id: record.id,
        name: typeof record.name === 'string' && record.name !== '' ? record.name : path.basename(resolved),
        path: resolved,
        branch: typeof record.branch === 'string' && record.branch !== '' ? record.branch : null,
        kind: record.kind === 'folder' ? 'folder' : 'worktree',
        projectId: typeof record.projectId === 'string' && record.projectId !== '' ? record.projectId : null,
        hostId: rawHostId ?? 'local',
      })
    }
    realPaths.clear()
    for (const [key, value] of nextRealPaths) realPaths.set(key, value)
    return { workspaces, remoteIds, remoteWorkspaces }
  }

  async function readFocusedContext(): Promise<FocusedContext | null | undefined> {
    if (!orca.host.has('workspace.readContext')) return undefined
    let context: unknown
    try {
      context = await orca.host.call('workspace.readContext')
    } catch (err) {
      log(`[workspace-sync] reading the focused workspace failed (${describeError(err)}); keeping the previous focus`)
      return undefined
    }
    if (!context || typeof context !== 'object') return null
    const record = asRecord(context)
    return {
      workspaceId: typeof record.workspaceId === 'string' && record.workspaceId !== '' ? record.workspaceId : null,
      displayName: typeof record.displayName === 'string' ? record.displayName : '',
      branch: typeof record.branch === 'string' ? record.branch : '',
    }
  }

  async function persist(): Promise<void> {
    const paths: string[] = []
    const push = (candidate: string): void => {
      if (!paths.includes(candidate)) paths.push(candidate)
    }
    if (snapshot.focusedCwd) push(snapshot.focusedCwd)
    for (const workspace of snapshot.workspaces) push(realPaths.get(workspace.path) ?? workspace.path)
    const key = JSON.stringify([snapshot.focusedCwd ?? '', paths])
    if (key === lastPersistedKey) return
    if (!hostAnswered && (await isFile(filePath))) {
      log(`[workspace-sync] the host has not answered yet; keeping ${filePath}`)
      return
    }
    const file: HostWorkspaceFile = {
      cwd: snapshot.focusedCwd ?? '',
      workspacePaths: paths,
      conversationId: '',
      hookEventName: 'OrcaWorkspaceSync',
      updatedAt: Date.now(),
      byConversation: {},
      byWorkspace: {},
    }
    try {
      await atomicWriteJson(filePath, file)
      lastPersistedKey = key
    } catch (err) {
      log(`[workspace-sync] cannot write ${filePath}: ${describeError(err)}`)
    }
  }

  async function scan(): Promise<void> {
    try {
      const [context, listed] = await Promise.all([readFocusedContext(), listLocalWorkspaces()])
      if (context !== undefined || listed) hostAnswered = true
      if (context !== undefined) lastContext = context
      if (listed) lastList = listed
      const workspaces = lastList?.workspaces ?? EMPTY_WORKSPACES
      const remoteWorkspaces = lastList?.remoteWorkspaces ?? EMPTY_REMOTE_WORKSPACES
      remoteWorkspacesList = remoteWorkspaces
      const focused = lastContext ? matchFocusedWorkspace(lastContext, workspaces, lastList?.remoteIds ?? []) : null
      focusedRemoteWorkspace = !focused && lastContext
        ? matchFocusedRemoteWorkspace(lastContext, remoteWorkspaces)
        : null
      const focusedCwd = focused ? (realPaths.get(focused.path) ?? focused.path) : null
      focusedWorkspaceId = focused ? focused.id : null
      const changed = focusedCwd !== snapshot.focusedCwd || !sameWorkspaces(workspaces, snapshot.workspaces)
      snapshot = { workspaces, focusedCwd, changed }
      await persist()
      if (changed && !disposed) {
        orca.panels.post('flowdeck.focus.changed', {
          cwd: focusedCwd,
          workspaces: workspaces.map((workspace) => workspace.path),
          source: 'workspace',
        })
      }
    } catch (err) {
      log(`[workspace-sync] refresh failed: ${describeError(err)}`)
    }
  }

  function flush(cwd: string): void {
    const entry = pending.get(cwd)
    if (!entry) return
    pending.delete(cwd)
    if (entry.timer !== undefined) clearTimeout(entry.timer)
    if (disposed) return
    orca.panels.post('flowdeck.changed', {
      cwd,
      rev: entry.rev,
      changed: CHANGED_DOMAINS.filter((domain) => entry.changed.has(domain)),
      at: entry.at,
    })
  }

  function resolveHostIdForWorkspace(workspaceIdOrCwd?: string | null): string | null {
    if (typeof workspaceIdOrCwd === 'string' && workspaceIdOrCwd.trim() !== '') {
      const remote = matchRemoteWorkspaceQuery(workspaceIdOrCwd, remoteWorkspacesList)
      if (remote) return remote.hostId
      const localById = snapshot.workspaces.find((w) => w.id === workspaceIdOrCwd.trim())
      if (localById) return localById.hostId ?? 'local'
      const resolved = path.resolve(workspaceIdOrCwd.trim())
      const localByPath = snapshot.workspaces.find((w) => path.resolve(w.path) === resolved)
      if (localByPath) return localByPath.hostId ?? 'local'
    }
    if (focusedRemoteWorkspace) return focusedRemoteWorkspace.hostId
    return 'local'
  }

  function resolveHostKindForWorkspace(workspaceIdOrCwd?: string | null): HostKind {
    return classifyHostKind(resolveHostIdForWorkspace(workspaceIdOrCwd))
  }

  return {
    filePath,
    getSnapshot(): HostWorkspaceSnapshot {
      return snapshot
    },
    refreshFromHost(): Promise<HostWorkspaceSnapshot> {
      if (disposed) return Promise.resolve(snapshot)
      const run = async (): Promise<HostWorkspaceSnapshot> => {
        await scan()
        return snapshot
      }
      const result = queue.then(run, run) as Promise<HostWorkspaceSnapshot>
      queue = result.then(
        () => undefined,
        () => undefined,
      )
      return result
    },
    getWorkspaces(): readonly LocalOrcaWorkspace[] {
      return snapshot.workspaces
    },
    getRemoteWorkspaces(): readonly RemoteOrcaWorkspaceMeta[] {
      return remoteWorkspacesList
    },
    findRemoteWorkspace(cwdOrId: string | null | undefined): RemoteOrcaWorkspaceMeta | null {
      return matchRemoteWorkspaceQuery(cwdOrId, remoteWorkspacesList)
    },
    getFocusedRemoteWorkspace(): RemoteOrcaWorkspaceMeta | null {
      return focusedRemoteWorkspace
    },
    getFocusedCwd(): string | null {
      return snapshot.focusedCwd
    },
    getFocusedWorkspaceId(): string | null {
      return focusedWorkspaceId
    },
    resolveHostIdForWorkspace,
    resolveHostKindForWorkspace,
    notifyChanged(cwd, rev, changed): void {
      if (disposed || typeof cwd !== 'string' || cwd.trim() === '') return
      const entry = pending.get(cwd) ?? { rev: 0, changed: new Set<ChangedDomain>(), at: 0, timer: undefined }
      entry.rev = Math.max(entry.rev, Number.isFinite(rev) ? Math.max(0, Math.floor(rev)) : 0)
      for (const domain of changed) {
        if (DOMAIN_NAMES.includes(domain)) entry.changed.add(domain)
      }
      entry.at = Date.now()
      if (entry.timer === undefined) {
        entry.timer = setTimeout(() => flush(cwd), FLOWDECK_CHANGE_DEBOUNCE_MS)
        entry.timer.unref?.()
      }
      pending.set(cwd, entry)
    },
    dispose(): void {
      if (disposed) return
      for (const cwd of [...pending.keys()]) flush(cwd)
      disposed = true
    },
  }
}
