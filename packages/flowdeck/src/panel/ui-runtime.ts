/**
 * packages/flowdeck/src/panel/ui-runtime.ts
 *
 * Enhanced zero-React lightweight `h()` VNode + incremental keyed DOM reconciler
 * + microtask/rAF coalescing + visibility-aware countdown loop + pure Node test helpers.
 *
 * Strictly zero external dependencies, zero Node built-ins, zero browser storage APIs.
 */

export type VNodeChild =
  | VNode
  | string
  | number
  | boolean
  | null
  | undefined
  | VNodeChild[]

export type ComponentFn<P = Record<string, unknown>> = (props: P & { children?: VNodeChild[] }) => VNodeChild

export interface VNode {
  readonly type: string | symbol | ComponentFn<any>
  readonly props: Record<string, unknown>
  readonly children: VNodeChild[]
  readonly key: string | number | null
}

export const Fragment = Symbol.for('flowdeck.panel.fragment')

export const SVG_NS = 'http://www.w3.org/2000/svg'

const SVG_TAGS: ReadonlySet<string> = new Set([
  'svg',
  'path',
  'circle',
  'ellipse',
  'rect',
  'line',
  'polyline',
  'polygon',
  'g',
  'defs',
  'clipPath',
  'use',
  'text',
  'tspan',
  'mask',
  'linearGradient',
  'radialGradient',
  'stop',
  'symbol',
  'title',
])

const SVG_ATTR_MAP: Readonly<Record<string, string>> = Object.freeze({
  className: 'class',
  strokeWidth: 'stroke-width',
  strokeLinecap: 'stroke-linecap',
  strokeLinejoin: 'stroke-linejoin',
  strokeDasharray: 'stroke-dasharray',
  strokeDashoffset: 'stroke-dashoffset',
  strokeOpacity: 'stroke-opacity',
  fillOpacity: 'fill-opacity',
  fillRule: 'fill-rule',
  clipRule: 'clip-rule',
  clipPath: 'clip-path',
  vectorEffect: 'vector-effect',
  textAnchor: 'text-anchor',
})

const VOID_TAGS: ReadonlySet<string> = new Set(['input', 'br', 'hr', 'img', 'meta', 'link', 'area', 'base', 'col', 'embed', 'source', 'track', 'wbr'])

function flattenChildren(raw: VNodeChild[], out: VNodeChild[] = []): VNodeChild[] {
  for (const item of raw) {
    if (Array.isArray(item)) {
      flattenChildren(item, out)
    } else if (item !== null && item !== undefined && item !== false && item !== true) {
      out.push(item)
    }
  }
  return out
}

export function h(
  type: string | symbol | ComponentFn<any>,
  props: Record<string, unknown> | null,
  ...children: VNodeChild[]
): VNode {
  const safeProps = props ? { ...props } : {}
  const key = (typeof safeProps.key === 'string' || typeof safeProps.key === 'number')
    ? safeProps.key
    : null
  if ('key' in safeProps) delete safeProps.key
  return {
    type,
    props: safeProps,
    children: flattenChildren(children),
    key,
  }
}

export function isVNode(value: unknown): value is VNode {
  return Boolean(value && typeof value === 'object' && 'type' in value && 'props' in value)
}

/**
 * Expands functional components and Fragments into a flat normalized array of
 * primitive text strings and element VNodes.
 */
