/**
 * src/panel/shell/ToastBar.tsx —— 全站唯一底栏 Toast（FS-10）
 *
 * 规则：
 *   - 全面板唯一通知通道：同时承接宿主 `deck.notice` 与面板自身反馈（零双层叠压）；
 *   - 每条带 16px Lucide 语义图标 + 左侧 3px 语气色条；
 *   - `info`/`success` 3.5s、`warning` 5s 自动消失，悬停或键盘聚焦时暂停计时；
 *   - `danger` / `persist: true` 持久常驻，提供明确下一步按钮与关闭 `×`。
 */
import * as React from 'react'
import type { LocaleCode } from '../state/shared-prefs.js'
import { Icon, type IconName } from '../shared/icons.js'
import type { TranslateFn } from './i18n.js'
import {
  HOST_NOTICE_MERGE_WINDOW_MS,
  TOAST_QUEUE_CAP,
  TOAST_SUCCESS_MS,
  TOAST_WARNING_MS,
  createToastHub,
  mergeHostWarningMessage,
  pushNoticeToToast,
  type DeckToast,
  type DeckToastAction,
  type DeckToastInput,
  type DeckToastSource,
  type DeckToastTone,
  type PanelNoticeAction,
  type PanelNoticeInput,
  type PushNoticeToToastOptions,
  type ToastHub,
  type ToastHubOptions,
} from './toast-hub.js'

export {
  HOST_NOTICE_MERGE_WINDOW_MS,
  TOAST_QUEUE_CAP,
  TOAST_SUCCESS_MS,
  TOAST_WARNING_MS,
  createToastHub,
  mergeHostWarningMessage,
  pushNoticeToToast,
  type DeckToast,
  type DeckToastAction,
  type DeckToastInput,
  type DeckToastSource,
  type DeckToastTone,
  type PanelNoticeAction,
  type PanelNoticeInput,
  type PushNoticeToToastOptions,
  type ToastHub,
  type ToastHubOptions,
}

const TOAST_TONE_ICON: Readonly<Record<DeckToastTone, IconName>> = {
  success: 'circle-check',
  info: 'info',
  warning: 'alert-triangle',
  danger: 'circle-alert',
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
    remainingRef.current = toast?.durationMs ?? TOAST_SUCCESS_MS
    setPaused(false)
  }, [toast?.id, toast?.durationMs])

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
        data-source={toast.source}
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
          <span className={`ms-toast-icon is-${toast.tone}`} aria-hidden="true">
            <Icon name={TOAST_TONE_ICON[toast.tone] ?? 'info'} size={16} />
          </span>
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
