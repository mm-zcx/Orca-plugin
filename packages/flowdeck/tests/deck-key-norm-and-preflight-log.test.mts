// Unit tests for Ticket #183:
//   1. Leading `#` normalization across issue-get / issue-patch / map-snapshot / map-link
//      (including parentKey, blockedBy, batch edges, bare `#` rejection, and `#w3-1` slug preservation).
//   2. `preflight.gate` resident info-level registration, downgrade from warn -> info across
//      github / gitlab / gitea, 5-minute cooldown throttling per room/workspace/gate,
//      cooldown reset on `emitReadDegraded(..., 'preflight', ...)`, and warn `read.degraded` intact.
import assert from 'node:assert/strict'
import { describe, test } from 'node:test'

import { normalizeIssueKey } from '../src/engine/deck/rules/issue-key.ts'
import { createDeckIssueGet } from '../src/engine/deck/tools/issue-get.ts'
import { createDeckIssuePatch } from '../src/engine/deck/tools/issue-patch.ts'
import { createDeckMapLink } from '../src/engine/deck/tools/map-link.ts'
import { createDeckMapSnapshot } from '../src/engine/deck/tools/map-snapshot.ts'
import {
  PREFLIGHT_GATE_LOG_COOLDOWN_MS,
  resetPreflightGateCooldown,
} from '../src/engine/tracker/kernel/log-emit.ts'
import {
  emitPreflightGatePass as emitGiteaPreflightGatePass,
  emitReadDegraded as emitGiteaReadDegraded,
} from '../src/engine/tracker/rooms/gitea/support/read-log.ts'
import {
  emitPreflightGatePass as emitGithubPreflightGatePass,
  emitReadDegraded as emitGithubReadDegraded,
} from '../src/engine/tracker/rooms/github/support/read-log.ts'
import {
  emitPreflightGatePass as emitGitlabPreflightGatePass,
  emitReadDegraded as emitGitlabReadDegraded,
} from '../src/engine/tracker/rooms/gitlab/support/read-log.ts'
import { LOG_EVENT_LIST } from '../src/shared/log-event-list.ts'

interface FakeIssue {
  key: string
  title: string
  state: 'open' | 'closed'
  body: string
  labels: string[]
  assignees: string[]
  parentKey: string | null
  blockedBy: Array<{ key: string }>
  comments: Array<{ body: string }>
}

interface CallLogEntry {
  op: string
  args: unknown[]
}