export function normalizeVNodes(node: VNodeChild): Array<VNode | string> {
  if (node === null || node === undefined || node === false || node === true) return []
  if (typeof node === 'string' || typeof node === 'number') return [String(node)]
  if (Array.isArray(node)) {
    const out: Array<VNode | string> = []
    for (const item of node) out.push(...normalizeVNodes(item))
    return out
  }
  if (!isVNode(node)) return []

  const props = (node.props && typeof node.props === 'object') ? node.props : {}
  const rawChildren: VNodeChild[] = Array.isArray(node.children)
    ? node.children
    : ('children' in props
      ? (Array.isArray(props.children) ? props.children as VNodeChild[] : [props.children as VNodeChild])
      : [])

  if (node.type === Fragment || typeof node.type === 'symbol') {
    const out: Array<VNode | string> = []
    for (const child of rawChildren) out.push(...normalizeVNodes(child))
    return out
  }
  if (typeof node.type === 'function') {
    const rendered = node.type({ ...props, children: rawChildren })
    return normalizeVNodes(rendered)
  }

  const cleanProps: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(props)) {
    if (k !== 'children') cleanProps[k] = v
  }
  return [
    {
      type: node.type,
      props: cleanProps,
      children: normalizeVNodes(rawChildren),
      key: node.key ?? null,
    },
  ]
}

// =========================================================================
// Incremental Keyed + SVG-Aware DOM Patcher (Browser Runtime)
// =========================================================================

type DomElementWithMeta = Element & {
  __fdProps?: Record<string, unknown>
  __fdListeners?: Record<string, EventListener>
  __fdKey?: string | number | null
  __fdTag?: string
  __fdSvg?: boolean
  __fdComposing?: boolean
  __fdImeWired?: boolean
}

function wireImeGuards(el: DomElementWithMeta): void {
  if (el.__fdImeWired) return
  const tag = el.tagName.toUpperCase()
  if (tag !== 'INPUT' && tag !== 'TEXTAREA') return
  el.__fdImeWired = true
  el.addEventListener('compositionstart', () => {
    el.__fdComposing = true
  })
  el.addEventListener('compositionend', () => {
    el.__fdComposing = false
  })
}

function setProp(el: DomElementWithMeta, name: string, value: unknown, isSvg: boolean): void {
  if (name === 'key' || name === 'children') return

  if (name === 'ref') {
    if (typeof value === 'function') {
      ;(value as (node: Element | null) => void)(el)
    }
    return
  }

  if (name.startsWith('on') && name.length > 2) {
    const eventName = name.slice(2).toLowerCase()
    const listeners = el.__fdListeners || (el.__fdListeners = {})
    if (listeners[eventName]) {
      el.removeEventListener(eventName, listeners[eventName])
      delete listeners[eventName]
    }
    if (typeof value === 'function') {
      const fn = value as EventListener
      el.addEventListener(eventName, fn)
      listeners[eventName] = fn
    }
    return
  }

  if (name === 'className' || name === 'class') {
    const cls = typeof value === 'string' ? value : ''
    if (isSvg) {
      if (cls) el.setAttribute('class', cls)
      else el.removeAttribute('class')
    } else {
      ;(el as HTMLElement).className = cls
    }
    return
  }

  if (name === 'style') {
    const htmlEl = el as HTMLElement
    if (typeof value === 'string') {
      el.setAttribute('style', value)
      return
    }
    if (value && typeof value === 'object') {
      const prevStyle = (el.__fdProps?.style && typeof el.__fdProps.style === 'object')
        ? (el.__fdProps.style as Record<string, unknown>)
        : {}
      const nextStyle = value as Record<string, unknown>
      for (const oldKey of Object.keys(prevStyle)) {
        if (!(oldKey in nextStyle)) {
          if (oldKey.startsWith('--')) htmlEl.style.removeProperty(oldKey)
          else (htmlEl.style as unknown as Record<string, string>)[oldKey] = ''
        }
      }
      for (const [k, v] of Object.entries(nextStyle)) {
        const str = v == null ? '' : String(v)
        if (k.startsWith('--')) {
          if (str) htmlEl.style.setProperty(k, str)
          else htmlEl.style.removeProperty(k)
        } else {
          ;(htmlEl.style as unknown as Record<string, string>)[k] = str
        }
      }
      return
    }
    el.removeAttribute('style')
    return
  }

  if (!isSvg && name === 'value' && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
    wireImeGuards(el)
    if (el.__fdComposing) return
    const nextVal = value == null ? '' : String(value)
    const inputEl = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    if (inputEl.value !== nextVal) {
      inputEl.value = nextVal
    }
    return
  }

  if (!isSvg && name === 'checked' && el.tagName === 'INPUT') {
    ;(el as HTMLInputElement).checked = Boolean(value)
    return
  }

  if (!isSvg && (name === 'disabled' || name === 'selected' || name === 'readOnly' || name === 'open' || name === 'multiple')) {
    const boolVal = Boolean(value)
    ;(el as unknown as Record<string, unknown>)[name] = boolVal
    const attr = name.toLowerCase()
    if (boolVal) el.setAttribute(attr, '')
    else el.removeAttribute(attr)
    return
  }

  const attrName = isSvg ? (SVG_ATTR_MAP[name] || name) : name
  if (value === null || value === undefined || value === false) {
    el.removeAttribute(attrName)
  } else if (value === true) {
    el.setAttribute(attrName, '')
  } else {
    el.setAttribute(attrName, String(value))
  }
}

