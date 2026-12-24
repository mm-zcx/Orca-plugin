import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import {
  AGENTS_RULES_MAX_CHARS_OFF,
  AGENTS_RULES_MAX_CHARS_ON,
  FLOWDECK_RULES_END_MARKER,
  FLOWDECK_RULES_START_MARKER,
  getRulesSnippet,
  getRulesStatus,
  handleRulesOptIn,
  LEGACY_TAR_RULES_END_MARKER,
  LEGACY_TAR_RULES_START_MARKER,
  parseRulesMarkers,
  removeRules,
  RULES_FILE_NAME,
  SMART_ROUTING_OFF_FORBIDDEN_RE,
  writeRules,
} from '../migration/index.ts'

async function makeTempDir(prefix: string): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix))
}

describe('rules-opt-in: ADR-0010 character budgets & zero-routing-word OFF guarantee', () => {
  test('ON snippet <= 600 chars and OFF snippet <= 400 chars with zero routing keywords', () => {
    const onSnippet = getRulesSnippet({ smartRouting: true })
    const offSnippet = getRulesSnippet({ smartRouting: false })

    assert.ok(onSnippet.startsWith(FLOWDECK_RULES_START_MARKER))
    assert.ok(onSnippet.endsWith(FLOWDECK_RULES_END_MARKER))
    assert.ok(
      onSnippet.length <= AGENTS_RULES_MAX_CHARS_ON,
      `ON snippet length ${onSnippet.length} exceeds ${AGENTS_RULES_MAX_CHARS_ON}`,
    )
    assert.match(onSnippet, /flowdeck_routing\(action="cooldown_set"\)/)
    assert.match(onSnippet, /handbook in Section 4/)
    assert.match(onSnippet, /merge and close each checked ticket to unblock/i)
    assert.match(onSnippet, /coordinator failover/i)
    assert.doesNotMatch(onSnippet, /between waves/i)

    assert.ok(offSnippet.startsWith(FLOWDECK_RULES_START_MARKER))
    assert.ok(offSnippet.endsWith(FLOWDECK_RULES_END_MARKER))
    assert.ok(
      offSnippet.length <= AGENTS_RULES_MAX_CHARS_OFF,
      `OFF snippet length ${offSnippet.length} exceeds ${AGENTS_RULES_MAX_CHARS_OFF}`,
    )
    assert.doesNotMatch(
      offSnippet,
      SMART_ROUTING_OFF_FORBIDDEN_RE,
      'OFF snippet must contain zero routing/cooldown/fallback/tar_ keywords',
    )
    assert.doesNotMatch(offSnippet, /coordinator-pack|orchestration|role|track/i)
  })
})

