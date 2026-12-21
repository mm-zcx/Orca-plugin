/**
 * plugins/flowdeck/src/hygiene/hygiene-service.ts — Per-Workspace L4 Code Hygiene Snapshot Service
 * (ADR-0013 §3 & §4).
 *
 * Enforces every L4 runtime invariant:
 *   - Off-state (`!effectiveLeanCoding`): 0 git calls, 0 band reads -> `unobserved` (`module_disabled`).
 *   - Non-local hosts (`relayed-wsl` / `wsl` / `ssh` / `paired-server` via `classifyEnvironmentCapability`):
 *     0 git calls, 0 band reads, 0 WSL wakeup -> `unobserved` (`remote_host_skipped`).
 *   - Local non-Git dir: 0 git calls -> `unobserved` (`non_git_workspace`).
 *   - Local Git repo: `>= 3s` debounce on `agent.status.changed` (`done` | `waiting` ONLY),
 *     single-flight deduplication, `15s` TTL cache, manual `refresh()` bypassing TTL (still single-flight).
 *   - Honest 3-state `ObservationCoverage` (`observed | partial | unobserved`) with zero fake zeros.
 *   - Strictly zero `node:child_process` imports.
 */
import path from 'node:path'
import { classifyEnvironmentCapability } from '../orca-compat/cli-transport.ts'
import {
  scanLocalGitHygiene,
  type GitHygieneDeps,
  type GitHygieneScanResult,
} from '../orca-compat/git-hygiene.ts'
import type {
  CodeHygieneSnapshot,
  ExternalBandSummary,
  LeanCodingLevel,
  ObservationCoverageReason,
  ObservationCoverageState,
} from '../orca-types.ts'
import { HYGIENE_CACHE_TTL_MS, HYGIENE_DEBOUNCE_MS } from '../routing/budgets.ts'
import { readExternalBandSummary, type ReadExternalBandOptions } from './band-bridge.ts'
import type { TestStateTracker, WorkspaceTestState } from './test-state-tracker.ts'

export interface EffectiveLeanCodingResolution {
  readonly enabled: boolean
  readonly level: LeanCodingLevel
  readonly bandBridge: boolean
}

export interface HygieneServiceDeps {
  readonly resolveEffectiveConfig: (
    workspacePath: string,
  ) => Promise<EffectiveLeanCodingResolution> | EffectiveLeanCodingResolution
  readonly resolveHostId?: (workspacePath: string) => string | null | undefined
  readonly testStateTracker: TestStateTracker
  readonly scanGitHygiene?: (workspacePath: string, deps?: GitHygieneDeps) => Promise<GitHygieneScanResult>
  readonly readBandSummary?: (opts: ReadExternalBandOptions) => Promise<ExternalBandSummary | null>
  readonly gitDeps?: GitHygieneDeps
  readonly homeDir?: string
  readonly xdgConfigHome?: string
  readonly debounceMs?: number
  readonly cacheTtlMs?: number
  readonly now?: () => number
}

export interface HygieneSnapshotChangedEvent {
  readonly workspacePath: string
  readonly snapshot: CodeHygieneSnapshot
}

export type HygieneSnapshotListener = (event: HygieneSnapshotChangedEvent) => void

export interface HygieneService {
  getSnapshot(workspacePath: string): Promise<CodeHygieneSnapshot>
  refresh(workspacePath: string): Promise<CodeHygieneSnapshot>
  notifyAgentStatusChanged(workspacePath: string, status: string | null | undefined): void
  notifyTestStateChanged(workspacePath: string): void
  onSnapshotChanged(listener: HygieneSnapshotListener): () => void
  invalidate(workspacePath?: string): void
  dispose(): void
}

interface CacheEntry {
  readonly snapshot: CodeHygieneSnapshot
  readonly gitResult: GitHygieneScanResult
  readonly externalBand: ExternalBandSummary | null
  readonly expiresAt: number
}

function normalizeKey(workspacePath: string): string {
  const trimmed = typeof workspacePath === 'string' ? workspacePath.trim() : ''
  if (!trimmed) return ''
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : trimmed
}

export function createUnobservedSnapshot(
  workspacePath: string,
  reason: 'module_disabled' | 'remote_host_skipped' | 'non_git_workspace',
  level: LeanCodingLevel,
  computedAt: number,
): CodeHygieneSnapshot {
  return {
    workspacePath,
    computedAt,
    level: reason === 'module_disabled' ? 'off' : level,
    coverage: {
      state: 'unobserved',
      reasons: [reason],
      gitObserved: false,
      testsObserved: false,
      externalBandObserved: false,
    },
    reuse: {
      reusePct: null,
      reused: null,
      created: null,
    },
    callers: {
      openCount: null,
      locations: [],
    },
    tests: {
      state: null,
    },
    debt: {
      shortcutCount: null,
      noTriggerCount: null,
    },
    externalBand: null,
  }
}

