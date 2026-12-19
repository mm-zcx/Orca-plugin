import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { assert, describe, mockHost, mountWorker, test } from 'orca/testing'
import {
  ORCA_RESERVED_SKILL_NAMES,
  MATT_DECK_MANIFEST_FILE,
  TAR_MANIFEST_FILE,
  adoptSkillOwnership,
} from '../skill-projection.js'
import { classifyModelTier } from '../skilllens/diagnostics.js'
import { appendTarEvent } from '../tar-log.js'
import {
  WATERMARK_SCHEMA_VERSION,
  buildSanitizedToolAfterEvent,
  harvestOrcaObservations,
  parseTarMetaFromSpec,
  readWatermark,
} from './harvester.js'
import {
  adoptProposal,
  checkAllActiveDrifts,
  resolveApplyTarget,
  rollbackProposal,
} from './overlay-manager.js'
import { stageProposal } from './proposal-store.js'
import {
  SESSION_INDEX_MAX_ENTRIES,
  loadSessionIndex,
  lookupSessionIndexEntry,
  pruneSessionIndexEntries,
  upsertSessionIndexEntry,
} from './session-index.js'
import * as workerMod from '../../worker'
import { computeTarStatusBarState } from '../../worker'

const env = process.env as Record<string, string | undefined>
const exists = (p: string): Promise<boolean> => fs.access(p).then(() => true, () => false)
const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

const PASSING_JUDGE = {
  rubricVersion: 'skilllens-3dim-v1',
  independentJudge: true,
  baselineScores: { failureMechanismEncoding: 2, actionableSpecificity: 2, highRiskBlacklist: 2 },
  candidateScores: { failureMechanismEncoding: 4, actionableSpecificity: 4, highRiskBlacklist: 4 },
  abOrderWinner: 'candidate_better',
  baOrderWinner: 'candidate_better',
  addressedFailureIds: ['fail-1'],
  preservedSuccessIds: ['ok-1'],
  regressionRisk: 'low',
  summary: 'Tightened explicit verification checklist.',
}

function makeSkillMd(name: string, extra = ''): string {
  return [
    '---',
    `name: ${name}`,
    `description: Test skill ${name} for Q1=B overlay verification.`,
    '---',
    '',
    `# ${name}`,
    '',
    ...Array.from({ length: 10 }, (_, i) => `- Step ${i + 1}: follow deterministic verification before editing files.`),
    extra,
  ].join('\n')
}

async function withTempSandbox(fn: (ctx: {
  root: string
  homeDir: string
  dataDir: string
  skillsDir: string
  workspaceDir: string
}) => Promise<void>): Promise<void> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orca-tar-v04-test-'))
  const homeDir = path.join(root, 'home')
  const dataDir = path.join(root, 'data')
  const skillsDir = path.join(homeDir, '.agents', 'skills')
  const workspaceDir = path.join(root, 'repo')
  await Promise.all([
    fs.mkdir(homeDir, { recursive: true }),
    fs.mkdir(dataDir, { recursive: true }),
    fs.mkdir(skillsDir, { recursive: true }),
    fs.mkdir(workspaceDir, { recursive: true }),
  ])
  try {
    await fn({ root, homeDir, dataDir, skillsDir, workspaceDir })
  } finally {
    await fs.rm(root, { recursive: true, force: true })
  }
}