describe('rules-opt-in: create, sync ON/OFF, legacy TAR atomic migration & cleanup', () => {
  test('creates, updates ON->OFF, preserves CRLF & user content byte-for-byte, and cleans up cleanly', async () => {
    const ws = await makeTempDir('flowdeck-rules-sync-')
    try {
      const agentsPath = path.join(ws, RULES_FILE_NAME)

      // 1. Absent file
      const st0 = await getRulesStatus(ws, { smartRouting: true })
      assert.equal(st0.ok, true)
      assert.equal(st0.status, 'absent')
      assert.equal(st0.exists, false)

      // 2. Existing CRLF user file -> append preserving CRLF
      const userDoc = '# Repo Guidelines\r\n\r\nKeep commits clean.\r\n'
      await fs.writeFile(agentsPath, userDoc, 'utf8')

      const w1 = await writeRules(ws, { smartRouting: true })
      assert.equal(w1.ok, true)
      assert.equal(w1.action, 'appended')
      assert.equal(w1.eol, '\r\n')
      const raw1 = await fs.readFile(agentsPath, 'utf8')
      assert.ok(raw1.startsWith('# Repo Guidelines\r\n\r\nKeep commits clean.\r\n\r\n<!-- flowdeck:rules:start v1 -->\r\n'))

      // Idempotent second write -> unchanged
      const w2 = await writeRules(ws, { smartRouting: true })
      assert.equal(w2.ok, true)
      assert.equal(w2.action, 'unchanged')
      assert.equal(w2.changed, false)

      // 3. Flipping smartRouting to false detects `outdated_smart_routing` and syncs to zero-routing OFF block
      const stOff = await getRulesStatus(ws, { smartRouting: false })
      assert.equal(stOff.ok, true)
      assert.equal(stOff.status, 'outdated_smart_routing')

      const wOff = await writeRules(ws, { smartRouting: false })
      assert.equal(wOff.ok, true)
      assert.equal(wOff.action, 'updated')
      const rawOff = await fs.readFile(agentsPath, 'utf8')
      assert.doesNotMatch(rawOff, SMART_ROUTING_OFF_FORBIDDEN_RE)
      assert.ok(rawOff.startsWith(userDoc))

      // 4. Removing FlowDeck block restores exact original user document
      const rem = await removeRules(ws)
      assert.equal(rem.ok, true)
      assert.equal(rem.action, 'removed')
      assert.equal(await fs.readFile(agentsPath, 'utf8'), userDoc)
    } finally {
      await fs.rm(ws, { recursive: true, force: true })
    }
  })

  test('atomically migrates legacy team-agent-router:rules block and supports clean removal', async () => {
    const ws = await makeTempDir('flowdeck-rules-legacy-')
    try {
      const agentsPath = path.join(ws, RULES_FILE_NAME)
      const legacyDoc = [
        '# Team Repo',
        '',
        LEGACY_TAR_RULES_START_MARKER,
        '## Team Agent Router (Orca)',
        '- Old TAR rule using `tar_plan_team`.',
        LEGACY_TAR_RULES_END_MARKER,
        '',
        '## Footer Notes',
        'Do not touch me.',
        '',
      ].join('\n')
      await fs.writeFile(agentsPath, legacyDoc, 'utf8')

      // Status detects legacy TAR block
      const st = await getRulesStatus(ws, { smartRouting: true })
      assert.equal(st.ok, true)
      assert.equal(st.status, 'legacy_tar_present')
      assert.equal(st.hasLegacyTarBlock, true)

      // Migrate atomically via RPC helper
      const mig = await handleRulesOptIn({ action: 'migrate_legacy', workspacePath: ws }, { smartRouting: true })
      assert.equal(mig.ok, true)
      assert.equal(mig.status, 'written')
      assert.equal(mig.hasLegacyTarBlock, false)

      const afterMig = await fs.readFile(agentsPath, 'utf8')
      assert.doesNotMatch(afterMig, /team-agent-router:rules/)
      assert.equal((afterMig.match(/flowdeck:rules:start/g) ?? []).length, 1)
      assert.ok(afterMig.includes('# Team Repo'))
      assert.ok(afterMig.includes('## Footer Notes\nDo not touch me.'))

      // Removing a standalone legacy TAR file deletes empty file
      const ws2 = await makeTempDir('flowdeck-rules-legacy-del-')
      try {
        await fs.writeFile(
          path.join(ws2, RULES_FILE_NAME),
          `${LEGACY_TAR_RULES_START_MARKER}\nlegacy\n${LEGACY_TAR_RULES_END_MARKER}\n`,
          'utf8',
        )
        const rem = await removeRules(ws2)
        assert.equal(rem.ok, true)
        assert.equal(rem.action, 'deleted-empty-file')
        await assert.rejects(() => fs.lstat(path.join(ws2, RULES_FILE_NAME)))
      } finally {
        await fs.rm(ws2, { recursive: true, force: true })
      }
    } finally {
      await fs.rm(ws, { recursive: true, force: true })
    }
  })

  test('consolidates when both valid FlowDeck and valid legacy TAR blocks coexist, and supports legacyOnly cleanup', async () => {
    const ws = await makeTempDir('flowdeck-rules-both-')
    try {
      const agentsPath = path.join(ws, RULES_FILE_NAME)
      const bothDoc = [
        '# Header',
        '',
        LEGACY_TAR_RULES_START_MARKER,
        'old tar content',
        LEGACY_TAR_RULES_END_MARKER,
        '',
        getRulesSnippet({ smartRouting: false }),
        '',
        '# Footer',
        '',
      ].join('\n')
      await fs.writeFile(agentsPath, bothDoc, 'utf8')

      assert.equal(parseRulesMarkers(bothDoc).kind, 'both')

      // legacyOnly removal keeps FlowDeck block intact
      const remLegacy = await removeRules(ws, { legacyOnly: true })
      assert.equal(remLegacy.ok, true)
      assert.equal(remLegacy.action, 'removed-legacy')
      const afterLegacyRem = await fs.readFile(agentsPath, 'utf8')
      assert.doesNotMatch(afterLegacyRem, /team-agent-router:rules/)
      assert.ok(afterLegacyRem.includes(FLOWDECK_RULES_START_MARKER))
      assert.ok(afterLegacyRem.includes('# Header'))
      assert.ok(afterLegacyRem.includes('# Footer'))

      // Write on a both-present file consolidates into single FlowDeck block
      await fs.writeFile(agentsPath, bothDoc, 'utf8')
      const consolidated = await writeRules(ws, { smartRouting: true })
      assert.equal(consolidated.ok, true)
      assert.equal(consolidated.action, 'migrated-legacy')
      const afterConsolidate = await fs.readFile(agentsPath, 'utf8')
      assert.doesNotMatch(afterConsolidate, /team-agent-router:rules/)
      assert.equal((afterConsolidate.match(/flowdeck:rules:start/g) ?? []).length, 1)
    } finally {
      await fs.rm(ws, { recursive: true, force: true })
    }
  })

  test('serializes concurrent writeRules/removeRules calls in invocation order without deadlocking', async () => {
    const ws = await makeTempDir('flowdeck-rules-concurrent-')
    const linkParent = await makeTempDir('flowdeck-rules-concurrent-link-')
    try {
      const agentsPath = path.join(ws, RULES_FILE_NAME)

      for (let i = 0; i < 10; i += 1) {
        await fs.writeFile(agentsPath, '# Concurrent Repo\n', 'utf8')
        const [r1, r2, r3] = await Promise.all([
          writeRules(ws, { smartRouting: true }),
          writeRules(ws, { smartRouting: false }),
          writeRules(ws, { smartRouting: true }),
        ])
        assert.equal(r1.ok, true)
        assert.equal(r2.ok, true)
        assert.equal(r3.ok, true)
        assert.equal(r1.action, 'appended', `round ${i}: r1 must run first`)
        assert.equal(r2.action, 'updated', `round ${i}: r2 must run second`)
        assert.equal(r3.action, 'updated', `round ${i}: r3 must run third`)

        const finalRaw = await fs.readFile(agentsPath, 'utf8')
        assert.equal((finalRaw.match(/flowdeck:rules:start/g) ?? []).length, 1)
        assert.ok(finalRaw.includes('flowdeck_routing(action="cooldown_set")'))
        assert.ok(finalRaw.startsWith('# Concurrent Repo\n'))
      }

      // Deterministic ON -> OFF order and write -> remove order
      await fs.writeFile(agentsPath, '# Concurrent Repo\n', 'utf8')
      const [onRes, offRes] = await Promise.all([
        writeRules(ws, { smartRouting: true }),
        writeRules(ws, { smartRouting: false }),
      ])
      assert.equal(onRes.action, 'appended')
      assert.equal(offRes.action, 'updated')
      const offRaw = await fs.readFile(agentsPath, 'utf8')
      assert.equal((offRaw.match(/flowdeck:rules:start/g) ?? []).length, 1)
      assert.doesNotMatch(offRaw, SMART_ROUTING_OFF_FORBIDDEN_RE)

      await fs.writeFile(agentsPath, '# Concurrent Repo\n', 'utf8')
      const [writeRes, remRes] = await Promise.all([
        writeRules(ws, { smartRouting: true }),
        removeRules(ws),
      ])
      assert.equal(writeRes.action, 'appended')
      assert.equal(remRes.action, 'removed')
      assert.equal(await fs.readFile(agentsPath, 'utf8'), '# Concurrent Repo\n')

      // Symlink parent dir concurrent with canonical path must never deadlock or corrupt AGENTS.md
      const realRepo = path.join(ws, 'repo')
      await fs.mkdir(realRepo, { recursive: true })
      const realRepoAgents = path.join(realRepo, RULES_FILE_NAME)
      const linkAlias = path.join(linkParent, 'alias')
      await fs.symlink(ws, linkAlias)
      const linkRepo = path.join(linkAlias, 'repo')
      await fs.writeFile(realRepoAgents, '# Symlink Repo\n', 'utf8')
      const aliasResults = await Promise.all([
        writeRules(linkRepo, { smartRouting: true }),
        writeRules(realRepo, { smartRouting: false }),
        writeRules(linkRepo, { smartRouting: true }),
      ])
      assert.ok(aliasResults.every((r) => r.ok), JSON.stringify(aliasResults))
      const aliasRaw = await fs.readFile(realRepoAgents, 'utf8')
      assert.equal((aliasRaw.match(/flowdeck:rules:start/g) ?? []).length, 1)
      assert.ok(aliasRaw.startsWith('# Symlink Repo\n'))
    } finally {
      await fs.rm(linkParent, { recursive: true, force: true })
      await fs.rm(ws, { recursive: true, force: true })
    }
  })
})