function applyProps(el: DomElementWithMeta, nextProps: Record<string, unknown>, isSvg: boolean): void {
  const prevProps = el.__fdProps || {}
  for (const key of Object.keys(prevProps)) {
    if (!(key in nextProps)) {
      setProp(el, key, undefined, isSvg)
    }
  }
  for (const [key, val] of Object.entries(nextProps)) {
    if (prevProps[key] !== val || key === 'value' || key === 'checked' || key === 'style') {
      setProp(el, key, val, isSvg)
    }
  }
  el.__fdProps = nextProps
}

function cleanupRemovedNode(node: Node): void {
  if (node.nodeType !== 1) return
  const el = node as DomElementWithMeta
  if (el.__fdListeners) {
    for (const [eventName, fn] of Object.entries(el.__fdListeners)) {
      el.removeEventListener(eventName, fn)
    }
    el.__fdListeners = undefined
  }
  const ref = el.__fdProps?.ref
  if (typeof ref === 'function') {
    try {
      ;(ref as (node: Element | null) => void)(null)
    } catch {}
  }
  for (let child = node.firstChild; child; child = child.nextSibling) {
    cleanupRemovedNode(child)
  }
}

function createDomNode(node: VNode | string, doc: Document, parentIsSvg: boolean): Node {
  if (typeof node === 'string') {
    return doc.createTextNode(node)
  }
  const tag = String(node.type)
  const isSvg = parentIsSvg || tag === 'svg' || SVG_TAGS.has(tag)
  const el = (isSvg ? doc.createElementNS(SVG_NS, tag) : doc.createElement(tag)) as DomElementWithMeta
  el.__fdKey = node.key
  el.__fdTag = isSvg ? tag : tag.toLowerCase()
  el.__fdSvg = isSvg
  for (const child of node.children as Array<VNode | string>) {
    el.appendChild(createDomNode(child, doc, isSvg))
  }
  // Apply props after children so <select value="..."> selects the matching <option>.
  applyProps(el, node.props, isSvg)
  return el
}

function canReuseElement(dom: Node, vnode: VNode, isSvg: boolean): dom is DomElementWithMeta {
  if (dom.nodeType !== 1) return false
  const el = dom as DomElementWithMeta
  const expectedTag = isSvg ? String(vnode.type) : String(vnode.type).toLowerCase()
  const actualTag = el.__fdTag ?? (el.__fdSvg ? el.tagName : el.tagName.toLowerCase())
  return actualTag === expectedTag && Boolean(el.__fdSvg) === isSvg
}

/**
 * Keyed incremental child-list reconciler.
 * Reuses keyed elements in place (minimal moves) to preserve focus, IME composition,
 * and scroll positions across polling updates, sorting, and filtering.
 */
