import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  canonicalSkillRootFor,
  cleanLegacySkillManifests,
  FLOWDECK_SKILLS_MANIFEST_FILE,
  hashTree,
  inspectAgentSkillReadiness,
  inspectSkillEntryKind,
  installSkills,
  KNOWN_RETIRED_SKILL_HASHES,
  LEGACY_DECK_SKILLS_MANIFEST_FILE,
  LEGACY_TAR_SKILLS_MANIFEST_FILE,
  loadBundledCatalog,
  mergeLegacySkillManifests,
  ORCA_RESERVED_SKILL_NAMES,
  readFlowDeckSkillsManifest,
  resolveAgentSyncProfile,
  resolveUniqueAgentProfiles,
  RETIRED_SKILL_NAMES,
  retireLegacySkills,
} from '../migration/index.ts'
import type { LegacyCoexistenceStatus } from '../orca-types.ts'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const PLUGIN_ROOT = path.resolve(__dirname, '..', '..')
const LEGACY_TAR_SKILLS_ROOT = path.resolve(__dirname, '..', '..', '..', 'team-agent-router', 'skills')

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

function makeCoexistence(overrides: Partial<LegacyCoexistenceStatus> = {}): LegacyCoexistenceStatus {
  return {
    legacyDeckInstalled: false,
    legacyTarInstalled: false,
    detectedPlugins: [],
    uninstallCommands: [],
    dismissedForSession: false,
    canCleanLegacySkillManifests: false,
    legacySkillManifestPaths: [],
    ...overrides,
  }
}