describe('rules-opt-in: strict malformed-marker & symlink hard refusal', () => {
  test('refuses all malformed marker variants with zero bytes modified on disk', async () => {
    const malformedCases = [
      // Unpaired FlowDeck start
      `${FLOWDECK_RULES_START_MARKER}\norphan\n`,
      // Unpaired legacy TAR end
      `hello\n${LEGACY_TAR_RULES_END_MARKER}\n`,
      // Reversed markers
      `${FLOWDECK_RULES_END_MARKER}\nreversed\n${FLOWDECK_RULES_START_MARKER}\n`,
      // Duplicate FlowDeck blocks
      `${FLOWDECK_RULES_START_MARKER}\na\n${FLOWDECK_RULES_END_MARKER}\n${FLOWDECK_RULES_START_MARKER}\nb\n${FLOWDECK_RULES_END_MARKER}\n`,
      // Corrupted / unclosed tag
      '<!-- flowdeck:rules:start v1 \nbroken\n',
      // Overlapping FlowDeck and legacy TAR markers
      `${FLOWDECK_RULES_START_MARKER}\n${LEGACY_TAR_RULES_START_MARKER}\n${FLOWDECK_RULES_END_MARKER}\n${LEGACY_TAR_RULES_END_MARKER}\n`,
    ]

    for (const [idx, raw] of malformedCases.entries()) {
      const ws = await makeTempDir(`flowdeck-rules-bad-${idx}-`)
      try {
        const agentsPath = path.join(ws, RULES_FILE_NAME)
        await fs.writeFile(agentsPath, raw, 'utf8')

        const st = await getRulesStatus(ws)
        assert.equal(st.ok, false)
        assert.equal(st.status, 'malformed')
        assert.equal(st.errorCode, 'MALFORMED_MARKERS')

        const w = await writeRules(ws)
        assert.equal(w.ok, false)
        assert.equal(w.action, 'refused')
        assert.equal(w.changed, false)
        assert.equal(await fs.readFile(agentsPath, 'utf8'), raw, `write mutated malformed case #${idx}`)

        const r = await removeRules(ws)
        assert.equal(r.ok, false)
        assert.equal(r.action, 'refused')
        assert.equal(r.changed, false)
        assert.equal(await fs.readFile(agentsPath, 'utf8'), raw, `remove mutated malformed case #${idx}`)
      } finally {
        await fs.rm(ws, { recursive: true, force: true })
      }
    }
  })

  test('refuses symlink AGENTS.md without touching target file', async () => {
    const tmp = await makeTempDir('flowdeck-rules-symlink-')
    try {
      const ws = path.join(tmp, 'ws')
      const outside = path.join(tmp, 'outside.md')
      await fs.mkdir(ws, { recursive: true })
      await fs.writeFile(outside, '# Outside secret\n', 'utf8')
      await fs.symlink(outside, path.join(ws, RULES_FILE_NAME))

      const st = await getRulesStatus(ws)
      assert.equal(st.ok, false)
      assert.equal(st.errorCode, 'SYMLINK_NOT_ALLOWED')

      const w = await writeRules(ws)
      assert.equal(w.ok, false)
      assert.equal(w.errorCode, 'SYMLINK_NOT_ALLOWED')
      assert.equal(await fs.readFile(outside, 'utf8'), '# Outside secret\n')
    } finally {
      await fs.rm(tmp, { recursive: true, force: true })
    }
  })
})