describe('T4 · SkillLens 3-Layer $0 Harvester, Unified Schema & Watermark v2', () => {
  test('L1 worker-read + TAR-META + plan.json feeds runSkillLensDiagnostics 1:1, hits P3 defects & detects model drift, excludes planning tools and repo_source_audit', async () => {
    await withTempSandbox(async ({ dataDir, workspaceDir }) => {
      const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0)
      const planId = 'plan_1766145600000_abc123'
      const planDir = path.join(dataDir, 'plans', planId)
      await fs.mkdir(planDir, { recursive: true })
      await fs.writeFile(
        path.join(planDir, 'plan.json'),
        JSON.stringify({
          planId,
          createdAt: new Date(nowMs - 3_600_000).toISOString(),
          tasks: [
            {
              planTaskId: 't1',
              roleKey: 'builtin/reviewer',
              track: 'balanced',
              personaSha256: 'sha256-reviewer-v1',
              plannedAgent: 'claude',
              plannedModel: 'claude-sonnet-4-6',
              writeTools: false,
            },
          ],
        }),
      )

      const specWithMeta = [
        '# [Code Reviewer] Review auth boundaries',
        `<!-- TAR-META: {"v":1,"planId":"${planId}","planTaskId":"t1","roleKey":"builtin/reviewer","track":"balanced","personaSha256":"sha256-reviewer-v1","isolation":"current","writeTools":false,"plannedAgent":"claude","plannedModel":"claude-sonnet-4-6","plannedEffort":"high"} -->`,
        '',
        'Check auth boundaries.',
      ].join('\n')

      const parsedMeta = parseTarMetaFromSpec(specWithMeta)
      assert.equal(parsedMeta?.planId, planId)
      assert.equal(parsedMeta?.roleKey, 'builtin/reviewer')
      assert.equal(parsedMeta?.plannedModel, 'claude-sonnet-4-6')

      // Planning-only calls in tar.ndjson MUST NOT inflate triggers or clean_success
      await appendTarEvent(dataDir, { t: new Date(nowMs - 500_000).toISOString(), event: 'plan_created', planId })
      await appendTarEvent(dataDir, { t: new Date(nowMs - 400_000).toISOString(), event: 'resolve_member', memberKey: 'builtin/architect', agent: 'claude', model: 'claude-sonnet-4-6' })
      await appendTarEvent(dataDir, { t: new Date(nowMs - 300_000).toISOString(), event: 'tool_after', tool: 'tar_plan_team', isPlanningTool: true, agent: 'claude', sessionId: 'sess-plan-only' })
      await appendTarEvent(dataDir, { t: new Date(nowMs - 250_000).toISOString(), event: 'tool_after', tool: 'tar_catalog_search', isPlanningTool: true, agent: 'claude', sessionId: 'sess-plan-only' })

      const cliCalls: string[][] = []
      const fakeCli = async (args: string[]) => {
        cliCalls.push(args)
        if (args[0] === 'orchestration' && args[1] === 'worker-list') {
          return {
            ok: true,
            data: {
              workers: [
                {
                  dispatchId: 'disp-1',
                  runId: 'run-1',
                  taskId: 'task-1',
                  agent: 'claude',
                  model: 'claude-haiku-4-5', // drifted from planned claude-sonnet-4-6
                  outcome: 'failed',
                  updatedAt: new Date(nowMs - 600_000).toISOString(),
                  startedAt: new Date(nowMs - 900_000).toISOString(),
                  sessionId: 'orca-sess-1',
                },
                {
                  dispatchId: 'disp-2',
                  runId: 'run-1',
                  taskId: 'task-2',
                  agent: 'claude',
                  model: 'claude-haiku-4-5',
                  outcome: 'failed',
                  updatedAt: new Date(nowMs - 500_000).toISOString(),
                  startedAt: new Date(nowMs - 800_000).toISOString(),
                  sessionId: 'orca-sess-2',
                },
                {
                  dispatchId: 'disp-3',
                  runId: 'run-1',
                  taskId: 'task-3',
                  agent: 'claude',
                  model: 'claude-haiku-4-5',
                  outcome: 'succeeded',
                  updatedAt: new Date(nowMs - 400_000).toISOString(),
                  startedAt: new Date(nowMs - 700_000).toISOString(),
                  sessionId: 'orca-sess-3',
                },
              ],
            },
          }
        }
        if (args[0] === 'orchestration' && args[1] === 'worker-read') {
          const dId = args[args.indexOf('--dispatch') + 1]
          const isFailure = dId === 'disp-1' || dId === 'disp-2'
          return {
            ok: true,
            data: {
              nextCursor: `cur-${dId}-v1`,
              brief: specWithMeta,
              entries: [
                // Runtime skill load in canonical root -> MUST be observed
                { kind: 'tool-call', callId: 'c0', name: 'read_file', input: { path: '/Users/dev/.agents/skills/team-router/SKILL.md' } },
                { kind: 'tool-result', callId: 'c0', isError: false, output: '# team-router' },
                // Repo source audit SKILL.md -> MUST be excluded from skill triggers!
                { kind: 'tool-call', callId: 'c1', name: 'read_file', input: { path: `${workspaceDir}/plugins/team-agent-router/skills/team-role/SKILL.md` } },
                { kind: 'tool-result', callId: 'c1', isError: false, output: '# source file' },
                // Planning tool call inside worker -> MUST NOT inflate triggers/errors
                { kind: 'tool-call', callId: 'c2', name: 'tar_catalog_search', input: { query: 'reviewer' } },
                { kind: 'tool-result', callId: 'c2', isError: false, output: '{}' },
                ...(isFailure
                  ? [
                      { kind: 'tool-call', callId: 'c3', name: 'bash', input: { command: 'npm test' }, exitCode: 1 },
                      { kind: 'tool-result', callId: 'c3', isError: true, output: 'AssertionError: token Authorization: Bearer secret1234567890 failed' },
                      { kind: 'tool-call', callId: 'c4', name: 'bash', input: { command: 'npm test' }, exitCode: 1 },
                      { kind: 'tool-result', callId: 'c4', isError: true, output: 'AssertionError: still failing' },
                    ]
                  : [
                      { kind: 'tool-call', callId: 'c3', name: 'bash', input: { command: 'npm test' }, exitCode: 0 },
                      { kind: 'tool-result', callId: 'c3', isError: false, output: 'ok' },
                    ]),
              ],
            },
          }
        }
        return { ok: false, data: null }
      }

      const report = await harvestOrcaObservations({
        dataDir,
        windowDays: 7,
        minTriggers: 3,
        maxTargets: 2,
        workspaceDirs: [workspaceDir],
        cliRunner: fakeCli,
        orcaSessions: [
          { sessionId: 'orca-sess-1', agent: 'claude', model: 'claude-haiku-4-5', totalTokens: 12000, messageCount: 6, updatedAt: new Date(nowMs - 600_000).toISOString() },
          { sessionId: 'orca-sess-2', agent: 'claude', model: 'claude-haiku-4-5', totalTokens: 14000, messageCount: 8, updatedAt: new Date(nowMs - 500_000).toISOString() },
          { sessionId: 'orca-sess-3', agent: 'claude', model: 'claude-haiku-4-5', totalTokens: 9000, messageCount: 5, updatedAt: new Date(nowMs - 400_000).toISOString() },
        ],
        now: () => nowMs,
      })

      assert.equal(report.ok, true)
      assert.equal(report.status, 'candidates_ready')
      // Real buckets from runSkillLensDiagnostics (never empty!)
      assert.ok(report.diagnostics.buckets.length >= 2)
      const reviewerBucket = report.diagnostics.buckets.find((b) => b.targetKey === 'prompt:builtin/reviewer')
      const skillBucket = report.diagnostics.buckets.find((b) => b.targetKey === 'skill:team-router')
      const repoAuditBucket = report.diagnostics.buckets.find((b) => b.targetKey === 'skill:team-role')
      const plannerBucket = report.diagnostics.buckets.find((b) => b.targetKey === 'prompt:builtin/architect')
      assert.ok(reviewerBucket, 'prompt:builtin/reviewer bucket must exist')
      assert.ok(skillBucket, 'skill:team-router runtime load must be observed')
      assert.equal(repoAuditBucket, undefined, 'repo_source_audit SKILL.md read must be excluded')
      assert.equal(plannerBucket, undefined, 'resolve_member planning call must NOT count as execution')
      assert.equal(reviewerBucket.model, 'claude-haiku-4-5')
      assert.equal(reviewerBucket.avgMarginalTokens, Math.round((12000 + 14000 + 9000) / 3))

      // P3 selectedTargets includes redacted failure excerpts (secret scrubbed!)
      assert.ok(report.diagnostics.selectedTargets.some((t) => t.targetKey === 'prompt:builtin/reviewer'))
      const target = report.diagnostics.selectedTargets.find((t) => t.targetKey === 'prompt:builtin/reviewer')!
      assert.ok(target.failureExcerpts.length > 0)
      assert.ok(target.failureExcerpts.some((ex) => ex.includes('[REDACTED]')))
      assert.ok(target.failureExcerpts.every((ex) => !ex.includes('secret1234567890')))

      // Honest coverageReport
      assert.equal(report.coverageReport.orchestrationWorkers.level, 'full')
      assert.equal(report.coverageReport.orchestrationWorkers.scannedDispatches, 3)
      assert.equal(report.coverageReport.sessionTokenMetadata.enrichedSessions, 3)
      assert.ok(report.coverageReport.explicitBlindSpots.includes('private_provider_transcript_files_intentionally_unread'))

      // Watermark v2 persisted orchestrationCursors + referencedPlanIds
      const wm = await readWatermark(dataDir)
      assert.equal(wm.schemaVersion, WATERMARK_SCHEMA_VERSION)
      assert.equal(wm.orchestrationCursors['disp-1']?.cursor, 'cur-disp-1-v1')
      assert.equal(wm.orchestrationCursors['disp-1']?.settled, true)
      assert.ok(wm.referencedPlanIds.includes(planId))

      // Second harvest passes incremental --cursor to worker-read
      cliCalls.length = 0
      await harvestOrcaObservations({ dataDir, windowDays: 7, cliRunner: fakeCli, now: () => nowMs + 10_000 })
      const readCall = cliCalls.find((c) => c[0] === 'orchestration' && c[1] === 'worker-read' && c.includes('disp-1'))
      assert.ok(readCall?.includes('--cursor'))
      assert.ok(readCall?.includes('cur-disp-1-v1'))
    })
  })

  test('P2 TARGET_MODEL_MISMATCH uses user 3-track routing config + probe tiering and recommends actual healthy model/agent (never hardcoded claude)', async () => {
    await withTempSandbox(async ({ dataDir }) => {
      const nowMs = Date.UTC(2026, 11, 19, 14, 0, 0)
      const routingTracks = {
        deep: { agent: 'antigravity', model: 'custom-atlas-v2', effort: 'high' },
        balanced: { agent: 'codex', model: 'custom-mid-v1', effort: 'medium' },
        execution: { agent: 'dsh', model: 'custom-tiny-v1', effort: 'low' },
      }

      assert.deepEqual(classifyModelTier('custom-atlas-v2', { routingTracks }), { rank: 3, track: 'deep' })
      assert.deepEqual(classifyModelTier('custom-tiny-v1', { routingTracks }), { rank: 1, track: 'execution' })
      // Bare agent IDs must never classify as a model tier
      assert.deepEqual(classifyModelTier('claude', { routingTracks }), { rank: 0, track: 'unknown' })

      // 3 failing sessions on execution track (dsh / custom-tiny-v1) + 3 healthy sessions on deep track (antigravity / custom-atlas-v2)
      for (let i = 0; i < 3; i += 1) {
        const at = new Date(nowMs - (6 - i) * 300_000).toISOString()
        await appendTarEvent(dataDir, { t: at, event: 'quick_dispatch', dispatchId: `low-${i}`, memberKey: 'builtin/debugger', agent: 'dsh', model: 'custom-tiny-v1', terminalId: `t-low-${i}` })
        await appendTarEvent(dataDir, { t: at, event: 'agent_status', dispatchId: `low-${i}`, memberKey: 'builtin/debugger', terminalId: `t-low-${i}`, state: 'done', outcome: 'failure' })
      }
      for (let i = 0; i < 3; i += 1) {
        const at = new Date(nowMs - (3 - i) * 300_000).toISOString()
        await appendTarEvent(dataDir, { t: at, event: 'quick_dispatch', dispatchId: `high-${i}`, memberKey: 'builtin/debugger', agent: 'antigravity', model: 'custom-atlas-v2', terminalId: `t-high-${i}` })
        await appendTarEvent(dataDir, { t: at, event: 'agent_status', dispatchId: `high-${i}`, memberKey: 'builtin/debugger', terminalId: `t-high-${i}`, state: 'done', outcome: 'success' })
      }

      const report = await harvestOrcaObservations({
        dataDir,
        windowDays: 7,
        minTriggers: 3,
        routingTracks,
        disableOrcaCli: true,
        now: () => nowMs,
      })

      assert.equal(report.status, 'routing_recommendations')
      assert.equal(report.diagnostics.modelMismatchSuggestions.length, 1)
      const p2 = report.diagnostics.modelMismatchSuggestions[0]
      assert.equal(p2.code, 'TARGET_MODEL_MISMATCH')
      assert.equal(p2.targetKey, 'prompt:builtin/debugger')
      assert.equal(p2.recommendedTrack, 'deep')
      assert.equal(p2.recommendedModel, 'custom-atlas-v2')
      assert.equal(p2.recommendedAgent, 'antigravity')
      assert.equal(report.diagnostics.selectedTargets.length, 0, 'P2 mismatch forbids skill text edits')
    })
  })

  test('session-index.json enforces 500 LRU cap & 30-day TTL and buildSanitizedToolAfterEvent caps/redacts errors', async () => {
    await withTempSandbox(async ({ dataDir, workspaceDir }) => {
      const nowMs = Date.UTC(2026, 11, 19, 12, 0, 0)
      const oldMs = nowMs - 31 * 86_400_000

      // Pure LRU + TTL test
      const rawEntries = [
        { id: 'expired', updatedAtMs: oldMs, keys: { terminalId: 'term-old' } },
        ...Array.from({ length: 520 }, (_, i) => ({
          id: `e-${i}`,
          updatedAtMs: nowMs - (520 - i) * 1000,
          keys: { terminalId: `term-${i}` },
        })),
      ]
      const pruned = pruneSessionIndexEntries(rawEntries, { nowMs })
      assert.equal(pruned.length, SESSION_INDEX_MAX_ENTRIES)
      assert.equal(pruned.some((e) => e.id === 'expired'), false)
      assert.equal(pruned[0].id, 'e-519')

      // Persistence roundtrip
      await upsertSessionIndexEntry(dataDir, {
        id: 'qd-42',
        origin: 'quick_dispatch',
        keys: { quickDispatchId: 'qd-42', terminalId: 'term-42', sessionId: 'sess-42' },
        roleKey: 'builtin/reviewer',
        agent: 'claude',
        model: 'claude-sonnet-4-6',
      }, { nowMs })
      const loaded = await loadSessionIndex(dataDir, { nowMs })
      const hit = lookupSessionIndexEntry(loaded, { sessionId: 'sess-42' })
      assert.equal(hit?.roleKey, 'builtin/reviewer')
      assert.equal(hit?.model, 'claude-sonnet-4-6')

      // Broadened agent.tool.after sanitizer
      const runtimeRead = buildSanitizedToolAfterEvent({
        tool: 'read_file',
        agent: 'claude',
        input: { path: '/Users/dev/.agents/skills/team-router/SKILL.md' },
      }, { workspaceDirs: [workspaceDir] })
      assert.equal(runtimeRead?.skillReadKind, 'runtime_load')
      assert.equal(runtimeRead?.skillName, 'team-router')

      const repoRead = buildSanitizedToolAfterEvent({
        tool: 'read_file',
        agent: 'claude',
        input: { path: `${workspaceDir}/plugins/team-agent-router/skills/team-router/SKILL.md` },
      }, { workspaceDirs: [workspaceDir] })
      assert.equal(repoRead?.skillReadKind, 'repo_source_audit')

      const errEv = buildSanitizedToolAfterEvent({
        tool: 'bash',
        agent: 'claude',
        isError: true,
        error: `api_key=sk-ant-1234567890abcdef ${'x'.repeat(400)}`,
      })
      assert.equal(errEv?.isError, true)
      assert.ok((errEv?.errorHead?.length ?? 0) <= 256)
      assert.ok(!errEv?.errorHead?.includes('sk-ant-1234567890abcdef'))

      // Routine non-error non-skill tool call returns null
      assert.equal(buildSanitizedToolAfterEvent({ tool: 'read_file', input: { path: `${workspaceDir}/README.md` } }), null)
    })
  })
})

