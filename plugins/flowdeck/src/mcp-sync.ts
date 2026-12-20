/**
 * plugins/flowdeck/src/mcp-sync.ts — Runtime MCP server bundle sync & `flowdeck_routing` IPC bridge.
 *
 * Responsibilities (spec §5, ADR-0010):
 *   1. `syncMcpServerBundle`: Atomically copies `bundle/mcp-server.mjs` to `<dataDir>/mcp-server.mjs`
 *      on Worker startup (skipping writes when byte-identical).
 *   2. `createRoutingIpcBridge`: Handles `POST /ipc/v1/routing.exec` requests forwarded by the thin
 *      MCP proxy (`flowdeck_routing`):
 *      - Defense-in-depth Layer 3 Smart Routing gate (global `config.json` + per-workspace `ui-prefs.json`)
 *        returning `{ ok: false, disabled: true, module: "smartRouting", scope, message }` with 0 writes.
 *      - `action: "health"`: Read-only minimal wave-to-wave health snapshot (`probedAt`, `hostKind`,
 *        `concurrency`, `cooldowns`, `availableAgents`) with zero `run-list` / `roster` bloat.
 *      - `action: "cooldown_set"`: Mandatory server-side `classifyFailureForCooldown()` anti-poisoning
 *        validation before delegating to `cooldownStore.setCooldown()` (idempotent by `dispatchId`).
 *      - `action: "cooldown_clear"`: Clears active cooldown entries via `cooldownStore.clearCooldown()`.
 *
 * Strictly zero `node:child_process` imports.
 */

import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'

import type { IpcDeckExecData, IpcRoutingExecRequest } from './flowdeck-contract.d.ts'
import type {
  AvailableAgentHealth,
  ConcurrencyReport,
  FlowDeckConfigV1,
  HostKind,
  OrcaAgentCatalog,
  WorkspaceDispatchPresetV1,
} from './orca-types.ts'
import { atomicWriteText } from './routing/atomic-fs.ts'
import type { FlowDeckConfigStore } from './routing/config-store.ts'
import type { CooldownSnapshot, CooldownStore } from './routing/cooldown-store.ts'
import { classifyFailureForCooldown, type FailureSignalInput } from './routing/failover-classifier.ts'

export const MCP_SERVER_FILENAME = 'mcp-server.mjs'

export const SMART_ROUTING_DISABLED_MESSAGE =
  'Smart Routing 模块当前已关闭；请按纯工单模式继续，或先在 FlowDeck 设置中重新开启 Smart Routing。'

export interface SmartRoutingDisabledRefusal {
  ok: false
  disabled: true
  module: 'smartRouting'
  scope: 'global' | 'workspace'
  message: string
}

export function buildSmartRoutingDisabledRefusal(
  scope: 'global' | 'workspace',
): SmartRoutingDisabledRefusal {
  return {
    ok: false,
    disabled: true,
    module: 'smartRouting',
    scope,
    message: SMART_ROUTING_DISABLED_MESSAGE,
  }
}

/**
 * Atomically syncs `<pluginRoot>/bundle/mcp-server.mjs` to `<dataDir>/mcp-server.mjs`.
 * Leaves existing file untouched when source is absent (`ENOENT`) or byte-identical.
 */
export async function syncMcpServerBundle(
  pluginRoot: string,
  dataDir: string,
  log: (msg: string) => void = () => undefined,
): Promise<string> {
  const sourcePath = path.join(pluginRoot, 'bundle', MCP_SERVER_FILENAME)
  const destPath = path.join(dataDir, MCP_SERVER_FILENAME)

  let source: Buffer
  try {
    source = await fs.readFile(sourcePath)
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      log(`[mcp-sync] bundle not found at ${sourcePath}; keeping existing copy (if any)`)
      return destPath
    }
    throw err
  }

  try {
    const existing = await fs.readFile(destPath)
    if (existing.equals(source)) {
      log(`[mcp-sync] ${destPath} is up to date (${source.length} bytes)`)
      return destPath
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT') {
      log(`[mcp-sync] cannot read ${destPath} (${(err as Error).message}); rewriting it`)
    }
  }

  await atomicWriteText(destPath, source.toString('utf8'), { dirMode: 0o700 })
  log(`[mcp-sync] wrote ${destPath} (${source.length} bytes)`)
  return destPath
}

