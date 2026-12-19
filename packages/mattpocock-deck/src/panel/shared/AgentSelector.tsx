/**
 * src/panel/shared/AgentSelector.tsx —— 共用 Agent 选择器（AG-03）
 *
 * 被偏好页、Confirm Dispatch（T1 & T2）、环境检查卡片与 Map V2 DAG 编排四处复用：
 *   - 拿到 `deck.agents.catalog` 已安装列表时渲染 32 px `<select>`（r8、shadow-xs、Lucide chevron-down），原样全列不做白名单过滤；
 *   - 若已保存值不在已安装列表内，保留该选中项并标注「（未检测到）」/「(not detected)」，绝不静默重置为 `claude`；
 *   - 远端工作区或目录探测失败时自动退回 32 px `<input>` 手动编辑框并附 12 px 说明文案。
 */
import * as React from 'react'

import type { InstalledAgentInfo } from '../../../../../plugins/mattpocock-deck/src/orca-types.ts'
import type { LocaleCode } from '../state/shared-prefs.js'

export interface AgentSelectorProps {
  readonly id?: string
  readonly value: string
  readonly agents: readonly InstalledAgentInfo[]
  /** True when `deck.agents.catalog` succeeded locally with available agents; false falls back to text `<input>`. */
  readonly available: boolean
  readonly locale: LocaleCode
  readonly disabled?: boolean
  readonly testId?: string
  readonly ariaLabel?: string
  readonly fallbackHint?: string
  readonly placeholder?: string
  readonly onChange: (nextAgent: string) => void
}

export function ChevronDownSvg({ className = 'ms-icon-14' }: { readonly className?: string }): React.ReactElement {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  )
}

export function ChevronRightSvg({ className = 'ms-icon-14' }: { readonly className?: string }): React.ReactElement {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="m9 18 6-6-6-6" />
    </svg>
  )
}

export function PlaySvg({ className = 'ms-icon-12' }: { readonly className?: string }): React.ReactElement {
  return (
    <svg
      className={className}
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="currentColor"
      stroke="none"
      aria-hidden="true"
    >
      <polygon points="6 4 20 12 6 20 6 4" />
    </svg>
  )
}

export function RefreshSvg({ className = 'ms-icon-14' }: { readonly className?: string }): React.ReactElement {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M21 12a9 9 0 0 0-9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" />
      <path d="M3 3v5h5" />
      <path d="M3 12a9 9 0 0 0 9 9 9.75 9.75 0 0 0 6.74-2.74L21 16" />
      <path d="M16 16h5v5" />
    </svg>
  )
}

export function CopySvg({ className = 'ms-icon-14' }: { readonly className?: string }): React.ReactElement {
  return (
    <svg
      className={className}
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <rect width="14" height="14" x="8" y="8" rx="2" ry="2" />
      <path d="M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" />
    </svg>
  )
}

export function formatAgentOptionLabel(agent: InstalledAgentInfo): string {
  const name = typeof agent.name === 'string' ? agent.name.trim() : ''
  if (!name) return agent.id
  if (name.toLowerCase() === agent.id.toLowerCase()) return name
  return `${name} (${agent.id})`
}

/** Inserts `<wbr>` after non-leading `/` or `\` so long paths wrap cleanly at separators without orphaning a leading `/`. */
export function renderPathWithWbr(rawPath: string): React.ReactNode {
  if (!rawPath) return ''
  const parts = rawPath.split(/([/\\])/)
  return parts.map((segment, index) => {
    const isLeadingSlash = (segment === '/' || segment === '\\') && (index === 0 || (index === 1 && parts[0] === ''))
    const shouldBreak = (segment === '/' || segment === '\\') && !isLeadingSlash
    return (
      <React.Fragment key={index}>
        {segment}
        {shouldBreak ? <wbr /> : null}
      </React.Fragment>
    )
  })
}

export function AgentSelector({
  id,
  value,
  agents,
  available,
  locale,
  disabled = false,
  testId,
  ariaLabel,
  fallbackHint,
  placeholder,
  onChange,
}: AgentSelectorProps): React.ReactElement {
  const isZh = locale !== 'en'
  const trimmedValue = typeof value === 'string' ? value.trim() : ''
  const hasCatalog = available && Array.isArray(agents) && agents.length > 0

  if (!hasCatalog) {
    const hintText = fallbackHint?.trim() || (
      isZh
        ? '未获取到已安装 Agent 列表（远端工作区或 CLI 不可用），可手动输入 Agent ID。'
        : 'Installed agent list unavailable (remote workspace or CLI offline); enter an Agent ID manually.'
    )
    return (
      <div className="ms-agent-selector is-fallback" data-agent-selector-mode="input">
        <input
          id={id}
          type="text"
          className="orca-input ms-agent-input"
          data-testid={testId}
          aria-label={ariaLabel}
          value={value}
          placeholder={placeholder ?? 'claude'}
          disabled={disabled}
          spellCheck={false}
          onChange={(e) => onChange(e.target.value)}
        />
        <span className="ms-agent-fallback-hint" data-testid={testId ? `${testId}-fallback-hint` : undefined}>
          {hintText}
        </span>
      </div>
    )
  }

  const isKnown = trimmedValue === '' || agents.some((a) => a.id === trimmedValue)

  return (
    <div className="ms-agent-selector is-select" data-agent-selector-mode="select">
      <select
        id={id}
        className="orca-input ms-agent-select"
        data-testid={testId}
        aria-label={ariaLabel}
        value={trimmedValue || agents[0]!.id}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
      >
        {!isKnown && (
          <option value={trimmedValue} data-unknown-agent="true">
            {isZh ? `${trimmedValue}（未检测到）` : `${trimmedValue} (not detected)`}
          </option>
        )}
        {agents.map((agent) => (
          <option key={agent.id} value={agent.id}>
            {formatAgentOptionLabel(agent)}
          </option>
        ))}
      </select>
      <span className="ms-agent-select-chevron" aria-hidden="true">
        <ChevronDownSvg />
      </span>
    </div>
  )
}
