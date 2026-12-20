/**
 * Kahn DAG topological layering (1..20 tasks + cycle gate), Write Conflict Matrix
 * (local Git auto-escalation to `new-child` or synthetic `writeConflictSerializationEdges[]`),
 * and concurrency failover DAG integration (ADR-0009 §3.1 Stages 1, 3 & 4).
 */
import { performance } from 'node:perf_hooks'
import type {
  FlowDeckConfigV1,
  HostKind,
  OrcaAgentCatalog,
  WorkspaceDispatchPresetV1,
  WorkspaceIsolation,
} from '../orca-types.ts'
import {
  allocateWaveConcurrencyAndFailover,
  type ConcurrencySerializationEdge,
  type ConcurrencySnapshotInput,
  type TaskAllocationDecision,
  type WaveAllocationSummary,
  type WaveTaskAllocationInput,
} from './concurrency-tracker.ts'
import type { CooldownSnapshotLike } from './cooldown-store.ts'

export const MAX_TASKS_PER_BATCH = 20
export const HIGH_WRITE_CONCURRENCY_THRESHOLD = 4
export const VALID_WORKSPACE_ISOLATIONS: readonly WorkspaceIsolation[] = Object.freeze([
  'current',
  'new-child',
])

const IS_WINDOWS = process.platform === 'win32'
const VALID_ISOLATION_SET = new Set<string>(VALID_WORKSPACE_ISOLATIONS)

export function normalizeFilePath(rawPath: unknown): string {
  if (typeof rawPath !== 'string') return ''
  let s = rawPath.trim().replace(/\\/g, '/')
  if (!s) return ''

  s = s.replace(/\/{2,}/g, '/')
  while (s.startsWith('./')) s = s.slice(2)
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  if (!s || s === '.' || s === '/') return '.'

  const wildcardIdx = s.search(/[*?]/)
  if (wildcardIdx !== -1) {
    const beforeWildcard = s.slice(0, wildcardIdx)
    const lastSlash = beforeWildcard.lastIndexOf('/')
    if (lastSlash === -1) return '.'
    const prefix = beforeWildcard.slice(0, lastSlash).replace(/\/+$/, '')
    return prefix || '.'
  }

  return s
}

function toCompareKey(normPath: string): string {
  return IS_WINDOWS ? normPath.toLowerCase() : normPath
}

export function pathsOverlap(pathA: string, pathB: string): boolean {
  const normA = normalizeFilePath(pathA)
  const normB = normalizeFilePath(pathB)
  if (!normA || !normB) return false
  if (normA === '.' || normB === '.') return true

  const keyA = toCompareKey(normA)
  const keyB = toCompareKey(normB)
  if (keyA === keyB) return true
  if (keyB.startsWith(`${keyA}/`) || keyA.startsWith(`${keyB}/`)) return true
  return false
}

function normalizeTaskFiles(files: unknown): string[] {
  if (!Array.isArray(files)) return []
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of files) {
    const norm = normalizeFilePath(item)
    if (!norm) continue
    const key = toCompareKey(norm)
    if (!seen.has(key)) {
      seen.add(key)
      out.push(norm)
    }
  }
  return out
}

export interface DagTaskInput {
  id: string
  roleKey?: string
  backend?: string
  enableWriteTools?: boolean
  files?: string[]
  workspaceIsolation?: WorkspaceIsolation | null
  dependsOn?: string[]
}

interface NormalizedDagTask {
  index: number
  id: string
  roleKey: string
  backend: string
  enableWriteTools: boolean
  files: string[]
  explicitIsolation: WorkspaceIsolation | null
  dependsOn: string[]
}

export interface WriteConflictRecord {
  waveIndex: number
  taskIds: [string, string]
  backends: [string, string]
  crossEngine: boolean
  severity: 'high' | 'medium'
  reason: 'overlapping_files' | 'unspecified_write_scope'
  overlappingFiles: string[]
  recommendation: 'serialize_via_deps' | 'isolate_new_child'
  suggestion: string
}

export interface WriteConflictSerializationEdge {
  from: string
  to: string
  waveIndex: number
  reason: string
}

