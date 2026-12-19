/**
 * Zero-dependency lightweight JSX VNode + incremental DOM reconciler + HTML/tree test serializer.
 *
 * Keeps the Orca HTML panel self-contained (no react/preact npm dependency needed in worktrees),
 * preserves input/textarea/select focus across re-renders by updating existing DOM elements in place,
 * and allows pure Node unit tests to inspect rendered VNode trees and trigger event handlers directly.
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

export const Fragment = Symbol.for('tar.panel.fragment')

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
 * Expands functional components and Fragments into a normalized list of primitive/element VNodes.
 * Accepts both classic `h(type, props, ...children)` VNodes and automatic JSX runtime nodes
 * where children reside in `props.children`.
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
// Incremental DOM Patcher (Browser runtime)
// =========================================================================

type DomElementWithMeta = HTMLElement & {
  __tarProps?: Record<string, unknown>
  __tarListeners?: Record<string, EventListener>
}

function setProp(el: DomElementWithMeta, name: string, value: unknown): void {
  if (name === 'key' || name === 'children') return

  if (name.startsWith('on') && name.length > 2) {
    const eventName = name.slice(2).toLowerCase()
    const listeners = el.__tarListeners || (el.__tarListeners = {})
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
    el.className = typeof value === 'string' ? value : ''
    return
  }

  if (name === 'style' && value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      ;(el.style as unknown as Record<string, string>)[k] = v == null ? '' : String(v)
    }
    return
  }

  if (name === 'value' && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT')) {
    const nextVal = value == null ? '' : String(value)
    const inputEl = el as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement
    if (inputEl.value !== nextVal) {
      inputEl.value = nextVal
    }
    return
  }

  if (name === 'checked' && el.tagName === 'INPUT') {
    ;(el as HTMLInputElement).checked = Boolean(value)
    return
  }

  if (name === 'disabled' || name === 'selected' || name === 'readOnly' || name === 'open') {
    const boolVal = Boolean(value)
    ;(el as unknown as Record<string, unknown>)[name] = boolVal
    if (boolVal) el.setAttribute(name.toLowerCase(), '')
    else el.removeAttribute(name.toLowerCase())
    return
  }

  if (value === null || value === undefined || value === false) {
    el.removeAttribute(name)
  } else if (value === true) {
    el.setAttribute(name, '')
  } else {
    el.setAttribute(name, String(value))
  }
}

function applyProps(el: DomElementWithMeta, nextProps: Record<string, unknown>): void {
  const prevProps = el.__tarProps || {}
  for (const key of Object.keys(prevProps)) {
    if (!(key in nextProps)) {
      setProp(el, key, undefined)
    }
  }
  for (const [key, val] of Object.entries(nextProps)) {
    if (prevProps[key] !== val || key === 'value' || key === 'checked') {
      setProp(el, key, val)
    }
  }
  el.__tarProps = nextProps
}

function createDomNode(node: VNode | string, doc: Document): Node {
  if (typeof node === 'string') {
    return doc.createTextNode(node)
  }
  const el = doc.createElement(String(node.type)) as DomElementWithMeta
  for (const child of node.children as Array<VNode | string>) {
    el.appendChild(createDomNode(child, doc))
  }
  // Apply props after children so <select value="..."> selects the right <option>
  applyProps(el, node.props)
  return el
}

function patchChildList(parent: Node, nextNodes: Array<VNode | string>, doc: Document): void {
  const existing = Array.from(parent.childNodes)
  const maxLen = Math.max(existing.length, nextNodes.length)

  for (let i = 0; i < maxLen; i += 1) {
    const oldDom = existing[i]
    const nextV = nextNodes[i]

    if (nextV === undefined) {
      if (oldDom) parent.removeChild(oldDom)
      continue
    }

    if (!oldDom) {
      parent.appendChild(createDomNode(nextV, doc))
      continue
    }

    if (typeof nextV === 'string') {
      if (oldDom.nodeType === 3) {
        if (oldDom.nodeValue !== nextV) oldDom.nodeValue = nextV
      } else {
        parent.replaceChild(doc.createTextNode(nextV), oldDom)
      }
      continue
    }

    if (oldDom.nodeType === 1 && (oldDom as HTMLElement).tagName.toLowerCase() === String(nextV.type).toLowerCase()) {
      const el = oldDom as DomElementWithMeta
      patchChildList(el, nextV.children as Array<VNode | string>, doc)
      applyProps(el, nextV.props)
    } else {
      parent.replaceChild(createDomNode(nextV, doc), oldDom)
    }
  }
}

export function renderToDom(vnode: VNodeChild, container: HTMLElement, doc: Document = document): void {
  const normalized = normalizeVNodes(vnode)
  patchChildList(container, normalized, doc)
}

// =========================================================================
// Pure-Node HTML Serialization & VNode Query Helpers (for unit tests)
// =========================================================================

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const VOID_TAGS = new Set(['input', 'br', 'hr', 'img', 'meta', 'link'])

function serializeNode(node: VNode | string): string {
  if (typeof node === 'string') return escapeHtml(node)
  const tag = String(node.type)
  const attrs: string[] = []
  for (const [k, v] of Object.entries(node.props)) {
    if (k.startsWith('on') || v === null || v === undefined || v === false) continue
    const attrName = k === 'className' ? 'class' : k
    if (v === true) {
      attrs.push(attrName)
    } else if (attrName === 'style' && typeof v === 'object') {
      const css = Object.entries(v as Record<string, unknown>)
        .map(([sk, sv]) => `${sk}:${String(sv)}`)
        .join(';')
      attrs.push(`style="${escapeHtml(css)}"`)
    } else {
      attrs.push(`${attrName}="${escapeHtml(String(v))}"`)
    }
  }
  const open = attrs.length > 0 ? `<${tag} ${attrs.join(' ')}>` : `<${tag}>`
  if (VOID_TAGS.has(tag)) return open
  const inner = (node.children as Array<VNode | string>).map(serializeNode).join('')
  return `${open}${inner}</${tag}>`
}

export function renderToHtml(vnode: VNodeChild): string {
  return normalizeVNodes(vnode).map(serializeNode).join('')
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
