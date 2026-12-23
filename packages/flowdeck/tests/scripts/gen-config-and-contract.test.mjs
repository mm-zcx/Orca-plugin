// Verifies gen-config.mjs, gen-contract.mjs, and shared schema/pref-keys/token-budgets/api-contract modules.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..')
const TS_HOOK = pathToFileURL(path.join(PACKAGE_ROOT, 'scripts', 'ts-hook.mts')).href

function runNodeWithTs(script) {
  const res = spawnSync(
    process.execPath,
    ['--import', TS_HOOK, '--input-type=module', '-e', script],
    { cwd: PACKAGE_ROOT, encoding: 'utf8' },
  )
  assert.equal(res.status, 0, `node ts eval failed:\nSTDOUT: ${res.stdout}\nSTDERR: ${res.stderr}`)
  return JSON.parse(res.stdout)
}

test('gen-config.mjs --check passes on workspace', () => {
  const res = spawnSync(process.execPath, [path.join(PACKAGE_ROOT, 'scripts', 'gen-config.mjs'), '--check'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /^PASS \[time\]/m)
  assert.match(res.stdout, /^PASS \[md-format\]/m)
  assert.match(res.stdout, /^PASS \[locale\]/m)
  assert.match(res.stdout, /^PASS \[prompt\]/m)
})

test('gen-contract.mjs --check passes and confirms SHA-256 provenance', () => {
  const res = spawnSync(process.execPath, [path.join(PACKAGE_ROOT, 'scripts', 'gen-contract.mjs'), '--check'], {
    cwd: REPO_ROOT,
    encoding: 'utf8',
  })
  assert.equal(res.status, 0, res.stdout + res.stderr)
  assert.match(res.stdout, /gen-contract: check ok \(35 contract routes \+ \d+ FlowDeck additions declared.*sha256:[0-9a-f]{64}\)/)
})

test('shared config-schema.ts defaults, normalizes, and validates config.json v1', () => {
  const out = runNodeWithTs(`
    const mod = await import('./src/shared/config-schema.ts');
    const def = mod.createDefaultFlowDeckConfigV1();
    const errorsDef = mod.validateFlowDeckConfigV1(def);
    const norm = mod.normalizeFlowDeckConfigV1({
      modules: { smartRouting: false },
      dispatch: { agent: 'codex', launchSurface: 'chat', workspaceIsolation: 'new-child' },
      routing: {
        tracks: {
          deep: {
            agent: 'claude',
            model: 'opus',
            effort: 'high',
            worktreeMode: 'new-child',
            fallbacks: [
              { agent: 'Antigravity', model: 'gemini-4-neon', effort: 'high' },
              { agent: 'antigravity', model: 'gemini-4-neon', effort: 'high' },
              { agent: 'dsh', model: 'auto', effort: 'auto' },
              { agent: 'codex', model: 'auto', effort: 'auto' },
              { agent: 'extra-dropped', model: 'auto', effort: 'auto' },
            ],
          },
        },
        agentPolicies: {
          Claude: { maxConcurrent: 2, overflowPolicy: 'serial', fallbacks: [{ agent: 'dsh', model: 'auto', effort: 'auto' }] },
        },
      },
      prompts: {
        sources: [
          { id: 'reserved', mode: 'link', enabled: true, namespace: 'builtin' },
          { id: 'team-pack', mode: 'snapshot', enabled: true, namespace: 'my-team' },
        ],
      },
    });
    const invalidErrors = mod.validateFlowDeckConfigV1({ version: 2 });
    process.stdout.write(JSON.stringify({ def, errorsDef, norm, invalidErrors }));
  `)

  assert.equal(out.def.version, 1)
  assert.equal(out.def.modules.smartRouting, true)
  assert.equal(out.def.dispatch.launchSurface, 'auto')
  assert.equal(out.def.dispatch.deliveryMode, 'auto')
  assert.equal(out.def.dispatch.workspaceIsolation, 'current')
  assert.deepEqual(out.errorsDef, [])
  assert.equal(out.norm.modules.smartRouting, false)
  assert.equal(out.norm.dispatch.agent, 'codex')
  assert.equal(out.norm.routing.tracks.deep.workspaceIsolation, 'new-child')
  assert.equal(out.norm.routing.tracks.deep.fallbacks.length, 3, 'deduped and capped at 3 extra hops')
  assert.equal(out.norm.routing.tracks.deep.fallbacks[0].agent, 'antigravity')
  assert.equal(out.norm.routing.agentPolicies.claude.maxConcurrent, 2)
  assert.equal(out.norm.routing.agentPolicies.claude.overflowPolicy, 'serial')
  assert.equal(out.norm.prompts.sources.length, 1, 'reserved builtin namespace rejected')
  assert.equal(out.norm.prompts.sources[0].id, 'team-pack')
  assert.ok(out.invalidErrors.length > 0)
})

test('shared pref-keys.ts produces canonical flowdeck:* keys and normalizes legacy matt-deck:* keys', () => {
  const out = runNodeWithTs(`
    const mod = await import('./src/shared/pref-keys.ts');
    process.stdout.write(JSON.stringify({
      ws: mod.dispatchOverridePrefKey('/tmp/repo-a'),
      proj: mod.onboardingProjectPrefKey('proj-123'),
      onWs: mod.onboardingWorkspacePrefKey('/tmp/repo-a'),
      locale: mod.FLOWDECK_LOCALE_PREF_KEY,
      skillLang: mod.FLOWDECK_SKILL_LANG_PREF_KEY,
      migWs: mod.normalizeLegacyPrefKey('matt-deck:dispatch:ws:0123456789abcdef'),
      migProj: mod.normalizeLegacyPrefKey('matt-deck:onboarding:proj:0123456789abcdef'),
      migOnWs: mod.normalizeLegacyPrefKey('matt-deck:onboarding:ws:0123456789abcdef'),
      migLocale: mod.normalizeLegacyPrefKey('matt-deck:locale'),
      migSkillLang: mod.normalizeLegacyPrefKey('matt-deck:skill-lang'),
      migUnknown: mod.normalizeLegacyPrefKey('custom:key'),
    }));
  `)

  assert.match(out.ws, /^flowdeck:ws:[0-9a-f]{16}$/)
  assert.match(out.proj, /^flowdeck:onboarding:proj:[0-9a-f]{16}$/)
  assert.match(out.onWs, /^flowdeck:onboarding:ws:[0-9a-f]{16}$/)
  assert.equal(out.locale, 'flowdeck:locale')
  assert.equal(out.skillLang, 'flowdeck:skill-lang')
  assert.equal(out.migWs, 'flowdeck:ws:0123456789abcdef')
  assert.equal(out.migProj, 'flowdeck:onboarding:proj:0123456789abcdef')
  assert.equal(out.migOnWs, 'flowdeck:onboarding:ws:0123456789abcdef')
  assert.equal(out.migLocale, 'flowdeck:locale')
  assert.equal(out.migSkillLang, 'flowdeck:skill-lang')
  assert.equal(out.migUnknown, 'custom:key')
})

test('shared token-budgets.ts exports all 6 ADR-0010 ceilings, estimators, retired hashes, and AGENTS.md templates', () => {
  const out = runNodeWithTs(`
    const mod = await import('./src/shared/token-budgets.ts');
    process.stdout.write(JSON.stringify({
      mcpOnChars: mod.MCP_SCHEMA_MAX_CHARS_ON,
      mcpOnTok: mod.MCP_SCHEMA_MAX_SEG_TOKENS_ON,
      mcpOffChars: mod.MCP_SCHEMA_MAX_CHARS_OFF,
      mcpOffTok: mod.MCP_SCHEMA_MAX_SEG_TOKENS_OFF,
      coordPromptChars: mod.COORDINATOR_PROMPT_MAX_CHARS,
      coordPromptBytes: mod.COORDINATOR_PROMPT_MAX_BYTES,
      pack5: mod.maxCoordinatorPackChars(5),
      pack20: mod.maxCoordinatorPackChars(20),
      specMax: mod.SPEC_FILE_MAX_BYTES,
      metaMax: mod.FLOWDECK_META_MAX_BYTES,
      personaMax: mod.ROLE_BRIEF_MAX_PERSONA_BYTES,
      manifestFiles: mod.READONLY_MANIFEST_MAX_FILES,
      manifestBytes: mod.READONLY_MANIFEST_MAX_BYTES,
      ticketCtxMax: mod.SPEC_TICKET_CONTEXT_MAX_BYTES,
      pathBMax: mod.PATH_B_ROLE_BRIEF_MAX_BYTES,
      agentsOnMax: mod.AGENTS_RULES_MAX_CHARS_ON,
      agentsOffMax: mod.AGENTS_RULES_MAX_CHARS_OFF,
      onLen: mod.AGENTS_RULES_TEMPLATE_ON.length,
      offLen: mod.AGENTS_RULES_TEMPLATE_OFF.length,
      offHasRoutingKeyword: mod.SMART_ROUTING_OFF_FORBIDDEN_RE.test(mod.AGENTS_RULES_TEMPLATE_OFF),
      est: mod.estimateTokens('你好world'),
      retired: mod.RETIRED_SKILL_NAMES,
      trHashes: [...mod.KNOWN_RETIRED_SKILL_HASHES['team-router']],
      roleHashes: [...mod.KNOWN_RETIRED_SKILL_HASHES['team-role']],
    }));
  `)

  assert.equal(out.mcpOnChars, 10_500)
  assert.equal(out.mcpOnTok, 3_200)
  assert.equal(out.mcpOffChars, 9_500)
  assert.equal(out.mcpOffTok, 2_900)
  assert.equal(out.coordPromptChars, 512)
  assert.equal(out.coordPromptBytes, 768)
  assert.equal(out.pack5, 8_450)
  assert.equal(out.pack20, 16_000)
  assert.equal(out.specMax, 12_288)
  assert.equal(out.metaMax, 1_024)
  assert.equal(out.personaMax, 3_072)
  assert.equal(out.manifestFiles, 80)
  assert.equal(out.manifestBytes, 2_048)
  assert.equal(out.ticketCtxMax, 6_144)
  assert.equal(out.pathBMax, 8_192)
  assert.equal(out.agentsOnMax, 600)
  assert.equal(out.agentsOffMax, 400)
  assert.ok(out.onLen <= out.agentsOnMax, `ON template len ${out.onLen} > ${out.agentsOnMax}`)
  assert.ok(out.offLen <= out.agentsOffMax, `OFF template len ${out.offLen} > ${out.agentsOffMax}`)
  assert.equal(out.offHasRoutingKeyword, false, 'OFF AGENTS.md template must contain zero routing keywords')
  assert.equal(out.est.cjkChars, 2)
  assert.equal(out.est.nonCjkChars, 5)
  assert.equal(out.est.tokensByCharsPer35, Math.ceil(7 / 3.5))
  assert.equal(out.est.tokensSegmented, Math.ceil(2 * 0.67 + 5 / 4))
  assert.deepEqual(out.retired, ['skillopt-review', 'team-off', 'team-on', 'team-role', 'team-router'])
  assert.equal(out.trHashes.length, 2)
  assert.equal(out.roleHashes.length, 2)
})

test('shared api-contract/index.ts enforces canonical flowdeck_* tools and write-call rules', () => {
  const out = runNodeWithTs(`
    const mod = await import('./src/shared/api-contract/index.ts');
    process.stdout.write(JSON.stringify({
      discovery: mod.DISCOVERY_FILE_NAME,
      coreCount: mod.IPC_FLOWDECK_CORE_TOOLS.length,
      allCount: mod.IPC_FLOWDECK_TOOLS.length,
      healthWrite: mod.isWriteFlowDeckTool('flowdeck_routing', { action: 'health' }),
      cdSetWrite: mod.isWriteFlowDeckTool('flowdeck_routing', { action: 'cooldown_set' }),
      cdClearWrite: mod.isWriteFlowDeckTool('flowdeck_routing', { action: 'cooldown_clear' }),
      createWrite: mod.isWriteFlowDeckTool('flowdeck_issue_create'),
      getWrite: mod.isWriteFlowDeckTool('flowdeck_issue_get'),
      normLegacy: mod.normalizeFlowDeckToolName('mcp__mattpocock-deck__deck_issue_report'),
      normNew: mod.normalizeFlowDeckToolName('mcp__flowdeck__flowdeck_issue_patch'),
      toEngine: mod.toEngineDeckToolName('flowdeck_issue_create'),
    }));
  `)

  assert.equal(out.discovery, 'flowdeck-ipc.json')
  assert.equal(out.coreCount, 10)
  assert.equal(out.allCount, 11)
  assert.equal(out.healthWrite, false)
  assert.equal(out.cdSetWrite, true)
  assert.equal(out.cdClearWrite, true)
  assert.equal(out.createWrite, true)
  assert.equal(out.getWrite, false)
  assert.equal(out.normLegacy, 'flowdeck_issue_report')
  assert.equal(out.normNew, 'flowdeck_issue_patch')
  assert.equal(out.toEngine, 'deck_issue_create')
})

test('shared v1.1 Lean Coding types, optional pack metadata, dispatch override & additive budgets stay aligned', () => {
  const out = runNodeWithTs(`
    const cfg = await import('./src/shared/config-schema.ts');
    const disp = await import('./src/shared/dispatch-override.ts');
    const packs = await import('./src/shared/optional-skill-packs.ts');
    const budgets = await import('./src/shared/token-budgets.ts');
    const def = cfg.createDefaultFlowDeckConfigV1();
    const merged = disp.mergeWorkspaceDispatchOverride(null, '/tmp/ws', { leanCoding: true, leanCodingLevel: 'ultra' }, 100);
    const parsed = disp.parseWorkspaceDispatchOverride(disp.serializeWorkspaceDispatchOverride(merged));
    process.stdout.write(JSON.stringify({
      defaultLeanCoding: def.modules.leanCoding,
      defaultLevel: def.leanCoding.defaultLevel,
      defaultBandBridge: def.leanCoding.bandBridge,
      parsed,
      packId: packs.PONYTAIL_OPTIONAL_SKILL_PACK.id,
      included: packs.PONYTAIL_INCLUDED_SKILLS,
      excluded: packs.PONYTAIL_EXCLUDED_SKILLS,
      agentsLeanMax: budgets.AGENTS_LEAN_CODING_MAX_CHARS,
      writerCap: budgets.LEAN_CODING_BRIEF_MAX_BYTES_WRITER,
      reviewerCap: budgets.LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER,
      archUltraCap: budgets.LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA,
    }));
  `)
  assert.equal(out.defaultLeanCoding, false)
  assert.equal(out.defaultLevel, 'full')
  assert.equal(out.defaultBandBridge, false)
  assert.equal(out.parsed.leanCoding, true)
  assert.equal(out.parsed.leanCodingLevel, 'ultra')
  assert.equal(out.packId, 'ponytail')
  assert.deepEqual(out.included, ['ponytail', 'ponytail-review', 'ponytail-audit', 'ponytail-debt'])
  assert.deepEqual(out.excluded, ['ponytail-task-to-pr', 'ponytail-gain', 'ponytail-help'])
  assert.equal(out.agentsLeanMax, 900)
  assert.equal(out.writerCap, 600)
  assert.equal(out.reviewerCap, 250)
  assert.equal(out.archUltraCap, 200)
})