function buildObservedOrPartialSnapshot(params: {
  workspacePath: string
  computedAt: number
  level: LeanCodingLevel
  gitResult: GitHygieneScanResult
  testState: WorkspaceTestState
  externalBand: ExternalBandSummary | null
}): CodeHygieneSnapshot {
  const { workspacePath, computedAt, level, gitResult, testState, externalBand } = params
  if (!gitResult.isGitRepo) {
    return createUnobservedSnapshot(workspacePath, 'non_git_workspace', level, computedAt)
  }

  const testsObserved = testState.observed && testState.state !== null
  const reasons: ObservationCoverageReason[] = []
  let coverageState: ObservationCoverageState

  if (!gitResult.gitObserved) {
    // Git subprocess timed out or failed open on a verified git repo
    if (testsObserved) {
      coverageState = 'partial'
    } else {
      coverageState = 'unobserved'
    }
    reasons.push('non_git_workspace')
  } else if (testsObserved && !gitResult.diffTruncated) {
    coverageState = 'observed'
    reasons.push('local_git_and_hook')
  } else {
    coverageState = 'partial'
    if (!testsObserved) reasons.push('git_only_no_test_hook')
    if (gitResult.diffTruncated) reasons.push('diff_truncated')
  }

  if (externalBand !== null) {
    reasons.push('external_claude_band_only')
  }

  return {
    workspacePath,
    computedAt,
    level,
    coverage: {
      state: coverageState,
      reasons,
      gitObserved: gitResult.gitObserved,
      testsObserved,
      externalBandObserved: externalBand !== null,
    },
    reuse: {
      reusePct: gitResult.reuse.reusePct,
      reused: gitResult.reuse.reused,
      created: gitResult.reuse.created,
    },
    callers: {
      openCount: gitResult.callers.openCount,
      locations: [...gitResult.callers.locations],
    },
    tests: testsObserved
      ? {
          state: testState.state,
          ...(testState.passed !== undefined ? { passed: testState.passed } : {}),
          ...(testState.failed !== undefined ? { failed: testState.failed } : {}),
          ...(testState.updatedAt !== undefined ? { updatedAt: testState.updatedAt } : {}),
        }
      : { state: null },
    debt: {
      shortcutCount: gitResult.debt.shortcutCount,
      noTriggerCount: gitResult.debt.noTriggerCount,
    },
    externalBand,
  }
}

