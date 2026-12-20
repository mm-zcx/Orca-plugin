/**
 * plugins/flowdeck/src/navigation-intent.ts — 15s TTL / 300ms ACK Navigation Intent Controller.
 *
 * Host API 1.10 has no `panels.open` / `panels.reveal`. Commands that navigate the panel follow a
 * 3-step handshake:
 *   1. Store 15s in-memory `pendingNavigationIntent` + emit `flowdeck.navigate`;
 *   2. Wait 300ms for `flowdeck.intent.ack({ id })`. If unacked (panel hidden/closed) and
 *      `showWorkHint !== false`, activate `flowdeck-work` accent guide hint until ACK or TTL expiry;
 *   3. On panel cold-start `flowdeck.bootstrap`, return any unexpired pending intent once and clear it.
 *
 * Strictly zero `node:child_process` imports.
 */
import crypto from 'node:crypto'
import type { OrcaWorkerApi } from 'orca/worker'
import type { NavigationIntent, NavigationIntentView } from './orca-types.ts'
import type { StatusBarLocale, StatusBarWorkHint } from './status-bar.ts'

export const NAVIGATION_INTENT_TTL_MS = 15_000
export const NAVIGATION_ACK_WINDOW_MS = 300

interface IntentCopy {
  readonly labelZh: string
  readonly labelEn: string
  readonly viewZh: string
  readonly viewEn: string
}

const INTENT_LABELS: Readonly<Record<NavigationIntentView, IntentCopy>> = {
  board: { labelZh: '工单看板', labelEn: 'Board', viewZh: '工单看板', viewEn: 'Board' },
  map: { labelZh: '地图', labelEn: 'Map', viewZh: '地图', viewEn: 'Map' },
  workroute: { labelZh: '运行态', labelEn: 'WorkRoute', viewZh: '运行态', viewEn: 'WorkRoute' },
  'workroute#gates': { labelZh: '待裁决 Gate', labelEn: 'Pending Gates', viewZh: '待裁决 Gate', viewEn: 'Pending Gates' },
  'workroute#active': { labelZh: '活跃运行态', labelEn: 'Active Sessions', viewZh: '活跃运行态', viewEn: 'Active Sessions' },
  routing: { labelZh: '智能路由', labelEn: 'Smart Routing', viewZh: '智能路由', viewEn: 'Smart Routing' },
  'routing#cooldowns': { labelZh: '冷却熔断', labelEn: 'Cooldowns', viewZh: '冷却熔断', viewEn: 'Cooldowns' },
  checks: { labelZh: '环境检查', labelEn: 'Checks', viewZh: '环境检查', viewEn: 'Checks' },
  skills: { labelZh: '技能管理', labelEn: 'Skills', viewZh: '技能管理', viewEn: 'Skills' },
  settings: { labelZh: '环境与设置', labelEn: 'Settings', viewZh: '环境与设置', viewEn: 'Settings' },
  'new-demand': { labelZh: '新建需求', labelEn: 'New Demand', viewZh: '新建需求', viewEn: 'New Demand' },
  'skill-quick-pick': { labelZh: '运行技能', labelEn: 'Run Skill', viewZh: '运行技能', viewEn: 'Run Skill' },
}

export function navigationIntentHint(view: NavigationIntentView, locale: StatusBarLocale): StatusBarWorkHint {
  const copy = INTENT_LABELS[view] ?? INTENT_LABELS.workroute
  return locale === 'en'
    ? { label: copy.labelEn, view: copy.viewEn }
    : { label: copy.labelZh, view: copy.viewZh }
}

export interface NavigationIntentDispatchInput {
  readonly view: NavigationIntentView
  readonly filter?: string
  readonly ticketKey?: string
  /** Whether unacked intents switch `flowdeck-work` into accent guide hint after 300ms (default true). */
  readonly showWorkHint?: boolean
}

export interface NavigationIntentControllerDeps {
  readonly orca: Pick<OrcaWorkerApi, 'panels'>
  readonly onHintChange: () => void
  readonly now?: () => number
  readonly ttlMs?: number
  readonly ackWindowMs?: number
  readonly createId?: () => string
}

export interface NavigationIntentController {
  dispatch(input: NavigationIntentDispatchInput): NavigationIntent
  openTargetOrConsumePending(fallbackView?: NavigationIntentView): NavigationIntent
  ack(id: string): boolean
  consumeForBootstrap(): NavigationIntent | null
  currentHint(locale: StatusBarLocale): StatusBarWorkHint | null
  peekPending(): NavigationIntent | null
  dispose(): void
}

