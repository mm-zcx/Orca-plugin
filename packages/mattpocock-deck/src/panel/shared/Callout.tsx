/** 提示族原语（规格 2-16c）：语义色只上边框和图标，底色统一走 --orca-secondary；`variant="bar"` 是无框无底的行内提示（左侧 2 px 语气条）。 */
import * as React from 'react'
import { Icon, type IconName } from './icons.tsx'

export type CalloutTone = 'info' | 'warning' | 'danger' | 'success'

const TONE_ICON: Readonly<Record<CalloutTone, IconName>> = {
  info: 'info',
  warning: 'alert-triangle',
  danger: 'circle-alert',
  success: 'circle-check',
}

export interface CalloutAction {
  readonly label: React.ReactNode
  readonly onAction: () => void
  readonly testId?: string
}

export interface CalloutProps {
  readonly tone: CalloutTone
  readonly title?: React.ReactNode
  readonly children?: React.ReactNode
  /** Defaults to the tone's own icon; pass `null` for none. */
  readonly icon?: IconName | React.ReactNode
  readonly action?: CalloutAction
  readonly actions?: React.ReactNode
  readonly className?: string
  readonly testId?: string
  readonly compact?: boolean
  /**
   * `bordered` (default) is the 2-16c box: 1 px tone border + --orca-secondary fill.
   * `bar` is the inline notice form (3-21e / 3-22k / 3-22o): no border, no fill, a 2 px
   * tone bar on the left, 12 px text that may wrap.
   */
  readonly variant?: 'bordered' | 'bar'
}

export function Callout(props: CalloutProps): React.JSX.Element {
  const { tone, title, children, icon, action, actions, className, testId, compact = false, variant = 'bordered' } = props
  const iconNode: React.ReactNode = icon === undefined
    ? <Icon name={TONE_ICON[tone]} size={16} />
    : icon === null
      ? null
      : typeof icon === 'string'
        ? <Icon name={icon as IconName} size={16} />
        : icon
  const classes = ['ms-callout', `is-${tone}`, compact ? 'is-compact' : '', variant === 'bar' ? 'is-bar' : '', className ?? ''].filter(Boolean).join(' ')
  return (
    <div className={classes} data-tone={tone} role={tone === 'danger' ? 'alert' : 'status'} data-testid={testId}>
      {iconNode !== null ? <span className="ms-callout-icon" aria-hidden="true">{iconNode}</span> : null}
      <div className="ms-callout-body">
        {title != null ? <div className="ms-callout-title">{title}</div> : null}
        {children != null ? <div className="ms-callout-text">{children}</div> : null}
      </div>
      {action != null || actions != null ? (
        <div className="ms-callout-actions">
          {action != null ? (
            <button type="button" className="ms-btn is-outline ms-callout-action" data-testid={action.testId} onClick={action.onAction}>
              {action.label}
            </button>
          ) : null}
          {actions}
        </div>
      ) : null}
    </div>
  )
}
