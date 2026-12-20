import { performance } from 'node:perf_hooks';
import { allocateWaveConcurrencyAndFailover } from './concurrency-tracker.js';

export const MAX_TASKS_PER_BATCH = 20;
export const HIGH_WRITE_CONCURRENCY_THRESHOLD = 4;
export const VALID_WORKSPACE_ISOLATIONS = Object.freeze(['current', 'new-child']);

const IS_WINDOWS = process.platform === 'win32';
const VALID_ISOLATION_SET = new Set(VALID_WORKSPACE_ISOLATIONS);

/**
 * Normalize a task file/directory path hint into a canonical POSIX-like form
 * for deterministic conflict detection.
 */
export function normalizeFilePath(rawPath) {
  if (typeof rawPath !== 'string') return '';
  let s = rawPath.trim().replace(/\\/g, '/');
  if (!s) return '';

  // Collapse repeated slashes
  s = s.replace(/\/{2,}/g, '/');

  // Strip leading "./" segments
  while (s.startsWith('./')) {
    s = s.slice(2);
  }

  // Strip trailing slashes (except pure root "/")
  while (s.length > 1 && s.endsWith('/')) {
    s = s.slice(0, -1);
  }

  if (!s || s === '.' || s === '/') return '.';

  // If the path contains glob wildcards (* or ?), reduce conservatively to its static directory prefix
  const wildcardIdx = s.search(/[*?]/);
  if (wildcardIdx !== -1) {
    const beforeWildcard = s.slice(0, wildcardIdx);
    const lastSlash = beforeWildcard.lastIndexOf('/');
    if (lastSlash === -1) return '.';
    const prefix = beforeWildcard.slice(0, lastSlash).replace(/\/+$/, '');
    return prefix || '.';
  }

  return s;
}

function toCompareKey(normPath) {
  return IS_WINDOWS ? normPath.toLowerCase() : normPath;
}

/**
 * Check whether two file/directory scopes overlap (exact match, directory prefix,
 * or whole-repo "." scope).
 */
export function pathsOverlap(pathA, pathB) {
  const normA = normalizeFilePath(pathA);
  const normB = normalizeFilePath(pathB);
  if (!normA || !normB) return false;
  if (normA === '.' || normB === '.') return true;

  const keyA = toCompareKey(normA);
  const keyB = toCompareKey(normB);
  if (keyA === keyB) return true;
  if (keyB.startsWith(`${keyA}/`) || keyA.startsWith(`${keyB}/`)) return true;
  return false;
}

function normalizeTaskFiles(files) {
  if (!Array.isArray(files)) return [];
  const seen = new Set();
  const out = [];
  for (const item of files) {
    const norm = normalizeFilePath(item);
    if (!norm) continue;
    const key = toCompareKey(norm);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(norm);
    }
  }
  return out;
}

