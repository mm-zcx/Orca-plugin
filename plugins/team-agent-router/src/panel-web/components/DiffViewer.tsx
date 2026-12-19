/** @jsx h */
/** @jsxFrag Fragment */
import { h, type VNode } from '../ui-runtime'
import { parseUnifiedDiff } from '../diff'

export interface DiffViewerProps {
  diff: string | null | undefined
  title?: string
  testId?: string
}

export function DiffViewer({ diff, title = 'Unified Diff', testId = 'tar-diff-viewer' }: DiffViewerProps): VNode {
  const parsed = parseUnifiedDiff(diff)

  if (parsed.empty) {
    return (
      <div className="tar-state-box" data-testid={testId}>
        <span>暂无可展示的 Diff 内容。</span>
      </div>
    )
  }

  return (
    <div className="tar-diff" data-testid={testId}>
      <div className="tar-diff-header">
        <span>{title}</span>
        <span className="tar-mono">
          +{parsed.additions} / -{parsed.deletions}（{parsed.hunks} 块）
        </span>
      </div>
      <div className="tar-diff-body" role="region" aria-label={title}>
        {parsed.lines.map((line, idx) => (
          <div
            key={idx}
            className={`tar-diff-line is-${line.kind}`}
            data-diff-kind={line.kind}
          >
            <span className="tar-diff-gutter">{line.prefix}</span>
            <span>{line.text}</span>
          </div>
        ))}
      </div>
    </div>
  )
}
