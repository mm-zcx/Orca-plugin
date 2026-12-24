/**
 * plugins/flowdeck/src/__tests__/failure-signals-t2.test.ts —
 *   Spec #161 T2 (§5.5, §5.6):
 *   - Transcript failure-frame normalization (`kind: "error"` and `API Error`-prefixed assistant messages)
 *   - Zhipu (GLM) error code classification (1308/1310 -> usage_limit, 1302/1305 -> rate_limit_429,
 *     1309/1316/1317/1113 -> auth_or_billing) & UTC+8 reset timestamp parsing
 *   - Cooldown window calculation (resetsAt + 30s capped at 24h, 31d for usage_limit,
 *     60m fallback without timestamp,
 *     Agent-level key for 1308/1310, 2/5/15m ladder for 1302, non-expiring auth_or_billing)
 *   - Hard exclusion of `interruption` and `cancellation`
 */
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'

import {
  normalizeTranscriptEntriesForFailureProbe,
  runPassiveStructuredChatProbe,
} from '../passive-cooldown-probe.ts'
import {
  createCooldownStore,
  MAX_COOLDOWN_TTL_MS,
  MAX_PROVIDER_RESET_COOLDOWN_TTL_MS,
  PROVIDER_RESETS_AT_JITTER_MS,
  USAGE_LIMIT_FALLBACK_TTL_MS,
} from '../routing/cooldown-store.ts'
import {
  classifyFailureForCooldown,
  parseGlmQuotaSignal,
  parseGlmResetTimeMs,
} from '../routing/failover-classifier.ts'

const REAL_GLM_1308_TEXT =
  'API Error: Request rejected (429) · [1308][已达到 5 小时的使用上限。您的限额将在 2026-12-14 00:40:45 重置。][20261213211045abc123]'
const EXPECTED_1308_RESET_MS = Date.parse('2026-12-14T00:40:45+08:00')
// 3 hours before reset time (Asia/Shanghai 2026-12-13 21:40:45)
const BASE_NOW_MS = EXPECTED_1308_RESET_MS - 3 * 60 * 60 * 1000

function makeProbeHarness(params: {
  entries: readonly unknown[]
  outcome?: string
  now: () => number
  dataDir: string
  sessionId?: string
  model?: string
}) {
  const store = createCooldownStore({ dataDir: params.dataDir, now: params.now })
  const sid = params.sessionId ?? 'sess-glm-1'
  const paneKey = `structured-agent-session-${sid}:pane1`
  const run = () =>
    runPassiveStructuredChatProbe({
      payload: {
        paneKey,
        mainAgent: { outcome: params.outcome ?? 'failure' },
      },
      isSmartRoutingEffective: () => true,
      listLocalAgents: async () => ({
        ok: true,
        agents: [
          {
            hostId: 'local',
            kind: 'chat',
            paneKey,
            orcaSessionId: sid,
            agent: 'claude',
            model: params.model ?? 'claude-opus-4-7',
          },
        ],
      }),
      listActiveWorkers: async () => ({ ok: true, workers: [] }),
      readWorkerTranscript: async () => ({ ok: true, entries: [] }),
      readChatTranscript: async () => ({
        ok: true,
        entries: params.entries,
        messages: params.entries,
      }),
      recordCooldown: (args) => store.setCooldown(args),
    })
  return { store, run }
}