export interface RoutingIpcBridgeDeps {
  readonly dataDir: string
  readonly configStore: Pick<FlowDeckConfigStore, 'load'>
  readonly cooldownStore: CooldownStore
  /** Optional resolver for per-workspace `ui-prefs.json` overrides; falls back to direct disk read. */
  readonly getWorkspacePreset?: (cwd: string) => Promise<WorkspaceDispatchPresetV1 | null> | WorkspaceDispatchPresetV1 | null
  /** Optional host classifier for `health` snapshot (defaults to `'local'`). */
  readonly getHostKind?: (cwd?: string) => Promise<HostKind> | HostKind
  /** Optional live concurrency report supplier for `health` snapshot. */
  readonly getConcurrencyReport?: (config: FlowDeckConfigV1) => Promise<ConcurrencyReport | null> | ConcurrencyReport | null
  /** Optional agent catalog supplier for `health` snapshot. */
  readonly getAgentCatalog?: () => Promise<OrcaAgentCatalog | null> | OrcaAgentCatalog | null
  /** Optional hook invoked when `cooldown_set` or `cooldown_clear` mutates `cooldowns.json`. */
  readonly onCooldownMutated?: (info: {
    action: 'cooldown_set' | 'cooldown_clear'
    key?: string | null
    clearedKeys?: string[]
    activeCount: number
  }) => void
  readonly now?: () => number
}

function normalizeWorkspaceKeyForPref(rawPath: string): string {
  const trimmed = rawPath.trim()
  if (!trimmed) return ''
  const isWin = process.platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(trimmed) || trimmed.includes('\\')
  if (isWin) {
    let s = trimmed.replace(/\\/g, '/')
    if (s.startsWith('//')) {
      s = '//' + s.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/')
    } else {
      s = s.replace(/\/+/g, '/')
    }
    s = s.toLowerCase()
    if (!/^[a-z]:\/$/.test(s) && s !== '/') {
      while (s.length > 1 && s.endsWith('/') && s !== '//') s = s.slice(0, -1)
    }
    return s
  }
  let s = trimmed.replace(/\/+/g, '/')
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  return s
}

function workspacePrefKey(cwd: string): string {
  const norm = normalizeWorkspaceKeyForPref(cwd)
  if (!norm) return ''
  const hash = crypto.createHash('sha256').update(norm, 'utf8').digest('hex').slice(0, 16)
  return `flowdeck:ws:${hash}`
}

async function readWorkspacePresetFromDisk(
  dataDir: string,
  cwd: string,
): Promise<WorkspaceDispatchPresetV1 | null> {
  const prefsPath = path.join(dataDir, 'ui-prefs.json')
  let parsed: Record<string, unknown>
  try {
    const raw = await fs.readFile(prefsPath, 'utf8')
    const json = JSON.parse(raw.replace(/^\uFEFF/, '')) as unknown
    if (!json || typeof json !== 'object' || Array.isArray(json)) return null
    parsed = json as Record<string, unknown>
  } catch {
    return null
  }

  const candidates = [path.resolve(cwd)]
  try {
    const real = await fs.realpath(cwd)
    if (real && !candidates.includes(real)) candidates.push(real)
  } catch {
    // Non-existent path: lexical match only
  }

  for (const candidate of candidates) {
    const key = workspacePrefKey(candidate)
    if (!key || !Object.prototype.hasOwnProperty.call(parsed, key)) continue
    let val: unknown = parsed[key]
    if (typeof val === 'string') {
      try {
        val = JSON.parse(val)
      } catch {
        continue
      }
    }
    if (val && typeof val === 'object' && !Array.isArray(val)) {
      return val as WorkspaceDispatchPresetV1
    }
  }
  return null
}

function toToolResult(payload: Record<string, unknown>, isError = false): IpcDeckExecData {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    structuredContent: payload,
    ...(isError ? { isError: true } : {}),
  }
}