function validateAndNormalizeTasks(tasks) {
  if (!Array.isArray(tasks) || tasks.length < 1 || tasks.length > MAX_TASKS_PER_BATCH) {
    return {
      ok: false,
      statusCode: 400,
      code: 'INVALID_TASKS_BATCH',
      error: `tasks must be a non-empty array with 1..${MAX_TASKS_PER_BATCH} items (got ${Array.isArray(tasks) ? tasks.length : typeof tasks}).`,
    };
  }

  const normalized = [];
  const byId = new Map();

  for (let i = 0; i < tasks.length; i += 1) {
    const raw = tasks[i];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_TASKS_BATCH',
        error: `tasks[${i}] must be an object.`,
      };
    }

    const id = typeof raw.id === 'string' ? raw.id.trim() : '';
    if (!id) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_TASKS_BATCH',
        error: `tasks[${i}].id must be a non-empty string.`,
      };
    }

    if (byId.has(id)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_TASKS_BATCH',
        error: `Duplicate task id "${id}" in tasks batch.`,
      };
    }

    if (raw.dependsOn !== undefined && !Array.isArray(raw.dependsOn)) {
      return {
        ok: false,
        statusCode: 400,
        code: 'INVALID_TASKS_BATCH',
        error: `tasks[${i}].dependsOn must be an array of task IDs.`,
      };
    }

    const deps = [];
    const seenDeps = new Set();
    if (Array.isArray(raw.dependsOn)) {
      for (const d of raw.dependsOn) {
        const depId = typeof d === 'string' ? d.trim() : '';
        if (!depId) {
          return {
            ok: false,
            statusCode: 400,
            code: 'INVALID_TASKS_BATCH',
            error: `tasks[${i}].dependsOn contains an empty or non-string dependency ID.`,
          };
        }
        if (!seenDeps.has(depId)) {
          seenDeps.add(depId);
          deps.push(depId);
        }
      }
    }

    let explicitIsolation = null;
    if (raw.workspaceIsolation !== undefined && raw.workspaceIsolation !== null && raw.workspaceIsolation !== '') {
      if (typeof raw.workspaceIsolation !== 'string' || !VALID_ISOLATION_SET.has(raw.workspaceIsolation.trim())) {
        return {
          ok: false,
          statusCode: 400,
          code: 'INVALID_TASKS_BATCH',
          error: `tasks[${i}].workspaceIsolation "${String(raw.workspaceIsolation)}" is invalid; expected ${VALID_WORKSPACE_ISOLATIONS.join(' | ')}.`,
        };
      }
      explicitIsolation = raw.workspaceIsolation.trim();
    }

    const rawBackend = typeof raw.backend === 'string' && raw.backend.trim()
      ? raw.backend.trim().toLowerCase()
      : 'claude';
    const entry = {
      index: i,
      id,
      roleKey: typeof raw.roleKey === 'string' ? raw.roleKey.trim() : (typeof raw.agent === 'string' ? raw.agent.trim() : ''),
      backend: rawBackend,
      enableWriteTools: raw.enableWriteTools === true,
      files: normalizeTaskFiles(raw.files),
      explicitIsolation,
      dependsOn: deps,
    };

    byId.set(id, entry);
    normalized.push(entry);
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
        };
      }
      if (!byId.has(depId)) {
        return {
          ok: false,
          statusCode: 400,
          code: 'DAG_UNKNOWN_DEPENDENCY',
          error: `Task "${task.id}" depends on unknown task ID "${depId}".`,
          taskId: task.id,
          missingDependency: depId,
        };
      }
    }
  }

  return { ok: true, tasks: normalized, byId };
}

function runKahnLayers(tasks) {
  const inDegree = new Map();
  const dependents = new Map();
  for (const t of tasks) {
    inDegree.set(t.id, t.dependsOn.length);
    dependents.set(t.id, []);
  }
  for (const t of tasks) {
    for (const depId of t.dependsOn) {
      dependents.get(depId).push(t);
    }
  }

  let frontier = tasks.filter((t) => inDegree.get(t.id) === 0);
  const layers = [];
  let visited = 0;

  while (frontier.length > 0) {
    frontier.sort((a, b) => a.index - b.index);
    layers.push(frontier);
    visited += frontier.length;

    const nextFrontier = [];
    for (const node of frontier) {
      for (const child of dependents.get(node.id)) {
        const nextDeg = inDegree.get(child.id) - 1;
        inDegree.set(child.id, nextDeg);
        if (nextDeg === 0) {
          nextFrontier.push(child);
        }
      }
    }
    frontier = nextFrontier;
  }

  if (visited < tasks.length) {
    const cycleTaskIds = tasks
      .filter((t) => (inDegree.get(t.id) ?? 0) > 0)
      .map((t) => t.id);
    return {
      ok: false,
      statusCode: 400,
      code: 'DAG_CYCLE_DETECTED',
      error: `Dependency cycle detected involving tasks: ${cycleTaskIds.join(', ')}.`,
      cycleTaskIds,
    };
  }

  return { ok: true, layers };
}