function makeDeckHarness() {
  const store = new Map<string, FakeIssue>()
  const calls: CallLogEntry[] = []

  const seed = (key: string, overrides: Partial<FakeIssue> = {}) => {
    const issue: FakeIssue = {
      key,
      title: `Ticket ${key}`,
      state: 'open',
      body: `Body for ${key}`,
      labels: ['wayfinder:task'],
      assignees: [],
      parentKey: null,
      blockedBy: [],
      comments: [],
      ...overrides,
    }
    store.set(key, issue)
    return issue
  }

  seed('10', { title: 'Map 10', labels: ['wayfinder:map'] })
  seed('20', { title: 'Blocker 20', parentKey: '10' })
  seed('21', { title: 'Blocker 21', parentKey: '10' })
  seed('176', { title: 'Issue 176', parentKey: '10', blockedBy: [{ key: '20' }] })
  seed('w3-1', { title: 'Slug w3-1', parentKey: '10' })

  const tracker = {
    async get(_repo: unknown, key: string) {
      calls.push({ op: 'get', args: [key] })
      const hit = store.get(key)
      if (!hit) return { ok: false, error: { kind: 'not-found', message: `missing ${key}` } }
      return { ok: true, data: structuredClone(hit) }
    },
    async list(_repo: unknown, filter?: { parentKey?: string }) {
      calls.push({ op: 'list', args: [filter ?? {}] })
      const rows = [...store.values()].filter((it) => {
        if (filter?.parentKey !== undefined) return it.parentKey === filter.parentKey
        return true
      })
      return { ok: true, data: rows.map((it) => structuredClone(it)) }
    },
    async getDependencies(_repo: unknown, key: string) {
      calls.push({ op: 'getDependencies', args: [key] })
      const hit = store.get(key)
      if (!hit) return { ok: false, error: { kind: 'not-found', message: `missing ${key}` } }
      return { ok: true, data: { blockedBy: hit.blockedBy.map((b) => ({ key: b.key })), blocking: [] } }
    },
    async comment(_repo: unknown, key: string, body: string) {
      calls.push({ op: 'comment', args: [key, body] })
      const hit = store.get(key)
      if (!hit) return { ok: false, error: { kind: 'not-found', message: `missing ${key}` } }
      hit.comments.push({ body })
      return { ok: true, data: { ok: true } }
    },
    async setParent(_repo: unknown, key: string, parentKey: string) {
      calls.push({ op: 'setParent', args: [key, parentKey] })
      const hit = store.get(key)
      if (!hit) return { ok: false, error: { kind: 'not-found', message: `missing ${key}` } }
      hit.parentKey = parentKey
      return { ok: true, data: structuredClone(hit) }
    },
    async setBlockedBy(_repo: unknown, key: string, targets: string[]) {
      calls.push({ op: 'setBlockedBy', args: [key, [...targets]] })
      const hit = store.get(key)
      if (!hit) return { ok: false, error: { kind: 'not-found', message: `missing ${key}` } }
      hit.blockedBy = targets.map((t) => ({ key: t }))
      return { ok: true, data: structuredClone(hit) }
    },
    async update(_repo: unknown, key: string, patch: Record<string, unknown>) {
      calls.push({ op: 'update', args: [key, patch] })
      const hit = store.get(key)
      if (!hit) return { ok: false, error: { kind: 'not-found', message: `missing ${key}` } }
      if (typeof patch.title === 'string') hit.title = patch.title
      if (typeof patch.body === 'string') hit.body = patch.body
      return { ok: true, data: structuredClone(hit) }
    },
    async close(_repo: unknown, key: string) {
      calls.push({ op: 'close', args: [key] })
      const hit = store.get(key)
      if (!hit) return { ok: false, error: { kind: 'not-found', message: `missing ${key}` } }
      hit.state = 'closed'
      return { ok: true, data: structuredClone(hit) }
    },
  }

  const deps = {
    decideBackend: async () => ({
      backendId: 'fake',
      source: 'explicit',
      ref: { backend: 'fake', refId: 'fake/repo', name: 'fake/repo', url: '' },
    }),
    registry: {
      has: (id: string) => id === 'fake',
      get: (id: string) => (id === 'fake' ? tracker : null),
      describe: () => ({ backend: 'fake', refId: 'fake/repo', name: 'fake/repo', url: '' }),
      modules: () => [{ id: 'fake', budget: { kind: 'off-network' } }],
    },
    admit: async () => ({ allowed: true, reason: 'off-network' }),
    accountPort: async () => undefined,
    estimate: (tool: string) => ({
      tool,
      tickets: 0,
      edges: 0,
      patches: 0,
      reads: 1,
      points: 1,
      requests: 1,
      withinCallCap: true,
      overCallCap: '',
      withinHourCap: true,
      shards: 1,
      perShard: 1,
      text: '',
    }),
  }

  const exec = { cwd: '/tmp/w3-3-fake-ws', session: { id: 'sess-w3-3', cwd: '/tmp/w3-3-fake-ws' } }
  return { store, calls, deps, exec }
}

describe('normalizeIssueKey helper', () => {
  test('strips whitespace and leading # while preserving non-numeric slugs', () => {
    assert.equal(normalizeIssueKey('#176'), '176')
    assert.equal(normalizeIssueKey('###176'), '176')
    assert.equal(normalizeIssueKey('  # 176  '), '176')
    assert.equal(normalizeIssueKey('#w3-1'), 'w3-1')
    assert.equal(normalizeIssueKey('##demo/01-task'), 'demo/01-task')
    assert.equal(normalizeIssueKey(176), '176')
    assert.equal(normalizeIssueKey('#'), '')
    assert.equal(normalizeIssueKey('###'), '')
    assert.equal(normalizeIssueKey('   '), '')
    assert.equal(normalizeIssueKey(null), '')
    assert.equal(normalizeIssueKey(undefined), '')
  })
})

