/**
 * plugins/flowdeck/src/orca-compat/index.ts — Unified public barrel for the single
 * Orca CLI & Orchestration Compatibility Layer (5 modules, sole `node:child_process` boundary).
 */
export * from './cli-transport.ts'
export * from './catalog-and-concurrency.ts'
export * from './session-actions.ts'
export * from './orchestration-observer.ts'
export * from './orchestration-templates.ts'