export function patchChildList(
  parent: Node,
  nextNodes: Array<VNode | string>,
  doc: Document,
  parentIsSvg = false,
): void {
  const existing = Array.from(parent.childNodes)
  const keyedOld = new Map<string | number, DomElementWithMeta>()
  const unkeyedOld: Node[] = []
  const usedOld = new Set<Node>()

  for (const dom of existing) {
    if (dom.nodeType === 1) {
      const el = dom as DomElementWithMeta
      if (el.__fdKey !== null && el.__fdKey !== undefined) {
        keyedOld.set(el.__fdKey, el)
        continue
      }
    }
    unkeyedOld.push(dom)
  }

  let unkeyedCursor = 0
  let domCursor: Node | null = parent.firstChild

  const placeAtCursor = (node: Node): void => {
    if (node === domCursor) {
      domCursor = domCursor.nextSibling
      return
    }
    // Preserve active element focus if moving a node containing or equal to activeElement
    const activeEl = doc.activeElement
    const needsRefocus = Boolean(activeEl && (activeEl === node || (node.nodeType === 1 && (node as Element).contains(activeEl))))
    let selStart: number | null = null
    let selEnd: number | null = null
    if (needsRefocus && activeEl && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
      const inp = activeEl as HTMLInputElement | HTMLTextAreaElement
      selStart = inp.selectionStart
      selEnd = inp.selectionEnd
    }
    parent.insertBefore(node, domCursor)
    if (needsRefocus && activeEl && typeof (activeEl as HTMLElement).focus === 'function') {
      ;(activeEl as HTMLElement).focus({ preventScroll: true })
      if (selStart !== null && selEnd !== null && (activeEl.tagName === 'INPUT' || activeEl.tagName === 'TEXTAREA')) {
        try {
          ;(activeEl as HTMLInputElement | HTMLTextAreaElement).setSelectionRange(selStart, selEnd)
        } catch {}
      }
    }
  }

  const takeMatchingUnkeyed = (predicate: (n: Node) => boolean): Node | null => {
    // Prefer the current unkeyed cursor first to avoid shifting siblings
    while (unkeyedCursor < unkeyedOld.length && usedOld.has(unkeyedOld[unkeyedCursor]!)) {
      unkeyedCursor += 1
    }
    if (unkeyedCursor < unkeyedOld.length && predicate(unkeyedOld[unkeyedCursor]!)) {
      const hit = unkeyedOld[unkeyedCursor]!
      unkeyedCursor += 1
      usedOld.add(hit)
      return hit
    }
    for (let j = unkeyedCursor; j < unkeyedOld.length; j += 1) {
      const candidate = unkeyedOld[j]!
      if (!usedOld.has(candidate) && predicate(candidate)) {
        usedOld.add(candidate)
        return candidate
      }
    }
    return null
  }

  for (const nextV of nextNodes) {
    // Advance domCursor past any already-removed or stale nodes that will be purged later
    if (typeof nextV === 'string') {
      const reused = takeMatchingUnkeyed((n) => n.nodeType === 3)
      if (reused) {
        if (reused.nodeValue !== nextV) reused.nodeValue = nextV
        placeAtCursor(reused)
      } else {
        const textNode = doc.createTextNode(nextV)
        placeAtCursor(textNode)
      }
      continue
    }

    const tag = String(nextV.type)
    const isSvg = parentIsSvg || tag === 'svg' || SVG_TAGS.has(tag)
    let matched: DomElementWithMeta | null = null

    if (nextV.key !== null && nextV.key !== undefined) {
      const candidate = keyedOld.get(nextV.key)
      if (candidate && !usedOld.has(candidate) && canReuseElement(candidate, nextV, isSvg)) {
        matched = candidate
        usedOld.add(candidate)
      }
    } else {
      const candidate = takeMatchingUnkeyed((n) => canReuseElement(n, nextV, isSvg))
      if (candidate) matched = candidate as DomElementWithMeta
    }

    if (matched) {
      matched.__fdKey = nextV.key
      patchChildList(matched, nextV.children as Array<VNode | string>, doc, isSvg)
      applyProps(matched, nextV.props, isSvg)
      placeAtCursor(matched)
    } else {
      const created = createDomNode(nextV, doc, parentIsSvg)
      placeAtCursor(created)
    }
  }

  for (const dom of existing) {
    if (!usedOld.has(dom) && dom.parentNode === parent) {
      cleanupRemovedNode(dom)
      parent.removeChild(dom)
    }
  }
}

