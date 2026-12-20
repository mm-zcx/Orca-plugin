/**
 * Barrel exports for `plugins/flowdeck/src/migration/` (S4):
 * - Zero-loss read-only dual-plugin legacy migrator
 * - Local coexistence detector & `.flowdeck-skills.lock` write lock
 * - Unified 27-skill projection, heterogeneous manifest merge & retired skill hash guard
 * - `AGENTS.md` explicit rule block manager (FlowDeck v1 + legacy TAR migration/cleanup)
 */
export * from './atomic-fs.ts'
export * from './coexistence-guard.ts'
export * from './legacy-migrator.ts'
export * from './skill-projection.ts'
export * from './rules-opt-in.ts'
