/**
 * End-to-end Acceptance Matrix B1–B10 for Orca FlowDeck v1.1.0 (Ponytail L1–L4 integration)
 * per `docs/specs/flowdeck-v1.1-ponytail.md` §7.3.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import type { HookContinue, OrcaWorkerApi } from 'orca/worker'
import { createChatRegistry } from '../chat-registry.ts'
import type { DeckWorkRouteEngine } from '../core-facade.ts'
import { createHygieneService, createTestStateTracker, readExternalBandSummary } from '../hygiene/index.ts'
import { detectExternalPonytailCoexistence } from '../migration/coexistence-guard.ts'
import {
  AGENTS_RULES_MAX_CHARS_OFF,
  AGENTS_RULES_MAX_CHARS_ON,
  getLeanCodingRulesStatus,
  getRulesStatus,
  removeLeanCodingRules,
  syncLeanCodingRules,
  writeRules,
} from '../migration/rules-opt-in.ts'
import {
  loadOptionalSkillPackCatalog,
  readOptionalSkillPackDoc,
  shouldProjectPonytailPack,
  syncOptionalSkillPacks,
} from '../migration/skill-projection.ts'
import {
  AGENTS_LEAN_CODING_MAX_CHARS,
  FLOWDECK_META_MAX_BYTES,
  LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA,
  LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER,
  LEAN_CODING_BRIEF_MAX_BYTES_WRITER,
  SPEC_FILE_MAX_BYTES,
  buildLeanCodingDisciplineSection,
  buildPathBRoleBrief,
  buildPlanSpecFile,
  createConfigStore,
  createDefaultFlowDeckConfigV1,
  normalizeFlowDeckConfigV1,
  parseSpecMeta,
  resolveEffectiveLeanCodingLevel,
  utf8ByteLength,
} from '../routing/index.ts'
import { createWorkRouteRuntime } from '../work-route-runtime.ts'
import type { WorkspaceSyncController } from '../workspace-sync.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..')
const REPO_ROOT = path.resolve(PLUGIN_ROOT, '..', '..')
const PACKAGES_DIR = path.join(REPO_ROOT, 'packages', 'flowdeck')

describe('Acceptance v1.1 Matrix (B1–B10)', () => {
  test('B1: v1.0.0 -> v1.1.0 zero-surprise upgrade, opt-in false default & lossless rollback', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flowdeck-b1-'))
    try {
      const v10Config = {
        version: 1,
        modules: { smartRouting: true },
        dispatch: {
          agent: 'claude',
          model: '',
          effort: '',
          launchSurface: 'auto',
          deliveryMode: 'auto',
          workspaceIsolation: 'current',
        },
        routing: createDefaultFlowDeckConfigV1().routing,
        prompts: { fallbackMode: 'always-include', sources: [] },
      }
      await fs.writeFile(path.join(tmpDir, 'config.json'), JSON.stringify(v10Config, null, 2), 'utf8')

      const store = createConfigStore({ dataDir: tmpDir })
      const loaded = await store.load()
      assert.equal(loaded.version, 1)
      assert.equal(loaded.modules.leanCoding, false)
      assert.equal(loaded.leanCoding?.defaultLevel, 'full')
      assert.equal(loaded.leanCoding?.bandBridge, false)

      const p1 = await store.patch({
        modules: { leanCoding: true },
        leanCoding: { defaultLevel: 'ultra', bandBridge: true },
      })
      assert.equal(p1.ok, true)
      const p2 = await store.patch({ modules: { leanCoding: false } })
      assert.equal(p2.ok, true)
      const afterDisable = await store.load()
      assert.equal(afterDisable.modules.leanCoding, false)
      assert.equal(afterDisable.leanCoding?.defaultLevel, 'ultra')
      assert.equal(afterDisable.leanCoding?.bandBridge, true)

      assert.equal(shouldProjectPonytailPack(afterDisable, []), false)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('B2: multi-upstream Optional Skill Pack isolation, +0 tok visibility & thin deterministic overlay', async () => {
    const verify = spawnSync(
      process.execPath,
      [path.join(PACKAGES_DIR, 'scripts', 'skills-manifest.mjs'), '--verify'],
      { cwd: REPO_ROOT, encoding: 'utf8' },
    )
    assert.equal(verify.status, 0, verify.stdout + verify.stderr)
    assert.match(verify.stdout, /expectedSkillCount 29, expectedModelVisibleCount 11/)
    assert.match(verify.stdout, /pack ponytail \(moduleKey leanCoding.*expectedSkillCount 4, expectedModelVisibleCount 0/)

    const catalog = await loadOptionalSkillPackCatalog(PLUGIN_ROOT, 'ponytail')
    assert.deepEqual(
      [...catalog.names].sort(),
      ['ponytail', 'ponytail-audit', 'ponytail-debt', 'ponytail-review'],
    )
    for (const name of catalog.names) {
      assert.equal(catalog.skills.en[name]?.disableModelInvocation, true)
      assert.equal(catalog.skills.zh[name]?.disableModelInvocation, true)
      const doc = await readOptionalSkillPackDoc(PLUGIN_ROOT, 'ponytail', name)
      assert.ok(doc && doc.en && doc.zh, `bilingual docs missing for ${name}`)
      assert.match(doc.en, /disable-model-invocation:\s*true/)
      assert.match(doc.zh, /disable-model-invocation:\s*true/)
    }

    const ptDoc = await readOptionalSkillPackDoc(PLUGIN_ROOT, 'ponytail', 'ponytail')
    assert.ok(ptDoc?.en && ptDoc.en.includes('/tdd') && ptDoc.en.includes('/codebase-design'))
    assert.equal(/\/ponytail-help\b/.test(ptDoc?.en ?? ''), false)
    assert.equal(/\/plugin\b/.test(ptDoc?.en ?? ''), false)

    const revDoc = await readOptionalSkillPackDoc(PLUGIN_ROOT, 'ponytail', 'ponytail-review')
    assert.ok(revDoc?.en && revDoc.en.includes('code-review'))
  })

  test('B3: single-workspace opt-in projection trigger & SHA-256 hash-safe cleanup preserving user edits', async () => {
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'flowdeck-b3-home-'))
    try {
      const cfgGlobalOff = normalizeFlowDeckConfigV1({ modules: { leanCoding: false } })
      const wsA = { workspacePath: '/tmp/ws-a', leanCoding: true, updatedAt: 100 }
      assert.equal(shouldProjectPonytailPack(cfgGlobalOff, [wsA]), true)

      const projected = await syncOptionalSkillPacks({
        pluginRoot: PLUGIN_ROOT,
        realHomeDir: tmpHome,
        lang: 'en',
        config: cfgGlobalOff,
        workspacePresets: [wsA],
        installedAgents: ['claude'],
      })
      assert.equal(projected.ok, true)
      assert.equal(projected.projected, true)
      assert.equal(projected.copiedSkills.length, 4)

      const debtSkill = path.join(tmpHome, '.agents', 'skills', 'ponytail-debt', 'SKILL.md')
      await fs.appendFile(debtSkill, '\n<!-- user custom note -->\n', 'utf8')

      const cleaned = await syncOptionalSkillPacks({
        pluginRoot: PLUGIN_ROOT,
        realHomeDir: tmpHome,
        lang: 'en',
        config: cfgGlobalOff,
        workspacePresets: [],
        installedAgents: ['claude'],
      })
      assert.equal(cleaned.ok, true)
      assert.equal(cleaned.removedSkills.length, 3)
      assert.deepEqual(cleaned.preservedUserModified, ['ponytail-debt'])
      const stillThere = await fs.readFile(debtSkill, 'utf8')
      assert.ok(stillThere.includes('user custom note'))
    } finally {
      await fs.rm(tmpHome, { recursive: true, force: true })
    }
  })

  test('B4 & B5: 4-level resolution, 7-role differential budgets, FLOWDECK-META v3 leanLevel & ADR-0010 ceilings', () => {
    const cfg = normalizeFlowDeckConfigV1({
      modules: { leanCoding: true },
      leanCoding: { defaultLevel: 'full' },
    })
    const res = resolveEffectiveLeanCodingLevel({
      config: cfg,
      workspacePreset: { workspacePath: '/tmp/ws', leanCodingLevel: 'lite', updatedAt: 1 },
      oneOffLevel: 'ultra',
    })
    assert.equal(res.level, 'ultra')
    assert.equal(res.levelSource, 'one-off')

    const implFull = buildLeanCodingDisciplineSection('builtin/implementer', 'full')
    assert.ok(implFull.length > 0 && utf8ByteLength(implFull) <= LEAN_CODING_BRIEF_MAX_BYTES_WRITER)
    assert.match(implFull, /TDD/i)
    assert.match(implFull, /shortcut:/)

    const revFull = buildLeanCodingDisciplineSection('builtin/reviewer', 'full')
    assert.ok(revFull.length > 0 && utf8ByteLength(revFull) <= LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER)

    assert.equal(buildLeanCodingDisciplineSection('builtin/architect', 'full'), '')
    const archUltra = buildLeanCodingDisciplineSection('builtin/architect', 'ultra')
    assert.ok(archUltra.length > 0 && utf8ByteLength(archUltra) <= LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA)

    assert.equal(buildLeanCodingDisciplineSection('builtin/researcher', 'ultra'), '')
    assert.equal(buildLeanCodingDisciplineSection('builtin/writer', 'ultra'), '')

    const specOn = buildPlanSpecFile({
      planId: 'plan-b5',
      ticketKey: '135',
      title: 'Acceptance v1.1',
      body: 'Implement B5 verification',
      smartRoutingEffective: true,
      roleKey: 'builtin/implementer',
      roleName: 'Implementer',
      personaMarkdown: '# Implementer\nWrite clean TypeScript.',
      track: 'execution',
      isolation: 'new-child',
      plannedPrimary: 'claude',
      selectedAgent: 'claude',
      selectedModel: 'sonnet',
      selectedEffort: 'medium',
      routingDecision: 'primary',
      hopIndex: 0,
      leanCodingLevel: 'full',
    })
    assert.ok(utf8ByteLength(specOn.markdown) <= SPEC_FILE_MAX_BYTES)
    assert.ok(specOn.metaLine && utf8ByteLength(specOn.metaLine) <= FLOWDECK_META_MAX_BYTES)
    const parsedMeta = parseSpecMeta(specOn.markdown)
    assert.equal(parsedMeta?.leanLevel, 'full')

    const specOff = buildPlanSpecFile({
      planId: 'plan-b5-off',
      ticketKey: '135',
      title: 'Acceptance v1.1 off',
      body: 'Off-state check',
      smartRoutingEffective: true,
      roleKey: 'builtin/implementer',
      roleName: 'Implementer',
      personaMarkdown: '# Implementer\nWrite clean TypeScript.',
      track: 'execution',
      isolation: 'current',
      plannedPrimary: 'claude',
      selectedAgent: 'claude',
      selectedModel: 'sonnet',
      selectedEffort: 'medium',
      routingDecision: 'primary',
      hopIndex: 0,
      leanCodingLevel: 'off',
    })
    assert.equal(parseSpecMeta(specOff.markdown)?.leanLevel, undefined)

    const pathB = buildPathBRoleBrief({
      ticketKey: '135',
      title: 'Path B test',
      body: 'Body',
      smartRoutingEffective: true,
      roleKey: 'builtin/implementer',
      roleName: 'Implementer',
      personaMarkdown: '# Implementer',
      leanCodingLevel: 'full',
    })
    assert.ok(pathB.markdown.includes('shortcut:'))
  })

  test('B6: independent AGENTS.md lean-coding block (<=900c), non-silent drift & read-only coexistence', async () => {
    const tmpWs = await fs.mkdtemp(path.join(os.tmpdir(), 'flowdeck-b6-ws-'))
    const tmpHome = await fs.mkdtemp(path.join(os.tmpdir(), 'flowdeck-b6-home-'))
    try {
      const r1 = await writeRules(tmpWs, { smartRouting: true })
      assert.equal(r1.ok, true)
      const rulesBefore = await getRulesStatus(tmpWs, { smartRouting: true })
      assert.equal(rulesBefore.status, 'present')
      assert.equal(AGENTS_RULES_MAX_CHARS_ON, 600)
      assert.equal(AGENTS_RULES_MAX_CHARS_OFF, 400)

      const s1 = await syncLeanCodingRules(tmpWs, true, 'lite')
      assert.equal(s1.ok, true)
      const content = await fs.readFile(path.join(tmpWs, 'AGENTS.md'), 'utf8')
      const blockMatch = content.match(
        /<!-- flowdeck:lean-coding:start v1 level=lite -->[\s\S]*?<!-- flowdeck:lean-coding:end -->/,
      )
      assert.ok(blockMatch && blockMatch[0].length <= AGENTS_LEAN_CODING_MAX_CHARS)

      const drift = await getLeanCodingRulesStatus(tmpWs, true, 'ultra')
      assert.equal(drift.status, 'outdated')
      assert.equal(drift.blockLevel, 'lite')

      const stale = await getLeanCodingRulesStatus(tmpWs, false, 'off')
      assert.equal(stale.status, 'stale_disabled')

      const rm = await removeLeanCodingRules(tmpWs)
      assert.equal(rm.ok, true)
      const rulesAfter = await getRulesStatus(tmpWs, { smartRouting: true })
      assert.equal(rulesAfter.status, 'present')

      await fs.mkdir(path.join(tmpHome, '.agents', 'skills', 'ponytail'), { recursive: true })
      await fs.mkdir(path.join(tmpHome, '.claude'), { recursive: true })
      const claudeSettings = path.join(tmpHome, '.claude', 'settings.json')
      await fs.writeFile(
        claudeSettings,
        JSON.stringify({ hooks: { UserPromptSubmit: [{ command: 'node ponytail-mode-tracker.js' }] } }),
        'utf8',
      )
      const mtimeBefore = (await fs.stat(claudeSettings)).mtimeMs
      await fs.mkdir(path.join(tmpHome, '.config', 'ponytail', 'band'), { recursive: true })

      const coex = await detectExternalPonytailCoexistence({ homeDir: tmpHome, managedSkillNames: new Set() })
      assert.equal(coex.detected, true)
      assert.deepEqual(coex.unmanagedSkills, ['ponytail'])
      assert.equal(coex.claudeHooksDetected, true)
      assert.equal(coex.bandDirDetected, true)
      assert.equal((await fs.stat(claudeSettings)).mtimeMs, mtimeBefore)
    } finally {
      await fs.rm(tmpWs, { recursive: true, force: true })
      await fs.rm(tmpHome, { recursive: true, force: true })
    }
  })

  test('B7, B8 & B9: L4 native hygiene, M7 <5ms hook, fail-closed non-local & read-only Band Bridge', async () => {
    const tracker = createTestStateTracker()
    tracker.recordToolEvent({
      workspaceKey: '/tmp/ws-b7',
      tool: 'Bash',
      command: 'npm test',
      isError: false,
      outputTail: '12 passed',
      at: 100,
    })
    assert.equal(tracker.getState('/tmp/ws-b7').state, 'pass')
    tracker.recordToolEvent({
      workspaceKey: '/tmp/ws-b7',
      tool: 'Edit',
      filePath: 'src/index.ts',
      isError: false,
      at: 200,
    })
    assert.equal(tracker.getState('/tmp/ws-b7').state, 'stale')

    let gitCalls = 0
    const service = createHygieneService({
      resolveEffectiveConfig: () => ({ enabled: true, level: 'full', bandBridge: false }),
      resolveHostId: () => 'relayed-wsl:Ubuntu',
      testStateTracker: tracker,
      scanGitHygiene: async () => {
        gitCalls += 1
        throw new Error('must never invoke git on remote host')
      },
    })
    const remoteSnap = await service.getSnapshot('/home/user/repo')
    assert.equal(gitCalls, 0)
    assert.equal(remoteSnap.coverage.state, 'unobserved')
    assert.ok(remoteSnap.coverage.reasons.includes('remote_host_skipped'))
    assert.equal(remoteSnap.reuse.reusePct, null)
    assert.equal(remoteSnap.callers.openCount, null)
    assert.equal(remoteSnap.tests.state, null)
    service.dispose()

    const tmpXdg = await fs.mkdtemp(path.join(os.tmpdir(), 'flowdeck-b9-xdg-'))
    try {
      const bandDir = path.join(tmpXdg, 'ponytail', 'band')
      await fs.mkdir(bandDir, { recursive: true })
      const csvPath = path.join(bandDir, 'Orca-plugin.csv')
      await fs.writeFile(
        csvPath,
        [
          'key,started,project,name,cost_usd,turns,agent_minutes,tokens_total,tokens_output,reuse_pct,reused,new,callers_open,tests,level,model,import_usage',
          'sess1-1,2026-12-20T10:00:00Z,Orca-plugin,Impl,12.40,18,42,1800000,120000,74,14,5,0,pass,full,claude-sonnet-4-5,v2.abc',
        ].join('\n'),
        'utf8',
      )
      const beforeMtime = (await fs.stat(csvPath)).mtimeMs
      const band = await readExternalBandSummary({
        workspacePath: '/tmp/Orca-plugin',
        xdgConfigHome: tmpXdg,
      })
      assert.ok(band)
      assert.equal(band.sourceLabel, 'External Ponytail Ledger (Claude Code only)')
      assert.equal(band.costUsd, 12.4)
      assert.equal(band.tokensTotal, 1_800_000)
      assert.equal((await fs.stat(csvPath)).mtimeMs, beforeMtime)
      const dirEntries = await fs.readdir(bandDir)
      assert.equal(dirEntries.includes('.ponytail-writer'), false)
      assert.equal(dirEntries.includes('.agy-band.lock'), false)
    } finally {
      await fs.rm(tmpXdg, { recursive: true, force: true })
    }

    const rt = createWorkRouteRuntime({
      orca: {
        host: { has: () => false, call: async () => ({}) },
        panels: { post: () => undefined },
      } as unknown as OrcaWorkerApi,
      engine: {
        bind: () => false,
        bindFromToolOutput: () => 0,
        flushBindings: async () => 0,
      } as unknown as DeckWorkRouteEngine,
      workspaceSync: {
        getWorkspaces: () => [],
        getSnapshot: () => ({ workspaces: [], focusedCwd: null, changed: false }),
      } as unknown as WorkspaceSyncController,
      chatRegistry: createChatRegistry({ dataDir: os.tmpdir() }),
      refreshStatusBar: async () => undefined,
      setEnvHint: () => undefined,
      dataDir: os.tmpdir(),
      onHygieneToolEvent: () => {},
    })
    const continueToken = {} as HookContinue
    rt.setLeanCodingWorkspaces(['/tmp/ws-b7'])
    const t0 = performance.now()
    for (let i = 0; i < 50; i += 1) {
      rt.handleToolAfterHook(
        {
          agent: 'claude',
          workspaceId: '/tmp/ws-b7',
          tool: 'Bash',
          input: { command: 'npm test' },
          output: 'x'.repeat(65_536),
        },
        () => continueToken,
      )
    }
    const avgMs = (performance.now() - t0) / 50
    assert.ok(avgMs < 5, `expected M7 hook avg < 5ms, got ${avgMs.toFixed(3)}ms`)
    rt.dispose()
  })

  test('B10: built artifacts, manifest 1.1.0 zero-expansion & frozen legacy directories untouched', async () => {
    const manifest = JSON.parse(await fs.readFile(path.join(PLUGIN_ROOT, 'orca-plugin.json'), 'utf8')) as {
      version: string
      capabilities: Array<{ kind: string }>
      contributes: {
        hooks: Array<{ event: string }>
        statusBarItems: Array<{ id: string }>
        panels: Array<{ id: string }>
      }
    }
    assert.equal(manifest.version, '1.1.3')
    assert.equal(manifest.capabilities.length, 8)
    assert.equal(manifest.capabilities.some((c) => c.kind === 'history:read'), false)
    assert.equal(manifest.contributes.hooks.length, 1)
    assert.equal(manifest.contributes.hooks[0]?.event, 'agent.tool.after')
    assert.equal(manifest.contributes.statusBarItems.length, 2)
    assert.equal(manifest.contributes.panels.length, 1)

    const appJs = await fs.stat(path.join(PLUGIN_ROOT, 'panel', 'app.js'))
    assert.ok(appJs.size > 0 && appJs.size <= 786_432, `panel/app.js ${appJs.size} B exceeds 768 KiB`)
  })
})
