/**
 * src/panel/shell/toast-hub.ts —— 全局底栏 Toast 队列与 W-28 宿主警告去重协调器（纯逻辑，无 JSX）
 */

export const TOAST_SUCCESS_MS = 3_500
export const TOAST_QUEUE_CAP = 3
/** 2-28（信得过 3）：宿主警告与自绘成功条在 500 ms 窗口内合并成一条 warning，不让相反语气同屏。 */
export const HOST_NOTICE_MERGE_WINDOW_MS = 500

export type DeckToastTone = 'success' | 'warning' | 'danger' | 'info'

export interface DeckToastAction {
  readonly id: string
  readonly label: string
  readonly primary?: boolean
  readonly testId?: string
  readonly onClick: () => void
}

export interface DeckToastInput {
  readonly tone?: DeckToastTone
  readonly message: string
  readonly persist?: boolean
  readonly actions?: readonly DeckToastAction[]
}

export interface DeckToast extends DeckToastInput {
  readonly id: number
  readonly tone: DeckToastTone
  readonly persist: boolean
  readonly actions: readonly DeckToastAction[]
}

export interface ToastHub {
  push(input: DeckToastInput): number
  dismiss(id?: number): void
  clear(): void
  getCurrent(): DeckToast | null
  subscribe(listener: () => void): () => void
}

function isHighPriority(toast: Pick<DeckToast, 'tone' | 'persist'>): boolean {
  return toast.persist || toast.tone === 'danger' || toast.tone === 'warning'
}

export function createToastHub(): ToastHub {
  let seq = 0
  let current: DeckToast | null = null
  const queue: DeckToast[] = []
  const listeners = new Set<() => void>()

  const emit = (): void => {
    for (const listener of Array.from(listeners)) {
      try {
        listener()
      } catch {}
    }
  }

  const push = (input: DeckToastInput): number => {
    const tone: DeckToastTone = input.tone ?? 'success'
    const persist = input.persist === true || tone === 'danger'
    const next: DeckToast = {
      id: ++seq,
      tone,
      message: input.message,
      persist,
      actions: input.actions ? [...input.actions] : [],
    }

    if (!current) {
      current = next
      emit()
      return next.id
    }

    // Spec §7.5 #5：新错误 / 持久化提示立即顶替成功 Toast；同级成功提示也替换为最新一条避免陈旧滞留。
    if (isHighPriority(next) || !isHighPriority(current)) {
      current = next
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
    emit()
  }

  const clear = (): void => {
    const changed = current !== null || queue.length > 0
    current = null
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

export interface HostNoticeLike {
  readonly level: 'info' | 'warning' | 'error'
  readonly message: string
}

export interface HostNoticeSink<T extends HostNoticeLike = HostNoticeLike> {
  readonly push: (notice: T) => void
  readonly dismiss: () => void
  readonly getSnapshot: () => (T & { readonly id?: number }) | null
}

/** 2-28：把成功句与宿主警告句合进一条 warning 提示，避免重复拼接同一段正文。 */
export function mergeHostWarningMessage(successMessage: string, hostWarningMessage: string): string {
  const s = successMessage.trim()
  const w = hostWarningMessage.trim()
  if (!w) return s
  if (!s) return w
  if (w.includes(s)) return w
  if (s.includes(w)) return s
  return `${s} · ${w}`
}

/**
 * 2-28（W-28 信得过 3）：协调自绘 ToastHub 与宿主 NoticeHub。
 * 收到 level 为 warning / error 的宿主通知时，若 500 ms 内已推或将推 success toast，
 * 则不同屏展示两条，合为一条 tone: 'warning' 留在自绘 ToastBar 里。
 */
export function createHostNoticeToastCoordinator<T extends HostNoticeLike>(options: {
  readonly toastHub: ToastHub
  readonly noticeHub: HostNoticeSink<T>
  readonly windowMs?: number
  readonly now?: () => number
  /** 可选把宿主通知上的动作（如复制路径/链接、切页签）转成自绘 ToastBar 的按钮，合并时不丢恢复入口。 */
  readonly toToastAction?: (notice: T) => DeckToastAction | null
}): {
  readonly toastHub: ToastHub
  readonly pushHostNotice: (notice: T) => void
} {
  const { toastHub, noticeHub, windowMs = HOST_NOTICE_MERGE_WINDOW_MS, now = () => Date.now(), toToastAction } = options
  let lastSuccess: { id: number; message: string; at: number } | null = null
  let lastHostWarn: { notice: T; at: number } | null = null

  const withinWindow = (ts: number, at: number): boolean => ts - at >= 0 && ts - at <= windowMs

  const combineActions = (existing: readonly DeckToastAction[] | undefined, notice: T): DeckToastAction[] => {
    const base = existing ? [...existing] : []
    const extra = toToastAction?.(notice)
    if (extra && !base.some((item) => item.id === extra.id)) base.push(extra)
    return base
  }

  const wrappedToastHub: ToastHub = {
    push(input) {
      const tone: DeckToastTone = input.tone ?? 'success'
      const ts = now()
      if (tone === 'success') {
        const activeHost = noticeHub.getSnapshot()
        if (
          activeHost
          && (activeHost.level === 'warning' || activeHost.level === 'error')
          && lastHostWarn
          && withinWindow(ts, lastHostWarn.at)
        ) {
          const mergedNotice = lastHostWarn.notice
          const merged = mergeHostWarningMessage(input.message, mergedNotice.message)
          lastHostWarn = null
          lastSuccess = null
          noticeHub.dismiss()
          return toastHub.push({
            ...input,
            tone: 'warning',
            message: merged,
            actions: combineActions(input.actions, mergedNotice),
          })
        }
        const id = toastHub.push(input)
        lastSuccess = { id, message: input.message, at: ts }
        return id
      }
      lastSuccess = null
      return toastHub.push(input)
    },
    dismiss(id) {
      if (lastSuccess && (id === undefined || id === lastSuccess.id)) lastSuccess = null
      toastHub.dismiss(id)
    },
    clear() {
      lastSuccess = null
      toastHub.clear()
    },
    getCurrent: () => toastHub.getCurrent(),
    subscribe: (listener) => toastHub.subscribe(listener),
  }

  const pushHostNotice = (notice: T): void => {
    const ts = now()
    if (notice.level === 'warning' || notice.level === 'error') {
      const current = toastHub.getCurrent()
      if (
        current
        && current.tone === 'success'
        && lastSuccess
        && current.id === lastSuccess.id
        && withinWindow(ts, lastSuccess.at)
      ) {
        const merged = mergeHostWarningMessage(lastSuccess.message, notice.message)
        lastSuccess = null
        lastHostWarn = null
        toastHub.push({
          tone: 'warning',
          persist: current.persist,
          message: merged,
          actions: combineActions(current.actions, notice),
        })
        return
      }
      lastHostWarn = { notice, at: ts }
    }
    noticeHub.push(notice)
  }

  return { toastHub: wrappedToastHub, pushHostNotice }
}