export function createHygieneService(deps: HygieneServiceDeps): HygieneService {
  const now = deps.now ?? (() => Date.now())
  const debounceMs =
    typeof deps.debounceMs === 'number' && Number.isFinite(deps.debounceMs) && deps.debounceMs >= 0
      ? Math.floor(deps.debounceMs)
      : HYGIENE_DEBOUNCE_MS
  const cacheTtlMs =
    typeof deps.cacheTtlMs === 'number' && Number.isFinite(deps.cacheTtlMs) && deps.cacheTtlMs >= 0
      ? Math.floor(deps.cacheTtlMs)
      : HYGIENE_CACHE_TTL_MS
  const runGitScan = deps.scanGitHygiene ?? scanLocalGitHygiene
  const readBand = deps.readBandSummary ?? readExternalBandSummary

  const cache = new Map<string, CacheEntry>()
  const inFlight = new Map<string, Promise<CodeHygieneSnapshot>>()
  const debounceTimers = new Map<string, NodeJS.Timeout>()
  const listeners = new Set<HygieneSnapshotListener>()
  let disposed = false

  function emit(workspacePath: string, snapshot: CodeHygieneSnapshot): void {
    if (disposed) return
    for (const listener of [...listeners]) {
      try {
        listener({ workspacePath, snapshot })
      } catch {
        // listener errors must never break hygiene service
      }
    }
  }

  async function computeSnapshot(workspacePath: string, emitOnFinish: boolean): Promise<CodeHygieneSnapshot> {
    const key = normalizeKey(workspacePath)
    const ts = now()
    if (!key) {
      return createUnobservedSnapshot('', 'non_git_workspace', 'off', ts)
    }

    const cfg = await Promise.resolve(deps.resolveEffectiveConfig(key))
    if (!cfg.enabled) {
      cache.delete(key)
      return createUnobservedSnapshot(key, 'module_disabled', 'off', now())
    }

    // Classify host via ADR-0009 5-level classifier (zero WSL wakeup on remote hosts)
    const hostId = deps.resolveHostId ? deps.resolveHostId(key) : 'local'
    const envCap = await classifyEnvironmentCapability({
      hostId,
      workspacePath: key,
    })

    if (envCap.hostKind !== 'local') {
      cache.delete(key)
      return createUnobservedSnapshot(key, 'remote_host_skipped', cfg.level, now())
    }

    // Fail-closed with 0 subprocesses on local non-Git directories
    if (!envCap.isGitRepo) {
      cache.delete(key)
      return createUnobservedSnapshot(key, 'non_git_workspace', cfg.level, now())
    }

    const [gitResult, externalBand] = await Promise.all([
      runGitScan(key, { ...deps.gitDeps, hostId: 'local' }),
      cfg.bandBridge
        ? readBand({
            workspacePath: key,
            homeDir: deps.homeDir,
            xdgConfigHome: deps.xdgConfigHome,
            now,
          }).catch(() => null)
        : Promise.resolve(null),
    ])

    const computedAt = now()
    const testState = deps.testStateTracker.getState(key)
    const snapshot = buildObservedOrPartialSnapshot({
      workspacePath: key,
      computedAt,
      level: cfg.level,
      gitResult,
      testState,
      externalBand: gitResult.isGitRepo ? externalBand : null,
    })

    if (!disposed) {
      if (gitResult.isGitRepo) {
        cache.set(key, {
          snapshot,
          gitResult,
          externalBand,
          expiresAt: computedAt + cacheTtlMs,
        })
      } else {
        cache.delete(key)
      }
      if (emitOnFinish) {
        emit(key, snapshot)
      }
    }

    return snapshot
  }

  async function runSingleFlight(
    workspacePath: string,
    bypassCache: boolean,
    emitOnFinish: boolean,
  ): Promise<CodeHygieneSnapshot> {
    const key = normalizeKey(workspacePath)
    if (!key) {
      return createUnobservedSnapshot('', 'non_git_workspace', 'off', now())
    }

    // Check effective enabled state before serving cached data so toggling off is instant
    const cfg = await Promise.resolve(deps.resolveEffectiveConfig(key))
    if (!cfg.enabled) {
      cache.delete(key)
      return createUnobservedSnapshot(key, 'module_disabled', 'off', now())
    }

    if (!bypassCache) {
      const cached = cache.get(key)
      if (cached && now() < cached.expiresAt && cached.snapshot.level === cfg.level) {
        const currentTests = deps.testStateTracker.getState(key)
        const cachedTestsState = cached.snapshot.tests.state
        const cachedTestsUpdatedAt = cached.snapshot.tests.updatedAt
        const cachedHasBand = cached.externalBand !== null
        if (
          cachedTestsState === (currentTests.observed ? currentTests.state : null)
          && cachedTestsUpdatedAt === (currentTests.observed ? currentTests.updatedAt : undefined)
          && (cfg.bandBridge === cachedHasBand || !cfg.bandBridge)
        ) {
          if (!cfg.bandBridge && cachedHasBand) {
            // bandBridge toggled off -> recompute without band
          } else {
            return cached.snapshot
          }
        }
      }
    }

    const existing = inFlight.get(key)
    if (existing) return existing

    const promise = computeSnapshot(key, emitOnFinish).finally(() => {
      inFlight.delete(key)
    })
    inFlight.set(key, promise)
    return promise
  }

  function getSnapshot(workspacePath: string): Promise<CodeHygieneSnapshot> {
    return runSingleFlight(workspacePath, false, false)
  }

  function refresh(workspacePath: string): Promise<CodeHygieneSnapshot> {
    return runSingleFlight(workspacePath, true, true)
  }

  function notifyAgentStatusChanged(workspacePath: string, status: string | null | undefined): void {
    if (disposed) return
    if (status !== 'done' && status !== 'waiting') return
    const key = normalizeKey(workspacePath)
    if (!key) return

    const prevTimer = debounceTimers.get(key)
    if (prevTimer !== undefined) {
      clearTimeout(prevTimer)
    }
    const timer = setTimeout(() => {
      debounceTimers.delete(key)
      if (disposed) return
      void refresh(key).catch(() => {})
    }, debounceMs)
    timer.unref?.()
    debounceTimers.set(key, timer)
  }

  function notifyTestStateChanged(workspacePath: string): void {
    if (disposed) return
    const key = normalizeKey(workspacePath)
    if (!key) return
    const cached = cache.get(key)
    if (!cached) return
    const testState = deps.testStateTracker.getState(key)
    const computedAt = now()
    const updated = buildObservedOrPartialSnapshot({
      workspacePath: key,
      computedAt,
      level: cached.snapshot.level,
      gitResult: cached.gitResult,
      testState,
      externalBand: cached.externalBand,
    })
    cache.set(key, {
      ...cached,
      snapshot: updated,
    })
    emit(key, updated)
  }

  function onSnapshotChanged(listener: HygieneSnapshotListener): () => void {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }

  function invalidate(workspacePath?: string): void {
    if (workspacePath) {
      const key = normalizeKey(workspacePath)
      if (key) cache.delete(key)
    } else {
      cache.clear()
    }
  }

  function dispose(): void {
    disposed = true
    for (const timer of debounceTimers.values()) {
      clearTimeout(timer)
    }
    debounceTimers.clear()
    cache.clear()
    inFlight.clear()
    listeners.clear()
  }

  return {
    getSnapshot,
    refresh,
    notifyAgentStatusChanged,
    notifyTestStateChanged,
    onSnapshotChanged,
    invalidate,
    dispose,
  }
}