export interface DagTaskDecision {
  taskId: string
  waveIndex: number
  recommendedIsolation: WorkspaceIsolation
  isolationDecisionSource:
    | 'explicit'
    | 'readonly_enforced'
    | 'dag_single_writer'
    | 'dag_write_conflict_high'
    | 'dag_write_conflict_medium'
    | 'dag_disjoint_writers'
    | 'non_git_or_remote_serialized'
  enableWriteTools: boolean
  backend: string
  hasWriteConflict: boolean
  escalatedWriteConflict: boolean
  conflictSeverities: Array<'high' | 'medium'>
}

export interface DagWaveSummary {
  waveIndex: number
  taskIds: string[]
  parallelCount: number
  writeTaskCount: number
  isolatedWriteCount: number
  hasWriteConflict: boolean
  writeConflicts: WriteConflictRecord[]
}

export interface DagWarning {
  code: string
  severity: 'warning'
  waveIndex: number
  isolatedWriteCount: number
  threshold: number
  taskIds: string[]
  message: string
}

export type DagPlanResult =
  | {
      ok: true
      taskCount: number
      waveCount: number
      maxWaveParallelism: number
      waves: DagWaveSummary[]
      writeConflictMatrix: WriteConflictRecord[]
      writeConflictSerializationEdges: WriteConflictSerializationEdge[]
      warnings: DagWarning[]
      decisions: Record<string, DagTaskDecision>
      elapsedMs: number
    }
  | {
      ok: false
      statusCode: 400
      code: 'INVALID_TASKS_BATCH' | 'DAG_CYCLE_DETECTED' | 'DAG_UNKNOWN_DEPENDENCY'
      error: string
      cycleTaskIds?: string[]
      taskId?: string
      missingDependency?: string
    }

function validateAndNormalizeTasks(
  tasks: unknown,
): { ok: true; tasks: NormalizedDagTask[]; byId: Map<string, NormalizedDagTask> } | Extract<DagPlanResult, { ok: false }> {
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > MAX_TASKS_PER_BATCH) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_TASKS_BATCH',
      error: `tasks must be a non-empty array with 1..${MAX_TASKS_PER_BATCH} items (got ${Array.isArray(tasks) ? tasks.length : typeof tasks}).`,
    }
  }

  const normalized: NormalizedDagTask[] = []
  const byId = new Map<string, NormalizedDagTask>()

  for (let i = 0; i < tasks.length; i += 1) {
    const raw = tasks[i] as Record<string, unknown> | null | undefined
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_TASKS_BATCH',
        error: `tasks[${i}] must be an object.`,
      }
    }

    const id = typeof raw.id === 'string' ? raw.id.trim() : ''
    if (!id) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_TASKS_BATCH',
        error: `tasks[${i}].id must be a non-empty string.`,
      }
    }

    if (byId.has(id)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_TASKS_BATCH',
        error: `Duplicate task id "${id}" in tasks batch.`,
      }
    }

    if (raw.dependsOn !== undefined && !Array.isArray(raw.dependsOn)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_TASKS_BATCH',
        error: `tasks[${i}].dependsOn must be an array of task IDs.`,
      }
    }

    const deps: string[] = []
    const seenDeps = new Set<string>()
    if (Array.isArray(raw.dependsOn)) {
      for (const d of raw.dependsOn) {
        const depId = typeof d === 'string' ? d.trim() : ''
        if (!depId) {
          return {
            ok: false,
            statusCode: 400,
            code: 'INVALID_TASKS_BATCH',
            error: `tasks[${i}].dependsOn contains an empty or non-string dependency ID.`,
          }
        }
        if (!seenDeps.has(depId)) {
          seenDeps.add(depId)
          deps.push(depId)
        }
      }
    }

    let explicitIsolation: WorkspaceIsolation | null = null
    if (raw.workspaceIsolation !== undefined && raw.workspaceIsolation !== null && raw.workspaceIsolation !== '') {
      if (typeof raw.workspaceIsolation !== 'string' || !VALID_ISOLATION_SET.has(raw.workspaceIsolation.trim())) {
        return {
          ok: false,
          statusCode: 400,
          code: 'INVALID_TASKS_BATCH',
          error: `tasks[${i}].workspaceIsolation "${String(raw.workspaceIsolation)}" is invalid; expected ${VALID_WORKSPACE_ISOLATIONS.join(' | ')}.`,
        }
      }
      explicitIsolation = raw.workspaceIsolation.trim() as WorkspaceIsolation
    }

    const rawBackend =
      typeof raw.backend === 'string' && raw.backend.trim() ? raw.backend.trim().toLowerCase() : 'claude'
    const entry: NormalizedDagTask = {
      index: i,
      id,
      roleKey: typeof raw.roleKey === 'string' ? raw.roleKey.trim() : '',
      backend: rawBackend,
      enableWriteTools: raw.enableWriteTools === true,
      files: normalizeTaskFiles(raw.files),
      explicitIsolation,
      dependsOn: deps,
    }

    byId.set(id, entry)
    normalized.push(entry)
  }

  for (const task of normalized) {
    for (const depId of task.dependsOn) {
      if (depId === task.id) {
        return {
          ok: false,
          statusCode: 400,
          code: 'DAG_CYCLE_DETECTED',
          error: `Self-dependency cycle detected on task "${task.id}".`,
          cycleTaskIds: [task.id],
        }
      }
      if (!byId.has(depId)) {
        return {
          ok: false,
          statusCode: 400,
          code: 'DAG_UNKNOWN_DEPENDENCY',
          error: `Task "${task.id}" depends on unknown task ID "${depId}".`,
          taskId: task.id,
          missingDependency: depId,
        }
      }
    }
  }

  return { ok: true, tasks: normalized, byId }
}