export function renderToDom(vnode: VNodeChild, container: Element, doc: Document = document): void {
  const normalized = normalizeVNodes(vnode)
  const containerIsSvg = container.namespaceURI === SVG_NS
  patchChildList(container, normalized, doc, containerIsSvg)
}

// =========================================================================
// Microtask / rAF Coalescing Scheduler & Visibility-Aware Countdown Loop
// =========================================================================

export interface RenderSchedulerOptions {
  /** Prefer requestAnimationFrame in browser (default true). */
  readonly useRaf?: boolean
  /** Custom visibility reader (defaults to document.visibilityState). */
  readonly isHidden?: () => boolean
  /** Countdown tick interval in ms (default 1000). */
  readonly countdownIntervalMs?: number
}

export interface RenderScheduler {
  /** Coalesces multiple calls in the same synchronous turn into a single render. */
  schedule(): void
  /** Runs a pending or immediate render synchronously. */
  flushSync(): void
  /** Starts or stops the 1s countdown loop depending on `hasActive()` and visibility. */
  syncCountdownLoop(hasActive: () => boolean, onTick: () => void): void
  /** Returns whether a render is currently queued. */
  isScheduled(): boolean
  /** Returns whether the countdown timer is actively ticking. */
  isCountdownRunning(): boolean
  /** Disposes all timers, animation frames, and visibility listeners. */
  dispose(): void
}

export function createRenderScheduler(
  renderFn: () => void,
  options: RenderSchedulerOptions = {},
): RenderScheduler {
  const useRaf = options.useRaf !== false
  const intervalMs = Math.max(100, options.countdownIntervalMs ?? 1000)
  const checkHidden = options.isHidden ?? (() =>
    typeof document !== 'undefined' && document.visibilityState === 'hidden')

  let scheduled = false
  let disposed = false
  let rafId: number | null = null
  let countdownTimer: ReturnType<typeof setInterval> | null = null
  let countdownPredicate: (() => boolean) | null = null
  let countdownCallback: (() => void) | null = null
  let visibilityListenerWired = false

  const execute = (): void => {
    scheduled = false
    rafId = null
    if (disposed) return
    renderFn()
  }

  const stopCountdown = (): void => {
    if (countdownTimer !== null) {
      clearInterval(countdownTimer)
      countdownTimer = null
    }
  }

  const refreshCountdown = (): void => {
    if (disposed || !countdownPredicate || !countdownCallback) {
      stopCountdown()
      return
    }
    const shouldRun = !checkHidden() && countdownPredicate()
    if (!shouldRun) {
      stopCountdown()
      return
    }
    if (countdownTimer === null) {
      countdownTimer = setInterval(() => {
        if (disposed || !countdownPredicate || !countdownCallback) {
          stopCountdown()
          return
        }
        if (checkHidden() || !countdownPredicate()) {
          stopCountdown()
          return
        }
        countdownCallback()
      }, intervalMs)
    }
  }

  const onVisibilityChange = (): void => {
    if (disposed) return
    if (checkHidden()) {
      stopCountdown()
    } else if (countdownPredicate && countdownCallback && countdownPredicate()) {
      countdownCallback()
      refreshCountdown()
    }
  }

  const ensureVisibilityListener = (): void => {
    if (visibilityListenerWired || typeof document === 'undefined' || typeof document.addEventListener !== 'function') {
      return
    }
    visibilityListenerWired = true
    document.addEventListener('visibilitychange', onVisibilityChange)
  }

  return {
    schedule(): void {
      if (disposed || scheduled) return
      scheduled = true
      if (useRaf && typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(execute)
      } else {
        queueMicrotask(() => {
          if (scheduled && !disposed) execute()
        })
      }
    },
    flushSync(): void {
      if (disposed) return
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      execute()
    },
    syncCountdownLoop(hasActive: () => boolean, onTick: () => void): void {
      countdownPredicate = hasActive
      countdownCallback = onTick
      ensureVisibilityListener()
      refreshCountdown()
    },
    isScheduled: () => scheduled,
    isCountdownRunning: () => countdownTimer !== null,
    dispose(): void {
      disposed = true
      scheduled = false
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId)
        rafId = null
      }
      stopCountdown()
      if (visibilityListenerWired && typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
        document.removeEventListener('visibilitychange', onVisibilityChange)
        visibilityListenerWired = false
      }
    },
  }
}