describe('deck tools leading-# normalization', () => {
  test('issue-get / issue-patch / map-snapshot treat "#176" identically to "176" and reject bare "#"', async () => {
    const h = makeDeckHarness()
    const issueGet = createDeckIssueGet(h.deps)
    const issuePatch = createDeckIssuePatch(h.deps)
    const mapSnapshot = createDeckMapSnapshot(h.deps)

    for (const [name, tool, extra] of [
      ['issue-get', issueGet, {}],
      ['issue-patch', issuePatch, { comment: 'hi' }],
      ['map-snapshot', mapSnapshot, {}],
    ] as const) {
      for (const bad of ['#', '###', '   ']) {
        h.calls.length = 0
        const res = (await tool.run(h.exec, { key: bad, ...extra })) as { status: string; reason?: string }
        assert.equal(res.status, 'unsupported', `${name} must reject ${JSON.stringify(bad)}`)
        assert.equal(res.reason, 'bad-args', `${name} must report bad-args for ${JSON.stringify(bad)}`)
        assert.equal(h.calls.length, 0, `${name} must not call backend for ${JSON.stringify(bad)}`)
      }
    }

    h.calls.length = 0
    const getPlain = (await issueGet.run(h.exec, { key: '176' })) as { status: string; text: string; data: unknown }
    const callsPlain = h.calls.splice(0)
    const getHash = (await issueGet.run(h.exec, { key: '#176' })) as { status: string; text: string; data: unknown }
    const callsHash = h.calls.splice(0)
    assert.equal(getPlain.status, 'ok')
    assert.equal(getHash.status, 'ok')
    assert.deepEqual(callsHash, callsPlain)
    assert.equal(getHash.text, getPlain.text)
    assert.deepEqual(getHash.data, getPlain.data)

    const getSlug = (await issueGet.run(h.exec, { key: '#w3-1' })) as { status: string; data: { ticket: { key: string } } }
    assert.equal(getSlug.status, 'ok')
    assert.equal(getSlug.data.ticket.key, 'w3-1')

    h.calls.length = 0
    const patchPlain = (await issuePatch.run(h.exec, { key: '176', comment: 'same' })) as { status: string; text: string; touched: string[] }
    const patchCallsPlain = h.calls.splice(0)
    const patchHash = (await issuePatch.run(h.exec, { key: '#176', comment: 'same' })) as { status: string; text: string; touched: string[] }
    const patchCallsHash = h.calls.splice(0)
    assert.equal(patchPlain.status, 'ok')
    assert.equal(patchHash.status, 'ok')
    assert.deepEqual(patchCallsHash, patchCallsPlain)
    assert.deepEqual(patchHash.touched, ['176'])
    assert.equal(patchHash.text, patchPlain.text)

    h.calls.length = 0
    const snapPlain = (await mapSnapshot.run(h.exec, { key: '10' })) as { status: string; text: string; data: unknown }
    const snapCallsPlain = h.calls.splice(0)
    const snapHash = (await mapSnapshot.run(h.exec, { key: '#10' })) as { status: string; text: string; data: unknown }
    const snapCallsHash = h.calls.splice(0)
    assert.equal(snapPlain.status, 'ok')
    assert.equal(snapHash.status, 'ok')
    assert.deepEqual(snapCallsHash, snapCallsPlain)
    assert.equal(snapHash.text, snapPlain.text)
    assert.deepEqual(snapHash.data, snapPlain.data)
  })

  test('map-link normalizes key, parentKey, blockedBy, deduplicates, and merges batch edges', async () => {
    const h = makeDeckHarness()
    const mapLink = createDeckMapLink(h.deps)

    const bad = (await mapLink.run(h.exec, { key: '#', parentKey: '#10' })) as { status: string; reason?: string }
    assert.equal(bad.status, 'unsupported')
    assert.equal(bad.reason, 'bad-args')
    assert.equal(h.calls.length, 0)

    const singlePlain = (await mapLink.run(h.exec, {
      key: '176',
      parentKey: '10',
      blockedBy: ['20', '21'],
    })) as { status: string; text: string; data: { jobs: unknown; done: number }; items: unknown[] }
    const singlePlainCalls = h.calls.splice(0)

    const singleHash = (await mapLink.run(h.exec, {
      key: '#176',
      parentKey: '#10',
      blockedBy: ['#20', '##21'],
    })) as { status: string; text: string; data: { jobs: unknown; done: number }; items: unknown[] }
    const singleHashCalls = h.calls.splice(0)

    assert.equal(singlePlain.status, 'ok')
    assert.equal(singleHash.status, 'ok')
    assert.equal(singleHash.data.done, singlePlain.data.done)
    assert.deepEqual(singleHash.data.jobs, singlePlain.data.jobs)
    assert.equal(singleHash.text, singlePlain.text)
    assert.deepEqual(singleHash.items, singlePlain.items)
    assert.deepEqual(singleHashCalls, singlePlainCalls)

    // Duplicate "#20" + "20" deduplicates to ["20", "21"] in the backend setBlockedBy call
    const dedup = (await mapLink.run(h.exec, {
      key: '#176',
      blockedBy: ['#20', '20', '##21'],
    })) as { status: string }
    const dedupSetCalls = h.calls.splice(0).filter((c) => c.op === 'setBlockedBy')
    assert.equal(dedup.status, 'ok')
    assert.deepEqual(dedupSetCalls, [{ op: 'setBlockedBy', args: ['176', ['20', '21']] }])

    // Batch edges merging "#176" and "176" into one key group, plus slug "#w3-1"
    const batch = (await mapLink.run(h.exec, {
      edges: [
        { key: '#176', parentKey: '#10' },
        { key: '176', blockedBy: ['#21'] },
        { key: '#w3-1', parentKey: '#10', blockedBy: ['#20'] },
      ],
    })) as { status: string; data: { done: number; jobs: Array<{ key: string; parentKey?: string; blockedBy?: string[] }> } }
    assert.equal(batch.status, 'ok')
    assert.equal(batch.data.done, 4)
    assert.deepEqual(batch.data.jobs, [
      { key: '176', parentKey: '10' },
      { key: '176', blockedBy: ['21'] },
      { key: 'w3-1', parentKey: '10', blockedBy: ['20'] },
    ])
    assert.deepEqual(h.store.get('176')?.blockedBy, [{ key: '21' }])
    assert.deepEqual(h.store.get('w3-1')?.blockedBy, [{ key: '20' }])

    // Batch item whose key becomes empty after stripping `#` fails cleanly as empty key
    const batchBad = (await mapLink.run(h.exec, {
      edges: [{ key: '#', parentKey: '#10' }],
    })) as { status: string; items: Array<{ key: string; status: string }> }
    assert.equal(batchBad.status, 'unsupported')
    assert.equal(batchBad.items[0]?.key, '')
    assert.equal(batchBad.items[0]?.status, 'failed')
  })
})