describe('T4 · Strict Q1=B Skill Overlay Matrix, Zero .tar-origin.json, Drift & Rollback', () => {
  test('hard-rejects all 11+ Orca reserved names at stage_proposal with zero disk writes', async () => {
    await withTempSandbox(async ({ dataDir }) => {
      for (const reservedName of ORCA_RESERVED_SKILL_NAMES) {
        const res = await stageProposal({
          dataDir,
          runId: 'run-res',
          proposalId: `prop-${reservedName}`,
          targetType: 'skill',
          assetClass: 'A',
          targetName: reservedName,
          baseContent: makeSkillMd(reservedName),
          candidateContent: makeSkillMd(reservedName, '- extra line\n'),
          evalJudge: PASSING_JUDGE,
          availableSuccessCount: 1,
          skipDynamicReserved: true,
        })
        assert.equal(res.ok, false)
        assert.equal(res.code, 'RESERVED_ORCA_SKILL_NAME')
      }
      // Dynamic extra reserved name also rejected
      const dyn = await stageProposal({
        dataDir,
        runId: 'run-res',
        proposalId: 'prop-dyn',
        targetType: 'skill',
        assetClass: 'A',
        targetName: 'orca-future-builtin',
        baseContent: makeSkillMd('orca-future-builtin'),
        candidateContent: makeSkillMd('orca-future-builtin', '- extra\n'),
        evalJudge: PASSING_JUDGE,
        availableSuccessCount: 1,
        reservedSkillNames: ['orca-future-builtin'],
      })
      assert.equal(dyn.ok, false)
      assert.equal(dyn.code, 'RESERVED_ORCA_SKILL_NAME')
      assert.equal(await exists(path.join(dataDir, 'skillopt', 'proposals')), false)
    })
  })

  test('enforces full Q1=B ownership matrix: Deck patch-only, symlink hard-reject, unmanaged opt-in, TAR-managed global + projection + zero .tar-origin.json + drift + rollback diff', async () => {
    await withTempSandbox(async ({ root, homeDir, dataDir, skillsDir, workspaceDir }) => {
      // Seed Deck-managed skill, unmanaged user skill, and symlinked skill
      const deckSkillDir = path.join(skillsDir, 'deck-tdd')
      const userSkillDir = path.join(skillsDir, 'my-custom-skill')
      const externalRealDir = path.join(root, 'external-real')
      const symlinkSkillDir = path.join(skillsDir, 'linked-skill')
      await Promise.all([
        fs.mkdir(deckSkillDir, { recursive: true }),
        fs.mkdir(userSkillDir, { recursive: true }),
        fs.mkdir(externalRealDir, { recursive: true }),
      ])
      const deckOriginal = makeSkillMd('deck-tdd')
      const userOriginal = makeSkillMd('my-custom-skill')
      await Promise.all([
        fs.writeFile(path.join(deckSkillDir, 'SKILL.md'), deckOriginal),
        fs.writeFile(path.join(userSkillDir, 'SKILL.md'), userOriginal),
        fs.writeFile(path.join(externalRealDir, 'SKILL.md'), makeSkillMd('linked-skill')),
        fs.writeFile(
          path.join(skillsDir, MATT_DECK_MANIFEST_FILE),
          JSON.stringify({ schemaVersion: 1, skills: { 'deck-tdd': { treeSha256: 'deck-hash' } } }),
        ),
      ])
      await fs.symlink(externalRealDir, symlinkSkillDir)

      // 1. Deck-managed skill: global & workspace forbidden; read-only patch allowed & Deck dir untouched
      const deckStage = await stageProposal({
        dataDir,
        runId: 'run-q1b',
        proposalId: 'prop-deck',
        targetType: 'skill',
        assetClass: 'A',
        targetName: 'deck-tdd',
        baseContent: deckOriginal,
        candidateContent: makeSkillMd('deck-tdd', '- Deck improvement line.\n'),
        evalJudge: PASSING_JUDGE,
        availableSuccessCount: 1,
        skipDynamicReserved: true,
      })
      assert.equal(deckStage.ok, true)

      const deckGlobal = await adoptProposal({ dataDir, runId: 'run-q1b', proposalId: 'prop-deck', scope: 'global', globalSkillsDir: skillsDir, homeDir, skipDynamicReserved: true })
      assert.equal(deckGlobal.ok, false)
      assert.equal(deckGlobal.code, 'DECK_OWNED_SKILL_PATCH_ONLY')

      const deckWs = await adoptProposal({ dataDir, runId: 'run-q1b', proposalId: 'prop-deck', scope: 'workspace', workspace: workspaceDir, globalSkillsDir: skillsDir, homeDir, skipDynamicReserved: true })
      assert.equal(deckWs.ok, false)
      assert.equal(deckWs.code, 'DECK_OWNED_SKILL_PATCH_ONLY')

      const deckPatch = await adoptProposal({ dataDir, runId: 'run-q1b', proposalId: 'prop-deck', scope: 'patch', globalSkillsDir: skillsDir, homeDir, skipDynamicReserved: true })
      assert.equal(deckPatch.ok, true)
      assert.equal(deckPatch.mode, 'patch')
      assert.equal(await fs.readFile(path.join(deckSkillDir, 'SKILL.md'), 'utf8'), deckOriginal, 'Deck skill bytes must stay 100% untouched')
      assert.equal(await exists(path.join(deckSkillDir, '.tar-origin.json')), false)

      // 2. Symlink traversal hard-rejected (even if listed in .tar-skills.json!)
      await fs.writeFile(
        path.join(skillsDir, TAR_MANIFEST_FILE),
        JSON.stringify({
          schemaVersion: 1,
          skills: { 'linked-skill': { ownership: 'user-opted-in', treeSha256: 'abc', projections: [] } },
        }),
      )
      const symTarget = resolveApplyTarget({
        proposal: { assetClass: 'A', targetType: 'skill', targetName: 'linked-skill' },
        scope: 'global',
        dataDir,
        globalSkillsDir: skillsDir,
        homeDir,
      })
      assert.equal(symTarget.ok, false)
      assert.equal(symTarget.code, 'SYMLINK_TRAVERSAL_FORBIDDEN')

      // 3. Unmanaged user skill: global forbidden; local workspace overlay allowed; remote workspace forbidden
      const userStage = await stageProposal({
        dataDir,
        runId: 'run-q1b',
        proposalId: 'prop-user',
        targetType: 'skill',
        assetClass: 'A',
        targetName: 'my-custom-skill',
        baseContent: userOriginal,
        candidateContent: makeSkillMd('my-custom-skill', '- User improvement line.\n'),
        evalJudge: PASSING_JUDGE,
        availableSuccessCount: 1,
        skipDynamicReserved: true,
      })
      assert.equal(userStage.ok, true)

      const unmanagedGlobal = await adoptProposal({ dataDir, runId: 'run-q1b', proposalId: 'prop-user', scope: 'global', globalSkillsDir: skillsDir, homeDir, skipDynamicReserved: true })
      assert.equal(unmanagedGlobal.ok, false)
      assert.equal(unmanagedGlobal.code, 'UNMANAGED_SKILL_GLOBAL_FORBIDDEN')

      const remoteWs = resolveApplyTarget({
        proposal: { assetClass: 'A', targetType: 'skill', targetName: 'my-custom-skill' },
        scope: 'workspace',
        workspace: workspaceDir,
        isRemote: true,
        dataDir,
        globalSkillsDir: skillsDir,
        homeDir,
      })
      assert.equal(remoteWs.ok, false)
      assert.equal(remoteWs.code, 'REMOTE_WORKSPACE_WRITE_FORBIDDEN')

      // 4. Explicit opt-in ("纳入 TAR 技能托管") -> global adopt succeeds + updates .tar-skills.json + projects to Claude/Antigravity + ZERO .tar-origin.json!
      await adoptSkillOwnership('my-custom-skill', {
        homeDir,
        canonicalRoot: skillsDir,
        installedAgents: ['claude', 'antigravity'],
        skipDynamicReservedLookup: true,
      })
      const adoptedGlobal = await adoptProposal({
        dataDir,
        runId: 'run-q1b',
        proposalId: 'prop-user',
        scope: 'global',
        globalSkillsDir: skillsDir,
        homeDir,
        installedAgents: ['claude', 'antigravity'],
        skipDynamicReserved: true,
      })
      assert.equal(adoptedGlobal.ok, true, JSON.stringify(adoptedGlobal))
      assert.equal(adoptedGlobal.mode, 'global-tar-managed')
      assert.equal(await exists(path.join(userSkillDir, '.tar-origin.json')), false, 'Zero .tar-origin.json inside skill dir')
      assert.equal(await exists(path.join(dataDir, 'skillopt', 'origins', 'run-q1b', 'prop-user', 'origin.json')), true)

      // .tar-skills.json marks evolved: true + evolvedSha256 + originRef
      const manifestAfterAdopt = JSON.parse(await fs.readFile(path.join(skillsDir, TAR_MANIFEST_FILE), 'utf8'))
      assert.equal(manifestAfterAdopt.skills['my-custom-skill'].evolved, true)
      assert.equal(manifestAfterAdopt.skills['my-custom-skill'].originRef, 'run-q1b/prop-user')
      assert.ok(manifestAfterAdopt.skills['my-custom-skill'].evolvedSha256)

      // Projections exist for Claude and Antigravity
      const claudeLink = path.join(homeDir, '.claude', 'skills', 'my-custom-skill')
      const agyLink = path.join(homeDir, '.gemini', 'config', 'skills', 'my-custom-skill')
      assert.equal((await fs.lstat(claudeLink)).isSymbolicLink(), true)
      assert.equal((await fs.lstat(agyLink)).isSymbolicLink(), true)

      // 5. Hand-edit triggers drift detection & TARGET_MODIFIED_SINCE_ADOPT with Unified Diff, then force: true rolls back cleanly
      await fs.appendFile(path.join(userSkillDir, 'SKILL.md'), '- manual edit by human\n')
      const driftRes = await checkAllActiveDrifts({ dataDir })
      assert.equal(driftRes.driftCount, 1)
      assert.equal(driftRes.drifts[0].targetModifiedSinceAdopt, true)

      const blockedRollback = await rollbackProposal({ dataDir, runId: 'run-q1b', proposalId: 'prop-user', homeDir })
      assert.equal(blockedRollback.ok, false)
      assert.equal(blockedRollback.code, 'TARGET_MODIFIED_SINCE_ADOPT')
      assert.ok(typeof blockedRollback.diff === 'string' && blockedRollback.diff.includes('+ - manual edit by human') || blockedRollback.diff?.includes('+- manual edit by human'))

      const forcedRollback = await rollbackProposal({ dataDir, runId: 'run-q1b', proposalId: 'prop-user', homeDir, force: true })
      assert.equal(forcedRollback.ok, true)
      assert.equal(await fs.readFile(path.join(userSkillDir, 'SKILL.md'), 'utf8'), userOriginal)

      const manifestAfterRollback = JSON.parse(await fs.readFile(path.join(skillsDir, TAR_MANIFEST_FILE), 'utf8'))
      assert.equal(manifestAfterRollback.skills['my-custom-skill'].evolved, false)
      assert.equal(manifestAfterRollback.skills['my-custom-skill'].originRef, undefined)
    })
  })
})

