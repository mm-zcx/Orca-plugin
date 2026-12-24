/**
 * packages/flowdeck/tests/panel-runtime-and-rpc.test.mts
 *
 * Pure Node tests for:
 *   1. Enhanced `ui-runtime.ts`: SVG createElementNS, keyed `patchChildList` focus/IME preservation,
 *      microtask/rAF coalescing, visibility-aware countdown pause/resume, pure Node VNode helpers.
 *   2. Bidirectional chunking (`rpc/chunk.ts`) & `FlowDeckRpcClient` (`rpc/client.ts`)
 *      including >48 KiB UTF-8/emoji round-trip and 300ms `flowdeck.intent.ack` handshake.
 *   3. Static source hygiene audit on `packages/flowdeck/src/panel/**`.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  createRenderScheduler,
  findAllVNodes,
  findByTestId,
  Fragment,
  h,
  patchChildList,
  renderToDom,
  renderToHtml,
  SVG_NS,
  textOfVNode,
  triggerEvent,
} from '../src/panel/ui-runtime.ts'
import { Icon } from '../src/panel/components/Icons.ts'
import {
  CHUNK_THRESHOLD_BYTES,
  decodeOutputIfChunked,
  encodeInputIfLarge,
  splitWireSafe,
  utf8ByteLength,
} from '../src/panel/rpc/chunk.ts'
import {
  createFlowDeckRpcClient,
  FAST_READ_TIMEOUT_MS,
  HOST_BRIDGE_MISSING,
  SLOW_ROUTE_TIMEOUT_MS,
  timeoutMsForRoute,
  WRITE_TIMEOUT_MS,
} from '../src/panel/rpc/client.ts'
import { computeStatusBarSummary, isActiveWorkRouteTicket } from '../src/panel/domain/routing-preview.ts'
import {
  computeWorkRouteUrgencyCounts,
  isActiveWorkRouteTicket as sharedIsActiveWorkRouteTicket,
} from '../src/shared/work-route-urgency.ts'

const TESTS_DIR = path.dirname(fileURLToPath(import.meta.url))
const PANEL_SRC_DIR = path.resolve(TESTS_DIR, '..', 'src', 'panel')

// ---------------------------------------------------------------------------
// Minimal Pure-Node Fake DOM for Testing SVG createElementNS & Keyed Patching
// ---------------------------------------------------------------------------
class FakeNode {
  nodeType: number
  parentNode: FakeElement | null = null
  childNodes: FakeNode[] = []
  nodeValue: string | null = null
  namespaceURI: string | null = null

  constructor(nodeType: number) {
    this.nodeType = nodeType
  }

  get firstChild(): FakeNode | null {
    return this.childNodes[0] ?? null
  }

  get nextSibling(): FakeNode | null {
    if (!this.parentNode) return null
    const idx = this.parentNode.childNodes.indexOf(this)
    return idx >= 0 ? (this.parentNode.childNodes[idx + 1] ?? null) : null
  }
}

class FakeElement extends FakeNode {
  tagName: string
  attributes = new Map<string, string>()
  listeners = new Map<string, Set<EventListener>>()
  className = ''
  value = ''
  selectionStart: number | null = null
  selectionEnd: number | null = null
  focusCalls = 0
  style: Record<string, unknown> = {
    setProperty(k: string, v: string) {
      ;(this as Record<string, unknown>)[k] = v
    },
    removeProperty(k: string) {
      delete (this as Record<string, unknown>)[k]
    },
  }
  private doc: FakeDocument

  constructor(tag: string, ns: string | null, doc: FakeDocument) {
    super(1)
    this.tagName = ns === SVG_NS ? tag : tag.toUpperCase()
    this.namespaceURI = ns
    this.doc = doc
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v)
  }

  removeAttribute(k: string): void {
    this.attributes.delete(k)
  }

  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null
  }

  addEventListener(name: string, fn: EventListener): void {
    let set = this.listeners.get(name)
    if (!set) {
      set = new Set()
      this.listeners.set(name, set)
    }
    set.add(fn)
  }

  removeEventListener(name: string, fn: EventListener): void {
    this.listeners.get(name)?.delete(fn)
  }

  dispatchEvent(name: string): void {
    for (const fn of this.listeners.get(name) || []) {
      fn({ type: name, target: this } as unknown as Event)
    }
  }

  appendChild(child: FakeNode): FakeNode {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    this.childNodes.push(child)
    return child
  }

  insertBefore(child: FakeNode, ref: FakeNode | null): FakeNode {
    if (child.parentNode) child.parentNode.removeChild(child)
    child.parentNode = this
    if (!ref) {
      this.childNodes.push(child)
      return child
    }
    const idx = this.childNodes.indexOf(ref)
    if (idx === -1) this.childNodes.push(child)
    else this.childNodes.splice(idx, 0, child)
    return child
  }

  removeChild(child: FakeNode): FakeNode {
    const idx = this.childNodes.indexOf(child)
    if (idx !== -1) this.childNodes.splice(idx, 1)
    child.parentNode = null
    return child
  }

  contains(target: FakeNode | null): boolean {
    if (!target) return false
    if (target === this) return true
    for (const c of this.childNodes) {
      if (c === target || (c instanceof FakeElement && c.contains(target))) return true
    }
    return false
  }

  focus(): void {
    this.focusCalls += 1
    this.doc.activeElement = this
  }

  setSelectionRange(start: number, end: number): void {
    this.selectionStart = start
    this.selectionEnd = end
  }
}

class FakeDocument {
  activeElement: FakeElement | null = null

  createElement(tag: string): FakeElement {
    return new FakeElement(tag, null, this)
  }

  createElementNS(ns: string, tag: string): FakeElement {
    return new FakeElement(tag, ns, this)
  }

  createTextNode(text: string): FakeNode {
    const n = new FakeNode(3)
    n.nodeValue = text
    return n
  }
}

// ---------------------------------------------------------------------------
// 1. ui-runtime.ts Tests
// ---------------------------------------------------------------------------

test('ui-runtime creates <svg> and child paths with SVG createElementNS and maps class/attrs', () => {
  const doc = new FakeDocument()
  const root = doc.createElement('div')
  renderToDom(
    h(
      'div',
      { 'data-testid': 'icon-box' },
      h(Icon, { name: 'settings' }),
      h('svg', { viewBox: '0 0 24 24', strokeWidth: '2', className: 'custom-svg' }, h('path', { d: 'M0 0' })),
    ),
    root as unknown as Element,
    doc as unknown as Document,
  )

  const box = root.childNodes[0] as FakeElement
  assert.equal(box.namespaceURI, null)
  const firstSvg = box.childNodes[0] as FakeElement
  assert.equal(firstSvg.namespaceURI, SVG_NS)
  assert.equal(firstSvg.tagName, 'svg')
  assert.equal(firstSvg.getAttribute('class'), 'fd-svg')
  assert.equal(firstSvg.getAttribute('viewBox'), '0 0 24 24')
  const circleChild = firstSvg.childNodes[0] as FakeElement
  assert.equal(circleChild.namespaceURI, SVG_NS)
  assert.equal(circleChild.tagName, 'circle')

  const secondSvg = box.childNodes[1] as FakeElement
  assert.equal(secondSvg.namespaceURI, SVG_NS)
  assert.equal(secondSvg.getAttribute('stroke-width'), '2')
  assert.equal(secondSvg.getAttribute('class'), 'custom-svg')
})

test('ui-runtime keyed patchChildList reuses DOM elements in place and preserves focus + IME composition', () => {
  const doc = new FakeDocument()
  const list = doc.createElement('div')

  const renderItems = (items: Array<{ id: string; val: string }>) =>
    renderToDom(
      h(
        Fragment,
        null,
        items.map((it) =>
          h(
            'div',
            { key: it.id, 'data-id': it.id },
            h('input', { key: `in-${it.id}`, value: it.val }),
          ),
        ),
      ),
      list as unknown as Element,
      doc as unknown as Document,
    )

  renderItems([
    { id: 'a', val: 'alpha' },
    { id: 'b', val: 'beta' },
    { id: 'c', val: 'gamma' },
  ])
  const nodeA = list.childNodes[0] as FakeElement
  const nodeB = list.childNodes[1] as FakeElement
  const inputB = nodeB.childNodes[0] as FakeElement

  // Focus inputB with caret and simulate IME composition
  inputB.focus()
  inputB.setSelectionRange(2, 4)
  inputB.dispatchEvent('compositionstart')

  // Reorder: c, b, a — nodeB must be reused in-place, focus preserved, value untouched during IME
  renderItems([
    { id: 'c', val: 'gamma' },
    { id: 'b', val: 'beta-overwritten-should-skip' },
    { id: 'a', val: 'alpha' },
  ])

  assert.equal(list.childNodes[1], nodeB, 'keyed element b must be reused without recreation')
  assert.equal(list.childNodes[2], nodeA, 'keyed element a must be reused without recreation')
  assert.equal(doc.activeElement, inputB, 'focus on input inside moved keyed element must be preserved')
  assert.equal(inputB.selectionStart, 2)
  assert.equal(inputB.selectionEnd, 4)
  assert.equal(inputB.value, 'beta', 'value must not be clobbered during active IME composition')

  // End IME composition -> subsequent update applies value normally
  inputB.dispatchEvent('compositionend')
  renderItems([
    { id: 'c', val: 'gamma' },
    { id: 'b', val: 'beta-final' },
  ])
  assert.equal(list.childNodes.length, 2)
  assert.equal(inputB.value, 'beta-final')
  assert.equal(nodeA.parentNode, null, 'removed node a must be detached')
})

test('ui-runtime createRenderScheduler coalesces synchronous updates and pauses countdown when hidden', async () => {
  let renders = 0
  let hidden = false
  let active = true
  let ticks = 0

  const scheduler = createRenderScheduler(() => {
    renders += 1
  }, {
    useRaf: false,
    isHidden: () => hidden,
    countdownIntervalMs: 100,
  })

  try {
    scheduler.schedule()
    scheduler.schedule()
    scheduler.schedule()
    assert.equal(scheduler.isScheduled(), true)
    await new Promise((r) => queueMicrotask(() => r(undefined)))
    assert.equal(renders, 1, 'multiple synchronous schedule() calls must coalesce into 1 render')

    // Visible + active -> countdown runs
    scheduler.syncCountdownLoop(() => active, () => { ticks += 1 })
    assert.equal(scheduler.isCountdownRunning(), true)
    await new Promise((r) => setTimeout(r, 140))
    assert.ok(ticks >= 1, 'countdown must tick while visible and active')

    // Hidden -> countdown pauses immediately
    hidden = true
    scheduler.syncCountdownLoop(() => active, () => { ticks += 1 })
    assert.equal(scheduler.isCountdownRunning(), false, 'countdown must pause when hidden')
    const beforeHiddenWait = ticks
    await new Promise((r) => setTimeout(r, 140))
    assert.equal(ticks, beforeHiddenWait, 'zero ticks allowed while hidden')

    // Inactive -> countdown stays stopped even when visible
    hidden = false
    active = false
    scheduler.syncCountdownLoop(() => active, () => { ticks += 1 })
    assert.equal(scheduler.isCountdownRunning(), false, 'countdown must stay off when no active cooldowns')
  } finally {
    scheduler.dispose()
  }
})

test('ui-runtime pure Node helpers renderToHtml, textOfVNode, findAllVNodes, findByTestId, triggerEvent', () => {
  let clicked = false
  const tree = h(
    'section',
    { className: 'fd-card', 'data-testid': 'card-1' },
    h('span', null, 'FlowDeck'),
    h('button', { 'data-testid': 'btn-go', onClick: () => { clicked = true } }, 'Run'),
  )
  const html = renderToHtml(tree)
  assert.ok(html.includes('class="fd-card"'))
  assert.ok(html.includes('data-testid="btn-go"'))
  assert.equal(textOfVNode(tree), 'FlowDeckRun')
  assert.equal(findAllVNodes(tree, (n) => n.type === 'button').length, 1)
  const btn = findByTestId(tree, 'btn-go')
  assert.ok(btn)
  assert.equal(triggerEvent(btn, 'onClick'), true)
  assert.equal(clicked, true)
})

// ---------------------------------------------------------------------------
// 2. Bidirectional Chunking & FlowDeckRpcClient Tests
// ---------------------------------------------------------------------------

test('bidirectional chunking preserves >48 KiB UTF-8 CJK + emoji payloads without surrogate splits', async () => {
  const inputChunks = new Map<string, string[]>()
  const outputChunks = new Map<string, string[]>()
  let seq = 0

  const mockBridge = {
    async request(route: string, input: unknown) {
      if (route === 'flowdeck.chunk.begin') {
        seq += 1
        const id = `in-${seq}`
        inputChunks.set(id, [])
        return { id }
      }
      if (route === 'flowdeck.chunk.append') {
        const { id, index, text } = input as { id: string; index: number; text: string }
        const arr = inputChunks.get(id)!
        arr[index] = text
        return { received: arr.reduce((s, p) => s + utf8ByteLength(p || ''), 0), complete: false }
      }
      if (route === 'flowdeck.chunk.read') {
        const { id, index } = input as { id: string; index: number }
        const parts = outputChunks.get(id)!
        return { index, text: parts[index]! }
      }
      if (route === 'flowdeck.demand.plan') {
        const marker = input as { __flowdeckChunkedInput?: string }
        const chunkId = marker.__flowdeckChunkedInput
        assert.ok(chunkId, 'payload > 48 KiB must be sent via chunked input marker')
        const assembled = JSON.parse(inputChunks.get(chunkId)!.join('')) as { big: string }
        // Return a >48 KiB chunked output envelope echoing the exact text
        const responseJson = JSON.stringify({ ok: true, echoedLength: assembled.big.length, sample: assembled.big.slice(0, 40), tail: assembled.big.slice(-40) })
        const parts = splitWireSafe(responseJson, 12 * 1024, 16 * 1024)
        outputChunks.set('out-1', parts)
        return { __flowdeckChunked: true, id: 'out-1', chunks: parts.length, bytes: utf8ByteLength(responseJson) }
      }
      return { ok: true }
    },
  }

  const bigUnit = '需求自动分配🚀双粒度冷却测试😀'
  const big = bigUnit.repeat(Math.ceil((CHUNK_THRESHOLD_BYTES + 12_000) / utf8ByteLength(bigUnit)))
  assert.ok(utf8ByteLength(JSON.stringify({ big })) > CHUNK_THRESHOLD_BYTES)

  const wire = await encodeInputIfLarge(mockBridge, { big })
  const raw = await mockBridge.request('flowdeck.demand.plan', wire)
  const decoded = await decodeOutputIfChunked<{ ok: boolean; echoedLength: number; sample: string; tail: string }>(mockBridge, raw)
  assert.equal(decoded.ok, true)
  assert.equal(decoded.echoedLength, big.length)
  assert.equal(decoded.sample, big.slice(0, 40))
  assert.equal(decoded.tail, big.slice(-40))
})

test('encodeInputIfLarge strips nested undefined keys on small payloads for strict JsonValue bridges', async () => {
  const mockBridge = {
    async request() {
      throw new Error('should not chunk small payload')
    },
  }
  const input = {
    cwd: '/workspace/Orca-plugin',
    locale: undefined,
    tickets: [
      { ticketKey: '138', title: 'Task A', agent: undefined, deps: [] },
      { ticketKey: '139', title: 'Task B', agent: 'claude', deps: ['138'] },
    ],
  }
  const encoded = (await encodeInputIfLarge(mockBridge, input)) as Record<string, unknown>
  assert.equal('locale' in encoded, false, 'top-level undefined keys must be stripped')
  const tickets = encoded.tickets as Array<Record<string, unknown>>
  assert.equal('agent' in tickets[0]!, false, 'nested undefined keys must be stripped')
  assert.equal(tickets[1]!.agent, 'claude', 'defined values must be preserved')
})

test('FlowDeckRpcClient handles 300ms flowdeck.intent.ack and graceful refusal when bridge missing', async () => {
  const disconnected = createFlowDeckRpcClient(null)
  assert.equal(disconnected.isConnected, false)
  const res = await disconnected.request('flowdeck.health')
  assert.equal(res.ok, false)
  if (!res.ok) assert.equal(res.error.message, HOST_BRIDGE_MISSING)

  const ackedIds: string[] = []
  const listeners = new Map<string, (payload: unknown) => void>()
  const client = createFlowDeckRpcClient({
    async request(route, input, opts) {
      if (route === 'flowdeck.intent.ack') {
        assert.ok((opts?.timeoutMs ?? 999) <= 300, 'flowdeck.intent.ack must use <=300ms timeout')
        ackedIds.push((input as { id: string }).id)
        return { acked: true, id: (input as { id: string }).id }
      }
      return { ok: true, data: { route } }
    },
    on(event, listener) {
      listeners.set(event, listener)
      return { dispose() { listeners.delete(event) } }
    },
  })

  const received: string[] = []
  const unsub = client.wireNavigationIntents((intent) => received.push(intent.view))
  listeners.get('flowdeck.navigate')?.({
    id: 'nav-42',
    view: 'routing#cooldowns',
    expiresAt: Date.now() + 15_000,
  })
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(ackedIds, ['nav-42'])
  assert.deepEqual(received, ['routing#cooldowns'])

  unsub()
  client.dispose()
})

// ---------------------------------------------------------------------------
// 3. Panel Source Hygiene Audit
// ---------------------------------------------------------------------------

test('packages/flowdeck/src/panel/** contains zero localStorage, node:*, React, T1-T4, or forbidden glyphs', () => {
  const walk = (dir: string, out: string[] = []): string[] => {
    for (const entry of readdirSync(dir)) {
      if (entry === 'generated') continue
      const full = path.join(dir, entry)
      if (statSync(full).isDirectory()) walk(full, out)
      else if (/\.(?:ts|tsx|css)$/.test(entry)) out.push(full)
    }
    return out
  }

  const files = walk(PANEL_SRC_DIR)
  assert.ok(files.length >= 12, `expected panel source files, found ${files.length}`)
  for (const file of files) {
    const content = readFileSync(file, 'utf8')
    const rel = path.relative(PANEL_SRC_DIR, file)
    assert.equal(/\blocalStorage\b/.test(content), false, `${rel} must not use localStorage`)
    assert.equal(/['"]node:/.test(content), false, `${rel} must not import node:*`)
    assert.equal(/from\s+['"]react(?:-dom)?['"]/.test(content), false, `${rel} must not import React`)
    assert.equal(/[▶▾▸■]/.test(content), false, `${rel} must not contain forbidden glyphs`)
    assert.equal(/\b(?:T1|T2|T3a|T3b|T3c|T4)\b/.test(content), false, `${rel} must not contain T1-T4 codes`)
  }
})

test('Panel computeStatusBarSummary shares exact urgency counts with Worker on real Workers and Decision Gates', () => {
  assert.strictEqual(isActiveWorkRouteTicket, sharedIsActiveWorkRouteTicket)
  assert.equal(isActiveWorkRouteTicket({ state: 'working', live: true }), true)
  assert.equal(isActiveWorkRouteTicket({ state: 'working', live: undefined }), false)
  assert.equal(isActiveWorkRouteTicket({ state: 'blocked', live: false }), false)

  const panelTickets = [
    { key: '101', title: 'T101', state: 'working' as const, live: true, agent: 'claude', surface: 'Chat' as const, branch: 'current', updated: 'now' },
    { key: '102', title: 'T102', state: 'blocked' as const, live: undefined, agent: 'claude', surface: 'Terminal' as const, branch: 'current', updated: 'old' },
    { key: '103', title: 'T103', state: 'waiting' as const, live: false, agent: 'claude', surface: 'Terminal' as const, branch: 'current', updated: 'old' },
  ]
  const panelRuns = [
    {
      id: 'run-real',
      title: 'Wave 1',
      status: 'running' as const,
      coordinator: 'antigravity',
      wavesDone: '0/3',
      activeWorkers: 2,
      workers: [
        { dispatchId: 'd1', ticketKey: '101', state: 'running', liveness: 'live', terminalState: 'active', waitingOnHuman: 'blocked' },
        { dispatchId: 'd2', ticketKey: '104', state: 'running', liveness: 'live', terminalState: 'active', waitingOnHuman: 'waiting' },
        { dispatchId: 'd3', ticketKey: '105', state: 'failed', liveness: 'exited', terminalState: 'active' },
        { dispatchId: 'd4', ticketKey: '106', state: 'running', liveness: 'live', terminalState: 'active' },
      ],
    },
    {
      id: 'run-legacy',
      title: 'Legacy',
      status: 'running' as const,
      coordinator: 'old',
      wavesDone: '0/1',
      activeWorkers: 1,
      legacy: true,
      workers: [
        { dispatchId: 'd-old', ticketKey: '999', state: 'failed', liveness: 'exited', terminalState: 'active' },
      ],
    },
  ]
  const panelGates = [
    { id: 'g1', ticketKey: '101', runId: 'run-real', title: 'Approve?', detail: '', options: ['Yes'], status: 'pending' as const },
    { id: 'g2', ticketKey: '999', runId: 'run-legacy', title: 'Old?', detail: '', options: ['Yes'], status: 'pending' as const },
  ]

  const summary = computeStatusBarSummary({
    smart: true,
    gates: panelGates,
    cooldowns: [],
    workRouteTickets: panelTickets,
    runs: panelRuns,
    coexistenceDetected: false,
    now: 1_000,
  })

  const workerUrgency = computeWorkRouteUrgencyCounts(
    { tickets: panelTickets.map((t) => ({ ticketKey: t.key, state: t.state, live: t.live })) },
    {
      available: true,
      runs: [
        {
          runId: 'run-real',
          gates: [{ status: 'pending' }],
          workers: panelRuns[0]!.workers,
        },
        {
          runId: 'run-legacy',
          legacy: true,
          gates: [{ status: 'pending' }],
          workers: panelRuns[1]!.workers,
        },
      ],
    },
  )

  assert.deepEqual(
    {
      pendingGates: summary.counts.pendingGates,
      coordinatorAttention: summary.counts.coordinatorAttention,
      blocked: summary.counts.blocked,
      waiting: summary.counts.waiting,
      working: summary.counts.working,
      totalAttention: summary.counts.totalAttention,
      totalActive: summary.counts.totalActive,
    },
    workerUrgency,
  )
  assert.deepEqual(workerUrgency, {
    pendingGates: 1,
    coordinatorAttention: 0,
    blocked: 2,
    waiting: 1,
    working: 1,
    totalAttention: 4,
    totalActive: 5,
  })
})

test('FlowDeckRpcClient routes flowdeck.deliver.send with 60s slow timeout and workspace.preset.{get,set} timeouts', async () => {
  assert.equal(SLOW_ROUTE_TIMEOUT_MS, 60_000)
  assert.equal(timeoutMsForRoute('flowdeck.deliver.send'), SLOW_ROUTE_TIMEOUT_MS)
  assert.equal(timeoutMsForRoute('flowdeck.deliver.send'), timeoutMsForRoute('flowdeck.demand.dispatch'))
  assert.equal(timeoutMsForRoute('flowdeck.workspace.preset.get'), FAST_READ_TIMEOUT_MS)
  assert.equal(timeoutMsForRoute('flowdeck.workspace.preset.set'), WRITE_TIMEOUT_MS)

  const seenTimeouts = new Map<string, number | undefined>()
  const client = createFlowDeckRpcClient({
    async request(route, _input, opts) {
      seenTimeouts.set(route, opts?.timeoutMs)
      return { ok: true }
    },
  })
  try {
    await client.invoke('flowdeck.deliver.send', { text: 'hello' })
    await client.invoke('flowdeck.workspace.preset.get', { cwd: '/tmp/repo' })
    await client.invoke('flowdeck.workspace.preset.set', { cwd: '/tmp/repo', patch: { agent: 'codex' } })
    assert.equal(seenTimeouts.get('flowdeck.deliver.send'), 60_000)
    assert.equal(seenTimeouts.get('flowdeck.workspace.preset.get'), 15_000)
    assert.equal(seenTimeouts.get('flowdeck.workspace.preset.set'), 30_000)
  } finally {
    client.dispose()
  }
})