function asOptionalString(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const trimmed = v.trim()
  return trimmed.length > 0 ? trimmed : null
}

function asOptionalInt(v: unknown): number | null {
  return typeof v === 'number' && Number.isInteger(v) ? v : null
}

function buildCompactHealthPayload(params: {
  probedAt: number
  hostKind: HostKind
  config: FlowDeckConfigV1
  cooldowns: CooldownSnapshot
  concurrency: ConcurrencyReport | null
  catalog: OrcaAgentCatalog | null
}): Record<string, unknown> {
  const { probedAt, hostKind, config, cooldowns, concurrency, catalog } = params

  const cooledAgents = new Set<string>()
  const cooledModelAgents = new Set<string>()
  for (const entry of cooldowns.entries) {
    if (entry.scope === 'agent') cooledAgents.add(entry.agent)
    else if (entry.scope === 'model') cooledModelAgents.add(entry.agent)
  }

  const byAgent = concurrency?.byAgent ?? {}
  const availableAgents: AvailableAgentHealth[] = []
  const agentsList = Array.isArray(catalog?.agents) ? catalog.agents : []
  for (const agent of agentsList) {
    const id = agent.id
    let health: AvailableAgentHealth['health'] = 'ready'
    if (!agent.available) {
      health = 'unavailable'
    } else if (cooledAgents.has(id)) {
      health = 'cooled'
    } else {
      const stats = byAgent[id]
      if (stats && stats.cap !== null && stats.remaining !== null && stats.remaining <= 0) {
        health = 'cap_full'
      } else if (cooledModelAgents.has(id)) {
        health = 'partially_cooled'
      }
    }
    availableAgents.push({ id, available: agent.available, health })
  }

  const compactConcurrency: Record<string, unknown> = {
    overflowPolicy: config.routing.concurrency.overflowPolicy,
    countWaitingAsActive: config.routing.concurrency.countWaitingAsActive,
    byAgent,
    omittedHostIds: concurrency?.omittedHostIds ?? [],
  }

  const compactCooldowns = {
    activeCount: cooldowns.activeCount,
    earliestExpiresAt: cooldowns.earliestExpiresAt,
    entries: cooldowns.entries.map((e) => ({
      key: e.key,
      scope: e.scope,
      agent: e.agent,
      ...(e.model ? { model: e.model } : {}),
      reasonKind: e.reasonKind,
      expiresAt: e.expiresAt,
      remainingMs: e.remainingMs,
    })),
  }

  return {
    ok: true,
    probedAt,
    hostKind,
    concurrency: compactConcurrency,
    cooldowns: compactCooldowns,
    availableAgents,
  }
}

/**
 * Builds the Worker-side `onRoutingExec` handler for `POST /ipc/v1/routing.exec`.
 */