describe('retired-skills: 29 bundled skills catalog & ADR-0010 v0.5.0 retired hash accuracy', () => {
  test('bundled catalog has exact 29 EN & 29 ZH skills with 11 model-visible and 18 user-only', async () => {
    const catalog = await loadBundledCatalog(PLUGIN_ROOT)
    assert.equal(catalog.names.length, 29)
    assert.equal(Object.keys(catalog.skills.en).length, 29)
    assert.equal(Object.keys(catalog.skills.zh).length, 29)

    let modelVisibleCount = 0
    let userOnlyCount = 0
    for (const name of catalog.names) {
      if (catalog.skills.en[name]!.disableModelInvocation) userOnlyCount += 1
      else modelVisibleCount += 1
    }
    assert.equal(modelVisibleCount, 11)
    assert.equal(userOnlyCount, 18)
  })

  test('RETIRED_SKILL_NAMES and KNOWN_RETIRED_SKILL_HASHES match ADR-0010 §3.2 exact v0.5.0 LF & CRLF digests', async () => {
    assert.deepEqual([...RETIRED_SKILL_NAMES], [
      'skillopt-review',
      'team-off',
      'team-on',
      'team-role',
      'team-router',
    ])

    const tmp = await makeTempDir('flowdeck-hash-verify-')
    try {
      for (const skillName of ['team-router', 'team-role'] as const) {
        const srcDir = path.join(LEGACY_TAR_SKILLS_ROOT, skillName)
        const srcMd = await fs.readFile(path.join(srcDir, 'SKILL.md'), 'utf8')
        const lfDir = path.join(tmp, `${skillName}-lf`)
        const crlfDir = path.join(tmp, `${skillName}-crlf`)
        await fs.mkdir(lfDir, { recursive: true })
        await fs.mkdir(crlfDir, { recursive: true })

        const lfText = srcMd.replace(/\r\n/g, '\n')
        const crlfText = lfText.replace(/\n/g, '\r\n')
        await fs.writeFile(path.join(lfDir, 'SKILL.md'), lfText, 'utf8')
        await fs.writeFile(path.join(crlfDir, 'SKILL.md'), crlfText, 'utf8')

        const lfHash = (await hashTree(lfDir)).treeSha256
        const crlfHash = (await hashTree(crlfDir)).treeSha256

        assert.equal(KNOWN_RETIRED_SKILL_HASHES[skillName]!.has(lfHash), true, `${skillName} LF hash mismatch: ${lfHash}`)
        assert.equal(
          KNOWN_RETIRED_SKILL_HASHES[skillName]!.has(crlfHash),
          true,
          `${skillName} CRLF hash mismatch: ${crlfHash}`,
        )
      }
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})

describe('retired-skills: heterogeneous manifest merge & post-uninstall legacy manifest cleanup', () => {
  test('merges .matt-deck-skills.json (Object) + .tar-skills.json (Array) read-only into Object .flowdeck-skills.json without modifying legacy manifests', async () => {
    const tmp = await makeTempDir('flowdeck-manifest-merge-')
    try {
      const homeDir = path.join(tmp, 'home')
      const canonicalRoot = canonicalSkillRootFor(homeDir)
      await fs.mkdir(path.join(canonicalRoot, 'tdd'), { recursive: true })
      await fs.mkdir(path.join(canonicalRoot, 'custom-user-skill'), { recursive: true })
      await fs.writeFile(path.join(canonicalRoot, 'tdd', 'SKILL.md'), '# edited by user\n', 'utf8')
      await fs.writeFile(path.join(canonicalRoot, 'custom-user-skill', 'SKILL.md'), '# custom\n', 'utf8')
      const customHash = (await hashTree(path.join(canonicalRoot, 'custom-user-skill'))).treeSha256

      const deckManifestRaw = `${JSON.stringify(
        {
          schemaVersion: 1,
          pluginVersion: '0.3.0',
          skillsVersion: 'v1.3.2',
          lang: 'zh',
          updatedAt: '2026-12-20T00:00:00.000Z',
          skills: {
            tdd: { treeSha256: 'orig-tdd-sha', fileCount: 1 },
          },
          projections: {
            claude: {
              dir: path.join(homeDir, '.claude', 'skills'),
              mode: 'link',
              skills: ['tdd'],
              updatedAt: '2026-12-20T00:00:00.000Z',
            },
          },
        },
        null,
        2,
      )}\n`

      const tarManifestRaw = `${JSON.stringify(
        {
          schemaVersion: 1,
          pluginVersion: '0.5.0',
          updatedAt: '2026-12-20T00:00:00.000Z',
          skills: {
            'team-router': {
              treeSha256: '7f559a409c8f2cfb5826931f9e524c69e64eb3e9a59d72e4b6fe33b8dfb89d73',
              fileCount: 1,
              ownership: 'bundled',
              pluginVersion: '0.5.0',
            },
            'custom-user-skill': {
              treeSha256: customHash,
              fileCount: 1,
              ownership: 'user-opted-in',
              pluginVersion: '0.5.0',
            },
          },
          projections: [
            {
              groupKey: 'claude',
              agentId: 'claude',
              strategy: 'symlink',
              targetDir: path.join(homeDir, '.claude', 'skills'),
              mode: 'link',
              skills: ['team-router', 'custom-user-skill'],
              updatedAt: '2026-12-20T00:00:00.000Z',
            },
            {
              groupKey: 'antigravity',
              agentId: 'antigravity',
              strategy: 'symlink',
              targetDir: path.join(homeDir, '.gemini', 'config', 'skills'),
              mode: 'link',
              skills: ['team-router'],
              updatedAt: '2026-12-20T00:00:00.000Z',
            },
          ],
        },
        null,
        2,
      )}\n`

      const deckManifestPath = path.join(canonicalRoot, LEGACY_DECK_SKILLS_MANIFEST_FILE)
      const tarManifestPath = path.join(canonicalRoot, LEGACY_TAR_SKILLS_MANIFEST_FILE)
      await fs.writeFile(deckManifestPath, deckManifestRaw, 'utf8')
      await fs.writeFile(tarManifestPath, tarManifestRaw, 'utf8')

      const merged = await mergeLegacySkillManifests({ realHomeDir: homeDir, pluginVersion: '1.0.0' })
      assert.equal(merged.mergedFromDeck, true)
      assert.equal(merged.mergedFromTar, true)
      assert.equal(merged.mergedSkillCount, 3)
      assert.deepEqual(merged.preservedUserEdits, ['tdd'])

      const fdManifest = await readFlowDeckSkillsManifest(canonicalRoot)
      assert.ok(fdManifest)
      assert.equal(fdManifest.schemaVersion, 1)
      assert.equal(fdManifest.lang, 'zh')
      assert.equal(fdManifest.skills.tdd?.migratedFrom, 'deck')
      assert.equal(fdManifest.skills['team-router']?.migratedFrom, 'tar')
      assert.equal(fdManifest.skills['custom-user-skill']?.ownership, 'user-opted-in')
      // Projections unified into Object shape keyed by groupKey
      assert.equal(Array.isArray(fdManifest.projections), false)
      assert.deepEqual(fdManifest.projections?.claude?.skills, ['custom-user-skill', 'tdd', 'team-router'])
      assert.deepEqual(fdManifest.projections?.antigravity?.skills, ['team-router'])

      // Legacy manifests MUST remain 100% untouched on disk
      assert.equal(await fs.readFile(deckManifestPath, 'utf8'), deckManifestRaw)
      assert.equal(await fs.readFile(tarManifestPath, 'utf8'), tarManifestRaw)

      // Cleanup refused while legacy Deck or TAR is still installed
      const blockedClean = await cleanLegacySkillManifests({
        realHomeDir: homeDir,
        coexistence: makeCoexistence({ legacyDeckInstalled: true }),
      })
      assert.equal(blockedClean.ok, false)
      assert.equal(blockedClean.removedPaths.length, 0)
      await fs.lstat(deckManifestPath)
      await fs.lstat(tarManifestPath)

      // Cleanup succeeds once both legacy plugins are uninstalled
      const okClean = await cleanLegacySkillManifests({
        realHomeDir: homeDir,
        coexistence: makeCoexistence(),
      })
      assert.equal(okClean.ok, true)
      assert.equal(okClean.removedPaths.length, 2)
      await assert.rejects(() => fs.lstat(deckManifestPath))
      await assert.rejects(() => fs.lstat(tarManifestPath))
      // Unified .flowdeck-skills.json remains intact
      await fs.lstat(path.join(canonicalRoot, FLOWDECK_SKILLS_MANIFEST_FILE))
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})

describe('retired-skills: 4-class Agent projection & hash-safe retired cleanup', () => {
  test('projects bundled skills across 4 Agent classes and hard-rejects Orca reserved names', async () => {
    const tmp = await makeTempDir('flowdeck-proj-4class-')
    try {
      const homeDir = path.join(tmp, 'home')
      const canonicalRoot = canonicalSkillRootFor(homeDir)

      // Deduplication check: claude + claude-agent-teams -> 1 claude group; antigravity -> symlink; dsh -> reads-canonical; hermes -> manual-config
      const profiles = resolveUniqueAgentProfiles(['claude', 'claude-agent-teams', 'antigravity', 'dsh', 'hermes'], homeDir)
      assert.deepEqual(
        profiles.map((p) => `${p.groupKey}:${p.strategy}`),
        ['claude:symlink', 'antigravity:symlink', 'dsh:reads-canonical', 'hermes:manual-config'],
      )

      const res = await installSkills(
        {
          skills: ['tdd', 'grilling', 'orchestration'],
          targetId: 'global-shared',
          lang: 'zh',
          syncAgents: ['claude', 'claude-agent-teams', 'antigravity', 'dsh', 'hermes'],
        },
        {
          realHomeDir: homeDir,
          pluginRoot: PLUGIN_ROOT,
          pluginVersion: '1.0.0',
        },
      )

      // `orchestration` is an Orca reserved skill name -> hard-rejected
      assert.equal(ORCA_RESERVED_SKILL_NAMES.has('orchestration'), true)
      assert.equal(res.failed.some((f) => f.skill === 'orchestration'), true)
      await assert.rejects(() => fs.lstat(path.join(canonicalRoot, 'orchestration')))

      assert.deepEqual(res.copiedSkills.sort(), ['grilling', 'tdd'])
      // Verified managed symlinks created for claude & antigravity
      const claudeDir = resolveAgentSyncProfile('claude', homeDir).targetDir
      const agyDir = resolveAgentSyncProfile('antigravity', homeDir).targetDir
      assert.equal(
        await inspectSkillEntryKind(path.join(claudeDir, 'tdd'), path.join(canonicalRoot, 'tdd')),
        'managed-symlink',
      )
      assert.equal(
        await inspectSkillEntryKind(path.join(agyDir, 'tdd'), path.join(canonicalRoot, 'tdd')),
        'managed-symlink',
      )
      // Hermes directory must NOT be auto-created/linked
      await assert.rejects(() => fs.lstat(path.join(homeDir, '.hermes', 'skills', 'tdd')))

      // Hermes config detection works read-only
      await fs.mkdir(path.join(homeDir, '.hermes'), { recursive: true })
      await fs.writeFile(
        path.join(homeDir, '.hermes', 'config.yaml'),
        'skills:\n  external_dirs:\n    - ~/.agents/skills\n',
        'utf8',
      )
      const hermesReadiness = await inspectAgentSkillReadiness({
        agent: 'hermes',
        realHomeDir: homeDir,
        pluginRoot: PLUGIN_ROOT,
        lang: 'zh',
      })
      assert.equal(hermesReadiness.hermesConfigState, 'configured')
      assert.equal(hermesReadiness.readyCount, 2)
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('pauses team-router/team-role retirement during TAR coexistence; after uninstall cleans unmodified with zero orphan symlinks and preserves user-edited copies', async () => {
    const tmp = await makeTempDir('flowdeck-retire-')
    try {
      const homeDir = path.join(tmp, 'home')
      const canonicalRoot = canonicalSkillRootFor(homeDir)
      const claudeSkillsDir = path.join(homeDir, '.claude', 'skills')
      const agySkillsDir = path.join(homeDir, '.gemini', 'config', 'skills')
      await fs.mkdir(canonicalRoot, { recursive: true })
      await fs.mkdir(claudeSkillsDir, { recursive: true })
      await fs.mkdir(agySkillsDir, { recursive: true })

      // 1. Seed unmodified v0.5.0 LF `team-router` + managed symlinks in claude & antigravity
      const routerSrc = await fs.readFile(path.join(LEGACY_TAR_SKILLS_ROOT, 'team-router', 'SKILL.md'), 'utf8')
      const routerCanonical = path.join(canonicalRoot, 'team-router')
      await fs.mkdir(routerCanonical, { recursive: true })
      await fs.writeFile(path.join(routerCanonical, 'SKILL.md'), routerSrc.replace(/\r\n/g, '\n'), 'utf8')
      await fs.symlink(path.relative(claudeSkillsDir, routerCanonical), path.join(claudeSkillsDir, 'team-router'), 'dir')
      await fs.symlink(path.relative(agySkillsDir, routerCanonical), path.join(agySkillsDir, 'team-router'), 'dir')

      // 2. Seed USER-EDITED `team-role` + managed symlink in claude
      const roleCanonical = path.join(canonicalRoot, 'team-role')
      await fs.mkdir(roleCanonical, { recursive: true })
      await fs.writeFile(path.join(roleCanonical, 'SKILL.md'), '# My custom team-role edits\n', 'utf8')
      await fs.symlink(path.relative(claudeSkillsDir, roleCanonical), path.join(claudeSkillsDir, 'team-role'), 'dir')

      // 3. Seed dangling managed symlink for already-deleted `team-on` in antigravity
      const danglingTarget = path.relative(agySkillsDir, path.join(canonicalRoot, 'team-on'))
      await fs.symlink(danglingTarget, path.join(agySkillsDir, 'team-on'), 'dir')

      // Phase A: While legacy TAR is STILL installed -> team-router & team-role MUST be paused & untouched
      const duringCoexist = await retireLegacySkills({
        realHomeDir: homeDir,
        installedAgents: ['claude', 'antigravity'],
        coexistence: makeCoexistence({ legacyTarInstalled: true }),
      })
      assert.equal(duringCoexist.ok, true)
      assert.equal(duringCoexist.pausedForTarCoexistence, true)
      assert.deepEqual(duringCoexist.pausedSkills, ['team-role', 'team-router'])
      await fs.lstat(routerCanonical)
      await fs.lstat(path.join(claudeSkillsDir, 'team-router'))
      await fs.lstat(path.join(agySkillsDir, 'team-router'))
      // Dangling team-on symlink cleaned safely
      await assert.rejects(() => fs.lstat(path.join(agySkillsDir, 'team-on')))

      // Phase B: After legacy TAR is uninstalled -> unmodified team-router cleaned with ZERO orphan symlinks; user-edited team-role preserved!
      const afterUninstall = await retireLegacySkills({
        realHomeDir: homeDir,
        installedAgents: ['claude', 'antigravity'],
        coexistence: makeCoexistence({ legacyTarInstalled: false }),
      })
      assert.equal(afterUninstall.ok, true)
      assert.equal(afterUninstall.pausedForTarCoexistence, false)
      assert.deepEqual(afterUninstall.retiredCleaned, ['team-router'])
      assert.deepEqual(afterUninstall.preservedUserEdits, ['team-role'])
      assert.equal(afterUninstall.removedSymlinks.length, 2)

      // Zero orphan symlinks for team-router
      await assert.rejects(() => fs.lstat(routerCanonical))
      await assert.rejects(() => fs.lstat(path.join(claudeSkillsDir, 'team-router')))
      await assert.rejects(() => fs.lstat(path.join(agySkillsDir, 'team-router')))

      // User-edited team-role and its symlink preserved completely untouched
      assert.equal(await fs.readFile(path.join(roleCanonical, 'SKILL.md'), 'utf8'), '# My custom team-role edits\n')
      assert.equal(
        await inspectSkillEntryKind(path.join(claudeSkillsDir, 'team-role'), roleCanonical),
        'managed-symlink',
      )
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})
