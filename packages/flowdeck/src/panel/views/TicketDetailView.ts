/**
 * packages/flowdeck/src/panel/views/TicketDetailView.ts
 *
 * Full-page replacement ticket detail drawer (Map V2 & Board parity):
 *   - Subview return stack aware header (back arrow, #key, depth indicator, copy URL)
 *   - Labels & clickable prerequisite blockers (`blockedBy` pushing onto detail stack)
 *   - FD-SC2 lightweight structured typography (headings, paragraphs, lists, fenced code,
 *     inline code, safe http(s) links — zero HTML injection, zero nested vertical scroll)
 *   - FD-SC6 loading skeleton & danger error Callout with retry
 *   - Sticky bottom dispatch actions with per-ticket busy guard
 */
import { Fragment, h, type VNode, type VNodeChild } from '../ui-runtime.ts'
import { MAX_TICKET_DETAIL_DEPTH, type FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import { getEffectiveSmartRouting } from '../domain/routing-preview.ts'
import {
  getTicketRuntimeVisual,
  resolveTakeoverTarget,
} from '../domain/work-route-takeover.ts'
import { Icon } from '../components/Icons.ts'

/**
 * Pure, zero-HTML-injection inline Markdown tokenizer supporting inline code (`...`)
 * and safe `http(s)://` links (`[label](url)` or bare `https://...`).
 */
function renderInlineTokens(
  text: string,
  onLinkClick: (url: string) => void,
): VNodeChild[] {
  const out: VNodeChild[] = []
  const re = /`([^`\n]+)`|\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)|(https?:\/\/[^\s<>"')]+)/g
  let lastIndex = 0
  let match: RegExpExecArray | null
  let idx = 0

  while ((match = re.exec(text)) !== null) {
    if (match.index > lastIndex) {
      out.push(text.slice(lastIndex, match.index))
    }
    if (match[1] !== undefined) {
      out.push(h('code', { key: `ic-${idx++}` }, match[1]))
    } else if (match[2] !== undefined && match[3] !== undefined) {
      const url = match[3]
      out.push(
        h(
          'a',
          {
            key: `lk-${idx++}`,
            href: url,
            className: 'fd-doc-link',
            rel: 'noopener noreferrer',
            title: url,
            onClick: (ev: Event) => {
              ev.preventDefault()
              onLinkClick(url)
            },
          },
          match[2],
        ),
      )
    } else if (match[4] !== undefined) {
      const url = match[4]
      out.push(
        h(
          'a',
          {
            key: `bl-${idx++}`,
            href: url,
            className: 'fd-doc-link',
            rel: 'noopener noreferrer',
            title: url,
            onClick: (ev: Event) => {
              ev.preventDefault()
              onLinkClick(url)
            },
          },
          url,
        ),
      )
    }
    lastIndex = match.index + match[0].length
  }

  if (lastIndex < text.length) {
    out.push(text.slice(lastIndex))
  }
  return out
}

/**
 * FD-SC2 lightweight structured Markdown-to-VNode renderer:
 * supports 6 element types (headings, paragraphs, lists, fenced code, inline code, links),
 * zero HTML parsing / zero `innerHTML`, zero nested scroll.
 */
export function renderStructuredTicketBody(
  raw: string,
  onLinkClick: (url: string) => void,
): VNode[] {
  const normalized = raw.replace(/\r\n?/g, '\n')
  if (!normalized.trim()) {
    return [h('p', { key: 'empty', className: 'fd-muted' }, '（暂无正文内容）')]
  }

  const lines = normalized.split('\n')
  const blocks: VNode[] = []
  let i = 0
  let blockKey = 0

  while (i < lines.length) {
    const line = lines[i]!
    const trimmed = line.trim()

    if (!trimmed) {
      i += 1
      continue
    }

    // 1. Fenced code block (```)
    if (trimmed.startsWith('```')) {
      const codeLines: string[] = []
      i += 1
      while (i < lines.length && !lines[i]!.trim().startsWith('```')) {
        codeLines.push(lines[i]!)
        i += 1
      }
      if (i < lines.length) i += 1
      blocks.push(
        h('pre', { key: `pre-${blockKey++}` }, h('code', null, codeLines.join('\n'))),
      )
      continue
    }

    // 2. Headings (#, ##, ###)
    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(trimmed)
    if (headingMatch) {
      const tag = headingMatch[1]!.length === 1 ? 'h1' : (headingMatch[1]!.length === 2 ? 'h2' : 'h3')
      blocks.push(
        h(tag, { key: `h-${blockKey++}` }, ...renderInlineTokens(headingMatch[2]!.trim(), onLinkClick)),
      )
      i += 1
      continue
    }

    // 3. Unordered list (- / * / •)
    if (/^\s*[-*]\s+/.test(line)) {
      const items: VNode[] = []
      let itemIdx = 0
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i]!)) {
        const text = lines[i]!.replace(/^\s*[-*]\s+/, '')
        items.push(h('li', { key: `uli-${itemIdx++}` }, ...renderInlineTokens(text, onLinkClick)))
        i += 1
      }
      blocks.push(h('ul', { key: `ul-${blockKey++}` }, ...items))
      continue
    }

    // 4. Ordered list (1. 2. ...)
    if (/^\s*\d+\.\s+/.test(line)) {
      const items: VNode[] = []
      let itemIdx = 0
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i]!)) {
        const text = lines[i]!.replace(/^\s*\d+\.\s+/, '')
        items.push(h('li', { key: `oli-${itemIdx++}` }, ...renderInlineTokens(text, onLinkClick)))
        i += 1
      }
      blocks.push(h('ol', { key: `ol-${blockKey++}` }, ...items))
      continue
    }

    // 5. Paragraph (merge contiguous plain lines until blank/heading/list/fence)
    const paraLines: string[] = [trimmed]
    i += 1
    while (
      i < lines.length
      && lines[i]!.trim() !== ''
      && !lines[i]!.trim().startsWith('```')
      && !/^#{1,3}\s+/.test(lines[i]!.trim())
      && !/^\s*[-*]\s+/.test(lines[i]!)
      && !/^\s*\d+\.\s+/.test(lines[i]!)
    ) {
      paraLines.push(lines[i]!.trim())
      i += 1
    }
    blocks.push(
      h('p', { key: `p-${blockKey++}` }, ...renderInlineTokens(paraLines.join(' '), onLinkClick)),
    )
  }

  return blocks
}