export function createRoutingIpcBridge(
  deps: RoutingIpcBridgeDeps,
): (req: IpcRoutingExecRequest) => Promise<IpcDeckExecData> {
  const now = deps.now ?? Date.now

  return async (req: IpcRoutingExecRequest): Promise<IpcDeckExecData> => {
    // 1. Defense-in-depth Layer 3 Smart Routing gate (0 writes to cooldowns.json)
    const config = await deps.configStore.load()
    if (config.modules.smartRouting === false) {
      return toToolResult(buildSmartRoutingDisabledRefusal('global') as unknown as Record<string, unknown>)
    }

    const cwd = typeof req.cwd === 'string' && req.cwd.trim() ? req.cwd.trim() : ''
    if (cwd) {
      const preset = deps.getWorkspacePreset
        ? await deps.getWorkspacePreset(cwd)
        : await readWorkspacePresetFromDisk(deps.dataDir, cwd)
      if (preset && preset.smartRouting === false) {
        return toToolResult(buildSmartRoutingDisabledRefusal('workspace') as unknown as Record<string, unknown>)
      }
    }

    const args = req.args && typeof req.args === 'object' ? req.args : {}

    // 2. Action: `health` (read-only wave-to-wave minimal health snapshot)
    if (req.action === 'health') {
      const [hostKind, cooldowns, concurrency, catalog] = await Promise.all([
        deps.getHostKind ? Promise.resolve(deps.getHostKind(cwd || undefined)) : Promise.resolve<HostKind>('local'),
        deps.cooldownStore.getSnapshot(),
        deps.getConcurrencyReport ? Promise.resolve(deps.getConcurrencyReport(config)) : Promise.resolve(null),
        deps.getAgentCatalog ? Promise.resolve(deps.getAgentCatalog()) : Promise.resolve(null),
      ])
      return toToolResult(
        buildCompactHealthPayload({
          probedAt: concurrency?.probedAt ?? now(),
          hostKind,
          config,
          cooldowns,
          concurrency,
          catalog,
        }),
      )
    }

    // 3. Action: `cooldown_set` (MUST pass shared `classifyFailureForCooldown()` anti-poisoning validator)
    if (req.action === 'cooldown_set') {
      const failureKind = asOptionalString(args.failureKind)
      const signal: FailureSignalInput = {
        agent: asOptionalString(args.agent),
        model: asOptionalString(args.model),
        failureKind,
        detailText: asOptionalString(args.detailText),
        message: asOptionalString(args.message),
        httpStatus: asOptionalInt(args.httpStatus),
        resetsAt:
          typeof args.resetsAt === 'string' || typeof args.resetsAt === 'number'
            ? args.resetsAt
            : null,
        source: asOptionalString(args.source) ?? 'auto_structured',
        uncertain: args.uncertain === true,
        replayed: args.replayed === true,
        hasLaunchHandle: args.hasLaunchHandle === true,
        hasResidualResources: args.hasResidualResources === true,
        workerState: asOptionalString(args.workerState),
        receiptState: asOptionalString(args.receiptState),
        livenessVerdict: asOptionalString(args.livenessVerdict),
        worktreeCreateOutcome: asOptionalString(args.worktreeCreateOutcome),
        stageActivity: asOptionalString(args.stageActivity),
        observationKind: asOptionalString(args.observationKind),
        stopReason: asOptionalString(args.stopReason),
        tone: asOptionalString(args.tone),
      }

      // Mandatory server-side classification: MCP callers can NEVER bypass this via manual/empty failureKind
      const classified = classifyFailureForCooldown(signal)
      if (!classified.applied) {
        const snap = await deps.cooldownStore.getSnapshot()
        return toToolResult({
          ok: true,
          applied: false,
          deduplicated: false,
          skippedReason: classified.skippedReason,
          entry: null,
          activeCooldownCount: snap.activeCount,
        })
      }

      const res = await deps.cooldownStore.setCooldown({
        ...signal,
        source: 'auto_structured',
        dispatchId: asOptionalString(args.dispatchId),
        planId: asOptionalString(args.planId),
        orcaSessionId: asOptionalString(req.callerMeta?.orcaAgentSessionId),
      })

      if (res.applied) {
        try {
          deps.onCooldownMutated?.({
            action: 'cooldown_set',
            key: res.entry?.key ?? null,
            activeCount: res.activeCooldownCount,
          })
        } catch {
          // Never mask a persisted cooldown result
        }
      }

      return toToolResult(res as unknown as Record<string, unknown>, !res.ok)
    }

    // 4. Action: `cooldown_clear`
    if (req.action === 'cooldown_clear') {
      const res = await deps.cooldownStore.clearCooldown({
        key: asOptionalString(args.key),
        agent: asOptionalString(args.agent),
        model: asOptionalString(args.model),
        includeModels: args.includeModels === true,
        all: args.all === true,
      })

      if (res.clearedKeys.length > 0) {
        try {
          deps.onCooldownMutated?.({
            action: 'cooldown_clear',
            clearedKeys: res.clearedKeys,
            activeCount: res.remainingCount,
          })
        } catch {
          // Never mask a persisted clear result
        }
      }

      return toToolResult(res as unknown as Record<string, unknown>, !res.ok)
    }

    return toToolResult(
      {
        ok: false,
        error: {
          code: 'invalid_input',
          message: `Unsupported flowdeck_routing action: ${String(req.action)}`,
        },
      },
      true,
    )
  }
}
