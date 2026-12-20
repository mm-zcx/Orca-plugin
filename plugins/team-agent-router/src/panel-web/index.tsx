/** @jsx h */
/** @jsxFrag Fragment */
import './styles.css'
import { h, renderToDom } from './ui-runtime'
import {
  applyHostTheme,
  createTarRpcClient,
  readHostTheme,
  type TarFrameApi,
} from './bridge'
import { formatDurationMs, formatShortCountdown } from './failover-ui'
import {
  createTarPanelController,
  type TarPanelController,
  type TarPanelState,
} from './state'
import { TarPanelApp } from './App'

export { TarPanelApp } from './App'

type TarWindow = Window & {
  orca?: TarFrameApi
  __TAR_PANEL_BOOTED__?: boolean
}

function hasActiveTimedCountdown(state: TarPanelState): boolean {
  const entries = state.status?.cooldowns?.entries || []
  if (entries.some((e) => typeof e?.expiresAt === 'number' && Number.isFinite(e.expiresAt))) {
    return true
  }
  if (
    state.dispatchFeedback?.kind === 'all_cooled'
    && typeof state.dispatchFeedback.earliestExpiresAt === 'number'
    && Number.isFinite(state.dispatchFeedback.earliestExpiresAt)
  ) {
    return true
  }
  return false
}

function isFormControlFocused(container: HTMLElement): boolean {
  if (typeof document === 'undefined') return false
  const active = document.activeElement
  if (!active || !container.contains(active)) return false
  const tag = active.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

function patchCountdownNodesInPlace(container: HTMLElement, nowMs: number): void {
  const nodes = container.querySelectorAll('[data-countdown-expires]')
  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i] as HTMLElement
    const raw = el.getAttribute('data-countdown-expires')
    if (!raw) continue
    const expiresAt = Number(raw)
    if (!Number.isFinite(expiresAt)) continue
    const rem = Math.max(0, expiresAt - nowMs)
    const fmt = el.getAttribute('data-countdown-format')
    el.textContent = fmt === 'short' ? formatShortCountdown(rem) : formatDurationMs(rem)
  }
}

export function mountTarPanel(container: HTMLElement, frame?: TarFrameApi | null): {
  controller: TarPanelController
  dispose: () => void
} {
  const initialTheme = readHostTheme()
  applyHostTheme(initialTheme)

  const rpc = createTarRpcClient(frame)
  const controller = createTarPanelController(rpc, { initialTheme })
  let lastScrolledSeq = 0

  const render = (): void => {
    const current = controller.getState()
    applyHostTheme(current.theme)
    renderToDom(<TarPanelApp state={current} controller={controller} />, container)

    const anchor = current.navigationAnchor
    if (anchor && anchor.seq !== lastScrolledSeq) {
      const targetEl = container.querySelector(
        `#tar-anchor-${anchor.target}, [data-anchor="${anchor.target}"]`,
      ) as HTMLElement | null
      if (targetEl) {
        lastScrolledSeq = anchor.seq
        if (typeof targetEl.scrollIntoView === 'function') {
          targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' })
        }
      }
    }
  }

  const unsubscribeStore = controller.subscribe(render)
  const hostEvents = controller.attachHostEvents()

  // Per-second client-side countdown refresh without stealing interactive focus
  const tickTimer = setInterval(() => {
    const current = controller.getState()
    if (!hasActiveTimedCountdown(current)) return
    const now = Date.now()
    const entries = current.status?.cooldowns?.entries || []
    const anyJustExpired = entries.some(
      (e) => typeof e?.expiresAt === 'number' && Number.isFinite(e.expiresAt) && e.expiresAt <= now,
    )
    if (isFormControlFocused(container) && !anyJustExpired) {
      patchCountdownNodesInPlace(container, now)
      return
    }
    controller.tickNow(now)
  }, 1000)

  render()
  void controller.bootstrap()

  return {
    controller,
    dispose() {
      clearInterval(tickTimer)
      hostEvents.dispose()
      unsubscribeStore()
    },
  }
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const win = window as TarWindow
  const rootEl = document.getElementById('root')
  if (rootEl) {
    win.__TAR_PANEL_BOOTED__ = true
    mountTarPanel(rootEl, win.orca)
  }
}
