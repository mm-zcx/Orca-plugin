/**
 * orchestration-observer.ts — Path A strictly read-only orchestration observation &
 * `--from`-free safe `stopWorker` / `releaseWorker`.
 *
 * IRON RED LINE (ADR-0009 §1.4):
 *   - ZERO `--from` spoofing: NEVER accepts or passes `--from`.
 *   - NEVER invokes `run-create`, `task-create`, `worker-start`, `send`, `ask`, `reply`, `check`, `gate-resolve`, or `deny`.
 *   - All subprocess calls flow strictly through `./cli-transport.ts` (zero direct `node:child_process`).
 *   - Reserves a future Host API adapter hook (`deps.hostOrchestrationObserver`) for `hostOrchestrationApi`.
 */
import {
  ORCA_CLI_TIMEOUT_LAUNCH_MS,
  ORCA_CLI_TIMEOUT_QUERY_MS,
  ORCA_CLI_TIMEOUT_READ_MS,
  classifyHostKind,
  runOrcaCliJson,
  runOrcaCliText,
  safeJsonParse,
  type OrcaCliTransportDeps,
  type RelayFailureReason,
} from './cli-transport.ts'
import { stripOrcaSessionPrefix } from './session-actions.ts'

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function nonEmptyString(value: unknown): string {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : ''
}

export interface HostOrchestrationObserverAdapter {
  readonly listRuns?: (params?: ListRunsParams) => Promise<ListRunsResult>
  readonly showRun?: (runId: string) => Promise<ShowRunResult>
  readonly listTasks?: (runId: string) => Promise<ListTasksResult>
  readonly listWorkers?: (params?: ListWorkersParams) => Promise<ListWorkersResult>
  readonly listGates?: (runId: string) => Promise<ListGatesResult>
}

export interface OrchestrationObserverDeps extends OrcaCliTransportDeps {
  /** Future Host API orchestration read adapter seam (`features.hostOrchestrationApi`, ADR-0009 §1.3). */
  readonly hostOrchestrationObserver?: HostOrchestrationObserverAdapter
}

export interface ListRunsParams {
  readonly limit?: number
  readonly hostId?: string | null
}

export type ListRunsResult =
  | { readonly ok: true; readonly runs: Array<Record<string, unknown>>; readonly raw: Record<string, unknown> }
  | { readonly ok: false; readonly runs: Array<Record<string, unknown>>; readonly reason: RelayFailureReason; readonly message: string }

export type ShowRunResult =
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }

export type ListTasksResult =
  | { readonly ok: true; readonly tasks: Array<Record<string, unknown>> }
  | { readonly ok: false; readonly tasks: Array<Record<string, unknown>>; readonly reason: RelayFailureReason; readonly message: string }

export interface ListWorkersParams {
  readonly runId?: string | null
  readonly terminalState?: string | null
  readonly includeRemote?: boolean
  readonly full?: boolean
  readonly limit?: number
  readonly cursor?: string | null
  readonly hostId?: string | null
}

export type ListWorkersResult =
  | {
      readonly ok: true
      readonly workers: Array<Record<string, unknown>>
      readonly nextCursor: string | null
      readonly raw: Record<string, unknown>
    }
  | {
      readonly ok: false
      readonly workers: Array<Record<string, unknown>>
      readonly nextCursor: null
      readonly reason: RelayFailureReason
      readonly message: string
    }

export type ListGatesResult =
  | { readonly ok: true; readonly gates: Array<Record<string, unknown>> }
  | { readonly ok: false; readonly gates: Array<Record<string, unknown>>; readonly reason: RelayFailureReason; readonly message: string }

export interface ReadWorkerParams {
  readonly dispatchId: string
  readonly limit?: number
  readonly cursor?: string | null
  readonly source?: 'auto' | 'structured' | 'terminal'
  readonly hostId?: string | null
}

export type ReadWorkerResult =
  | {
      readonly ok: true
      readonly dispatchId: string
      readonly entries: Array<Record<string, unknown>>
      readonly nextCursor: string | null
      readonly result: Record<string, unknown>
    }
  | {
      readonly ok: false
      readonly dispatchId: string
      readonly entries: Array<Record<string, unknown>>
      readonly nextCursor: null
      readonly reason: RelayFailureReason
      readonly message: string
    }

export interface ReadStructuredAgentSessionParams {
  readonly sessionId: string
  readonly limit?: number
  readonly hostId?: string | null
}

