/**
 * Public barrel for FlowDeck Smart Routing pure core & 7-stage 0-Token pre-computation engine.
 * Strictly zero `node:child_process` imports anywhere in `src/routing/**`.
 */

export * from './atomic-fs.ts'
export * from './budgets.ts'
export * from './config-store.ts'
export * from './failover-classifier.ts'
export * from './cooldown-store.ts'
export * from './fallback-router.ts'
export * from './roster-index.ts'
export * from './department-assignment.ts'
export * from './classifier.ts'
export * from './concurrency-tracker.ts'
export * from './dag-planner.ts'
export * from './workspace-manifest.ts'
export * from './prompt-registry.ts'
export * from './role-classification.ts'
export * from './plan-principles.ts'
export * from './brief-builder.ts'
export * from './demand-planner.ts'