function runKahnLayers(
  tasks: NormalizedDagTask[],
): { ok: true; layers: NormalizedDagTask[][] } | Extract<DagPlanResult, { ok: false }> {
  const inDegree = new Map<string, number>()
  const dependents = new Map<string, NormalizedDagTask[]>()
  for (const t of tasks) {
    inDegree.set(t.id, t.dependsOn.length)
    dependents.set(t.id, [])
  }
  for (const t of tasks) {
    for (const depId of t.dependsOn) {
      dependents.get(depId)?.push(t)
    }
  }

  let frontier = tasks.filter((t) => (inDegree.get(t.id) ?? 0) === 0)
  const layers: NormalizedDagTask[][] = []
  let visited = 0

  while (frontier.length > 0) {
    frontier.sort((a, b) => a.index - b.index)
    layers.push(frontier)
    visited += frontier.length

    const nextFrontier: NormalizedDagTask[] = []
    for (const node of frontier) {
      for (const child of dependents.get(node.id) ?? []) {
        const nextDeg = (inDegree.get(child.id) ?? 1) - 1
        inDegree.set(child.id, nextDeg)
        if (nextDeg === 0) {
          nextFrontier.push(child)
        }
      }
    }
    frontier = nextFrontier
  }

  if (visited < tasks.length) {
    const cycleTaskIds = tasks.filter((t) => (inDegree.get(t.id) ?? 0) > 0).map((t) => t.id)
    return {
      ok: false,
      statusCode: 400,
      code: 'DAG_CYCLE_DETECTED',
      error: `Dependency cycle detected involving tasks: ${cycleTaskIds.join(', ')}.`,
      cycleTaskIds,
    }
  }

  return { ok: true, layers }
}