export type ReadStructuredAgentSessionResult =
  | {
      readonly ok: true
      readonly sessionId: string
      readonly messages: Array<Record<string, unknown>>
      readonly entries: Array<Record<string, unknown>>
      readonly result: Record<string, unknown>
    }
  | {
      readonly ok: false
      readonly sessionId: string
      readonly messages: Array<Record<string, unknown>>
      readonly entries: Array<Record<string, unknown>>
      readonly reason: RelayFailureReason
      readonly message: string
    }

export interface GetBriefParams {
  readonly dispatchId?: string | null
  readonly taskId?: string | null
  readonly hostId?: string | null
}

export type GetBriefResult =
  | { readonly ok: true; readonly brief: string; readonly raw: unknown }
  | { readonly ok: false; readonly brief: ''; readonly reason: RelayFailureReason; readonly message: string }

export type WorkerCleanupResult =
  | { readonly ok: true; readonly dispatchId: string; readonly result: Record<string, unknown> }
  | {
      readonly ok: false
      readonly dispatchId: string
      readonly code: 'relay_failed'
      readonly reason: RelayFailureReason
      readonly errorCode?: string
      readonly message: string
    }

/** Read-only query: `orca orchestration run-list --environment local --json`. */
export async function listRuns(
  params: ListRunsParams = {},
  deps: OrchestrationObserverDeps = {},
): Promise<ListRunsResult> {
  if (typeof deps.hostOrchestrationObserver?.listRuns === 'function') {
    return deps.hostOrchestrationObserver.listRuns(params)
  }
  const args = ['orchestration', 'run-list']
  if (typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0) {
    args.push('--limit', String(Math.min(200, params.limit)))
  }
  args.push('--json')
  const res = await runOrcaCliJson(
    { args, hostId: params.hostId, timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS },
    deps,
  )
  if (!res.ok) return { ok: false, runs: [], reason: res.reason, message: res.message }
  const runs = Array.isArray(res.result.runs) ? res.result.runs.filter(isPlainObject) : []
  return { ok: true, runs, raw: res.result }
}

/** Read-only query: `orca orchestration run-show --id <runId> --full --environment local --json`. */
export async function showRun(
  runId: string,
  deps: OrchestrationObserverDeps = {},
): Promise<ShowRunResult> {
  const id = nonEmptyString(runId)
  if (!id) return { ok: false, reason: 'invalid_params', message: 'runId is required' }
  if (typeof deps.hostOrchestrationObserver?.showRun === 'function') {
    return deps.hostOrchestrationObserver.showRun(id)
  }
  const res = await runOrcaCliJson(
    {
      args: ['orchestration', 'run-show', '--id', id, '--full', '--json'],
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS,
    },
    deps,
  )
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message }
  return { ok: true, result: res.result }
}

/** Read-only query: `orca orchestration task-list --run <runId> --environment local --json`. */
export async function listTasks(
  runId: string,
  deps: OrchestrationObserverDeps = {},
): Promise<ListTasksResult> {
  const id = nonEmptyString(runId)
  if (!id) return { ok: false, tasks: [], reason: 'invalid_params', message: 'runId is required' }
  if (typeof deps.hostOrchestrationObserver?.listTasks === 'function') {
    return deps.hostOrchestrationObserver.listTasks(id)
  }
  const res = await runOrcaCliJson(
    {
      args: ['orchestration', 'task-list', '--run', id, '--json'],
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS,
    },
    deps,
  )
  if (!res.ok) return { ok: false, tasks: [], reason: res.reason, message: res.message }
  const tasks = Array.isArray(res.result.tasks) ? res.result.tasks.filter(isPlainObject) : []
  return { ok: true, tasks }
}

