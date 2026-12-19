/**
 * src/panel/shell/ToastBar.tsx —— 全局底栏 Toast 纪律（Spec §7.5 #5）
 *
 * 规则：
 *   - 最多同时展示 1 条（队列上限 3；新错误 / 持久化提示立即顶替成功 Toast）；
 *   - 成功 / 信息提示 3.5 s 自动消失，悬停或键盘聚焦时暂停计时；
 *   - 失败 / 运行中终端冲突（`jumpedBusy`）Toast 持久常驻（`persist: true`），提供明确下一步按钮与关闭 `×`。
 */
import * as React from 'react'
import type { LocaleCode } from '../state/shared-prefs.js'
import { Icon } from '../shared/icons.js'
import type { TranslateFn } from './i18n.js'

export const TOAST_SUCCESS_MS = 3_500
export const TOAST_QUEUE_CAP = 3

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

export interface ToastBarProps {
  readonly hub: ToastHub
  readonly locale: LocaleCode
  /** 词表翻译（shell.toast.dismiss）；不传则按 locale 取内置字面量。 */
  readonly tr?: TranslateFn
}

export function ToastBar({ hub, locale, tr }: ToastBarProps): React.ReactElement | null {
  const toast = React.useSyncExternalStore(hub.subscribe, hub.getCurrent, hub.getCurrent)
  const [paused, setPaused] = React.useState(false)
  const remainingRef = React.useRef<number>(TOAST_SUCCESS_MS)
  const startedAtRef = React.useRef<number>(0)

  React.useEffect(() => {
    remainingRef.current = TOAST_SUCCESS_MS
    setPaused(false)
  }, [toast?.id])

  React.useEffect(() => {
    if (!toast || toast.persist || paused) return
    startedAtRef.current = Date.now()
    const delay = Math.max(50, remainingRef.current)
    const timer = globalThis.setTimeout(() => {
      hub.dismiss(toast.id)
    }, delay)
    return () => {
      globalThis.clearTimeout(timer)
      const elapsed = Date.now() - startedAtRef.current
      remainingRef.current = Math.max(0, remainingRef.current - elapsed)
    }
  }, [hub, paused, toast])

  if (!toast) return null
  const isZh = locale !== 'en'
  const tk = (key: string, zh: string, en: string): string => (tr ? tr(key) : isZh ? zh : en)

  return (
    <div className="ms-toast-layer" data-testid="shell-toast-layer">
      <div
        className={`ms-toast is-${toast.tone}`}
        role={toast.tone === 'danger' || toast.persist ? 'alert' : 'status'}
        data-testid="shell-toast"
        data-tone={toast.tone}
        data-persist={toast.persist ? 'true' : 'false'}
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocusCapture={() => setPaused(true)}
        onBlurCapture={(e) => {
          const next = e.relatedTarget as Node | null
          if (!next || !e.currentTarget.contains(next)) setPaused(false)
        }}
      >
        <div className="ms-toast-row">
          <span className="ms-toast-msg">{toast.message}</span>
          <button
            type="button"
            className="ms-btn is-ghost is-icon is-sm ms-toast-close"
            data-testid="shell-toast-dismiss"
            aria-label={tk('shell.toast.dismiss', '关闭提示', 'Dismiss')}
            onClick={() => hub.dismiss(toast.id)}
          >
            <Icon name="x" />
          </button>
        </div>
        {toast.actions.length > 0 && (
          <div className="ms-toast-actions">
            {toast.actions.map((action) => (
              <button
                key={action.id}
                type="button"
                className={`ms-btn is-sm${action.primary ? ' is-primary' : ''}`}
                data-testid={action.testId}
                onClick={() => {
                  hub.dismiss(toast.id)
                  action.onClick()
                }}
              >
                {action.label}
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
