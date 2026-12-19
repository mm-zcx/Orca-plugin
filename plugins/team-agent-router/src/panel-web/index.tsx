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
import {
  createTarPanelController,
  type TarPanelController,
} from './state'
import { TarPanelApp } from './App'

export { TarPanelApp } from './App'

type TarWindow = Window & {
  orca?: TarFrameApi
  __TAR_PANEL_BOOTED__?: boolean
}

export function mountTarPanel(container: HTMLElement, frame?: TarFrameApi | null): {
  controller: TarPanelController
  dispose: () => void
} {
  const initialTheme = readHostTheme()
  applyHostTheme(initialTheme)

  const rpc = createTarRpcClient(frame)
  const controller = createTarPanelController(rpc, { initialTheme })

  const render = (): void => {
    const current = controller.getState()
    applyHostTheme(current.theme)
    renderToDom(<TarPanelApp state={current} controller={controller} />, container)
  }

  const unsubscribeStore = controller.subscribe(render)
  const hostEvents = controller.attachHostEvents()

  render()
  void controller.bootstrap()

  return {
    controller,
    dispose() {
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