/** Read-only query: `orca orchestration worker-list ... --environment local --json`. */
export async function listWorkers(
  params: ListWorkersParams = {},
  deps: OrchestrationObserverDeps = {},
): Promise<ListWorkersResult> {
  if (typeof deps.hostOrchestrationObserver?.listWorkers === 'function') {
    return deps.hostOrchestrationObserver.listWorkers(params)
  }
  const args = ['orchestration', 'worker-list']
  if (nonEmptyString(params.runId)) args.push('--run', nonEmptyString(params.runId))
  if (nonEmptyString(params.terminalState)) args.push('--terminal-state', nonEmptyString(params.terminalState))
  if (params.includeRemote) args.push('--include-remote')
  if (typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0) {
    args.push('--limit', String(Math.min(100, params.limit)))
  }
  if (nonEmptyString(params.cursor)) args.push('--cursor', nonEmptyString(params.cursor))
  args.push('--json')
  if (params.full) args.push('--full')

  const res = await runOrcaCliJson(
    { args, hostId: params.hostId, timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS },
    deps,
  )
  if (!res.ok) {
    return { ok: false, workers: [], nextCursor: null, reason: res.reason, message: res.message }
  }
  const rawWorkers = Array.isArray(res.result.workers)
    ? res.result.workers
    : Array.isArray(res.result.dispatches)
      ? res.result.dispatches
      : []
  const workers = rawWorkers.filter(isPlainObject)
  const pageObj = isPlainObject(res.result.page) ? res.result.page : null
  const nextCursor =
    nonEmptyString(pageObj?.nextCursor)
    || nonEmptyString(res.result.nextCursor)
    || nonEmptyString(res.receipt.nextCursor)
    || null
  return { ok: true, workers, nextCursor, raw: res.result }
}

/** Read-only query: `orca orchestration gate-list --run <runId> --environment local --json`. */
export async function listGates(
  runId: string,
  deps: OrchestrationObserverDeps = {},
): Promise<ListGatesResult> {
  const id = nonEmptyString(runId)
  if (!id) return { ok: false, gates: [], reason: 'invalid_params', message: 'runId is required' }
  if (typeof deps.hostOrchestrationObserver?.listGates === 'function') {
    return deps.hostOrchestrationObserver.listGates(id)
  }
  const res = await runOrcaCliJson(
    {
      args: ['orchestration', 'gate-list', '--run', id, '--json'],
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_QUERY_MS,
    },
    deps,
  )
  if (!res.ok) return { ok: false, gates: [], reason: res.reason, message: res.message }
  const gates = Array.isArray(res.result.gates) ? res.result.gates.filter(isPlainObject) : []
  return { ok: true, gates }
}

/** Read-only query: `orca orchestration worker-read --dispatch <id> ... --environment local --json` (15s timeout). */
export async function readWorker(
  params: ReadWorkerParams,
  deps: OrchestrationObserverDeps = {},
): Promise<ReadWorkerResult> {
  const id = nonEmptyString(params.dispatchId)
  if (!id) {
    return { ok: false, dispatchId: '', entries: [], nextCursor: null, reason: 'invalid_params', message: 'dispatchId is required' }
  }
  const args = ['orchestration', 'worker-read', '--dispatch', id, '--source', params.source ?? 'auto']
  if (typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0) {
    args.push('--limit', String(Math.min(100, params.limit)))
  }
  if (nonEmptyString(params.cursor)) {
    args.push('--cursor', nonEmptyString(params.cursor))
  }
  args.push('--json')

  const res = await runOrcaCliJson(
    { args, hostId: params.hostId, timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_READ_MS },
    deps,
  )
  if (!res.ok) {
    return { ok: false, dispatchId: id, entries: [], nextCursor: null, reason: res.reason, message: res.message }
  }
  const rawEntries = Array.isArray(res.result.entries)
    ? res.result.entries
    : Array.isArray(res.result.messages)
      ? res.result.messages
      : Array.isArray(res.result.events)
        ? res.result.events
        : []
  const entries = rawEntries.filter(isPlainObject)
  const nextCursor =
    nonEmptyString(res.result.nextCursor)
    || nonEmptyString(res.result.cursor)
    || nonEmptyString(res.result.next_cursor)
    || null
  return { ok: true, dispatchId: id, entries, nextCursor, result: res.result }
}

/**
 * Read-only query for local Structured Chat sessions (`orca agent read <id> --limit <n> --environment local --json`).
 * Strictly local-only (zero WSL wakeup; never reads Terminal PTY text).
 */