export function TicketDetailView(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode {
  const { state, actions } = props
  const detail = state.ui.ticketDetail
  const smart = getEffectiveSmartRouting(state.routing.config, state.workspace.preset)
  const detailDepth = state.ui.subviewStack.filter((s) => s.kind === 'ticket-detail').length

  if (!detail) {
    return h(
      Fragment,
      null,
      h(
        'div',
        { className: 'fd-subview-header' },
        h(
          'button',
          {
            type: 'button',
            className: 'fd-icon-btn',
            'data-testid': 'subview-back-btn',
            onClick: () => actions.closeSubview(),
          },
          h(Icon, { name: 'arrowLeft' }),
        ),
        h('span', { className: 'fd-subview-title' }, '工单详情'),
      ),
      h(
        'div',
        { className: 'fd-main', 'data-testid': 'fd-main' },
        h('div', { className: 'fd-card fd-empty-state' }, h('div', { className: 'fd-muted' }, '未选择工单')),
      ),
    )
  }

  const isClosed = detail.state === 'closed'
  const runtimeVisual = isClosed ? null : getTicketRuntimeVisual(detail.ticketKey, state.workroute)
  const takeover = isClosed ? null : resolveTakeoverTarget(detail.ticketKey, state.workroute)
  const isBusy = Boolean(state.ui.dispatchBusyTickets[detail.ticketKey])

  return h(
    Fragment,
    null,
    h(
      'div',
      { className: 'fd-subview-header', 'data-testid': 'ticket-detail-header' },
      h(
        'button',
        {
          type: 'button',
          className: 'fd-icon-btn',
          'data-testid': 'subview-back-btn',
          title: detailDepth > 1 ? '返回上一张工单详情' : '返回列表',
          onClick: () => actions.closeSubview(),
        },
        h(Icon, { name: 'arrowLeft' }),
      ),
      h('span', { className: 'fd-subview-title' }, `#${detail.ticketKey} · 工单详情`),
      detailDepth > 1
        ? h(
            'span',
            { className: 'fd-pill is-muted fd-no-shrink', 'data-testid': 'ticket-detail-depth' },
            `第 ${detailDepth}/${MAX_TICKET_DETAIL_DEPTH} 层`,
          )
        : null,
      detail.url
        ? h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-xs is-ghost fd-no-shrink',
              'data-testid': 'ticket-detail-copy-url-btn',
              title: detail.url,
              onClick: () => actions.copyText(detail.url!, '工单链接'),
            },
            h(Icon, { name: 'externalLink', size: 'sm' }),
            ' 复制链接',
          )
        : null,
    ),
    h(
      'div',
      { className: 'fd-main', 'data-testid': 'ticket-detail-view' },
      h(
        'section',
        { className: 'fd-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-key' }, `#${detail.ticketKey}`),
          h(
            'div',
            { className: 'fd-row' },
            runtimeVisual
              ? h(
                  'span',
                  { className: `fd-pill is-${runtimeVisual.tone}` },
                  h('span', { className: `fd-status-dot is-${runtimeVisual.tone}${runtimeVisual.pulse ? ' is-pulse' : ''}` }),
                  runtimeVisual.label,
                )
              : null,
            h(
              'span',
              { className: `fd-pill is-${isClosed ? 'muted' : 'success'}` },
              isClosed ? '已关闭' : '进行中',
            ),
          ),
        ),
        h('div', { className: 'fd-card-title fd-ws-normal' }, detail.title),
        detail.labels.length > 0
          ? h(
              'div',
              { className: 'fd-pills' },
              detail.labels.map((lbl) =>
                h('span', { key: lbl, className: 'fd-pill is-muted' }, lbl),
              ),
            )
          : null,
        detail.blockedBy.length > 0
          ? h(
              'div',
              { className: 'fd-pills', 'data-testid': 'ticket-detail-blockers' },
              h('span', { className: 'fd-muted' }, '前置依赖：'),
              detail.blockedBy.map((b) =>
                h(
                  'button',
                  {
                    key: b.key,
                    type: 'button',
                    className: `fd-btn is-xs ${b.state === 'closed' ? 'is-ghost' : ''}`,
                    'data-testid': `ticket-detail-blocker-${b.key}`,
                    title: b.title || `查看 #${b.key}`,
                    onClick: () => actions.openTicketDetail(b.key, detail.sourceTab),
                  },
                  `#${b.key}${b.state === 'closed' ? ' (已完成)' : ''}`,
                ),
              ),
            )
          : null,
        detail.commentsCount > 0
          ? h('div', { className: 'fd-muted' }, `评论数：${detail.commentsCount}`)
          : null,
      ),
      detail.error
        ? h(
            'div',
            { className: 'fd-callout is-danger', 'data-testid': 'ticket-detail-error' },
            h(
              'div',
              { className: 'fd-callout-head' },
              h('span', null, '读取正文失败'),
              h(
                'button',
                {
                  type: 'button',
                  className: 'fd-btn is-xs',
                  'data-testid': 'ticket-detail-retry-btn',
                  onClick: () => actions.refreshTicketDetail(),
                },
                '重试',
              ),
            ),
            h('div', null, detail.error),
          )
        : null,
      h(
        'section',
        { className: 'fd-card' },
        h(
          'div',
          { className: 'fd-row-between' },
          h('span', { className: 'fd-card-title' }, '正文与规格描述'),
          detail.loading ? h('span', { className: 'fd-muted' }, '同步中…') : null,
        ),
        detail.loading && !detail.body
          ? h(
              'div',
              { className: 'fd-field', 'aria-busy': 'true', 'data-testid': 'ticket-detail-skeleton' },
              h('span', { className: 'fd-skeleton-line', style: { width: '55%' } }),
              h('span', { className: 'fd-skeleton-line', style: { width: '92%' } }),
              h('span', { className: 'fd-skeleton-line', style: { width: '78%' } }),
            )
          : h(
              'div',
              { className: 'fd-doc', 'data-testid': 'ticket-detail-body' },
              ...renderStructuredTicketBody(detail.body, (url) => actions.copyText(url, '链接')),
            ),
      ),
    ),
    h(
      'div',
      { className: 'fd-sticky-actions' },
      takeover
        ? h(
            'button',
            {
              type: 'button',
              className: 'fd-btn is-primary is-flex',
              'data-testid': 'ticket-detail-takeover-btn',
              onClick: () => actions.takeOverTicket(detail.ticketKey, 'detail'),
            },
            takeover.verb,
          )
        : [
            h(
              'button',
              {
                key: 'quick',
                type: 'button',
                className: 'fd-btn is-primary is-flex',
                disabled: isBusy,
                'data-testid': 'ticket-detail-dispatch-btn',
                onClick: () => actions.quickDispatch(detail.ticketKey),
              },
              h(Icon, { name: 'play', size: 'sm' }),
              isBusy ? ' 派发中…' : (smart ? ' 自动派发' : ' 派发'),
            ),
            h(
              'button',
              {
                key: 'confirm',
                type: 'button',
                className: 'fd-btn',
                disabled: isBusy,
                'data-testid': 'ticket-detail-confirm-btn',
                onClick: () => actions.openConfirmDispatch(detail.ticketKey),
              },
              '覆盖参数',
            ),
          ],
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-ghost',
          onClick: () => actions.copyText(`#${detail.ticketKey}`, '工单编号'),
        },
        h(Icon, { name: 'copy', size: 'sm' }),
      ),
    ),
  )
}