export function createNavigationIntentController(deps: NavigationIntentControllerDeps): NavigationIntentController {
  const now = deps.now ?? (() => Date.now())
  const ttlMs = deps.ttlMs ?? NAVIGATION_INTENT_TTL_MS
  const ackWindowMs = deps.ackWindowMs ?? NAVIGATION_ACK_WINDOW_MS
  const createId = deps.createId ?? (() => crypto.randomUUID())

  let pending: NavigationIntent | null = null
  let hintActive = false
  let ackTimer: NodeJS.Timeout | undefined
  let expiryTimer: NodeJS.Timeout | undefined
  let disposed = false

  const cancelTimers = (): void => {
    if (ackTimer !== undefined) {
      clearTimeout(ackTimer)
      ackTimer = undefined
    }
    if (expiryTimer !== undefined) {
      clearTimeout(expiryTimer)
      expiryTimer = undefined
    }
  }

  const notifyHintChange = (): void => {
    if (!disposed) deps.onHintChange()
  }

  const clearState = (notifyIfHintChanged: boolean): void => {
    const wasHint = hintActive
    cancelTimers()
    pending = null
    hintActive = false
    if (notifyIfHintChanged && wasHint) notifyHintChange()
  }

  const expireIfStale = (notifyIfHintChanged: boolean): boolean => {
    if (!pending) return false
    if (pending.expiresAt > now()) return false
    clearState(notifyIfHintChanged)
    return true
  }

  const dispatch = (input: NavigationIntentDispatchInput): NavigationIntent => {
    const wasHint = hintActive
    cancelTimers()
    hintActive = false
    const intent: NavigationIntent = {
      id: createId(),
      view: input.view,
      ...(typeof input.filter === 'string' && input.filter !== '' ? { filter: input.filter } : {}),
      ...(typeof input.ticketKey === 'string' && input.ticketKey !== '' ? { ticketKey: input.ticketKey } : {}),
      expiresAt: now() + ttlMs,
    }
    if (disposed) return intent
    pending = intent
    if (wasHint) notifyHintChange()

    deps.orca.panels.post('flowdeck.navigate', intent)

    if (input.showWorkHint !== false) {
      ackTimer = setTimeout(() => {
        ackTimer = undefined
        if (disposed || pending?.id !== intent.id) return
        if (pending.expiresAt <= now()) {
          clearState(true)
          return
        }
        hintActive = true
        notifyHintChange()
      }, Math.max(0, ackWindowMs))
      ackTimer.unref?.()
    }

    expiryTimer = setTimeout(() => {
      expiryTimer = undefined
      if (disposed || pending?.id !== intent.id) return
      clearState(true)
    }, Math.max(0, ttlMs))
    expiryTimer.unref?.()

    return intent
  }

  const openTargetOrConsumePending = (fallbackView: NavigationIntentView = 'workroute'): NavigationIntent => {
    expireIfStale(true)
    if (pending) {
      const existing = pending
      const wasHint = hintActive
      return dispatch({
        view: existing.view,
        filter: existing.filter,
        ticketKey: existing.ticketKey,
        showWorkHint: !wasHint,
      })
    }
    return dispatch({ view: fallbackView, showWorkHint: true })
  }

  return {
    dispatch,
    openTargetOrConsumePending,
    ack(id: string): boolean {
      if (disposed || typeof id !== 'string' || id === '') return false
      expireIfStale(true)
      if (!pending || pending.id !== id) return false
      clearState(true)
      return true
    },
    consumeForBootstrap(): NavigationIntent | null {
      if (disposed) return null
      expireIfStale(true)
      if (!pending) return null
      const consumed = pending
      clearState(true)
      return consumed
    },
    currentHint(locale: StatusBarLocale): StatusBarWorkHint | null {
      if (disposed) return null
      expireIfStale(false)
      if (!hintActive || !pending) return null
      return navigationIntentHint(pending.view, locale)
    },
    peekPending(): NavigationIntent | null {
      expireIfStale(false)
      return pending ? { ...pending } : null
    },
    dispose(): void {
      disposed = true
      cancelTimers()
      pending = null
      hintActive = false
    },
  }
}
