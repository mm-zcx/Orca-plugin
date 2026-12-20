/**
 * src/panel/shell/toast-hub.ts —— 单通道全局底栏 Toast 队列（FS-10，内聚 W-28 500ms 同窗合并，纯逻辑无 JSX）
 *
 * 规则：
 *   - 全面板唯一通知队列：宿主 `deck.notice` 与面板自身反馈全部进入同一 `ToastHub`；
 *   - `info` / `success` 默认 3.5s、`warning` 默认 5s、`danger` / `persist: true` 常驻；
 *   - W-28（500ms 同窗防相反语气）：`source: 'host'` 的 `warning`/`danger` 与 `source: 'panel'` 的 `success`
 *     在 500ms 窗口内自动合并为单条 `warning`（保留双方恢复动作，绝不同屏显示相反语气）。
 */

export const TOAST_SUCCESS_MS = 3_500
export const TOAST_WARNING_MS = 5_000
export const TOAST_QUEUE_CAP = 3
/** W-28：宿主警告/错误与面板成功条在 500 ms 窗口内合并成一条 warning，不让相反语气同屏。 */
export const HOST_NOTICE_MERGE_WINDOW_MS = 500

export type DeckToastTone = 'success' | 'warning' | 'danger' | 'info'
export type DeckToastSource = 'panel' | 'host'

export interface DeckToastAction {
  readonly id: string
  readonly label: string
  readonly primary?: boolean
  readonly testId?: string
  readonly onClick: () => void
}

export interface DeckToastInput {
  readonly tone?: DeckToastTone
  readonly source?: DeckToastSource
  readonly message: string
  readonly persist?: boolean
  readonly durationMs?: number
  readonly actions?: readonly DeckToastAction[]
}

export interface DeckToast extends DeckToastInput {
  readonly id: number
  readonly tone: DeckToastTone
  readonly source: DeckToastSource
  readonly persist: boolean
  readonly durationMs: number
  readonly actions: readonly DeckToastAction[]
}

export interface ToastHubOptions {
  readonly now?: () => number
  readonly mergeWindowMs?: number
}

export interface ToastHub {
  push(input: DeckToastInput): number
  dismiss(id?: number): void
  clear(): void
  getCurrent(): DeckToast | null
  subscribe(listener: () => void): () => void
}

/** `deck.notice` 及面板自身产生的受拒打开通知（`copy` 动作）。 */
export type PanelNoticeAction =
  | { readonly kind: 'switchTab'; readonly tab: 'board' | 'map-v2' | 'workroute' | 'skills' | 'checks' | 'settings' }
  | { readonly kind: 'copy'; readonly what: 'path' | 'link'; readonly text: string }

export interface PanelNoticeInput {
  readonly level: 'info' | 'warning' | 'error'
  readonly message: string
  readonly action?: PanelNoticeAction
}

export interface PushNoticeToToastOptions {
  readonly isZh?: boolean
  readonly onSwitchTab?: (tab: 'board' | 'map-v2' | 'workroute' | 'skills' | 'checks' | 'settings') => void
  readonly copyText?: (text: string) => Promise<boolean>
}

function isHighPriority(toast: Pick<DeckToast, 'tone' | 'persist'>): boolean {
  return toast.persist || toast.tone === 'danger' || toast.tone === 'warning'
}

function defaultDurationFor(tone: DeckToastTone): number {
  return tone === 'warning' ? TOAST_WARNING_MS : TOAST_SUCCESS_MS
}

function combineActions(
  primary: readonly DeckToastAction[],
  secondary: readonly DeckToastAction[],
): DeckToastAction[] {
  const merged = [...primary]
  for (const item of secondary) {
    if (!merged.some((existing) => existing.id === item.id)) {
      merged.push(item)
    }
  }
  return merged
}

/** W-28：把成功句与宿主警告句合进一条 warning 提示，避免重复拼接同一段正文。 */
export function mergeHostWarningMessage(successMessage: string, hostWarningMessage: string): string {
  const s = successMessage.trim()
  const w = hostWarningMessage.trim()
  if (!w) return s
  if (!s) return w
  if (w.includes(s)) return w
  if (s.includes(w)) return s
  return `${s} · ${w}`
}

