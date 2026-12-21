/**
 * ADR-0012 §4 & Spec §7.2 Mandatory CI Gate (`lean-coding-rules-opt-in.test.ts`):
 * - Verifies `<!-- flowdeck:lean-coding:start v1 level=(lite|full|ultra) -->` snippet
 *   strictly `<= 900 chars` (`AGENTS_LEAN_CODING_MAX_CHARS`) across LF & CRLF.
 * - Verifies zero interference with existing `<!-- flowdeck:rules:start v1 -->`
 *   (`ON <= 600c`, `OFF <= 400c`, OFF zero routing words).
 * - Verifies drift states (`present` / `absent` / `outdated` / `stale_disabled` / `malformed`),
 *   bare `v1` tolerance (`outdated`), hard refusal on disabled/`off` sync, malformed-marker
 *   hard refusal (0 bytes modified), and zero silent writes.
 * - Verifies read-only `detectExternalPonytailCoexistence` (unmanaged skills, Claude hooks,
 *   passive band dir `stat`, 0 CSV reads, 0 file mtime mutations).
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import type { ActiveLeanCodingLevel } from '../orca-types.ts'
import {
  AGENTS_LEAN_CODING_END_MARKER,
  AGENTS_LEAN_CODING_MAX_CHARS,
  AGENTS_RULES_MAX_CHARS_OFF,
  AGENTS_RULES_MAX_CHARS_ON,
  FLOWDECK_RULES_END_MARKER,
  FLOWDECK_RULES_START_MARKER,
  RULES_FILE_NAME,
  SMART_ROUTING_OFF_FORBIDDEN_RE,
  detectExternalPonytailCoexistence,
  formatLeanCodingStartMarker,
  getLeanCodingRulesSnippet,
  getLeanCodingRulesStatus,
  getRulesSnippet,
  getRulesStatus,
  parseLeanCodingRulesMarkers,
  removeLeanCodingRules,
  removeRules,
  syncLeanCodingRules,
  writeRules,
} from '../migration/index.ts'

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

describe('lean-coding-rules-opt-in: snippet budgets, required clauses & flowdeck:rules isolation', () => {
  const activeLevels: readonly ActiveLeanCodingLevel[] = ['lite', 'full', 'ultra']

  for (const level of activeLevels) {
    test(`level="${level}" snippet <= ${AGENTS_LEAN_CODING_MAX_CHARS} chars (LF & CRLF) with all required clauses`, () => {
      const lf = getLeanCodingRulesSnippet(level, { eol: '\n' })
      const crlf = getLeanCodingRulesSnippet(level, { eol: '\r\n' })

      assert.ok(lf.startsWith(formatLeanCodingStartMarker(level)))
      assert.ok(lf.endsWith(AGENTS_LEAN_CODING_END_MARKER))
      assert.ok(
        lf.length <= AGENTS_LEAN_CODING_MAX_CHARS,
        `LF ${level} snippet length ${lf.length} > ${AGENTS_LEAN_CODING_MAX_CHARS}`,
      )
      assert.ok(
        crlf.length <= AGENTS_LEAN_CODING_MAX_CHARS,
        `CRLF ${level} snippet length ${crlf.length} > ${AGENTS_LEAN_CODING_MAX_CHARS}`,
      )

      // Required distilled clauses per ADR-0012 §2.2 & Spec §3.3
      assert.match(lf, new RegExp(`level=${level}`))
      assert.match(lf, /minimal necessary code|minimal code/i)
      assert.match(lf, /validation|error handling/i)
      assert.match(lf, /tests/i)
      assert.ok(
        lf.includes('shortcut: <compromise> — revisit when <trigger>'),
        'must include verbatim shortcut annotation format',
      )
      assert.match(lf, /\/tdd/)
      assert.match(lf, /\/codebase-design/)
      // Hygiene: zero Smart Routing forbidden keywords
      assert.doesNotMatch(lf, SMART_ROUTING_OFF_FORBIDDEN_RE)
    })
  }

  test('zero interference with existing flowdeck:rules (ON <= 600c, OFF <= 400c, OFF zero routing words)', async () => {
    const onRules = getRulesSnippet({ smartRouting: true })
    const offRules = getRulesSnippet({ smartRouting: false })
    assert.ok(onRules.length <= AGENTS_RULES_MAX_CHARS_ON)
    assert.ok(offRules.length <= AGENTS_RULES_MAX_CHARS_OFF)
    assert.doesNotMatch(offRules, SMART_ROUTING_OFF_FORBIDDEN_RE)

    const ws = await makeTempDir('fd-lean-coexist-rules-')
    try {
      const agentsPath = path.join(ws, RULES_FILE_NAME)
      const userHeader = '# Project Rules\r\n\r\nKeep PRs focused.\r\n'
      await fs.writeFile(agentsPath, userHeader, 'utf8')

      // Write flowdeck:rules (OFF mode) first
      const rWrite = await writeRules(ws, { smartRouting: false })
      assert.equal(rWrite.ok, true)
      const afterRules = await fs.readFile(agentsPath, 'utf8')
      assert.doesNotMatch(afterRules, SMART_ROUTING_OFF_FORBIDDEN_RE)

      // Sync flowdeck:lean-coding independently
      const lSync = await syncLeanCodingRules(ws, true, 'full')
      assert.equal(lSync.ok, true)
      assert.equal(lSync.action, 'appended')
      assert.equal(lSync.eol, '\r\n')

      const combined = await fs.readFile(agentsPath, 'utf8')
      assert.ok(combined.startsWith(userHeader))
      assert.ok(combined.includes(FLOWDECK_RULES_START_MARKER))
      assert.ok(combined.includes(FLOWDECK_RULES_END_MARKER))
      assert.ok(combined.includes(formatLeanCodingStartMarker('full')))
      assert.ok(combined.includes(AGENTS_LEAN_CODING_END_MARKER))
      assert.doesNotMatch(combined, SMART_ROUTING_OFF_FORBIDDEN_RE)

      // Updating flowdeck:rules ON preserves flowdeck:lean-coding byte-for-byte
      const rUp = await writeRules(ws, { smartRouting: true })
      assert.equal(rUp.ok, true)
      const afterRulesUp = await fs.readFile(agentsPath, 'utf8')
      assert.ok(afterRulesUp.includes(getLeanCodingRulesSnippet('full', { eol: '\r\n' })))
      const stLean1 = await getLeanCodingRulesStatus(ws, true, 'full')
      assert.equal(stLean1.status, 'present')

      // Updating flowdeck:lean-coding to ultra preserves flowdeck:rules byte-for-byte
      const lUp = await syncLeanCodingRules(ws, true, 'ultra')
      assert.equal(lUp.ok, true)
      assert.equal(lUp.action, 'updated')
      const stRules1 = await getRulesStatus(ws, { smartRouting: true })
      assert.equal(stRules1.status, 'present')

      // Removing flowdeck:lean-coding leaves flowdeck:rules and user prose intact
      const lRem = await removeLeanCodingRules(ws)
      assert.equal(lRem.ok, true)
      assert.equal(lRem.removed, true)
      const afterLeanRem = await fs.readFile(agentsPath, 'utf8')
      assert.doesNotMatch(afterLeanRem, /flowdeck:lean-coding:/)
      assert.ok(afterLeanRem.includes(getRulesSnippet({ smartRouting: true, eol: '\r\n' })))
      assert.ok(afterLeanRem.startsWith(userHeader))

      // Removing flowdeck:rules restores exact original user prose
      const rRem = await removeRules(ws)
      assert.equal(rRem.ok, true)
      assert.equal(await fs.readFile(agentsPath, 'utf8'), userHeader)
    } finally {
      await fs.rm(ws, { recursive: true, force: true })
    }
  })
})

describe('lean-coding-rules-opt-in: drift states, bare v1 tolerance, zero silent writes & hard refusals', () => {
  test('reports absent -> present -> outdated -> stale_disabled accurately without silent disk writes', async () => {
    const ws = await makeTempDir('fd-lean-drift-')
    try {
      const agentsPath = path.join(ws, RULES_FILE_NAME)

      // 1. Absent file
      const s0 = await getLeanCodingRulesStatus(ws, true, 'full')
      assert.equal(s0.ok, true)
      assert.equal(s0.status, 'absent')
      assert.equal(s0.exists, false)
      assert.equal(s0.blockLevel, null)
      await assert.rejects(() => fs.lstat(agentsPath), 'status check must never create AGENTS.md')

      // 2. Sync creates block -> present
      const w1 = await syncLeanCodingRules(ws, true, 'full')
      assert.equal(w1.ok, true)
      assert.equal(w1.action, 'created')
      assert.equal(w1.status, 'present')
      assert.equal(w1.blockLevel, 'full')

      // Idempotent second sync -> unchanged
      const w1b = await syncLeanCodingRules(ws, true, 'full')
      assert.equal(w1b.ok, true)
      assert.equal(w1b.action, 'unchanged')
      assert.equal(w1b.changed, false)

      const contentBeforeDrift = await fs.readFile(agentsPath, 'utf8')
      const mtimeBeforeDrift = (await fs.stat(agentsPath)).mtimeMs

      // 3. Level changes full -> ultra: status reports 'outdated' with ZERO silent disk writes
      const sOutdated = await getLeanCodingRulesStatus(ws, true, 'ultra')
      assert.equal(sOutdated.ok, true)
      assert.equal(sOutdated.status, 'outdated')
      assert.equal(sOutdated.blockLevel, 'full')
      assert.equal(sOutdated.effectiveLevel, 'ultra')
      assert.equal(await fs.readFile(agentsPath, 'utf8'), contentBeforeDrift)
      assert.equal((await fs.stat(agentsPath)).mtimeMs, mtimeBeforeDrift)

      // 4. Module disabled or level='off': status reports 'stale_disabled' & sync HARD-REFUSES
      const sDisabled = await getLeanCodingRulesStatus(ws, false, 'off')
      assert.equal(sDisabled.ok, true)
      assert.equal(sDisabled.status, 'stale_disabled')
      assert.equal(sDisabled.blockLevel, 'full')

      const sLevelOff = await getLeanCodingRulesStatus(ws, true, 'off')
      assert.equal(sLevelOff.ok, true)
      assert.equal(sLevelOff.status, 'stale_disabled')

      const refusedDisabled = await syncLeanCodingRules(ws, false, 'full')
      assert.equal(refusedDisabled.ok, false)
      assert.equal(refusedDisabled.action, 'refused')
      assert.equal(refusedDisabled.changed, false)
      assert.equal(refusedDisabled.errorCode, 'LEAN_CODING_DISABLED')
      assert.equal(await fs.readFile(agentsPath, 'utf8'), contentBeforeDrift)

      const refusedOff = await syncLeanCodingRules(ws, true, 'off')
      assert.equal(refusedOff.ok, false)
      assert.equal(refusedOff.action, 'refused')
      assert.equal(refusedOff.changed, false)
      assert.equal(await fs.readFile(agentsPath, 'utf8'), contentBeforeDrift)

      // 5. Bare `<!-- flowdeck:lean-coding:start v1 -->` without level= is tolerated and reported 'outdated'
      const bareDoc = [
        '# Custom User Repo',
        '',
        '<!-- flowdeck:lean-coding:start v1 -->',
        'Legacy bare block',
        AGENTS_LEAN_CODING_END_MARKER,
        '',
      ].join('\n')
      await fs.writeFile(agentsPath, bareDoc, 'utf8')
      const parsedBare = parseLeanCodingRulesMarkers(bareDoc)
      assert.equal(parsedBare.kind, 'present')
      assert.equal(parsedBare.span.level, null)

      const sBare = await getLeanCodingRulesStatus(ws, true, 'lite')
      assert.equal(sBare.ok, true)
      assert.equal(sBare.status, 'outdated')
      assert.equal(sBare.blockLevel, null)

      // 1-click sync upgrades bare block to level=lite cleanly
      const upgraded = await syncLeanCodingRules(ws, true, 'lite')
      assert.equal(upgraded.ok, true)
      assert.equal(upgraded.action, 'updated')
      assert.equal(upgraded.blockLevel, 'lite')
      const upgradedRaw = await fs.readFile(agentsPath, 'utf8')
      assert.ok(upgradedRaw.includes(formatLeanCodingStartMarker('lite')))
      assert.ok(upgradedRaw.includes('# Custom User Repo'))
    } finally {
      await fs.rm(ws, { recursive: true, force: true })
    }
  })

  test('hard-refuses malformed, unclosed, nested, duplicate, invalid-level, overlapping, and symlink AGENTS.md with 0 bytes modified', async () => {
    const malformedCases = [
      // Unpaired start
      `${formatLeanCodingStartMarker('full')}\norphan\n`,
      // Unpaired end
      `hello\n${AGENTS_LEAN_CODING_END_MARKER}\n`,
      // Reversed markers
      `${AGENTS_LEAN_CODING_END_MARKER}\nreversed\n${formatLeanCodingStartMarker('lite')}\n`,
      // Duplicate blocks
      `${formatLeanCodingStartMarker('lite')}\na\n${AGENTS_LEAN_CODING_END_MARKER}\n${formatLeanCodingStartMarker('full')}\nb\n${AGENTS_LEAN_CODING_END_MARKER}\n`,
      // Nested markers
      `${formatLeanCodingStartMarker('full')}\n${formatLeanCodingStartMarker('ultra')}\ninner\n${AGENTS_LEAN_CODING_END_MARKER}\n${AGENTS_LEAN_CODING_END_MARKER}\n`,
      // Unclosed / corrupted start marker
      '<!-- flowdeck:lean-coding:start v1 level=full \nbroken\n',
      // Invalid level value
      `<!-- flowdeck:lean-coding:start v1 level=off -->\nbad\n${AGENTS_LEAN_CODING_END_MARKER}\n`,
      `<!-- flowdeck:lean-coding:start v1 level=extreme -->\nbad\n${AGENTS_LEAN_CODING_END_MARKER}\n`,
      // Overlapping with flowdeck:rules
      `${formatLeanCodingStartMarker('full')}\n${FLOWDECK_RULES_START_MARKER}\n${AGENTS_LEAN_CODING_END_MARKER}\n${FLOWDECK_RULES_END_MARKER}\n`,
    ]

    for (const [idx, raw] of malformedCases.entries()) {
      const ws = await makeTempDir(`fd-lean-malformed-${idx}-`)
      try {
        const agentsPath = path.join(ws, RULES_FILE_NAME)
        await fs.writeFile(agentsPath, raw, 'utf8')

        const st = await getLeanCodingRulesStatus(ws, true, 'full')
        assert.equal(st.ok, false, `case #${idx} status must be ok=false`)
        assert.equal(st.status, 'malformed', `case #${idx} must report malformed`)
        assert.equal(st.errorCode, 'MALFORMED_MARKERS')

        const synced = await syncLeanCodingRules(ws, true, 'full')
        assert.equal(synced.ok, false)
        assert.equal(synced.status, 'malformed')
        assert.equal(synced.action, 'refused')
        assert.equal(synced.changed, false)
        assert.equal(await fs.readFile(agentsPath, 'utf8'), raw, `sync mutated malformed case #${idx}`)

        const removed = await removeLeanCodingRules(ws)
        assert.equal(removed.ok, false)
        assert.equal(removed.status, 'malformed')
        assert.equal(removed.action, 'refused')
        assert.equal(removed.changed, false)
        assert.equal(await fs.readFile(agentsPath, 'utf8'), raw, `remove mutated malformed case #${idx}`)
      } finally {
        await fs.rm(ws, { recursive: true, force: true })
      }
    }

    // Symlink hard refusal
    const tmp = await makeTempDir('fd-lean-symlink-')
    try {
      const ws = path.join(tmp, 'ws')
      const outside = path.join(tmp, 'outside.md')
      await fs.mkdir(ws, { recursive: true })
      await fs.writeFile(outside, '# Outside\n', 'utf8')
      await fs.symlink(outside, path.join(ws, RULES_FILE_NAME))

      const st = await getLeanCodingRulesStatus(ws, true, 'full')
      assert.equal(st.ok, false)
      assert.equal(st.errorCode, 'SYMLINK_NOT_ALLOWED')

      const synced = await syncLeanCodingRules(ws, true, 'full')
      assert.equal(synced.ok, false)
      assert.equal(synced.errorCode, 'SYMLINK_NOT_ALLOWED')
      assert.equal(await fs.readFile(outside, 'utf8'), '# Outside\n')
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })

  test('removes standalone lean-coding block cleanly and deletes empty file by default', async () => {
    const ws = await makeTempDir('fd-lean-del-empty-')
    try {
      const agentsPath = path.join(ws, RULES_FILE_NAME)
      await syncLeanCodingRules(ws, true, 'lite')
      const rem = await removeLeanCodingRules(ws)
      assert.equal(rem.ok, true)
      assert.equal(rem.action, 'deleted-empty-file')
      assert.equal(rem.removed, true)
      await assert.rejects(() => fs.lstat(agentsPath))
    } finally {
      await fs.rm(ws, { recursive: true, force: true })
    }
  })
})

describe('coexistence-guard: read-only detectExternalPonytailCoexistence', () => {
  test('returns clean empty status when no external ponytail artifacts exist', async () => {
    const home = await makeTempDir('fd-ponytail-clean-')
    try {
      const res = await detectExternalPonytailCoexistence({
        homeDir: home,
        xdgConfigHome: path.join(home, '.config'),
        now: () => 1_700_000_000_123,
      })
      assert.equal(res.detected, false)
      assert.deepEqual(res.unmanagedSkills, [])
      assert.equal(res.claudeHooksDetected, false)
      assert.equal(res.bandDirDetected, false)
      assert.equal(res.bandDirPath, null)
      assert.equal(res.checkedAt, 1_700_000_000_123)
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  })

  test('detects unmanaged skills, skips managed manifest/set entries, detects Claude hooks & band dir with 0 mutations', async () => {
    const home = await makeTempDir('fd-ponytail-ext-')
    try {
      const agentsSkills = path.join(home, '.agents', 'skills')
      const claudeSkills = path.join(home, '.claude', 'skills')
      const claudeDir = path.join(home, '.claude')
      const xdgConfig = path.join(home, '.xdg-config')
      const bandDir = path.join(xdgConfig, 'ponytail', 'band')
      const externalTarget = path.join(home, 'external-ponytail-src')

      await fs.mkdir(path.join(agentsSkills, 'ponytail'), { recursive: true }) // managed in .flowdeck-skills.json
      await fs.mkdir(path.join(agentsSkills, 'ponytail-review'), { recursive: true }) // managed via managedSkillNames
      await fs.mkdir(path.join(agentsSkills, 'ponytail-gain'), { recursive: true }) // UNMANAGED dir
      await fs.mkdir(externalTarget, { recursive: true })
      await fs.mkdir(claudeSkills, { recursive: true })
      await fs.symlink(externalTarget, path.join(claudeSkills, 'ponytail-task-to-pr')) // UNMANAGED symlink
      await fs.mkdir(path.join(claudeSkills, 'unrelated-skill'), { recursive: true })

      const manifestPath = path.join(agentsSkills, '.flowdeck-skills.json')
      await fs.writeFile(
        manifestPath,
        JSON.stringify({
          schemaVersion: 1,
          skills: {
            ponytail: { treeSha256: 'abc', fileCount: 1, ownership: 'optional-pack', packId: 'ponytail' },
          },
        }),
        'utf8',
      )

      const settingsPath = path.join(claudeDir, 'settings.json')
      await fs.writeFile(
        settingsPath,
        JSON.stringify({
          hooks: {
            SessionStart: [{ matcher: '', hooks: [{ type: 'command', command: 'node ~/.ponytail/hooks/session.js' }] }],
          },
        }),
        'utf8',
      )

      // Passive band dir with a CSV file that MUST NOT be read or mutated
      await fs.mkdir(bandDir, { recursive: true })
      const csvPath = path.join(bandDir, 'demo-project.csv')
      await fs.writeFile(csvPath, 'not,valid,csv\n1,2,3\n', 'utf8')

      // Record mtimes before detection
      const manifestMtimeBefore = (await fs.stat(manifestPath)).mtimeMs
      const settingsMtimeBefore = (await fs.stat(settingsPath)).mtimeMs
      const csvMtimeBefore = (await fs.stat(csvPath)).mtimeMs

      const res = await detectExternalPonytailCoexistence({
        homeDir: home,
        xdgConfigHome: xdgConfig,
        managedSkillNames: new Set(['ponytail-review']),
      })

      assert.equal(res.detected, true)
      assert.deepEqual(res.unmanagedSkills, ['ponytail-gain', 'ponytail-task-to-pr'])
      assert.equal(res.claudeHooksDetected, true)
      assert.equal(res.bandDirDetected, true)
      assert.equal(res.bandDirPath, bandDir)

      // Zero mutations on any probed file
      assert.equal((await fs.stat(manifestPath)).mtimeMs, manifestMtimeBefore)
      assert.equal((await fs.stat(settingsPath)).mtimeMs, settingsMtimeBefore)
      assert.equal((await fs.stat(csvPath)).mtimeMs, csvMtimeBefore)
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  })

  test('fails open on corrupt ~/.claude/settings.json and treats band-only directory without unmanaged skills/hooks as detected=false', async () => {
    const home = await makeTempDir('fd-ponytail-corrupt-')
    try {
      const claudeDir = path.join(home, '.claude')
      const bandDir = path.join(home, '.config', 'ponytail', 'band')
      await fs.mkdir(claudeDir, { recursive: true })
      await fs.mkdir(bandDir, { recursive: true })
      await fs.writeFile(path.join(claudeDir, 'settings.json'), '{not valid json!!!', 'utf8')

      const res = await detectExternalPonytailCoexistence({
        homeDir: home,
        xdgConfigHome: path.join(home, '.config'),
      })

      assert.equal(res.claudeHooksDetected, false)
      assert.deepEqual(res.unmanagedSkills, [])
      assert.equal(res.detected, false)
      assert.equal(res.bandDirDetected, true)
      assert.equal(res.bandDirPath, bandDir)
    } finally {
      await fs.rm(home, { recursive: true, force: true })
    }
  })
})