describe('T4 · Status Bar 5-Level State Machine, 300ms ACK Handshake, Dedup Notifications & §6.2 RPCs', () => {
  test('computeTarStatusBarState enforces strict 5-level priority (P0 > P1 staged/drift > P2 skills > P3 active > P4 ready) and 15s guide override', () => {
    const base = {
      attentionSnapshot: { regressionCount: 0, stagedProposalCount: 0, driftCount: 0, activeRegressionKeys: [], stagedProposalIds: [] },
      skillIssueCount: 0,
      activeWorkers: 0,
      workspaceName: 'demo-repo',
      rosterCount: 7,
      bundledReadyCount: 3,
      bundledTotalCount: 3,
    }

    const p4 = computeTarStatusBarState(base)
    assert.equal(p4.priority, 'P4')
    assert.equal(p4.tone, 'neutral')
    assert.equal(p4.text, 'TAR: 就绪')
    assert.deepEqual(p4.target, { view: 'roster' })

    const p3 = computeTarStatusBarState({ ...base, activeWorkers: 2 })
    assert.equal(p3.priority, 'P3')
    assert.equal(p3.tone, 'accent')
    assert.equal(p3.text, 'TAR: 运行中(2)')
    assert.deepEqual(p3.target, { view: 'status' })

    const p2 = computeTarStatusBarState({ ...base, activeWorkers: 2, skillIssueCount: 1 })
    assert.equal(p2.priority, 'P2')
    assert.equal(p2.tone, 'warning')
    assert.equal(p2.text, 'TAR: 技能待处理')
    assert.deepEqual(p2.target, { view: 'skills' })

    const p1Drift = computeTarStatusBarState({
      ...base,
      activeWorkers: 2,
      skillIssueCount: 1,
      attentionSnapshot: { ...base.attentionSnapshot, driftCount: 2 },
    })
    assert.equal(p1Drift.priority, 'P1')
    assert.equal(p1Drift.tone, 'warning')
    assert.equal(p1Drift.text, 'TAR: 漂移(2)')
    assert.deepEqual(p1Drift.target, { view: 'skillopt', filter: 'drift' })

    const p1Staged = computeTarStatusBarState({
      ...base,
      skillIssueCount: 1,
      attentionSnapshot: { ...base.attentionSnapshot, stagedProposalCount: 3, driftCount: 2 },
    })
    assert.equal(p1Staged.priority, 'P1')
    assert.equal(p1Staged.tone, 'warning')
    assert.equal(p1Staged.text, 'TAR: 待审(3)')
    assert.deepEqual(p1Staged.target, { view: 'skillopt', filter: 'staged' })

    const p0 = computeTarStatusBarState({
      ...base,
      skillIssueCount: 1,
      attentionSnapshot: { ...base.attentionSnapshot, regressionCount: 1, stagedProposalCount: 3 },
    })
    assert.equal(p0.priority, 'P0')
    assert.equal(p0.tone, 'danger')
    assert.equal(p0.text, 'TAR: 回归(1)')
    assert.deepEqual(p0.target, { view: 'skillopt', filter: 'regressions' })

    // 15s accent guide override
    const now = 100_000
    const guided = computeTarStatusBarState({
      ...p1Staged,
      ...base,
      attentionSnapshot: { ...base.attentionSnapshot, stagedProposalCount: 2 },
      guideOverride: { text: '打开右侧 TAR 面板 · 待审(2)', view: 'skillopt', expiresAt: now + 15_000 },
      nowMs: now + 1_000,
    })
    assert.equal(guided.guideActive, true)
    assert.equal(guided.tone, 'accent')
    assert.equal(guided.text, '打开右侧 TAR 面板 · 待审(2)')
  })

  test('worker 300ms ACK handshake (open vs closed panel), deduplicated watermark notifications, background debounced harvest, and §6.2 RPCs', async () => {
    await withTempSandbox(async ({ homeDir, dataDir, skillsDir, workspaceDir }) => {
      const savedEnv = {
        ORCA_TAR_DATA_DIR: env.ORCA_TAR_DATA_DIR,
        ORCA_TAR_REAL_HOME: env.ORCA_TAR_REAL_HOME,
        ORCA_TAR_SKILLS_DIR: env.ORCA_TAR_SKILLS_DIR,
        ORCA_TAR_DISABLE_IPC: env.ORCA_TAR_DISABLE_IPC,
        ORCA_TAR_DISABLE_CLI_PROBE: env.ORCA_TAR_DISABLE_CLI_PROBE,
        ORCA_TAR_DISABLE_CLI_DISPATCH: env.ORCA_TAR_DISABLE_CLI_DISPATCH,
        ORCA_TAR_NAV_ACK_MS: env.ORCA_TAR_NAV_ACK_MS,
        ORCA_TAR_HARVEST_SETTLE_MS: env.ORCA_TAR_HARVEST_SETTLE_MS,
        ORCA_TAR_HARVEST_COOLDOWN_MS: env.ORCA_TAR_HARVEST_COOLDOWN_MS,
      }
      env.ORCA_TAR_DATA_DIR = dataDir
      env.ORCA_TAR_REAL_HOME = homeDir
      env.ORCA_TAR_SKILLS_DIR = skillsDir
      env.ORCA_TAR_DISABLE_IPC = '1'
      env.ORCA_TAR_DISABLE_CLI_PROBE = '1'
      env.ORCA_TAR_DISABLE_CLI_DISPATCH = '1'
      env.ORCA_TAR_NAV_ACK_MS = '60'
      env.ORCA_TAR_HARVEST_SETTLE_MS = '40'
      env.ORCA_TAR_HARVEST_COOLDOWN_MS = '5000'

      try {
        const host = mockHost({
          results: {
            'workspace.readContext': { workspaceId: 'ws-1', branch: 'main', displayName: 'repo', terminals: [] },
            'workspace.list': {
              workspaces: [{ id: 'ws-1', kind: 'worktree', name: 'repo', projectId: 'p-1', path: workspaceDir, branch: 'main', hostId: 'local' }],
              truncated: false,
            },
            'agents.list': { agents: [] },
            'agent.listSessions': { sessions: [] },
            'statusBar.update': { ok: true },
            'notifications.show': { delivered: true },
            'terminal.focus': { focused: true },
            'workspace.open': { opened: true },
          },
        })

        const worker = await mountWorker(workerMod, { host })
        try {
          const notifications = () => host.calls.filter((c) => c.method === 'notifications.show')
          // Activation auto-sync must emit ZERO startup notifications
          await wait(60)
          assert.equal(notifications().length, 0, 'Activation auto-sync must be silent')
          assert.equal(await exists(path.join(skillsDir, 'team-router', 'SKILL.md')), true, 'activate() auto-projects bundled skills')

          // 1. 300ms ACK handshake when panel IS open -> ZERO notifications!
          await worker.command('team-router.openStatusTarget')
          const navEv1 = worker.posts.filter((e) => e.event === 'router.navigate').at(-1)
          assert.ok(navEv1, 'openStatusTarget must post router.navigate')
          const intent1 = navEv1!.payload as { id: string; view: string }
          const ackRes = await worker.request('router.intent.ack', { id: intent1.id })
          assert.equal(ackRes.acknowledged, true)
          await wait(100)
          assert.equal(notifications().length, 0, 'ACK within window suppresses guide notification')

          // 2. Closed panel (NO ACK) -> enters accent guide state + 1 guide notification + bootstrap consumes one-shot
          await worker.command('team-router.openStatusTarget')
          await wait(100)
          assert.equal(notifications().length, 1, 'Closed panel emits exactly 1 guide notification')
          const boot1 = await worker.request('router.bootstrap', {})
          assert.equal(boot1.pendingNavigationIntent?.view, 'roster')
          const boot2 = await worker.request('router.bootstrap', {})
          assert.equal(boot2.pendingNavigationIntent, null, 'Navigation intent is consumed one-shot')

          // 3. Deduplicated notifications for staged proposal (persisted in watermark.json.notifiedKeys)
          const basePrompt = '---\nname: Reviewer\ndescription: Code reviewer\n---\n\n# Reviewer\n\n' + Array.from({ length: 10 }, (_, i) => `- Check ${i + 1}: inspect diff carefully.`).join('\n')
          const staged = await worker.request('router.skillopt', {
            action: 'stage_proposal',
            runId: 'run-notif',
            proposalId: 'prop-notif-1',
            targetType: 'prompt',
            assetClass: 'C',
            memberKey: 'builtin/reviewer',
            baseContent: basePrompt,
            candidateContent: `${basePrompt}\n- Extra check.\n`,
            evalJudge: PASSING_JUDGE,
            availableSuccessCount: 1,
          })
          assert.equal(staged.ok, true)
          const notifAfterStage = notifications().length
          assert.equal(notifAfterStage, 2, 'New staged proposal triggers 1 notification')

          // Running harvest again must NOT re-notify the same staged proposal
          await worker.request('router.skilloptHarvest', {})
          assert.equal(notifications().length, notifAfterStage, 'Watermark deduplication prevents repeat proposal notification')
          const wm = await readWatermark(dataDir)
          assert.ok(wm.notifiedKeys.proposals['run-notif/prop-notif-1'])

          // 4. §6.2 RPCs: router.focusSession, router.rulesOptIn, router.roster.*, router.routing.*, router.skillsSync
          const focusTerm = await worker.request('router.focusSession', { terminalId: 'term-99' })
          assert.equal(focusTerm.ok, true)
          assert.equal(focusTerm.mode, 'terminal')

          const focusChat = await worker.request('router.focusSession', { workspaceId: 'ws-1' })
          assert.equal(focusChat.ok, true)
          assert.equal(focusChat.mode, 'workspace')
          assert.match(String(focusChat.hint), /Host API 1\.10/)

          const rulesStatusBefore = await worker.request('router.rulesOptIn', { action: 'status' })
          assert.equal(rulesStatusBefore.state, 'absent')
          const rulesWritten = await worker.request('router.rulesOptIn', { action: 'write' })
          assert.equal(rulesWritten.ok, true)
          assert.equal(await exists(path.join(workspaceDir, 'AGENTS.md')), true)
          const rulesRemoved = await worker.request('router.rulesOptIn', { action: 'remove' })
          assert.equal(rulesRemoved.ok, true)

          const rosterSearch = await worker.request('router.roster.search', { query: '架构' })
          assert.equal(rosterSearch.ok, true)
          assert.ok(rosterSearch.members.length > 0)

          const routingProbe = await worker.request('router.routing.probe', {})
          assert.equal(routingProbe.ok, true)

          const skillsInspect = await worker.request('router.skillsSync', { action: 'inspect' })
          assert.equal(skillsInspect.ok, true)

          // 5. Background debounced $0 harvest fires on agent.status.changed terminal state
          const wmBeforeBg = await readWatermark(dataDir)
          await worker.emit('agent.status.changed', {
            workspaceId: 'ws-1',
            paneKey: 'pane-bg-1',
            terminalId: 'term-bg-1',
            state: 'done',
            receivedAt: Date.now(),
            mainAgent: { state: 'done', outcome: 'success', stateStartedAt: Date.now() },
          })
          await wait(120)
          const wmAfterBg = await readWatermark(dataDir)
          assert.ok(wmAfterBg.lastRunAt && wmAfterBg.lastRunAt !== wmBeforeBg.lastRunAt, 'Debounced background harvest updated watermark')
          assert.deepEqual(worker.refusals, [])
        } finally {
          await worker.deactivate()
        }
      } finally {
        for (const [k, v] of Object.entries(savedEnv)) {
          if (v === undefined) delete env[k]
          else env[k] = v
        }
      }
    })
  })
})
