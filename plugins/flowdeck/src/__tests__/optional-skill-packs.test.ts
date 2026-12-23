import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  canonicalSkillRootFor,
  type ExtendedManagedSkillEntry,
  inspectSkillEntryKind,
  installSkills,
  isOptionalPackEffectiveForWorkspace,
  loadBundledCatalog,
  loadOptionalSkillPackCatalog,
  OPTIONAL_SKILL_PACKS_DIR,
  PONYTAIL_EXCLUDED_SKILL_NAMES,
  PONYTAIL_INCLUDED_SKILL_NAMES,
  PONYTAIL_PACK_ID,
  readFlowDeckSkillsManifest,
  readOptionalSkillPackDoc,
  resolveAgentSyncProfile,
  shouldProjectOptionalPack,
  shouldProjectPonytailPack,
  syncOptionalSkillPacks,
} from '../migration/index.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..')

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

describe('optional-skill-packs: ADR-0011 Gate #1 — Core 27 + Ponytail 4 (+0 tok) & Deterministic Overlay', () => {
  test('core catalog stays locked at 29 skills (11 model-visible / 18 user-only) completely decoupled from skills-packs/', async () => {
    const core = await loadBundledCatalog(PLUGIN_ROOT)
    assert.equal(core.names.length, 29)
    assert.equal(Object.keys(core.skills.en).length, 29)
    assert.equal(Object.keys(core.skills.zh).length, 29)

    for (const excluded of [...PONYTAIL_INCLUDED_SKILL_NAMES, ...PONYTAIL_EXCLUDED_SKILL_NAMES]) {
      assert.equal(core.names.includes(excluded), false, `core catalog must never include ${excluded}`)
    }

    for (const lang of ['en', 'zh'] as const) {
      let visible = 0
      let userOnly = 0
      for (const name of core.names) {
        if (core.skills[lang][name]!.disableModelInvocation) userOnly += 1
        else visible += 1
      }
      assert.equal(visible, 11, `${lang} core model-visible count must be 11`)
      assert.equal(userOnly, 18, `${lang} core user-only count must be 18`)
    }
  })

  test('ponytail optional pack has exact 4 bilingual skills, ALL disable-model-invocation: true (0 visible / +0 tok), zero dropped skills or plugin.json', async () => {
    const pack = await loadOptionalSkillPackCatalog(PLUGIN_ROOT, PONYTAIL_PACK_ID)
    const expected = [...PONYTAIL_INCLUDED_SKILL_NAMES].sort()
    assert.deepEqual(pack.names, expected)
    assert.deepEqual(Object.keys(pack.skills.en).sort(), expected)
    assert.deepEqual(Object.keys(pack.skills.zh).sort(), expected)

    for (const lang of ['en', 'zh'] as const) {
      let visible = 0
      for (const name of expected) {
        assert.equal(
          pack.skills[lang][name]!.disableModelInvocation,
          true,
          `${lang}/${name}/SKILL.md MUST enforce disable-model-invocation: true`,
        )
        if (!pack.skills[lang][name]!.disableModelInvocation) visible += 1
      }
      assert.equal(visible, 0, `${lang} ponytail model-visible count must be 0 (+0 tok)`)

      // Verify zero dropped skills and zero plugin.json on disk
      const langDir = path.join(PLUGIN_ROOT, OPTIONAL_SKILL_PACKS_DIR, PONYTAIL_PACK_ID, lang)
      const entries = await fs.readdir(langDir)
      assert.deepEqual([...entries].sort(), expected)
      for (const dropped of PONYTAIL_EXCLUDED_SKILL_NAMES) {
        assert.equal(entries.includes(dropped), false, `dropped skill ${dropped} must not exist in ${lang}`)
      }
      assert.equal(entries.includes('plugin.json'), false, `plugin.json must not exist in ${lang}`)
    }
  })

  test('ponytail & ponytail-review carry deterministic FlowDeck boundary preambles and zero broken refs across EN & ZH', async () => {
    const brokenHelpRe = /(?:^|[\s`"'(\[])\/ponytail-help\b/i
    const brokenPluginRe = /(?:^|[\s`"'(\[])\/plugin\b/i

    for (const name of PONYTAIL_INCLUDED_SKILL_NAMES) {
      const doc = await readOptionalSkillPackDoc(PLUGIN_ROOT, PONYTAIL_PACK_ID, name, 'both')
      assert.ok(doc, `expected doc for ${name}`)
      assert.ok(doc.en && doc.en.length > 100, `expected EN doc for ${name}`)
      assert.ok(doc.zh && doc.zh.length > 100, `expected ZH doc for ${name}`)

      for (const [lang, body] of [['en', doc.en], ['zh', doc.zh]] as const) {
        assert.equal(brokenHelpRe.test(body), false, `${lang}/${name} must not contain /ponytail-help`)
        assert.equal(brokenPluginRe.test(body), false, `${lang}/${name} must not contain /plugin`)
      }
    }

    const mainDoc = await readOptionalSkillPackDoc(PLUGIN_ROOT, PONYTAIL_PACK_ID, 'ponytail', 'both')
    assert.ok(mainDoc?.en && mainDoc?.zh)
    assert.match(mainDoc.en, /\/tdd/)
    assert.match(mainDoc.en, /\/codebase-design/)
    assert.match(mainDoc.en, /Environment & Settings/)
    assert.match(mainDoc.zh, /\/tdd/)
    assert.match(mainDoc.zh, /\/codebase-design/)
    assert.match(mainDoc.zh, /Environment & Settings/)

    const reviewDoc = await readOptionalSkillPackDoc(PLUGIN_ROOT, PONYTAIL_PACK_ID, 'ponytail-review', 'both')
    assert.ok(reviewDoc?.en && reviewDoc?.zh)
    assert.match(reviewDoc.en, /\/code-review/)
    assert.match(reviewDoc.en, /FlowDeck Division of Labor/)
    assert.match(reviewDoc.zh, /\/code-review/)
    assert.match(reviewDoc.zh, /FlowDeck 分工声明/)

    const debtDoc = await readOptionalSkillPackDoc(PLUGIN_ROOT, PONYTAIL_PACK_ID, 'ponytail-debt', 'both')
    assert.ok(debtDoc?.en && debtDoc?.zh)
    assert.match(debtDoc.en, /shortcut:/)
    assert.match(debtDoc.en, /no-trigger/)
    assert.match(debtDoc.zh, /shortcut:/)
    assert.match(debtDoc.zh, /no-trigger/)

    // Invalid / dropped / traversal doc lookups return null cleanly
    assert.equal(await readOptionalSkillPackDoc(PLUGIN_ROOT, PONYTAIL_PACK_ID, 'ponytail-help'), null)
    assert.equal(await readOptionalSkillPackDoc(PLUGIN_ROOT, PONYTAIL_PACK_ID, '../tdd'), null)
    assert.equal(await readOptionalSkillPackDoc(PLUGIN_ROOT, 'unknown-pack', 'ponytail'), null)
  })
})

describe('optional-skill-packs: ADR-0011 Gate #2 — Projection Trigger, Non-Clobber & Hash-Safe Cleanup', () => {
  test('shouldProjectOptionalPack & isOptionalPackEffectiveForWorkspace enforce global-off + single-workspace opt-in semantics', () => {
    const globalOff = { modules: { smartRouting: true, leanCoding: false } }
    const globalOmitted = { modules: { smartRouting: true } }
    const globalOn = { modules: { smartRouting: true, leanCoding: true } }

    assert.equal(shouldProjectPonytailPack(globalOff, []), false)
    assert.equal(shouldProjectPonytailPack(globalOmitted, [{ leanCoding: false }]), false)
    assert.equal(shouldProjectPonytailPack(globalOn, []), true)
    assert.equal(shouldProjectPonytailPack(globalOff, [{ leanCoding: false }, { leanCoding: true }]), true)
    assert.equal(shouldProjectOptionalPack('ponytail', globalOff, { wsA: { leanCoding: true }, wsB: { leanCoding: false } }), true)
    assert.equal(shouldProjectOptionalPack('other-pack', globalOn, [{ leanCoding: true }]), false)

    // Per-workspace isolation: wsA enabled, wsB remains disabled
    assert.equal(isOptionalPackEffectiveForWorkspace('ponytail', globalOff, { leanCoding: true }), true)
    assert.equal(isOptionalPackEffectiveForWorkspace('ponytail', globalOff, { leanCoding: false }), false)
    assert.equal(isOptionalPackEffectiveForWorkspace('ponytail', globalOff, {}), false)
    assert.equal(isOptionalPackEffectiveForWorkspace('ponytail', globalOn, { leanCoding: false }), false)
  })

  test('full off-state produces zero projected files and does not create canonical directory or manifest', async () => {
    const tmp = await makeTempDir('flowdeck-opt-pack-off-')
    try {
      const homeDir = path.join(tmp, 'home')
      const canonicalRoot = canonicalSkillRootFor(homeDir)

      const res = await syncOptionalSkillPacks({
        realHomeDir: homeDir,
        pluginRoot: PLUGIN_ROOT,
        config: { modules: { smartRouting: true, leanCoding: false } },
        workspacePresets: [{ leanCoding: false }],
        installedAgents: ['claude', 'antigravity'],
      })

      assert.equal(res.ok, true)
      assert.equal(res.projected, false)
      assert.equal(res.copiedSkills.length, 0)
      assert.equal(res.removedSkills.length, 0)
      await assert.rejects(() => fs.lstat(path.join(canonicalRoot, 'ponytail')))
      await assert.rejects(() => fs.lstat(path.join(homeDir, '.claude', 'skills', 'ponytail')))
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('single-workspace opt-in projects packId provenance & Managed Symlinks without clobbering unmanaged external copies', async () => {
    const tmp = await makeTempDir('flowdeck-opt-pack-unmanaged-')
    try {
      const homeDir = path.join(tmp, 'home')
      const canonicalRoot = canonicalSkillRootFor(homeDir)
      const claudeDir = resolveAgentSyncProfile('claude', homeDir).targetDir
      const agyDir = resolveAgentSyncProfile('antigravity', homeDir).targetDir

      // Pre-seed unmanaged external `ponytail` in ~/.agents/skills/ and unmanaged `ponytail-debt` in ~/.claude/skills/
      const externalCanonical = path.join(canonicalRoot, 'ponytail')
      await fs.mkdir(externalCanonical, { recursive: true })
      await fs.writeFile(path.join(externalCanonical, 'SKILL.md'), '# External standalone ponytail\n', 'utf8')

      const externalClaudeDebt = path.join(claudeDir, 'ponytail-debt')
      await fs.mkdir(externalClaudeDebt, { recursive: true })
      await fs.writeFile(path.join(externalClaudeDebt, 'SKILL.md'), '# External claude debt copy\n', 'utf8')

      // Global is OFF, single workspace preset opts IN
      const res = await syncOptionalSkillPacks({
        realHomeDir: homeDir,
        pluginRoot: PLUGIN_ROOT,
        pluginVersion: '1.1.0',
        config: { modules: { smartRouting: true, leanCoding: false } },
        workspacePresets: [{ leanCoding: false }, { leanCoding: true }],
        lang: 'en',
        installedAgents: ['claude', 'antigravity', 'dsh', 'hermes'],
      })

      assert.equal(res.ok, true)
      assert.equal(res.projected, true)
      assert.deepEqual(res.skippedUnmanaged, ['ponytail'])
      assert.deepEqual([...res.copiedSkills].sort(), ['ponytail-audit', 'ponytail-debt', 'ponytail-review'])

      // Unmanaged external copies MUST remain 100% untouched
      assert.equal(await fs.readFile(path.join(externalCanonical, 'SKILL.md'), 'utf8'), '# External standalone ponytail\n')
      assert.equal(await fs.readFile(path.join(externalClaudeDebt, 'SKILL.md'), 'utf8'), '# External claude debt copy\n')

      // Manifest records ownership: 'optional-pack' and packId: 'ponytail' only for managed copies
      const manifest = await readFlowDeckSkillsManifest(canonicalRoot)
      assert.ok(manifest)
      assert.equal(manifest.skills.ponytail, undefined)
      for (const name of ['ponytail-audit', 'ponytail-debt', 'ponytail-review'] as const) {
        const skillEntry: ExtendedManagedSkillEntry | undefined = manifest.skills[name]
        assert.ok(skillEntry, `manifest must track ${name}`)
        assert.equal(skillEntry.ownership, 'optional-pack')
        assert.equal(skillEntry.packId, 'ponytail')
        assert.equal(skillEntry.lang, 'en')
        assert.equal(skillEntry.version, 'v5.4.0')
        assert.ok(skillEntry.treeSha256.length === 64)
      }

      // Managed symlinks created for claude (except conflicted ponytail-debt) & antigravity
      assert.equal(
        await inspectSkillEntryKind(path.join(claudeDir, 'ponytail-review'), path.join(canonicalRoot, 'ponytail-review')),
        'managed-symlink',
      )
      assert.equal(
        await inspectSkillEntryKind(path.join(agyDir, 'ponytail-debt'), path.join(canonicalRoot, 'ponytail-debt')),
        'managed-symlink',
      )
      // Hermes dir must NOT be auto-created
      await assert.rejects(() => fs.lstat(path.join(homeDir, '.hermes', 'skills', 'ponytail-review')))

      // Disabling later cleans ONLY FlowDeck-tracked entries and NEVER touches unmanaged external copies
      const disableRes = await syncOptionalSkillPacks({
        realHomeDir: homeDir,
        pluginRoot: PLUGIN_ROOT,
        config: { modules: { smartRouting: true, leanCoding: false } },
        workspacePresets: [{ leanCoding: false }],
        installedAgents: ['claude', 'antigravity'],
      })
      assert.equal(disableRes.ok, true)
      assert.equal(disableRes.projected, false)
      assert.deepEqual([...disableRes.removedSkills].sort(), ['ponytail-audit', 'ponytail-debt', 'ponytail-review'])
      assert.equal(await fs.readFile(path.join(externalCanonical, 'SKILL.md'), 'utf8'), '# External standalone ponytail\n')
      assert.equal(await fs.readFile(path.join(externalClaudeDebt, 'SKILL.md'), 'utf8'), '# External claude debt copy\n')
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('full-disable SHA-256 hash-safe cleanup removes unmodified copies + Managed Symlinks (LF & CRLF), preserves user-modified copies and core skills', async () => {
    const tmp = await makeTempDir('flowdeck-opt-pack-cleanup-')
    try {
      const homeDir = path.join(tmp, 'home')
      const canonicalRoot = canonicalSkillRootFor(homeDir)
      const claudeDir = resolveAgentSyncProfile('claude', homeDir).targetDir
      const agyDir = resolveAgentSyncProfile('antigravity', homeDir).targetDir

      // 1. Install a core skill (`tdd`) + enable ponytail optional pack via `installSkills`
      const installRes = await installSkills(
        {
          skills: ['tdd'],
          targetId: 'global-shared',
          lang: 'zh',
          syncAgents: ['claude', 'antigravity'],
        },
        {
          realHomeDir: homeDir,
          pluginRoot: PLUGIN_ROOT,
          pluginVersion: '1.1.0',
          optionalPacks: {
            config: { modules: { smartRouting: true, leanCoding: true } },
            workspacePresets: [],
          },
        },
      )

      assert.equal(installRes.ok, true)
      assert.deepEqual(installRes.copiedSkills, ['tdd'])
      assert.ok(installRes.optionalPacksSync)
      assert.equal(installRes.optionalPacksSync.projected, true)
      assert.deepEqual([...installRes.optionalPacksSync.copiedSkills].sort(), [...PONYTAIL_INCLUDED_SKILL_NAMES].sort())

      // Verify symlinks exist for all 4 ponytail skills + core tdd
      for (const name of ['tdd', ...PONYTAIL_INCLUDED_SKILL_NAMES]) {
        assert.equal(
          await inspectSkillEntryKind(path.join(claudeDir, name), path.join(canonicalRoot, name)),
          'managed-symlink',
        )
        assert.equal(
          await inspectSkillEntryKind(path.join(agyDir, name), path.join(canonicalRoot, name)),
          'managed-symlink',
        )
      }

      // 2. User edits `ponytail-review/SKILL.md` locally -> MUST be preserved on disable
      const customReviewText = '# My custom ponytail-review notes\n'
      await fs.writeFile(path.join(canonicalRoot, 'ponytail-review', 'SKILL.md'), customReviewText, 'utf8')

      // 3. CRLF normalize `ponytail-debt/SKILL.md` (unmodified content) -> MUST still be recognized and cleaned
      const debtPath = path.join(canonicalRoot, 'ponytail-debt', 'SKILL.md')
      const debtRaw = await fs.readFile(debtPath, 'utf8')
      await fs.writeFile(debtPath, debtRaw.replace(/\r?\n/g, '\r\n'), 'utf8')

      // 4. Transition to full disable (global false, no workspace opt-in)
      const cleanupRes = await syncOptionalSkillPacks({
        realHomeDir: homeDir,
        pluginRoot: PLUGIN_ROOT,
        pluginVersion: '1.1.0',
        config: { modules: { smartRouting: true, leanCoding: false } },
        workspacePresets: [{ leanCoding: false }],
        installedAgents: ['claude', 'antigravity'],
      })

      assert.equal(cleanupRes.ok, true)
      assert.equal(cleanupRes.projected, false)
      assert.deepEqual([...cleanupRes.removedSkills].sort(), ['ponytail', 'ponytail-audit', 'ponytail-debt'])
      assert.deepEqual(cleanupRes.preservedUserModified, ['ponytail-review'])
      assert.equal(cleanupRes.removedSymlinks.length, 6) // 3 skills x 2 agents (claude + antigravity)

      // Zero orphan directories or symlinks for unmodified removed skills
      for (const removed of ['ponytail', 'ponytail-audit', 'ponytail-debt']) {
        await assert.rejects(() => fs.lstat(path.join(canonicalRoot, removed)))
        await assert.rejects(() => fs.lstat(path.join(claudeDir, removed)))
        await assert.rejects(() => fs.lstat(path.join(agyDir, removed)))
      }

      // User-modified `ponytail-review` and its symlinks preserved 100% untouched
      assert.equal(await fs.readFile(path.join(canonicalRoot, 'ponytail-review', 'SKILL.md'), 'utf8'), customReviewText)
      assert.equal(
        await inspectSkillEntryKind(path.join(claudeDir, 'ponytail-review'), path.join(canonicalRoot, 'ponytail-review')),
        'managed-symlink',
      )

      // Core skill `tdd` and its manifest entry remain 100% untouched
      const manifestAfter = await readFlowDeckSkillsManifest(canonicalRoot)
      assert.ok(manifestAfter)
      assert.ok(manifestAfter.skills.tdd)
      assert.equal(manifestAfter.skills.tdd.ownership, 'bundled')
      for (const name of PONYTAIL_INCLUDED_SKILL_NAMES) {
        assert.equal(manifestAfter.skills[name], undefined, `${name} must no longer be tracked as managed`)
      }
      assert.equal(
        await inspectSkillEntryKind(path.join(claudeDir, 'tdd'), path.join(canonicalRoot, 'tdd')),
        'managed-symlink',
      )
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})