describe('T2 failure signals: transcript normalization, Zhipu codes, and reset-time cooldown', () => {
  test('parses Zhipu error codes and UTC+8 reset timestamps accurately', () => {
    assert.equal(parseGlmResetTimeMs(REAL_GLM_1308_TEXT), EXPECTED_1308_RESET_MS)
    assert.equal(
      parseGlmResetTimeMs('已达到 5 小时使用上限，主账号余额不足。限额将在 2026-12-14 00:40:45 重置。'),
      EXPECTED_1308_RESET_MS,
    )
    assert.equal(parseGlmResetTimeMs('已达到 5 小时的使用上限。'), null)

    const sig1308 = parseGlmQuotaSignal(REAL_GLM_1308_TEXT)
    assert.deepEqual(sig1308, {
      code: '1308',
      reasonKind: 'usage_limit',
      isBillingExhaustion: false,
      resetsAtMs: EXPECTED_1308_RESET_MS,
    })

    const sig1310 = parseGlmQuotaSignal(
      'API Error: Request rejected (429) · [1310][您已达到每周使用上限，您的限额将在 2026-12-20 00:00:00 重置][req_1310]',
    )
    assert.equal(sig1310?.reasonKind, 'usage_limit')
    assert.equal(sig1310?.resetsAtMs, Date.parse('2026-12-20T00:00:00+08:00'))

    for (const code of ['1302', '1305']) {
      const sig = parseGlmQuotaSignal(`API Error: Request rejected (429) · [${code}][频率或过载限制][req_${code}]`)
      assert.equal(sig?.reasonKind, 'rate_limit_429')
      assert.equal(sig?.isBillingExhaustion, false)
    }

    for (const code of ['1309', '1316', '1317', '1113']) {
      const sig = parseGlmQuotaSignal(`API Error: Request rejected (429) · [${code}][套餐或余额异常][req_${code}]`)
      assert.equal(sig?.reasonKind, 'auth_or_billing')
      assert.equal(sig?.isBillingExhaustion, true)
    }
  })

  test('recognizes real-shape 1308 in kind:"error" entry as agent-level usage_limit cooled to resetsAt + 30s', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t2-err-'))
    try {
      const entries = [
        { kind: 'message', role: 'user', text: '继续下一批票' },
        { kind: 'message', role: 'assistant', text: '正在检查工作树状态。' },
        { kind: 'error', text: REAL_GLM_1308_TEXT },
      ]
      const { store, run } = makeProbeHarness({
        entries,
        now: () => BASE_NOW_MS,
        dataDir: tmpDir,
        sessionId: 'sess-1308-error',
        model: 'claude-opus-4-7',
      })
      const res = await run()
      assert.equal(res.probed, true)
      assert.equal(res.applied, true)
      assert.equal(res.entry?.reasonKind, 'usage_limit')
      assert.equal(res.entry?.scope, 'agent')
      assert.equal(res.entry?.key, 'agent:claude')
      assert.equal(res.entry?.model, null)
      assert.equal(res.entry?.resetsAtSource, 'provider')
      assert.equal(res.entry?.expiresAt, EXPECTED_1308_RESET_MS + PROVIDER_RESETS_AT_JITTER_MS)

      const snap = await store.getSnapshot()
      assert.equal(snap.activeCount, 1)
      assert.equal(snap.entries[0]?.key, 'agent:claude')
      assert.equal(snap.entries[0]?.expiresAt, EXPECTED_1308_RESET_MS + 30_000)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('recognizes real-shape 1308 in API Error-prefixed assistant message as agent-level usage_limit cooled to resetsAt + 30s', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t2-asst-'))
    try {
      const entries = [
        { kind: 'message', role: 'user', text: '继续下一批票' },
        { kind: 'message', role: 'assistant', text: REAL_GLM_1308_TEXT },
      ]
      const { run } = makeProbeHarness({
        entries,
        now: () => BASE_NOW_MS,
        dataDir: tmpDir,
        sessionId: 'sess-1308-assistant',
        model: 'claude-opus-4-7',
      })
      const res = await run()
      assert.equal(res.probed, true)
      assert.equal(res.applied, true)
      assert.equal(res.entry?.reasonKind, 'usage_limit')
      assert.equal(res.entry?.scope, 'agent')
      assert.equal(res.entry?.key, 'agent:claude')
      assert.equal(res.entry?.resetsAtSource, 'provider')
      assert.equal(res.entry?.expiresAt, EXPECTED_1308_RESET_MS + 30_000)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('handles combined real orca agent read tail (assistant API Error + kind:"error") and ignores non-API-Error prose or stale errors', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t2-tail-'))
    try {
      // Combined real orca agent read shape
      const combined = makeProbeHarness({
        entries: [
          { kind: 'message', role: 'user', text: 'Run checks' },
          { kind: 'message', role: 'assistant', text: REAL_GLM_1308_TEXT },
          { kind: 'error', text: REAL_GLM_1308_TEXT },
        ],
        now: () => BASE_NOW_MS,
        dataDir: tmpDir,
        sessionId: 'sess-combined',
      })
      const combinedRes = await combined.run()
      assert.equal(combinedRes.applied, true)
      assert.equal(combinedRes.entry?.reasonKind, 'usage_limit')
      assert.equal(combinedRes.entry?.expiresAt, EXPECTED_1308_RESET_MS + 30_000)

      // Assistant message mentioning "API Error" mid-sentence must NOT be normalized
      const normalizedProse = normalizeTranscriptEntriesForFailureProbe([
        { kind: 'message', role: 'assistant', text: 'I investigated the API Error in logs.' },
      ])
      assert.equal((normalizedProse[0] as { role?: string }).role, 'assistant')

      // Stale kind:"error" followed by a normal assistant reply must NOT trigger cooldown
      const stale = makeProbeHarness({
        entries: [
          { kind: 'error', text: REAL_GLM_1308_TEXT },
          { kind: 'message', role: 'assistant', text: 'Recovered and completed.' },
        ],
        now: () => BASE_NOW_MS,
        dataDir: tmpDir,
        sessionId: 'sess-stale',
      })
      const staleRes = await stale.run()
      assert.equal(staleRes.probed, true)
      assert.equal(staleRes.applied, false)
      assert.equal(staleRes.skippedReason, 'no_structured_failure')
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('1310 usage_limit cooldown runs to the provider reset time up to 31 days and falls back to 60m when timestamp is missing', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t2-cap-'))
    try {
      let nowMs = BASE_NOW_MS
      const store = createCooldownStore({ dataDir: tmpDir, now: () => nowMs })

      // 1310 weekly limit with reset ~6d3h out -> cooldown runs to reset + 30s (no 24h truncation), Agent-level key
      const weeklyResetMs = Date.parse('2026-12-20T00:40:45+08:00')
      const weeklyRes = await store.setCooldown({
        agent: 'claude',
        model: 'claude-opus-4-7',
        failureKind: 'providerFrame',
        tone: 'error',
        detailText:
          'API Error: Request rejected (429) · [1310][您已达到每周使用上限，您的限额将在 2026-12-20 00:40:45 重置][req_weekly]',
        dispatchId: 'disp-1310',
      })
      assert.equal(weeklyRes.applied, true)
      assert.equal(weeklyRes.entry?.reasonKind, 'usage_limit')
      assert.equal(weeklyRes.entry?.scope, 'agent')
      assert.equal(weeklyRes.entry?.key, 'agent:claude')
      assert.equal(weeklyRes.entry?.resetsAtSource, 'provider')
      assert.equal(weeklyRes.entry?.expiresAt, weeklyResetMs + PROVIDER_RESETS_AT_JITTER_MS)

      // 1310 reset ~40d3h out -> capped at now + 31 days
      await store.clearCooldown({ all: true })
      const farResetMs = Date.parse('2027-01-23T00:40:45+08:00')
      assert.ok(farResetMs - BASE_NOW_MS > MAX_PROVIDER_RESET_COOLDOWN_TTL_MS)
      const farRes = await store.setCooldown({
        agent: 'claude',
        model: 'claude-opus-4-7',
        failureKind: 'providerFrame',
        tone: 'error',
        detailText:
          'API Error: Request rejected (429) · [1310][您已达到每月使用上限，您的限额将在 2027-01-23 00:40:45 重置][req_monthly]',
        dispatchId: 'disp-1310-far',
      })
      assert.equal(farRes.applied, true)
      assert.equal(farRes.entry?.reasonKind, 'usage_limit')
      assert.equal(farRes.entry?.resetsAtSource, 'provider')
      assert.equal(farRes.entry?.expiresAt, nowMs + MAX_PROVIDER_RESET_COOLDOWN_TTL_MS)

      // 1310 reset ~2h out -> unchanged, still reset + 30s (under the 24h cap)
      await store.clearCooldown({ all: true })
      const shortResetMs = Date.parse('2026-12-13T23:40:45+08:00')
      const shortRes = await store.setCooldown({
        agent: 'claude',
        model: 'claude-opus-4-7',
        failureKind: 'providerFrame',
        tone: 'error',
        detailText:
          'API Error: Request rejected (429) · [1310][您已达到 5 小时的使用上限，您的限额将在 2026-12-13 23:40:45 重置][req_1310_short]',
        dispatchId: 'disp-1310-short',
      })
      assert.equal(shortRes.applied, true)
      assert.equal(shortRes.entry?.resetsAtSource, 'provider')
      assert.equal(shortRes.entry?.expiresAt, shortResetMs + PROVIDER_RESETS_AT_JITTER_MS)
      assert.ok(shortRes.entry && shortRes.entry.expiresAt !== null && shortRes.entry.expiresAt < nowMs + MAX_COOLDOWN_TTL_MS)

      // 1308 without reset timestamp -> 60 minutes fallback
      await store.clearCooldown({ all: true })
      const noTsRes = await store.setCooldown({
        agent: 'claude',
        model: 'claude-opus-4-7',
        failureKind: 'providerFrame',
        tone: 'error',
        detailText: 'API Error: Request rejected (429) · [1308][已达到 5 小时的使用上限。][req_nots]',
        dispatchId: 'disp-1308-nots',
      })
      assert.equal(noTsRes.applied, true)
      assert.equal(noTsRes.entry?.reasonKind, 'usage_limit')
      assert.equal(noTsRes.entry?.key, 'agent:claude')
      assert.equal(noTsRes.entry?.lastTtlMs, USAGE_LIMIT_FALLBACK_TTL_MS)
      assert.equal(noTsRes.entry?.expiresAt, nowMs + 60 * 60 * 1000)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('keeps 1302 and 1305 on the 2m -> 5m -> 15m rate_limit_429 backoff ladder', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t2-1302-'))
    try {
      let nowMs = BASE_NOW_MS
      const store = createCooldownStore({ dataDir: tmpDir, now: () => nowMs })

      const hit1 = await store.setCooldown({
        agent: 'claude',
        failureKind: 'providerFrame',
        tone: 'error',
        detailText: 'API Error: Request rejected (429) · [1302][您的账户已达到速率限制，请您控制请求频率][req_1]',
        dispatchId: 'disp-1302-1',
      })
      assert.equal(hit1.applied, true)
      assert.equal(hit1.entry?.reasonKind, 'rate_limit_429')
      assert.equal(hit1.entry?.resetsAtSource, 'backoff')
      assert.equal(hit1.entry?.lastTtlMs, 2 * 60 * 1000)

      nowMs += 20_000
      const hit2 = await store.setCooldown({
        agent: 'claude',
        failureKind: 'providerFrame',
        tone: 'error',
        detailText: 'API Error: Request rejected (429) · [1302][您的账户已达到速率限制，请您控制请求频率][req_2]',
        dispatchId: 'disp-1302-2',
      })
      assert.equal(hit2.applied, true)
      assert.equal(hit2.entry?.consecutiveHits, 2)
      assert.equal(hit2.entry?.lastTtlMs, 5 * 60 * 1000)

      nowMs += 20_000
      const hit3 = await store.setCooldown({
        agent: 'claude',
        failureKind: 'providerFrame',
        tone: 'error',
        detailText: 'API Error: Request rejected (429) · [1305][该模型当前访问量过大，请您稍后再试][req_3]',
        dispatchId: 'disp-1305-3',
      })
      assert.equal(hit3.applied, true)
      assert.equal(hit3.entry?.reasonKind, 'rate_limit_429')
      assert.equal(hit3.entry?.consecutiveHits, 3)
      assert.equal(hit3.entry?.lastTtlMs, 15 * 60 * 1000)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('classifies 1309/1316/1317/1113 as non-expiring auth_or_billing that requires maintainer handling', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t2-billing-'))
    try {
      const store = createCooldownStore({ dataDir: tmpDir, now: () => BASE_NOW_MS })
      const samples = [
        { code: '1309', text: 'API Error: Request rejected (429) · [1309][GLM Coding Plan 套餐已到期][req_1309]' },
        {
          code: '1316',
          text: 'API Error: Request rejected (429) · [1316][已达到 5 小时使用上限，主账号余额不足。限额将在 2026-12-14 00:40:45 重置。][req_1316]',
        },
        {
          code: '1317',
          text: 'API Error: Request rejected (429) · [1317][已达到 7 天使用上限，主账号余额不足。限额将在 2026-12-20 00:40:45 重置。][req_1317]',
        },
        { code: '1113', text: 'API Error: Request rejected (429) · [1113][您的账户已欠费，请充值后重试][req_1113]' },
      ]

      for (const sample of samples) {
        await store.clearCooldown({ all: true })
        const res = await store.setCooldown({
          agent: 'claude',
          model: 'claude-opus-4-7',
          failureKind: 'providerFrame',
          tone: 'error',
          detailText: sample.text,
          dispatchId: `disp-${sample.code}`,
        })
        assert.equal(res.applied, true, `code ${sample.code} must apply cooldown`)
        assert.equal(res.entry?.reasonKind, 'auth_or_billing', `code ${sample.code} must be auth_or_billing`)
        assert.equal(res.entry?.key, 'agent:claude', `code ${sample.code} must use agent-level key`)
        assert.equal(res.entry?.expiresAt, null, `code ${sample.code} must not auto-expire`)
        assert.equal(res.entry?.evidence?.isBillingExhaustion, true)
      }

      // Must NOT be auto-healed by catalog availability
      const healRes = await store.reconcileWithCatalog({
        probedAt: BASE_NOW_MS,
        source: 'test',
        agents: [
          {
            id: 'claude',
            name: 'Claude',
            isDefault: true,
            available: true,
            unavailableReason: null,
            supportsModel: true,
            models: [],
          },
        ],
      })
      assert.deepEqual(healRes.healed, [])
      assert.equal(healRes.activeCount, 1)
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('does not trigger cooldown for interruption or cancellation outcomes or failure kinds', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-t2-reject-'))
    try {
      // 1. Direct classifier rejection for interruption / cancellation
      const clsInterrupt = classifyFailureForCooldown({ agent: 'claude', failureKind: 'interruption' })
      assert.equal(clsInterrupt.applied, false)
      assert.equal(clsInterrupt.skippedReason, 'uncertain_signal_rejected')

      const clsCancel = classifyFailureForCooldown({ agent: 'claude', failureKind: 'cancellation' })
      assert.equal(clsCancel.applied, false)
      assert.equal(clsCancel.skippedReason, 'business_failure_not_cooldownable')

      // 2. Passive probe Gate 1 rejection when mainAgent.outcome is interruption or cancellation (even with 1308 in transcript)
      for (const outcome of ['interruption', 'cancellation'] as const) {
        const { store, run } = makeProbeHarness({
          entries: [{ kind: 'error', text: REAL_GLM_1308_TEXT }],
          outcome,
          now: () => BASE_NOW_MS,
          dataDir: tmpDir,
          sessionId: `sess-${outcome}`,
        })
        const res = await run()
        assert.equal(res.probed, false, `${outcome} must not probe`)
        assert.equal(res.applied, false, `${outcome} must not apply cooldown`)
        assert.equal(res.skippedReason, 'outcome_not_failure')
        assert.equal((await store.getSnapshot()).activeCount, 0)
      }

      // 3. Uncorroborated interruption / cancellation error frame with outcome: 'failure' must NOT trigger cooldown
      for (const text of ['Turn interrupted by user', 'Request cancelled']) {
        const { store, run } = makeProbeHarness({
          entries: [{ kind: 'error', text }],
          outcome: 'failure',
          now: () => BASE_NOW_MS,
          dataDir: tmpDir,
          sessionId: `sess-frame-${text.length}`,
        })
        const res = await run()
        assert.equal(res.probed, true)
        assert.equal(res.applied, false)
        assert.equal(res.skippedReason, 'uncorroborated_provider_error')
        assert.equal((await store.getSnapshot()).activeCount, 0)
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})
