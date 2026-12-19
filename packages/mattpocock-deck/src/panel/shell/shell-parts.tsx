/**
 * src/panel/shell/shell-parts.tsx —— 应用壳拆分子组件（错误边界；底部状态胶囊已按 UI-fit 2-18 删除）
 */

import * as React from 'react'

interface ErrorBoundaryProps {
  readonly resetKey: string
  readonly title: string
  readonly retryLabel: string
  readonly children: React.ReactNode
}

interface ErrorBoundaryState {
  readonly error: Error | null
}

export class TabErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error: Error): ErrorBoundaryState {
    return { error }
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps): void {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null })
    }
  }

  render(): React.ReactNode {
    if (this.state.error) {
      return (
        <div className="ms-error-card" role="alert">
          <strong>{this.props.title}</strong>
          <p className="ms-muted-text">{this.state.error.message}</p>
          <button type="button" className="ms-btn" onClick={() => this.setState({ error: null })}>
            {this.props.retryLabel}
          </button>
        </div>
      )
    }
    return this.props.children
  }
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') return false
  const el = target as {
    tagName?: unknown
    readOnly?: unknown
    disabled?: unknown
    isContentEditable?: unknown
    closest?: (selector: string) => Element | null
    getAttribute?: (name: string) => string | null
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : ''
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return !el.disabled && !el.readOnly
  }
  if (el.isContentEditable) return true
  if (typeof el.closest === 'function') {
    if (el.closest('[contenteditable="true"]') || el.closest('[role="textbox"]')) return true
  }
  return el.getAttribute?.('contenteditable') === 'true'
}