function detectWaveWriteConflicts(
  waveIndex: number,
  writeTasks: NormalizedDagTask[],
): WriteConflictRecord[] {
  const conflicts: WriteConflictRecord[] = []
  if (writeTasks.length < 2) return conflicts

  for (let i = 0; i < writeTasks.length; i += 1) {
    for (let j = i + 1; j < writeTasks.length; j += 1) {
      const a = writeTasks[i]
      const b = writeTasks[j]
      const crossEngine = a.backend !== b.backend

      if (a.files.length === 0 || b.files.length === 0) {
        conflicts.push({
          waveIndex,
          taskIds: [a.id, b.id],
          backends: [a.backend, b.backend],
          crossEngine,
          severity: 'medium',
          reason: 'unspecified_write_scope',
          overlappingFiles: [],
          recommendation: 'isolate_new_child',
          suggestion:
            '存在未声明 files[] 的并发写任务，已自动升格 --worktree new-child 隔离或在非 Git/锁定 current 环境下注入串行边。',
        })
        continue
      }

      const overlapping: string[] = []
      const seenOverlap = new Set<string>()
      for (const fa of a.files) {
        for (const fb of b.files) {
          if (pathsOverlap(fa, fb)) {
            const label = toCompareKey(fa) === toCompareKey(fb) ? fa : `${fa} <-> ${fb}`
            if (!seenOverlap.has(label)) {
              seenOverlap.add(label)
              overlapping.push(label)
            }
          }
        }
      }

      if (overlapping.length > 0) {
        conflicts.push({
          waveIndex,
          taskIds: [a.id, b.id],
          backends: [a.backend, b.backend],
          crossEngine,
          severity: 'high',
          reason: 'overlapping_files',
          overlappingFiles: overlapping,
          recommendation: 'serialize_via_deps',
          suggestion:
            '检测到同波次并发写路径交集，已自动升格 --worktree new-child（本机 Git 仓）或通过 writeConflictSerializationEdges 注入串行依赖。',
        })
      }
    }
  }

  return conflicts
}

export interface PlanTaskDagOptions {
  hostKind?: HostKind
  isGitRepo?: boolean
}

/**
 * Deterministically compile 1..20 tasks into Kahn topological waves, compute the Write Conflict Matrix,
 * and resolve overlapping writes via local Git `new-child` auto-escalation or `writeConflictSerializationEdges[]`
 * (ADR-0009 §3.1 Stages 1 & 3).
 */