// =========================================================================
// Pure-Node HTML Serialization & VNode Query Helpers (Zero DOM Dependency)
// =========================================================================

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function camelToKebab(name: string): string {
  return name.startsWith('--') ? name : name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`)
}

function serializeNode(node: VNode | string, parentIsSvg = false): string {
  if (typeof node === 'string') return escapeHtml(node)
  const tag = String(node.type)
  const isSvg = parentIsSvg || tag === 'svg' || SVG_TAGS.has(tag)
  const attrs: string[] = []
  for (const [k, v] of Object.entries(node.props)) {
    if (k === 'ref' || k.startsWith('on') || v === null || v === undefined || v === false) continue
    const attrName = isSvg ? (SVG_ATTR_MAP[k] || k) : (k === 'className' ? 'class' : k)
    if (v === true) {
      attrs.push(attrName)
    } else if (attrName === 'style' && typeof v === 'object') {
      const css = Object.entries(v as Record<string, unknown>)
        .filter(([, sv]) => sv !== null && sv !== undefined && sv !== '')
        .map(([sk, sv]) => `${camelToKebab(sk)}:${String(sv)}`)
        .join(';')
      if (css) attrs.push(`style="${escapeHtml(css)}"`)
    } else {
      attrs.push(`${attrName}="${escapeHtml(String(v))}"`)
    }
  }
  const open = attrs.length > 0 ? `<${tag} ${attrs.join(' ')}>` : `<${tag}>`
  if (!isSvg && VOID_TAGS.has(tag)) return open
  const inner = (node.children as Array<VNode | string>).map((c) => serializeNode(c, isSvg)).join('')
  return `${open}${inner}</${tag}>`
}

export function renderToHtml(vnode: VNodeChild): string {
  return normalizeVNodes(vnode).map((n) => serializeNode(n, false)).join('')
}

export function textOfVNode(vnode: VNodeChild): string {
  const parts: string[] = []
  const walk = (node: VNode | string) => {
    if (typeof node === 'string') {
      parts.push(node)
      return
    }
    for (const child of node.children as Array<VNode | string>) {
      walk(child)
    }
  }
  for (const root of normalizeVNodes(vnode)) walk(root)
  return parts.join('')
}

export function findAllVNodes(vnode: VNodeChild, predicate: (node: VNode) => boolean): VNode[] {
  const matches: VNode[] = []
  const walk = (node: VNode | string) => {
    if (typeof node === 'string') return
    if (predicate(node)) matches.push(node)
    for (const child of node.children as Array<VNode | string>) {
      walk(child)
    }
  }
  for (const root of normalizeVNodes(vnode)) walk(root)
  return matches
}

export function findByTestId(vnode: VNodeChild, testId: string): VNode | null {
  return findAllVNodes(vnode, (n) => n.props['data-testid'] === testId)[0] || null
}

/** Pure-Node test helper to invoke a VNode event handler (`onClick`, `onChange`, `onInput`). */
export function triggerEvent(node: VNode | null, propName: string, event?: unknown): boolean {
  if (!node) return false
  const handler = node.props[propName]
  if (typeof handler !== 'function') return false
  ;(handler as (ev?: unknown) => void)(event)
  return true
}

// TypeScript JSX typing for `h` / `Fragment` (zero React dependency)
declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace JSX {
    type Element = VNode
    interface IntrinsicElements {
      [elemName: string]: Record<string, unknown>
    }
  }
}