export function createToastHub(options: ToastHubOptions = {}): ToastHub {
  const now = options.now ?? (() => Date.now())
  const mergeWindowMs = options.mergeWindowMs ?? HOST_NOTICE_MERGE_WINDOW_MS

  let seq = 0
  let current: DeckToast | null = null
  let currentPushedAt = 0
  const queue: DeckToast[] = []
  const listeners = new Set<() => void>()

  const emit = (): void => {
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch {}
    }
  }

  const withinWindow = (ts: number, at: number): boolean => ts - at >= 0 && ts - at <= mergeWindowMs

  const push = (input: DeckToastInput): number => {
    const ts = now()
    const tone: DeckToastTone = input.tone ?? 'success'
    const source: DeckToastSource = input.source ?? 'panel'
    const persist = input.persist === true || tone === 'danger'
    const durationMs = typeof input.durationMs === 'number' && Number.isFinite(input.durationMs) && input.durationMs > 0
      ? input.durationMs
      : defaultDurationFor(tone)
    const actions = input.actions ? [...input.actions] : []

    // W-28：500ms 窗口内，宿主 warning/danger 与面板 success 合并为单条 warning 并保留双方动作。
    if (current && withinWindow(ts, currentPushedAt)) {
      const hostWarnOverPanelSuccess =
        source === 'host'
        && (tone === 'warning' || tone === 'danger')
        && current.source === 'panel'
        && current.tone === 'success'
      const panelSuccessOverHostWarn =
        source === 'panel'
        && tone === 'success'
        && current.source === 'host'
        && (current.tone === 'warning' || current.tone === 'danger')

      if (hostWarnOverPanelSuccess || panelSuccessOverHostWarn) {
        const successMsg = hostWarnOverPanelSuccess ? current.message : input.message
        const warnMsg = hostWarnOverPanelSuccess ? input.message : current.message
        const mergedPersist = current.persist || (input.persist === true)
        const merged: DeckToast = {
          id: ++seq,
          tone: 'warning',
          source: 'host',
          message: mergeHostWarningMessage(successMsg, warnMsg),
          persist: mergedPersist,
          durationMs: TOAST_WARNING_MS,
          actions: hostWarnOverPanelSuccess
            ? combineActions(current.actions, actions)
            : combineActions(actions, current.actions),
        }
        current = merged
        currentPushedAt = ts
        emit()
        return merged.id
      }
    }

    const next: DeckToast = {
      id: ++seq,
      tone,
      source,
      message: input.message,
      persist,
      durationMs,
      actions,
    }

    if (!current) {
      current = next
      currentPushedAt = ts
      emit()
      return next.id
    }

    // Spec §7.5 #5：新错误 / 持久化提示立即顶替成功 Toast；同级非高优提示也替换为最新一条避免陈旧滞留。
    if (isHighPriority(next) || !isHighPriority(current)) {
      current = next
      currentPushedAt = ts
      emit()
      return next.id
    }

    if (queue.length >= TOAST_QUEUE_CAP) queue.shift()
    queue.push(next)
    return next.id
  }

  const dismiss = (id?: number): void => {
    if (!current) return
    if (id !== undefined && current.id !== id) return
    current = queue.shift() ?? null
    currentPushedAt = current ? now() : 0
    emit()
  }

  const clear = (): void => {
    const changed = current !== null || queue.length > 0
    current = null
    currentPushedAt = 0
    queue.length = 0
    if (changed) emit()
  }

  return {
    push,
    dismiss,
    clear,
    getCurrent: () => current,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
  }
}

/**
 * FS-10：将宿主 `deck.notice`（或受拒打开产生的本地通知）统一送入单一 `ToastHub`：
 *   - `info` → 3.5s
 *   - `warning` → 5s
 *   - `error` → `persist: true`
 */
export function pushNoticeToToast(
  hub: ToastHub,
  notice: PanelNoticeInput,
  options: PushNoticeToToastOptions = {},
): number {
  const isZh = options.isZh !== false
  const actions: DeckToastAction[] = []

  if (notice.action?.kind === 'switchTab' && options.onSwitchTab) {
    const targetTab = notice.action.tab
    const onSwitchTab = options.onSwitchTab
    actions.push({
      id: `host-switch-tab:${targetTab}`,
      label: isZh ? '查看' : 'View',
      testId: 'orca-notice-action',
      onClick: () => onSwitchTab(targetTab),
    })
  } else if (notice.action?.kind === 'copy' && options.copyText) {
    const { what, text } = notice.action
    const copyText = options.copyText
    actions.push({
      id: `host-copy:${what}`,
      label: isZh ? (what === 'path' ? '复制路径' : '复制链接') : 'Copy',
      testId: 'orca-notice-copy',
      onClick: () => {
        void copyText(text)
      },
    })
  }

  const tone: DeckToastTone = notice.level === 'error'
    ? 'danger'
    : notice.level === 'warning'
      ? 'warning'
      : 'info'
  const persist = notice.level === 'error'
  const durationMs = notice.level === 'warning' ? TOAST_WARNING_MS : TOAST_SUCCESS_MS

  return hub.push({
    tone,
    source: 'host',
    message: notice.message,
    persist,
    durationMs,
    actions,
  })
}