export function planTaskDag(tasks: DagTaskInput[], options: PlanTaskDagOptions = {}): DagPlanResult {
  const t0 = performance.now()
  const hostKind: HostKind = options.hostKind ?? 'local'
  const canEscalateWorktree =
    (hostKind === 'local' && options.isGitRepo !== false) || hostKind === 'paired-server'

  const validated = validateAndNormalizeTasks(tasks)
  if (!validated.ok) return validated

  const layered = runKahnLayers(validated.tasks)
  if (!layered.ok) return layered

  const waves: DagWaveSummary[] = []
  const allWriteConflicts: WriteConflictRecord[] = []
  const writeConflictSerializationEdges: WriteConflictSerializationEdge[] = []
  const warnings: DagWarning[] = []
  const decisions: Record<string, DagTaskDecision> = {}
  let maxWaveParallelism = 0

  for (let waveIndex = 0; waveIndex < layered.layers.length; waveIndex += 1) {
    const waveTasks = layered.layers[waveIndex]
    if (waveTasks.length > maxWaveParallelism) {
      maxWaveParallelism = waveTasks.length
    }

    const writeTasks = waveTasks.filter((t) => t.enableWriteTools)
    const waveConflicts = detectWaveWriteConflicts(waveIndex, writeTasks)
    allWriteConflicts.push(...waveConflicts)

    const taskConflictSeverities = new Map<string, Set<'high' | 'medium'>>()
    for (const conflict of waveConflicts) {
      for (const tid of conflict.taskIds) {
        let set = taskConflictSeverities.get(tid)
        if (!set) {
          set = new Set()
          taskConflictSeverities.set(tid, set)
        }
        set.add(conflict.severity)
      }
    }

    const isolatedWriteTaskIds: string[] = []

    for (const task of waveTasks) {
      const severities = taskConflictSeverities.get(task.id)
      const hasHigh = Boolean(severities?.has('high'))
      const hasMedium = Boolean(severities?.has('medium'))
      const hasConflict = hasHigh || hasMedium

      let recommendedIsolation: WorkspaceIsolation
      let isolationDecisionSource: DagTaskDecision['isolationDecisionSource']
      let escalatedWriteConflict = false

      if (!task.enableWriteTools) {
        recommendedIsolation = hostKind === 'paired-server' ? 'new-child' : 'current'
        isolationDecisionSource =
          task.explicitIsolation === 'current' ? 'explicit' : 'readonly_enforced'
      } else if (task.explicitIsolation === 'current') {
        recommendedIsolation = 'current'
        isolationDecisionSource = 'explicit'
      } else if (task.explicitIsolation === 'new-child') {
        if (canEscalateWorktree) {
          recommendedIsolation = 'new-child'
          isolationDecisionSource = 'explicit'
        } else {
          recommendedIsolation = 'current'
          isolationDecisionSource = 'non_git_or_remote_serialized'
        }
      } else if (writeTasks.length === 1) {
        recommendedIsolation = hostKind === 'paired-server' ? 'new-child' : 'current'
        isolationDecisionSource = 'dag_single_writer'
      } else if (canEscalateWorktree) {
        recommendedIsolation = 'new-child'
        if (hasHigh) {
          isolationDecisionSource = 'dag_write_conflict_high'
          escalatedWriteConflict = true
        } else if (hasMedium) {
          isolationDecisionSource = 'dag_write_conflict_medium'
          escalatedWriteConflict = true
        } else {
          isolationDecisionSource = 'dag_disjoint_writers'
        }
      } else {
        recommendedIsolation = 'current'
        isolationDecisionSource = 'non_git_or_remote_serialized'
      }

      if (task.enableWriteTools && recommendedIsolation === 'new-child') {
        isolatedWriteTaskIds.push(task.id)
      }

      decisions[task.id] = {
        taskId: task.id,
        waveIndex,
        recommendedIsolation,
        isolationDecisionSource,
        enableWriteTools: task.enableWriteTools,
        backend: task.backend,
        hasWriteConflict: hasConflict,
        escalatedWriteConflict,
        conflictSeverities: severities ? [...severities] : [],
      }
    }

    // Serialize conflicting tasks that remain in `current` (non-Git, SSH, or pinned `current`)
    const seenEdgeKeys = new Set<string>()
    for (const conflict of waveConflicts) {
      const [idA, idB] = conflict.taskIds
      const decA = decisions[idA]
      const decB = decisions[idB]
      if (decA?.recommendedIsolation === 'current' && decB?.recommendedIsolation === 'current') {
        const edgeKey = `${idA}->${idB}`
        if (!seenEdgeKeys.has(edgeKey)) {
          seenEdgeKeys.add(edgeKey)
          writeConflictSerializationEdges.push({
            from: idA,
            to: idB,
            waveIndex,
            reason:
              conflict.reason === 'overlapping_files'
                ? `write_conflict_overlapping_files:${conflict.overlappingFiles.join(',')}`
                : 'write_conflict_unspecified_scope',
          })
        }
      }
    }

    if (isolatedWriteTaskIds.length > HIGH_WRITE_CONCURRENCY_THRESHOLD) {
      warnings.push({
        code: 'HIGH_WRITE_CONCURRENCY',
        severity: 'warning',
        waveIndex,
        isolatedWriteCount: isolatedWriteTaskIds.length,
        threshold: HIGH_WRITE_CONCURRENCY_THRESHOLD,
        taskIds: isolatedWriteTaskIds,
        message: `Wave ${waveIndex} schedules ${isolatedWriteTaskIds.length} concurrent isolated write tasks (> ${HIGH_WRITE_CONCURRENCY_THRESHOLD}); consider staggering via --deps to avoid Git worktree/index lock contention.`,
      })
    }

    waves.push({
      waveIndex,
      taskIds: waveTasks.map((t) => t.id),
      parallelCount: waveTasks.length,
      writeTaskCount: writeTasks.length,
      isolatedWriteCount: isolatedWriteTaskIds.length,
      hasWriteConflict: waveConflicts.length > 0,
      writeConflicts: waveConflicts,
    })
  }

  return {
    ok: true,
    taskCount: validated.tasks.length,
    waveCount: waves.length,
    maxWaveParallelism,
    waves,
    writeConflictMatrix: allWriteConflicts,
    writeConflictSerializationEdges,
    warnings,
    decisions,
    elapsedMs: Number((performance.now() - t0).toFixed(3)),
  }
}

export interface DagConcurrencyTaskInput extends WaveTaskAllocationInput {
  dependsOn?: string[]
}