function detectWaveWriteConflicts(waveIndex, writeTasks) {
  const conflicts = [];
  if (writeTasks.length < 2) return conflicts;

  for (let i = 0; i < writeTasks.length; i += 1) {
    for (let j = i + 1; j < writeTasks.length; j += 1) {
      const a = writeTasks[i];
      const b = writeTasks[j];
      const crossEngine = a.backend !== b.backend;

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
          suggestion: '存在未声明 files[] 的并发写任务，建议补充精确文件范围、使用 --worktree new-child 隔离，或通过 --deps 拆分为前后波次。',
        });
        continue;
      }

      const overlapping = [];
      const seenOverlap = new Set();
      for (const fa of a.files) {
        for (const fb of b.files) {
          if (pathsOverlap(fa, fb)) {
            const label = toCompareKey(fa) === toCompareKey(fb) ? fa : `${fa} <-> ${fb}`;
            if (!seenOverlap.has(label)) {
              seenOverlap.add(label);
              overlapping.push(label);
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
          suggestion: '检测到同波次并发写路径交集，建议通过 orca orchestration task-create --deps 拆为前后波次串行执行，或使用 --worktree new-child 隔离后人工合入。',
        });
      }
    }
  }

  return conflicts;
}

/**
 * Deterministically compile a batch of 1..20 tasks into Orca Orchestration Run topological waves,
 * compute the Write Conflict Matrix, and recommend Workspace Isolation (`current` | `new-child`).
 */
export function planTaskDag(tasks) {
  const t0 = performance.now();
  const validated = validateAndNormalizeTasks(tasks);
  if (!validated.ok) return validated;

  const layered = runKahnLayers(validated.tasks);
  if (!layered.ok) return layered;

  const waves = [];
  const allWriteConflicts = [];
  const warnings = [];
  const decisions = {};
  let maxWaveParallelism = 0;

  for (let waveIndex = 0; waveIndex < layered.layers.length; waveIndex += 1) {
    const waveTasks = layered.layers[waveIndex];
    if (waveTasks.length > maxWaveParallelism) {
      maxWaveParallelism = waveTasks.length;
    }

    const writeTasks = waveTasks.filter((t) => t.enableWriteTools);
    const waveConflicts = detectWaveWriteConflicts(waveIndex, writeTasks);
    allWriteConflicts.push(...waveConflicts);

    const taskConflictSeverities = new Map();
    for (const conflict of waveConflicts) {
      for (const tid of conflict.taskIds) {
        let set = taskConflictSeverities.get(tid);
        if (!set) {
          set = new Set();
          taskConflictSeverities.set(tid, set);
        }
        set.add(conflict.severity);
      }
    }

    const isolatedWriteTaskIds = [];

    for (const task of waveTasks) {
      const severities = taskConflictSeverities.get(task.id);
      const hasHigh = Boolean(severities?.has('high'));
      const hasMedium = Boolean(severities?.has('medium'));

      let recommendedIsolation;
      let isolationDecisionSource;

      if (!task.enableWriteTools) {
        recommendedIsolation = 'current';
        isolationDecisionSource = task.explicitIsolation === 'current'
          ? 'explicit'
          : 'readonly_enforced';
      } else if (task.explicitIsolation) {
        recommendedIsolation = task.explicitIsolation;
        isolationDecisionSource = 'explicit';
      } else if (writeTasks.length === 1) {
        recommendedIsolation = 'current';
        isolationDecisionSource = 'dag_single_writer';
      } else if (hasHigh) {
        recommendedIsolation = 'new-child';
        isolationDecisionSource = 'dag_write_conflict_high';
      } else if (hasMedium) {
        recommendedIsolation = 'new-child';
        isolationDecisionSource = 'dag_write_conflict_medium';
      } else {
        recommendedIsolation = 'new-child';
        isolationDecisionSource = 'dag_disjoint_writers';
      }

      const isIsolatedWrite = task.enableWriteTools && recommendedIsolation === 'new-child';
      if (isIsolatedWrite) {
        isolatedWriteTaskIds.push(task.id);
      }

      decisions[task.id] = {
        taskId: task.id,
        waveIndex,
        recommendedIsolation,
        isolationDecisionSource,
        enableWriteTools: task.enableWriteTools,
        backend: task.backend,
        hasWriteConflict: hasHigh || hasMedium,
        conflictSeverities: severities ? [...severities] : [],
      };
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
      });
    }

    waves.push({
      waveIndex,
      taskIds: waveTasks.map((t) => t.id),
      parallelCount: waveTasks.length,
      writeTaskCount: writeTasks.length,
      isolatedWriteCount: isolatedWriteTaskIds.length,
      hasWriteConflict: waveConflicts.length > 0,
      writeConflicts: waveConflicts,
    });
  }

  return {
    ok: true,
    taskCount: validated.tasks.length,
    waveCount: waves.length,
    maxWaveParallelism,
    waves,
    writeConflictMatrix: allWriteConflicts,
    writeConflicts: allWriteConflicts,
    warnings,
    decisions,
    elapsedMs: Number((performance.now() - t0).toFixed(3)),
  };
}