export async function readStructuredAgentSession(
  params: ReadStructuredAgentSessionParams,
  deps: OrchestrationObserverDeps = {},
): Promise<ReadStructuredAgentSessionResult> {
  if (classifyHostKind(params.hostId) !== 'local') {
    return {
      ok: false,
      sessionId: nonEmptyString(params.sessionId),
      messages: [],
      entries: [],
      reason: 'remote_host',
      message: `非本机宿主（${String(params.hostId)}）禁止读取 Structured Chat 会话`,
    }
  }
  const sessionId = stripOrcaSessionPrefix(params.sessionId)
  if (!sessionId) {
    return {
      ok: false,
      sessionId: '',
      messages: [],
      entries: [],
      reason: 'invalid_params',
      message: 'sessionId is required',
    }
  }
  const limit = typeof params.limit === 'number' && Number.isInteger(params.limit) && params.limit > 0
    ? Math.min(100, params.limit)
    : 5
  const res = await runOrcaCliJson(
    {
      args: ['agent', 'read', sessionId, '--limit', String(limit), '--json'],
      hostId: params.hostId,
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_READ_MS,
    },
    deps,
  )
  if (!res.ok) {
    return {
      ok: false,
      sessionId,
      messages: [],
      entries: [],
      reason: res.reason,
      message: res.message,
    }
  }
  const rawMessages = Array.isArray(res.result.messages)
    ? res.result.messages
    : Array.isArray(res.result.entries)
      ? res.result.entries
      : Array.isArray(res.result.items)
        ? res.result.items
        : []
  const messages = rawMessages.filter(isPlainObject)
  return {
    ok: true,
    sessionId,
    messages,
    entries: messages,
    result: res.result,
  }
}

/** Read-only query: `orca orchestration brief (--dispatch <id> | --task <id>) --environment local`. */
export async function getBrief(
  params: GetBriefParams,
  deps: OrchestrationObserverDeps = {},
): Promise<GetBriefResult> {
  const dispatchId = nonEmptyString(params.dispatchId)
  const taskId = nonEmptyString(params.taskId)
  if (!dispatchId && !taskId) {
    return { ok: false, brief: '', reason: 'invalid_params', message: 'dispatchId or taskId is required' }
  }
  const args = ['orchestration', 'brief']
  if (dispatchId) args.push('--dispatch', dispatchId)
  else args.push('--task', taskId)

  const res = await runOrcaCliText(
    { args, hostId: params.hostId, timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_READ_MS },
    deps,
  )
  if (!res.ok) {
    return { ok: false, brief: '', reason: res.reason, message: res.message }
  }
  const parsed = safeJsonParse(res.stdout)
  const resultObj = parsed && isPlainObject(parsed.result) ? parsed.result : null
  const brief =
    (typeof resultObj?.brief === 'string' && resultObj.brief)
    || (typeof resultObj?.spec === 'string' && resultObj.spec)
    || (typeof parsed?.brief === 'string' && parsed.brief)
    || res.stdout
  return { ok: true, brief, raw: parsed ?? res.stdout }
}

/**
 * Safe `--from`-free Worker stop: `orca orchestration worker-stop --dispatch <id> --environment local --json`.
 * Never passes `--from`.
 */
export async function stopWorker(
  dispatchId: string,
  deps: OrchestrationObserverDeps = {},
): Promise<WorkerCleanupResult> {
  const id = nonEmptyString(dispatchId)
  if (!id) {
    return {
      ok: false,
      dispatchId: '',
      code: 'relay_failed',
      reason: 'invalid_params',
      message: 'dispatchId is required',
    }
  }
  const res = await runOrcaCliJson(
    {
      args: ['orchestration', 'worker-stop', '--dispatch', id, '--json'],
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_LAUNCH_MS,
    },
    deps,
  )
  if (!res.ok) {
    return {
      ok: false,
      dispatchId: id,
      code: 'relay_failed',
      reason: res.reason,
      errorCode: res.errorCode,
      message: res.message,
    }
  }
  return { ok: true, dispatchId: id, result: res.result }
}

/**
 * Safe `--from`-free Worker release: `orca orchestration worker-release --dispatch <id> --environment local --json`.
 * Never passes `--from`.
 */
export async function releaseWorker(
  dispatchId: string,
  deps: OrchestrationObserverDeps = {},
): Promise<WorkerCleanupResult> {
  const id = nonEmptyString(dispatchId)
  if (!id) {
    return {
      ok: false,
      dispatchId: '',
      code: 'relay_failed',
      reason: 'invalid_params',
      message: 'dispatchId is required',
    }
  }
  const res = await runOrcaCliJson(
    {
      args: ['orchestration', 'worker-release', '--dispatch', id, '--json'],
      timeoutMs: deps.timeoutMs ?? ORCA_CLI_TIMEOUT_LAUNCH_MS,
    },
    deps,
  )
  if (!res.ok) {
    return {
      ok: false,
      dispatchId: id,
      code: 'relay_failed',
      reason: res.reason,
      errorCode: res.errorCode,
      message: res.message,
    }
  }
  return { ok: true, dispatchId: id, result: res.result }
}
