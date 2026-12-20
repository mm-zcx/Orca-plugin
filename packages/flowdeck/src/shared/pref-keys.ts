/**
 * src/shared/pref-keys.ts — Unified `ui-prefs.json` key helpers for Orca FlowDeck (ADR-0008 §4.2, spec §2.2).
 *
 * Canonical keys:
 *  - `flowdeck:ws:<wsHash16>`               Per-workspace dispatch & smartRouting preset (LRU-64)
 *  - `flowdeck:onboarding:proj:<projHash16>` Git project onboarding dismiss key (shared across worktrees)
 *  - `flowdeck:onboarding:ws:<wsHash16>`    Non-Git workspace onboarding dismiss key
 *  - `flowdeck:locale`                      Panel UI locale preference
 *  - `flowdeck:skill-lang`                  Bundled skill tree language preference (`en` | `zh`)
 *
 * Also exposes legacy key mapping helpers for lossless `matt-deck:*` -> `flowdeck:*` migration (S4).
 * Pure ES2020 (zero Node built-ins); safe in Worker and Panel.
 */
import { sha256Hex } from '../engine/deck/shell/body-digest.js'
import { keyOf } from './workspaceKey.js'

export const PREF_KEY_MAX_LENGTH = 256
export const PREF_KEY_HASH_LENGTH = 16

export const FLOWDECK_WS_PREF_PREFIX = 'flowdeck:ws:'
export const FLOWDECK_ONBOARDING_PROJECT_PREFIX = 'flowdeck:onboarding:proj:'
export const FLOWDECK_ONBOARDING_WORKSPACE_PREFIX = 'flowdeck:onboarding:ws:'
export const FLOWDECK_LOCALE_PREF_KEY = 'flowdeck:locale'
export const FLOWDECK_SKILL_LANG_PREF_KEY = 'flowdeck:skill-lang'

export const LEGACY_DECK_WS_PREF_PREFIX = 'matt-deck:dispatch:ws:'
export const LEGACY_DECK_ONBOARDING_PROJECT_PREFIX = 'matt-deck:onboarding:proj:'
export const LEGACY_DECK_ONBOARDING_WORKSPACE_PREFIX = 'matt-deck:onboarding:ws:'
export const LEGACY_DECK_LOCALE_PREF_KEY = 'matt-deck:locale'
export const LEGACY_DECK_SKILL_LANG_PREF_KEY = 'matt-deck:skill-lang'

/** Any text -> 16-char lowercase hex hash; empty string for blank inputs. */
export function prefKeyHash16(text: unknown): string {
  const value = typeof text === 'string' ? text.trim() : ''
  if (!value) return ''
  return sha256Hex(value).slice(0, PREF_KEY_HASH_LENGTH)
}

/** Canonical workspace key -> 16-char lowercase hex hash. */
export function workspaceHash16(workspacePath: unknown, os?: unknown): string {
  return prefKeyHash16(keyOf(workspacePath, os))
}

/** Per-workspace dispatch preset key (`flowdeck:ws:<wsHash16>`). */
export function dispatchOverridePrefKey(workspacePath: unknown, os?: unknown): string {
  const hash = workspaceHash16(workspacePath, os)
  return hash ? FLOWDECK_WS_PREF_PREFIX + hash : ''
}

/** Git project onboarding dismiss key (`flowdeck:onboarding:proj:<projHash16>`). */
export function onboardingProjectPrefKey(projectId: unknown): string {
  const hash = prefKeyHash16(projectId)
  return hash ? FLOWDECK_ONBOARDING_PROJECT_PREFIX + hash : ''
}

/** Non-Git workspace onboarding dismiss key (`flowdeck:onboarding:ws:<wsHash16>`). */
export function onboardingWorkspacePrefKey(workspacePath: unknown, os?: unknown): string {
  const hash = workspaceHash16(workspacePath, os)
  return hash ? FLOWDECK_ONBOARDING_WORKSPACE_PREFIX + hash : ''
}

/** Unified onboarding key: Git projects use `projectId`; non-Git workspaces use normalized path hash. */
export function onboardingPrefKey(projectId: unknown, workspacePath?: unknown, os?: unknown): string {
  const projKey = onboardingProjectPrefKey(projectId)
  if (projKey) return projKey
  return onboardingWorkspacePrefKey(workspacePath, os)
}

/** Normalizes a legacy `matt-deck:*` preference key to its canonical `flowdeck:*` key (unknown keys pass through). */
export function normalizeLegacyPrefKey(key: string): string {
  if (key.startsWith(LEGACY_DECK_WS_PREF_PREFIX)) {
    return FLOWDECK_WS_PREF_PREFIX + key.slice(LEGACY_DECK_WS_PREF_PREFIX.length)
  }
  if (key.startsWith(LEGACY_DECK_ONBOARDING_PROJECT_PREFIX)) {
    return FLOWDECK_ONBOARDING_PROJECT_PREFIX + key.slice(LEGACY_DECK_ONBOARDING_PROJECT_PREFIX.length)
  }
  if (key.startsWith(LEGACY_DECK_ONBOARDING_WORKSPACE_PREFIX)) {
    return FLOWDECK_ONBOARDING_WORKSPACE_PREFIX + key.slice(LEGACY_DECK_ONBOARDING_WORKSPACE_PREFIX.length)
  }
  if (key === LEGACY_DECK_LOCALE_PREF_KEY) return FLOWDECK_LOCALE_PREF_KEY
  if (key === LEGACY_DECK_SKILL_LANG_PREF_KEY) return FLOWDECK_SKILL_LANG_PREF_KEY
  return key
}

export function prefKeyFitsHardLimit(key: string): boolean {
  return key.length > 0 && key.length <= PREF_KEY_MAX_LENGTH
}
