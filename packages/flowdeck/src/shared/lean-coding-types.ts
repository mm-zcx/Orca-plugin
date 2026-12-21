/**
 * src/shared/lean-coding-types.ts — Shared domain types for FlowDeck v1.1 Lean Coding Module
 * (ADR-0011, ADR-0012, ADR-0013).
 *
 * Pure ES2020 module (zero Node built-ins) consumed across Worker, Routing, Migration,
 * Hygiene, and Panel UI.
 */

export type LeanCodingLevel = 'off' | 'lite' | 'full' | 'ultra'
export type ActiveLeanCodingLevel = 'lite' | 'full' | 'ultra'

export const LEAN_CODING_LEVELS: readonly LeanCodingLevel[] = Object.freeze([
  'off',
  'lite',
  'full',
  'ultra',
])

export const ACTIVE_LEAN_CODING_LEVELS: readonly ActiveLeanCodingLevel[] = Object.freeze([
  'lite',
  'full',
  'ultra',
])

export const DEFAULT_LEAN_CODING_LEVEL: ActiveLeanCodingLevel = 'full'

export function isLeanCodingLevel(value: unknown): value is LeanCodingLevel {
  return value === 'off' || value === 'lite' || value === 'full' || value === 'ultra'
}

export function isActiveLeanCodingLevel(value: unknown): value is ActiveLeanCodingLevel {
  return value === 'lite' || value === 'full' || value === 'ultra'
}

export interface FlowDeckLeanCodingConfig {
  /** Global default intensity tier when Lean Coding Module is enabled (defaults to 'full'). */
  defaultLevel?: LeanCodingLevel
  /** Opt-in strictly read-only external Ponytail Band bridge (defaults to false, ADR-0013). */
  bandBridge?: boolean
}

export type ObservationCoverageState = 'observed' | 'partial' | 'unobserved'

export type ObservationCoverageReason =
  | 'local_git_and_hook'
  | 'git_only_no_test_hook'
  | 'diff_truncated'
  | 'non_git_workspace'
  | 'remote_host_skipped'
  | 'module_disabled'
  | 'external_claude_band_only'

export type CodeHygieneTestState = 'none' | 'pass' | 'fail' | 'stale'

export interface CodeHygieneDanglingCaller {
  symbol: string
  file: string
  line: number
}

export interface ExternalBandSummary {
  sourceLabel: 'External Ponytail Ledger (Claude Code only)'
  projectKey: string
  costUsd: number | null
  tokensTotal: number | null
  tokensOutput: number | null
  agentMinutes: number | null
  twelveWeekSummary: {
    sessions: number
    activeWeeks: number
  }
  boardHtmlPath: string | null
}

export interface CodeHygieneSnapshot {
  workspacePath: string
  computedAt: number
  level: LeanCodingLevel
  coverage: {
    state: ObservationCoverageState
    reasons: ObservationCoverageReason[]
    gitObserved: boolean
    testsObserved: boolean
    externalBandObserved: boolean
  }
  reuse: {
    reusePct: number | null
    reused: number | null
    created: number | null
  }
  callers: {
    openCount: number | null
    locations: CodeHygieneDanglingCaller[]
  }
  tests: {
    state: CodeHygieneTestState | null
    passed?: number
    failed?: number
    updatedAt?: number
  }
  debt: {
    shortcutCount: number | null
    noTriggerCount: number | null
  }
  externalBand?: ExternalBandSummary | null
}

export interface ExternalPonytailCoexistenceStatus {
  detected: boolean
  unmanagedSkills: string[]
  claudeHooksDetected: boolean
  bandDirDetected: boolean
  bandDirPath: string | null
  checkedAt: number
}

export type LeanCodingRulesStatus =
  | 'present'
  | 'absent'
  | 'outdated'
  | 'stale_disabled'
  | 'malformed'
