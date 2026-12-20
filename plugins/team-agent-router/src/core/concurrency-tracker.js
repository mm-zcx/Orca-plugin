import { execOrcaCliCommand } from './orca-catalog.js';
import { checkHopCooldownFromSnapshot } from './cooldown-store.js';
import {
  compileFallbackChain,
  normalizeOrcaAgent,
  normalizeTrack,
} from './routing.js';

export const DEFAULT_CONCURRENCY_CACHE_TTL_MS = 2000;
export const DEFAULT_CONCURRENCY_PROBE_TIMEOUT_MS = 8000;
const MAX_WORKER_LIST_PAGES = 20;

export const TRACK_PRIORITY = Object.freeze({
  deep: 0,
  balanced: 1,
  execution: 2,
});

const STRUCTURED_PANE_KEY_RE = /^structured-agent-session-([^:]+):/;
const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isNonEmptyString = (v) => typeof v === 'string' && v.trim().length > 0;

function safeJsonParse(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function isLocalHostId(hostId) {
  if (!isNonEmptyString(hostId)) return true;
  return hostId.trim().toLowerCase() === 'local';
}

function extractSessionIdFromPaneKey(paneKey) {
  if (!isNonEmptyString(paneKey)) return null;
  const match = STRUCTURED_PANE_KEY_RE.exec(paneKey.trim());
  return match ? match[1] : null;
}

function extractEndpointStructuredSessionId(row) {
  const inc = row?.resource?.endpointIncarnation ?? row?.endpointIncarnation ?? '';
  if (isNonEmptyString(inc) && inc.trim().startsWith('structured:')) {
    const sid = inc.trim().slice('structured:'.length).trim();
    if (sid) return sid;
  }
  const direct = row?.orcaSessionId ?? row?.sessionId ?? row?.resource?.orcaSessionId ?? '';
  return isNonEmptyString(direct) ? direct.trim() : null;
}

function incrementMap(map, key) {
  map[key] = (map[key] || 0) + 1;
}

async function runCliJson(args, { execCliImpl, execFileImpl, timeoutMs = DEFAULT_CONCURRENCY_PROBE_TIMEOUT_MS } = {}) {
  try {
    const res = execCliImpl
      ? await execCliImpl(args, { timeout: timeoutMs })
      : await execOrcaCliCommand(args, {
          ...(execFileImpl ? { execFileImpl } : {}),
          timeout: timeoutMs,
          maxBuffer: 8 * 1024 * 1024,
        });
    const stdout = typeof res === 'string' ? res : (res?.stdout ?? '');
    const data = isPlainObject(res) && !('stdout' in res) ? res : safeJsonParse(stdout);
    return { ok: true, data };
  } catch (err) {
    const combined = `${err?.stdout || ''}\n${err?.stderr || ''}`.trim();
    const parsed = safeJsonParse(combined);
    return {
      ok: false,
      data: parsed,
      error: parsed?.error?.message || err?.message || String(err),
    };
  }
}

function extractAgentListPayload(data) {
  const result = isPlainObject(data?.result) ? data.result : data;
  const rows = Array.isArray(result?.agents)
    ? result.agents
    : (Array.isArray(result?.items)
        ? result.items
        : (Array.isArray(data?.agents)
            ? data.agents
            : (Array.isArray(result) ? result : [])));

  const rawOmitted = result?.hostScope?.omittedHostIds
    ?? data?.hostScope?.omittedHostIds
    ?? [];
  const omittedHostIds = Array.isArray(rawOmitted)
    ? [...new Set(rawOmitted.filter(isNonEmptyString).map((s) => s.trim()))]
    : [];

  return { rows, omittedHostIds };
}

function extractWorkerListPage(data) {
  const result = isPlainObject(data?.result) ? data.result : data;
  const rows = Array.isArray(result?.workers)
    ? result.workers
    : (Array.isArray(result?.items)
        ? result.items
        : (Array.isArray(data?.workers)
            ? data.workers
            : (Array.isArray(result) ? result : [])));
  const nextCursor = isNonEmptyString(result?.nextCursor)
    ? result.nextCursor.trim()
    : (isNonEmptyString(data?.nextCursor) ? data.nextCursor.trim() : null);
  return { rows, nextCursor };
}

/**
 * Collect a raw cross-workspace local active concurrency snapshot (ADR-0006 §3.1, #94 §3):
 * 1. Primary source: `orca agent list --json` (zero WSL wakeup; `state === "working"`,
 *    tracks `waiting`/`blocked` separately, strictly excludes `done`).
 * 2. Blind-spot patch: `orca orchestration worker-list --terminal-state active --json --full`
 *    (follows `nextCursor`; counts only unmapped local `starting` / live-working workers;
 *    deduplicates Structured Chat via `structured:<orcaSessionId>` / `structured-agent-session-<id>:`
 *    and Terminal workers via `paneKey`).
 */
export async function collectConcurrencySnapshot({
  execCliImpl = null,
  execFileImpl = null,
  timeoutMs = DEFAULT_CONCURRENCY_PROBE_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  const probedAt = now();
  const workingByAgent = {};
  const startingByAgent = {};
  const waitingByAgent = {};
  const knownPaneKeys = new Set();
  const knownSessionIds = new Set();
  const sourceErrors = [];
  let omittedHostIds = [];

  // 1. Primary Source: `orca agent list --json` (never wakes stopped WSL distros)
  const agentListRes = await runCliJson(['agent', 'list', '--json'], {
    execCliImpl,
    execFileImpl,
    timeoutMs,
  });

  if (agentListRes.ok && agentListRes.data) {
    const { rows, omittedHostIds: omitted } = extractAgentListPayload(agentListRes.data);
    omittedHostIds = omitted;

    const seenPrimaryPaneKeys = new Set();
    for (const row of rows) {
      if (!isPlainObject(row)) continue;
      if (!isLocalHostId(row.hostId)) continue;

      const paneKey = isNonEmptyString(row.paneKey) ? row.paneKey.trim() : '';
      if (paneKey) {
        if (seenPrimaryPaneKeys.has(paneKey)) continue;
        seenPrimaryPaneKeys.add(paneKey);
        knownPaneKeys.add(paneKey);
        const sidFromPane = extractSessionIdFromPaneKey(paneKey);
        if (sidFromPane) knownSessionIds.add(sidFromPane);
      }

      const directSid = row.orcaSessionId ?? row.sessionId ?? '';
      if (isNonEmptyString(directSid)) {
        knownSessionIds.add(directSid.trim());
      }

      const agent = normalizeOrcaAgent(row.agent ?? row.agentId ?? row.provider?.id);
      if (!agent) continue;

      const state = isNonEmptyString(row.state ?? row.status)
        ? String(row.state ?? row.status).trim().toLowerCase()
        : '';

      if (state === 'working') {
        incrementMap(workingByAgent, agent);
      } else if (state === 'waiting' || state === 'blocked') {
        incrementMap(waitingByAgent, agent);
      }
      // `state === "done"` (including 2-minute reclaimable / autoReleaseAt grace) is strictly excluded.
    }
  } else {
    sourceErrors.push({
      source: 'agent_list',
      error: agentListRes.error || 'agent list probe failed',
    });
  }

  // 2. Blind-Spot Patch (`starting` window): `orca orchestration worker-list --terminal-state active --json --full`
  const seenDispatchIds = new Set();
  const seenCursors = new Set();
  let cursor = null;

  for (let page = 0; page < MAX_WORKER_LIST_PAGES; page += 1) {
    const args = ['orchestration', 'worker-list', '--terminal-state', 'active', '--json', '--full'];
    if (cursor) args.push('--cursor', cursor);

    const workerListRes = await runCliJson(args, {
      execCliImpl,
      execFileImpl,
      timeoutMs,
    });

    if (!workerListRes.ok || !workerListRes.data) {
      sourceErrors.push({
        source: 'worker_list',
        error: workerListRes.error || 'worker-list probe failed',
      });
      break;
    }

    const { rows, nextCursor } = extractWorkerListPage(workerListRes.data);
    for (const row of rows) {
      if (!isPlainObject(row)) continue;

      const hostId = row.hostId ?? row.environment?.hostId ?? row.resource?.hostId ?? null;
      if (!isLocalHostId(hostId)) continue;

      const dispatchId = isNonEmptyString(row.dispatchId ?? row.id)
        ? String(row.dispatchId ?? row.id).trim()
        : null;
      if (dispatchId) {
        if (seenDispatchIds.has(dispatchId)) continue;
        seenDispatchIds.add(dispatchId);
      }

      const workerState = isNonEmptyString(row.workerState ?? row.state)
        ? String(row.workerState ?? row.state).trim().toLowerCase()
        : '';
      const isLiveWorking = row.projection?.liveness?.verdict === 'live'
        && row.projection?.stage?.activity === 'working';

      if (workerState !== 'starting' && !isLiveWorking) continue;

      const agent = normalizeOrcaAgent(
        row.projection?.provider?.id
          ?? row.startOptions?.agent
          ?? row.agent
          ?? row.provider?.id,
      );
      if (!agent) continue;

      // Exact cross-source deduplication:
      // (a) Structured Chat worker via `structured:<orcaSessionId>` / `structured-agent-session-<id>:`
      const structuredSid = extractEndpointStructuredSessionId(row);
      if (structuredSid) {
        if (knownSessionIds.has(structuredSid)) continue;
        const panePrefix = `structured-agent-session-${structuredSid}:`;
        let matchedStructuredPane = false;
        for (const pk of knownPaneKeys) {
          if (pk.startsWith(panePrefix)) {
            matchedStructuredPane = true;
            break;
          }
        }
        if (matchedStructuredPane) continue;
        knownSessionIds.add(structuredSid);
      }

      // (b) Terminal worker via `paneKey`
      const workerPaneKey = isNonEmptyString(row.resource?.paneKey ?? row.paneKey)
        ? String(row.resource?.paneKey ?? row.paneKey).trim()
        : '';
      if (workerPaneKey) {
        if (knownPaneKeys.has(workerPaneKey)) continue;
        knownPaneKeys.add(workerPaneKey);
      }

      incrementMap(startingByAgent, agent);
    }

    if (!nextCursor || seenCursors.has(nextCursor)) break;
    seenCursors.add(nextCursor);
    cursor = nextCursor;
  }

  return {
    probedAt,
    workingByAgent,
    startingByAgent,
    waitingByAgent,
    omittedHostIds,
    sourceErrors,
  };
}

/**
 * Project a raw concurrency snapshot against `config.routing` (`agentPolicies.<a >.maxConcurrent`
 * and `concurrency.countWaitingAsActive`).
 */
export function buildConcurrencyReport(rawSnapshot, config = {}) {
  const snap = isPlainObject(rawSnapshot) ? rawSnapshot : {};
  const workingByAgent = isPlainObject(snap.workingByAgent) ? snap.workingByAgent : {};
  const startingByAgent = isPlainObject(snap.startingByAgent) ? snap.startingByAgent : {};
  const waitingByAgent = isPlainObject(snap.waitingByAgent) ? snap.waitingByAgent : {};
  const countWaitingAsActive = Boolean(config?.routing?.concurrency?.countWaitingAsActive);
  const policies = isPlainObject(config?.routing?.agentPolicies) ? config.routing.agentPolicies : {};

  const allAgents = new Set([
    ...Object.keys(workingByAgent),
    ...Object.keys(startingByAgent),
    ...Object.keys(waitingByAgent),
    ...Object.keys(policies).map((k) => normalizeOrcaAgent(k)).filter(Boolean),
  ]);

  const byAgent = {};
  for (const agent of [...allAgents].sort()) {
    const working = Number(workingByAgent[agent] || 0);
    const starting = Number(startingByAgent[agent] || 0);
    const waiting = Number(waitingByAgent[agent] || 0);
    const active = working + starting + (countWaitingAsActive ? waiting : 0);
    const rawCap = policies[agent]?.maxConcurrent;
    const cap = Number.isInteger(rawCap) && rawCap >= 1 ? rawCap : null;
    const remaining = cap === null ? null : Math.max(0, cap - active);
    byAgent[agent] = {
      working,
      starting,
      waiting,
      active,
      cap,
      remaining,
    };
  }

  return {
    probedAt: Number.isFinite(snap.probedAt) ? snap.probedAt : Date.now(),
    countWaitingAsActive,
    byAgent,
    omittedHostIds: Array.isArray(snap.omittedHostIds) ? [...snap.omittedHostIds] : [],
    sourceErrors: Array.isArray(snap.sourceErrors) ? [...snap.sourceErrors] : [],
  };
}

/**
 * In-memory cached ConcurrencyTracker (TTL clamped to <= 2s, single-flight refresh coalescing).
 */
export function createConcurrencyTracker({
  ttlMs = DEFAULT_CONCURRENCY_CACHE_TTL_MS,
  execCliImpl = null,
  execFileImpl = null,
  timeoutMs = DEFAULT_CONCURRENCY_PROBE_TIMEOUT_MS,
  now = Date.now,
} = {}) {
  const effectiveTtlMs = Math.min(
    Math.max(0, Number.isFinite(ttlMs) ? ttlMs : DEFAULT_CONCURRENCY_CACHE_TTL_MS),
    DEFAULT_CONCURRENCY_CACHE_TTL_MS,
  );
  let cachedRaw = null;
  let inFlight = null;

  async function getRawSnapshot({ forceRefresh = false } = {}) {
    const currentNow = now();
    if (!forceRefresh && cachedRaw && (currentNow - cachedRaw.probedAt) < effectiveTtlMs) {
      return cachedRaw;
    }
    if (inFlight) return inFlight;

    inFlight = collectConcurrencySnapshot({
      execCliImpl,
      execFileImpl,
      timeoutMs,
      now,
    })
      .then((res) => {
        cachedRaw = res;
        return res;
      })
      .finally(() => {
        inFlight = null;
      });
    return inFlight;
  }

  async function getSnapshot({ forceRefresh = false, config = {} } = {}) {
    const raw = await getRawSnapshot({ forceRefresh });
    return buildConcurrencyReport(raw, config);
  }

  function invalidate() {
    cachedRaw = null;
  }

  function peek(config = {}) {
    if (!cachedRaw) return null;
    return buildConcurrencyReport(cachedRaw, config);
  }

  return {
    ttlMs: effectiveTtlMs,
    getRawSnapshot,
    getSnapshot,
    invalidate,
    peek,
  };
}

function getLiveActiveByAgent(concurrencySnapshot, countWaitingAsActive) {
  const out = {};
  if (!isPlainObject(concurrencySnapshot)) return out;

  // Support either report shape (`byAgent`) or raw snapshot shape (`workingByAgent` / `startingByAgent` / `waitingByAgent`)
  if (isPlainObject(concurrencySnapshot.byAgent)) {
    for (const [rawAgent, stats] of Object.entries(concurrencySnapshot.byAgent)) {
      const agent = normalizeOrcaAgent(rawAgent);
      if (!agent || !isPlainObject(stats)) continue;
      if (Number.isFinite(stats.working) || Number.isFinite(stats.starting)) {
        const w = Number(stats.working || 0);
        const s = Number(stats.starting || 0);
        const wait = Number(stats.waiting || 0);
        out[agent] = w + s + (countWaitingAsActive ? wait : 0);
      } else if (Number.isFinite(stats.active)) {
        out[agent] = Number(stats.active);
      }
    }
    return out;
  }

  const working = isPlainObject(concurrencySnapshot.workingByAgent) ? concurrencySnapshot.workingByAgent : {};
  const starting = isPlainObject(concurrencySnapshot.startingByAgent) ? concurrencySnapshot.startingByAgent : {};
  const waiting = isPlainObject(concurrencySnapshot.waitingByAgent) ? concurrencySnapshot.waitingByAgent : {};
  const agents = new Set([...Object.keys(working), ...Object.keys(starting), ...Object.keys(waiting)]);
  for (const rawAgent of agents) {
    const agent = normalizeOrcaAgent(rawAgent);
    if (!agent) continue;
    out[agent] = Number(working[rawAgent] || 0)
      + Number(starting[rawAgent] || 0)
      + (countWaitingAsActive ? Number(waiting[rawAgent] || 0) : 0);
  }
  return out;
}

function getAgentCap(config, agent) {
  const rawCap = config?.routing?.agentPolicies?.[agent]?.maxConcurrent;
  return Number.isInteger(rawCap) && rawCap >= 1 ? rawCap : null;
}

function resolveOverflowPolicy(config, primaryAgent) {
  const perAgent = config?.routing?.agentPolicies?.[primaryAgent]?.overflowPolicy;
  if (perAgent === 'spillover' || perAgent === 'serial') return perAgent;
  const globalPolicy = config?.routing?.concurrency?.overflowPolicy;
  if (globalPolicy === 'spillover' || globalPolicy === 'serial') return globalPolicy;
  return 'spillover';
}

function formatRemainingDuration(remainingMs) {
  if (remainingMs === null || !Number.isFinite(remainingMs)) return '手动恢复前';
  const totalSec = Math.max(1, Math.ceil(remainingMs / 1000));
  if (totalSec < 60) return `剩余 ${totalSec}s`;
  const mins = Math.ceil(totalSec / 60);
  if (mins < 60) return `剩余 ${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `剩余 ${hrs}h${remMins}m` : `剩余 ${hrs}h`;
}

function buildSkipReasonRecord(hopEval) {
  const hop = hopEval.hop;
  let detail;
  if (hopEval.status === 'unavailable') {
    detail = hop.availabilityWarning || `Agent "${hop.agent}" 当前不可用`;
  } else if (hopEval.status === 'cooled_agent') {
    detail = `agent:${hop.agent} 冷却中（${formatRemainingDuration(hopEval.cooldown?.remainingMs ?? null)}）`;
  } else if (hopEval.status === 'cooled_model') {
    detail = `model:${hop.agent}:${hop.model} 冷却中（${formatRemainingDuration(hopEval.cooldown?.remainingMs ?? null)}）`;
  } else if (hopEval.status === 'cap_full') {
    detail = `${hop.agent} 并发已满 (${hopEval.usedAtCheck}/${hopEval.cap})`;
  } else {
    detail = '';
  }

  return {
    hopIndex: hop.hopIndex,
    agent: hop.agent,
    model: hop.model,
    effort: hop.effort,
    reason: hopEval.status,
    detail,
    ...(hopEval.cooldown ? { cooldownRemainingMs: hopEval.cooldown.remainingMs } : {}),
  };
}

/**
 * ADR-0006 §3.3 Same-Wave Quota Deduction & Concurrency Spillover Engine.
 *
 * Deterministic algorithm per wave `w = 0..W`:
 * 1. Sort wave tasks by `(TRACK_PRIORITY[track] ASC, inputIndex ASC)` where `deep > balanced > execution`.
 * 2. Wave 0 initializes `usedInWave` from live local active concurrency (`working + starting [+ waiting if enabled]`);
 *    Wave `k > 0` initializes `usedInWave` to `0` (prior waves finish via `--deps`; enforces intra-wave cap cleanly).
 * 3. For each task, evaluates compiled hops (<= 4) against availability, dual-granularity cooldown, and concurrency cap:
 *    - Primary eligible -> `primary`
 *    - Primary `cap_full` & `serial` -> `serialized_policy` (injects synthetic edge into `concurrencySerializationEdges[]`)
 *    - Primary ineligible (cooled/unavailable, or `cap_full` + `spillover`) -> first eligible backup (`spilled_over` / `failover_prelaunch`)
 *    - No hop eligible -> tiered fallback:
 *        (4a) `serialized_all_full` (lowest-index `cap_full` hop + synthetic serial edge)
 *        (4b) `degraded_all_cooled` (earliest-expiring cooled hop; sticky `null` = +Infinity; tie-break lowest hopIndex)
 *        (4c) `unavailable_all` (keep primary + actionable warning)
 */
export function allocateWaveConcurrencyAndFailover({
  waves = [],
  config = {},
  agentCatalog = null,
  concurrencySnapshot = null,
  cooldownSnapshot = null,
  now = Date.now(),
  executionPath = 'worker-start',
} = {}) {
  const countWaitingAsActive = Boolean(config?.routing?.concurrency?.countWaitingAsActive);
  const liveActiveByAgent = getLiveActiveByAgent(concurrencySnapshot, countWaitingAsActive);

  const decisionsByTaskId = {};
  const orderedAllocations = [];
  const concurrencySerializationEdges = [];

  const summary = {
    totalTasks: 0,
    primaryCount: 0,
    spilloverCount: 0,
    failoverCount: 0,
    serializedCount: 0,
    degradedAllCooledCount: 0,
    unavailableAllCount: 0,
  };

  for (let waveIndex = 0; waveIndex < waves.length; waveIndex += 1) {
    const rawWave = Array.isArray(waves[waveIndex]) ? waves[waveIndex] : [];

    // Pre-compile chains & determine track for deterministic sorting
    const prepared = rawWave.map((task, idx) => {
      const taskId = String(task.planTaskId ?? task.id ?? `w${waveIndex}_t${idx}`);
      const inputIndex = Number.isInteger(task.inputIndex) ? task.inputIndex : idx;
      const compiledChain = task.compiledChain || compileFallbackChain({
        member: task.member || null,
        track: task.track || null,
        agentOverride: task.agentOverride || null,
        modelOverride: task.modelOverride || null,
        effortOverride: task.effortOverride || null,
        workspaceIsolationOverride: task.workspaceIsolation || task.workspaceIsolationOverride || null,
        worktreeModeOverride: task.worktreeMode || task.worktreeModeOverride || null,
        executionPath: task.executionPath || executionPath,
        createsWorktree: task.createsWorktree,
        taskId,
        config,
        agentCatalog,
      });
      const resolvedTrack = normalizeTrack(task.track) || compiledChain.track || 'balanced';
      const hostKind = isNonEmptyString(task.hostKind) ? task.hostKind.trim().toLowerCase() : 'local';
      return {
        task,
        taskId,
        inputIndex,
        track: resolvedTrack,
        hostKind,
        compiledChain,
      };
    });

    // Step 1: Deterministic intra-wave order: `deep > balanced > execution`, then `inputIndex ASC`
    prepared.sort((a, b) => {
      const pa = TRACK_PRIORITY[a.track] ?? TRACK_PRIORITY.balanced;
      const pb = TRACK_PRIORITY[b.track] ?? TRACK_PRIORITY.balanced;
      if (pa !== pb) return pa - pb;
      return a.inputIndex - b.inputIndex;
    });

    // Step 2: Initialize wave quota ledger
    const usedInWave = waveIndex === 0 ? { ...liveActiveByAgent } : {};
    const waveReservedByAgent = {};
    const lastSerialTaskByAgent = {};

    // Step 3: Allocate each task sequentially in priority order
    for (const item of prepared) {
      summary.totalTasks += 1;
      const { taskId, compiledChain, hostKind } = item;
      const isLocalHost = hostKind === 'local';
      const hops = compiledChain.hops;
      const h0 = hops[0];

      // Evaluate each hop's live status
      const hopEvals = hops.map((hop) => {
        if (!hop.available || hop.eligibility === 'skipped_unavailable') {
          return {
            hop,
            status: 'unavailable',
            cooldown: null,
            cap: getAgentCap(config, hop.agent),
            usedAtCheck: usedInWave[hop.agent] || 0,
          };
        }

        const cd = checkHopCooldownFromSnapshot(
          cooldownSnapshot,
          { agent: hop.agent, model: hop.model },
          now,
        );
        if (cd.cooled) {
          return {
            hop,
            status: cd.status, // 'cooled_agent' | 'cooled_model'
            cooldown: cd,
            cap: getAgentCap(config, hop.agent),
            usedAtCheck: usedInWave[hop.agent] || 0,
          };
        }

        const cap = isLocalHost ? getAgentCap(config, hop.agent) : null;
        const used = usedInWave[hop.agent] || 0;
        if (cap !== null && used >= cap) {
          return {
            hop,
            status: 'cap_full',
            cooldown: null,
            cap,
            usedAtCheck: used,
          };
        }

        return {
          hop,
          status: 'eligible',
          cooldown: null,
          cap,
          usedAtCheck: used,
        };
      });

      const primaryEval = hopEvals[0];
      const policy = resolveOverflowPolicy(config, h0.agent);

      let selectedEval = primaryEval;
      let routingDecision = 'primary';
      let skipReasons = [];
      let serializedAfterTaskId = null;
      let degradedAllCooled = null;
      let warning = null;
      let consumedSlot = false;

      if (primaryEval.status === 'eligible') {
        // Case 1: Primary is eligible
        selectedEval = primaryEval;
        routingDecision = 'primary';
        consumedSlot = true;
        summary.primaryCount += 1;
      } else if (primaryEval.status === 'cap_full' && policy === 'serial') {
        // Case 2: Primary cap_full & serial policy -> keep primary, serialize within wave
        selectedEval = primaryEval;
        routingDecision = 'serialized_policy';
        const prevTaskId = lastSerialTaskByAgent[h0.agent] || null;
        if (prevTaskId) {
          serializedAfterTaskId = prevTaskId;
          concurrencySerializationEdges.push({
            fromTaskId: prevTaskId,
            toTaskId: taskId,
            agent: h0.agent,
            waveIndex,
            reason: 'serialized_policy',
          });
        }
        lastSerialTaskByAgent[h0.agent] = taskId;
        summary.serializedCount += 1;
      } else {
        // Case 3: Primary not eligible (cooled/unavailable, or cap_full + spillover) -> find first eligible backup
        const firstEligibleBackup = hopEvals.slice(1).find((e) => e.status === 'eligible') || null;
        if (firstEligibleBackup) {
          selectedEval = firstEligibleBackup;
          routingDecision = primaryEval.status === 'cap_full' ? 'spilled_over' : 'failover_prelaunch';
          skipReasons = hopEvals
            .slice(0, firstEligibleBackup.hop.hopIndex)
            .map(buildSkipReasonRecord);
          consumedSlot = true;
          if (routingDecision === 'spilled_over') summary.spilloverCount += 1;
          else summary.failoverCount += 1;
        } else {
          // Case 4: No hop is eligible -> Tiered fallback (4a -> 4b -> 4c)
          const firstCapFull = hopEvals.find((e) => e.status === 'cap_full') || null;
          const cooledHops = hopEvals.filter((e) => e.status === 'cooled_agent' || e.status === 'cooled_model');

          if (firstCapFull) {
            // Case 4a: At least one hop is healthy, merely saturated -> serialize on lowest-index cap_full hop
            selectedEval = firstCapFull;
            routingDecision = 'serialized_all_full';
            skipReasons = hopEvals
              .filter((e) => e.hop.hopIndex !== firstCapFull.hop.hopIndex)
              .map(buildSkipReasonRecord);
            const prevTaskId = lastSerialTaskByAgent[firstCapFull.hop.agent] || null;
            if (prevTaskId) {
              serializedAfterTaskId = prevTaskId;
              concurrencySerializationEdges.push({
                fromTaskId: prevTaskId,
                toTaskId: taskId,
                agent: firstCapFull.hop.agent,
                waveIndex,
                reason: 'serialized_all_full',
              });
            }
            lastSerialTaskByAgent[firstCapFull.hop.agent] = taskId;
            warning = `全部候选 Agent 并发已满，任务 "${taskId}" 已按子波串行排队至 ${firstCapFull.hop.agent}。`;
            summary.serializedCount += 1;
          } else if (cooledHops.length > 0) {
            // Case 4b: All installed hops cooled -> pick earliest-expiring hop (sticky null = +Infinity; tie-break lowest hopIndex)
            const sortedCooled = [...cooledHops].sort((a, b) => {
              const ea = a.cooldown?.entry?.expiresAt === null || a.cooldown?.entry?.expiresAt === undefined
                ? Infinity
                : a.cooldown.entry.expiresAt;
              const eb = b.cooldown?.entry?.expiresAt === null || b.cooldown?.entry?.expiresAt === undefined
                ? Infinity
                : b.cooldown.entry.expiresAt;
              if (ea !== eb) return ea - eb;
              return a.hop.hopIndex - b.hop.hopIndex;
            });
            selectedEval = sortedCooled[0];
            routingDecision = 'degraded_all_cooled';
            skipReasons = hopEvals.map(buildSkipReasonRecord);
            const earliestExpiresAt = selectedEval.cooldown?.entry?.expiresAt ?? null;
            const remainingMs = selectedEval.cooldown?.remainingMs ?? null;
            degradedAllCooled = {
              earliestExpiresAt,
              remainingMs,
            };
            warning = `全部候选 Agent 均处于冷却熔断中，已降级指向最早解锁候选 ${selectedEval.hop.agent}（${formatRemainingDuration(remainingMs)}），请人工确认或手动解除冷却后再执行。`;
            summary.degradedAllCooledCount += 1;
          } else {
            // Case 4c: All hops unavailable / uninstalled
            selectedEval = primaryEval;
            routingDecision = 'unavailable_all';
            skipReasons = hopEvals.map(buildSkipReasonRecord);
            warning = h0.availabilityWarning
              || `全部候选 Agent 均不可用，请在 Orca 中安装/登录至少一个可用 Agent 后重试。`;
            summary.unavailableAllCount += 1;
          }
        }
      }

      const selectedAgent = selectedEval.hop.agent;
      const activeAtPlanTime = waveIndex === 0 && isLocalHost ? (liveActiveByAgent[selectedAgent] || 0) : 0;
      const waveReservedBefore = waveReservedByAgent[selectedAgent] || 0;
      const selectedCap = isLocalHost ? getAgentCap(config, selectedAgent) : null;

      if (consumedSlot && isLocalHost) {
        usedInWave[selectedAgent] = (usedInWave[selectedAgent] || 0) + 1;
        waveReservedByAgent[selectedAgent] = waveReservedBefore + 1;
        lastSerialTaskByAgent[selectedAgent] = taskId;
      }

      const remainingAfter = selectedCap === null
        ? null
        : Math.max(0, selectedCap - (usedInWave[selectedAgent] || 0));

      const concurrencyDeduction = {
        waveIndex,
        agent: selectedAgent,
        activeAtPlanTime,
        waveReservedBefore,
        cap: selectedCap,
        remainingAfter,
        ...(serializedAfterTaskId ? { serializedAfterTaskId } : {}),
        ...(!isLocalHost ? { remoteConcurrencyUncounted: true } : {}),
      };

      const allocation = {
        taskId,
        waveIndex,
        track: item.track,
        hostKind,
        routingDecision,
        selectedHopIndex: selectedEval.hop.hopIndex,
        selectedHop: selectedEval.hop,
        plannedPrimary: {
          agent: h0.agent,
          model: h0.model,
          effort: h0.effort,
        },
        skipReasons,
        hopStatuses: hopEvals.map((e) => ({
          hopIndex: e.hop.hopIndex,
          sourceLayer: e.hop.sourceLayer,
          agent: e.hop.agent,
          model: e.hop.model,
          effort: e.hop.effort,
          status: e.status,
          cap: e.cap,
          usedAtCheck: e.usedAtCheck,
          cooldownRemainingMs: e.cooldown?.remainingMs ?? null,
        })),
        fallbackCandidates: hopEvals
          .filter((e) => e.hop.hopIndex > selectedEval.hop.hopIndex)
          .map((e) => ({
            hopIndex: e.hop.hopIndex,
            sourceLayer: e.hop.sourceLayer,
            agent: e.hop.agent,
            model: e.hop.model,
            effort: e.hop.effort,
            statusAtPlanTime: e.status,
            statusNote: e.status === 'eligible' ? null : buildSkipReasonRecord(e).detail,
            fidelityAdjustments: e.hop.fidelityAdjustments,
          })),
        concurrencyDeduction,
        degradedAllCooled,
        serializedAfterTaskId,
        warning,
        compiledChain,
      };

      decisionsByTaskId[taskId] = allocation;
      orderedAllocations.push(allocation);
    }
  }

  return {
    decisionsByTaskId,
    orderedAllocations,
    concurrencySerializationEdges,
    summary,
  };
}

/**
 * Convenience wrapper for single-task planning or Path B Quick Dispatch pre-flight hop selection.
 */
export function selectHopForSingleTask({
  task,
  config = {},
  agentCatalog = null,
  concurrencySnapshot = null,
  cooldownSnapshot = null,
  now = Date.now(),
  executionPath = 'worker-start',
} = {}) {
  const res = allocateWaveConcurrencyAndFailover({
    waves: [[task || {}]],
    config,
    agentCatalog,
    concurrencySnapshot,
    cooldownSnapshot,
    now,
    executionPath,
  });
  return res.orderedAllocations[0] || null;
}
