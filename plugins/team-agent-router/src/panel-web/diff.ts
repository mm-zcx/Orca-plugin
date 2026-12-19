/**
 * Unified Diff parser & summary calculator for SkillOpt proposals and
 * TARGET_MODIFIED_SINCE_ADOPT secondary force-rollback confirmations.
 */

export type DiffLineKind = 'meta' | 'hunk' | 'add' | 'del' | 'context'

export interface ParsedDiffLine {
  readonly kind: DiffLineKind
  readonly prefix: string
  readonly text: string
  readonly lineNumber: number
}

export interface ParsedUnifiedDiff {
  readonly lines: ParsedDiffLine[]
  readonly additions: number
  readonly deletions: number
  readonly hunks: number
  readonly empty: boolean
}

export function parseUnifiedDiff(raw: string | null | undefined): ParsedUnifiedDiff {
  const text = typeof raw === 'string' ? raw.replace(/\r\n/g, '\n') : ''
  if (!text.trim()) {
    return { lines: [], additions: 0, deletions: 0, hunks: 0, empty: true }
  }

  const rawLines = text.split('\n')
  const lines: ParsedDiffLine[] = []
  let additions = 0
  let deletions = 0
  let hunks = 0

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i]
    if (i === rawLines.length - 1 && line === '') continue

    if (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('diff --git ') || line.startsWith('index ')) {
      lines.push({ kind: 'meta', prefix: '', text: line, lineNumber: i + 1 })
    } else if (line.startsWith('@@')) {
      hunks += 1
      lines.push({ kind: 'hunk', prefix: '@@', text: line, lineNumber: i + 1 })
    } else if (line.startsWith('+')) {
      additions += 1
      lines.push({ kind: 'add', prefix: '+', text: line.slice(1), lineNumber: i + 1 })
    } else if (line.startsWith('-')) {
      deletions += 1
      lines.push({ kind: 'del', prefix: '-', text: line.slice(1), lineNumber: i + 1 })
    } else {
      const hasLeadSpace = line.startsWith(' ')
      lines.push({
        kind: 'context',
        prefix: hasLeadSpace ? ' ' : '',
        text: hasLeadSpace ? line.slice(1) : line,
        lineNumber: i + 1,
      })
    }
  }

  return {
    lines,
    additions,
    deletions,
    hunks,
    empty: lines.length === 0,
  }
}