export interface ApplyConcurrencyFailoverResult {
  decisionsByTaskId: Record<string, TaskAllocationDecision>
  orderedAllocations: TaskAllocationDecision[]
  concurrencySerializationEdges: ConcurrencySerializationEdge[]
  syntheticDepsByTaskId: Record<string, string[]>
  effectiveDependsOnByTaskId: Record<string, string[]>
  summary: WaveAllocationSummary
}

export function applyConcurrencyFailoverToDag(options: {
  dag?: Extract<DagPlanResult, { ok: true }> | null
  taskInputs: DagConcurrencyTaskInput[]
  config?: FlowDeckConfigV1 | null
  workspacePreset?: WorkspaceDispatchPresetV1 | null
  isMultiTicketOrchestration?: boolean
  agentCatalog?: OrcaAgentCatalog | null
  concurrencySnapshot?: ConcurrencySnapshotInput
  cooldownSnapshot?: CooldownSnapshotLike
  now?: number
  executionPath?: 'worker-start' | 'quick-dispatch'
}): ApplyConcurrencyFailoverResult {
  const byId = new Map<string, DagConcurrencyTaskInput>()
  for (let i = 0; i < options.taskInputs.length; i += 1) {
    const item = options.taskInputs[i]
    const id = String(item.planTaskId ?? item.id ?? `t${i + 1}`)
    byId.set(id, {
      ...item,
      id,
      planTaskId: id,
      inputIndex:
        typeof item.inputIndex === 'number' && Number.isInteger(item.inputIndex) ? item.inputIndex : i,
    })
  }

  let waveBuckets: DagConcurrencyTaskInput[][]
  if (options.dag && options.dag.waves.length > 0) {
    waveBuckets = options.dag.waves.map((w) =>
      w.taskIds.map((tid) => byId.get(tid)).filter((t): t is DagConcurrencyTaskInput => Boolean(t)),
    )
  } else {
    waveBuckets = [[...byId.values()]]
  }

  const allocation = allocateWaveConcurrencyAndFailover({
    waves: waveBuckets,
    config: options.config,
    workspacePreset: options.workspacePreset,
    isMultiTicketOrchestration: options.isMultiTicketOrchestration,
    agentCatalog: options.agentCatalog,
    concurrencySnapshot: options.concurrencySnapshot,
    cooldownSnapshot: options.cooldownSnapshot,
    now: options.now,
    executionPath: options.executionPath,
  })

  const syntheticDepsByTaskId: Record<string, string[]> = {}
  if (options.dag?.writeConflictSerializationEdges) {
    for (const edge of options.dag.writeConflictSerializationEdges) {
      if (!syntheticDepsByTaskId[edge.to]) syntheticDepsByTaskId[edge.to] = []
      if (!syntheticDepsByTaskId[edge.to].includes(edge.from)) {
        syntheticDepsByTaskId[edge.to].push(edge.from)
      }
    }
  }
  for (const edge of allocation.concurrencySerializationEdges) {
    if (!syntheticDepsByTaskId[edge.toTaskId]) syntheticDepsByTaskId[edge.toTaskId] = []
    if (!syntheticDepsByTaskId[edge.toTaskId].includes(edge.fromTaskId)) {
      syntheticDepsByTaskId[edge.toTaskId].push(edge.fromTaskId)
    }
  }

  const effectiveDependsOnByTaskId: Record<string, string[]> = {}
  for (const [tid, item] of byId.entries()) {
    const userDeps = Array.isArray(item.dependsOn)
      ? item.dependsOn.filter((d): d is string => typeof d === 'string' && d.trim().length > 0).map((d) => d.trim())
      : []
    const synDeps = syntheticDepsByTaskId[tid] ?? []
    const merged: string[] = []
    const seen = new Set<string>()
    for (const d of [...userDeps, ...synDeps]) {
      if (!seen.has(d)) {
        seen.add(d)
        merged.push(d)
      }
    }
    effectiveDependsOnByTaskId[tid] = merged
  }

  return {
    decisionsByTaskId: allocation.decisionsByTaskId,
    orderedAllocations: allocation.orderedAllocations,
    concurrencySerializationEdges: allocation.concurrencySerializationEdges,
    syntheticDepsByTaskId,
    effectiveDependsOnByTaskId,
    summary: allocation.summary,
  }
}