/**
 * Apply same-wave concurrency quota deduction, cooldown filtering, and failover selection
 * on top of topological Kahn waves without polluting `writeConflictMatrix` or user `dependsOn`.
 *
 * Returns:
 * - `decisionsByTaskId`: per-task failover/spillover allocation
 * - `concurrencySerializationEdges`: synthetic `--deps` edges strictly separate from user deps & write conflicts
 * - `syntheticDepsByTaskId`: map of `taskId -> string[]` synthetic predecessor task IDs
 * - `effectiveDependsOnByTaskId`: merged & deduplicated `[...userDependsOn, ...syntheticDeps]` per task
 * - `summary`: aggregate counts (`primaryCount`, `spilloverCount`, `failoverCount`, `serializedCount`, etc.)
 */
export function applyConcurrencyFailoverToDag({
  dag = null,
  taskInputs = [],
  config = {},
  agentCatalog = null,
  concurrencySnapshot = null,
  cooldownSnapshot = null,
  now = Date.now(),
  executionPath = 'worker-start',
} = {}) {
  const byId = new Map();
  for (let i = 0; i < taskInputs.length; i += 1) {
    const item = taskInputs[i];
    if (!item || typeof item !== 'object') continue;
    const id = String(item.planTaskId ?? item.id ?? `t${i + 1}`);
    byId.set(id, { ...item, id, planTaskId: id, inputIndex: Number.isInteger(item.inputIndex) ? item.inputIndex : i });
  }

  let waveBuckets;
  if (dag && Array.isArray(dag.waves) && dag.waves.length > 0) {
    waveBuckets = dag.waves.map((w) =>
      (Array.isArray(w.taskIds) ? w.taskIds : [])
        .map((tid) => byId.get(String(tid)))
        .filter(Boolean),
    );
  } else {
    waveBuckets = [[...byId.values()]];
  }

  const allocation = allocateWaveConcurrencyAndFailover({
    waves: waveBuckets,
    config,
    agentCatalog,
    concurrencySnapshot,
    cooldownSnapshot,
    now,
    executionPath,
  });

  const concurrencySerializationEdges = (allocation.concurrencySerializationEdges || []).map((edge) => ({
    fromTaskId: edge.fromTaskId,
    toTaskId: edge.toTaskId,
    agent: edge.agent,
    waveIndex: edge.waveIndex,
    reason: edge.reason,
  }));

  const syntheticDepsByTaskId = {};
  for (const edge of concurrencySerializationEdges) {
    if (!syntheticDepsByTaskId[edge.toTaskId]) {
      syntheticDepsByTaskId[edge.toTaskId] = [];
    }
    if (!syntheticDepsByTaskId[edge.toTaskId].includes(edge.fromTaskId)) {
      syntheticDepsByTaskId[edge.toTaskId].push(edge.fromTaskId);
    }
  }

  const effectiveDependsOnByTaskId = {};
  for (const [tid, item] of byId.entries()) {
    const userDeps = Array.isArray(item.dependsOn)
      ? item.dependsOn.filter((d) => typeof d === 'string' && d.trim()).map((d) => d.trim())
      : [];
    const synDeps = syntheticDepsByTaskId[tid] || [];
    const merged = [];
    const seen = new Set();
    for (const d of [...userDeps, ...synDeps]) {
      if (!seen.has(d)) {
        seen.add(d);
        merged.push(d);
      }
    }
    effectiveDependsOnByTaskId[tid] = merged;
  }

  return {
    decisionsByTaskId: allocation.decisionsByTaskId,
    orderedAllocations: allocation.orderedAllocations,
    concurrencySerializationEdges,
    syntheticDepsByTaskId,
    effectiveDependsOnByTaskId,
    summary: allocation.summary,
  };
}