describe('preflight.gate resident info downgrade and cooldown throttling', () => {
  test('LOG_EVENT_LIST registers preflight.gate as info-level resident event', () => {
    const entry = LOG_EVENT_LIST.events['preflight.gate']
    assert.ok(entry, 'preflight.gate must be registered in LOG_EVENT_LIST.events')
    assert.equal(entry.level, 'info')
    assert.equal(entry.kind, 'resident')
    assert.deepEqual(entry.fields, ['gate', 'reason', 'latencyMs', 'opId'])
    assert.ok(typeof entry.guard === 'string' && entry.guard.length > 0)
  })

  for (const room of [
    { name: 'github', pass: emitGithubPreflightGatePass, degraded: emitGithubReadDegraded },
    { name: 'gitlab', pass: emitGitlabPreflightGatePass, degraded: emitGitlabReadDegraded },
    { name: 'gitea', pass: emitGiteaPreflightGatePass, degraded: emitGiteaReadDegraded },
  ] as const) {
    test(`${room.name}: emits info, throttles duplicates, isolates gate/cwd/room, resets on preflight failure`, () => {
      const realNow = Date.now
      let now = 1_700_000_000_000
      Date.now = () => now

      const events: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
      const makeCtx = (cwd: string, opId: string) => ({
        cwd,
        opId,
        logEvent(level: string, event: string, fields: Record<string, unknown>) {
          events.push({ level, event, fields })
        },
        isEnabled: () => false,
      }) as never

      const wsA = `/tmp/preflight-ws-a-${room.name}`
      const wsB = `/tmp/preflight-ws-b-${room.name}`
      const ctxA = makeCtx(wsA, 'op-1')
      const ctxB = makeCtx(wsB, 'op-2')

      try {
        resetPreflightGateCooldown(room.name, ctxA)
        resetPreflightGateCooldown(room.name, ctxB)

        // Invalid gate & missing logEvent must neither emit nor consume cooldown
        room.pass(ctxA, 99, 5)
        room.pass({ cwd: wsA } as never, 1, 5)
        assert.equal(events.length, 0)

        // First pass emits at level: "info" (never "warn")
        room.pass(ctxA, 1, 12.9)
        assert.equal(events.length, 1)
        assert.equal(events[0].level, 'info')
        assert.equal(events[0].event, 'preflight.gate')
        assert.deepEqual(events[0].fields, { gate: 1, reason: 'ok', latencyMs: 12, opId: 'op-1' })

        // Repeated 45s polling within 5-minute cooldown is throttled
        now += 45_000
        room.pass(ctxA, 1, 15)
        now += PREFLIGHT_GATE_LOG_COOLDOWN_MS - 45_001
        room.pass(ctxA, 1, 18)
        assert.equal(events.length, 1)

        // Different gate and different workspace emit independently
        room.pass(ctxA, 2, 7)
        room.pass(ctxB, 1, 9)
        assert.equal(events.length, 3)
        assert.equal(events[1].level, 'info')
        assert.equal(events[1].fields.gate, 2)
        assert.equal(events[2].level, 'info')
        assert.equal(events[2].fields.opId, 'op-2')

        // Once cooldown expires, gate 1 emits again at level: "info"
        now += 1
        room.pass(ctxA, 1, 20)
        assert.equal(events.length, 4)
        assert.equal(events[3].level, 'info')
        assert.equal(events[3].fields.gate, 1)

        // Non-preflight read.degraded stays warn and does NOT reset preflight cooldown
        room.degraded(ctxA, 'list', 'list:transport', 33)
        assert.equal(events.length, 5)
        assert.equal(events[4].level, 'warn')
        assert.equal(events[4].event, 'read.degraded')
        room.pass(ctxA, 1, 21)
        assert.equal(events.length, 5)

        // Preflight read.degraded emits warn AND resets cooldown so recovery logs immediately
        room.degraded(ctxA, 'preflight', 'preflight:api', 44)
        assert.equal(events.length, 6)
        assert.equal(events[5].level, 'warn')
        assert.equal(events[5].event, 'read.degraded')
        assert.equal(events[5].fields.op, 'preflight')
        room.pass(ctxA, 1, 11)
        assert.equal(events.length, 7)
        assert.equal(events[6].level, 'info')
        assert.equal(events[6].event, 'preflight.gate')
        assert.equal(events[6].fields.gate, 1)

        assert.equal(
          events.filter((e) => e.event === 'preflight.gate').every((e) => e.level === 'info'),
          true,
          `${room.name}: preflight.gate must never emit at warn`,
        )
      } finally {
        Date.now = realNow
        resetPreflightGateCooldown(room.name, ctxA)
        resetPreflightGateCooldown(room.name, ctxB)
      }
    })
  }

  test('room isolation: github / gitlab / gitea do not throttle each other on the same cwd and gate', () => {
    const sharedCwd = '/tmp/preflight-ws-shared-rooms'
    const events: Array<{ level: string; event: string; fields: Record<string, unknown> }> = []
    const ctx = {
      cwd: sharedCwd,
      opId: 'op-shared',
      logEvent(level: string, event: string, fields: Record<string, unknown>) {
        events.push({ level, event, fields })
      },
      isEnabled: () => false,
    } as never
    try {
      resetPreflightGateCooldown('github', ctx)
      resetPreflightGateCooldown('gitlab', ctx)
      resetPreflightGateCooldown('gitea', ctx)
      emitGithubPreflightGatePass(ctx, 1, 5)
      emitGitlabPreflightGatePass(ctx, 1, 6)
      emitGiteaPreflightGatePass(ctx, 1, 7)
      assert.equal(events.length, 3)
      assert.equal(events.every((e) => e.level === 'info' && e.event === 'preflight.gate'), true)
    } finally {
      resetPreflightGateCooldown('github', ctx)
      resetPreflightGateCooldown('gitlab', ctx)
      resetPreflightGateCooldown('gitea', ctx)
    }
  })
})
