/**
 * packages/flowdeck/src/panel/components/Icons.ts
 *
 * Inline Lucide 24-grid SVG icons rendered via `h()` + `createElementNS('http://www.w3.org/2000/svg', ...)`.
 * Zero external icon CDN and zero forbidden glyph characters.
 */
import { h, type VNode } from '../ui-runtime.ts'

export type IconName =
  | 'chevronDown'
  | 'chevronUp'
  | 'chevronRight'
  | 'arrowLeft'
  | 'sparkles'
  | 'settings'
  | 'search'
  | 'plus'
  | 'play'
  | 'shield'
  | 'zap'
  | 'x'
  | 'lock'
  | 'users'
  | 'gitBranch'
  | 'refresh'
  | 'layers'
  | 'check'
  | 'alertTriangle'
  | 'terminal'
  | 'messageSquare'
  | 'copy'
  | 'bookOpen'
  | 'activity'
  | 'externalLink'

export function Icon(props: { name: IconName; size?: 'sm' | 'md'; className?: string }): VNode {
  const cls = ['fd-svg', props.size === 'sm' ? 'is-sm' : '', props.className || '']
    .filter(Boolean)
    .join(' ')
  const base = {
    className: cls,
    viewBox: '0 0 24 24',
    'aria-hidden': 'true',
  }

  switch (props.name) {
    case 'chevronDown':
      return h('svg', base, h('path', { d: 'm6 9 6 6 6-6' }))
    case 'chevronUp':
      return h('svg', base, h('path', { d: 'm18 15-6-6-6 6' }))
    case 'chevronRight':
      return h('svg', base, h('path', { d: 'm9 18 6-6-6-6' }))
    case 'arrowLeft':
      return h('svg', base, h('path', { d: 'm12 19-7-7 7-7' }), h('path', { d: 'M19 12H5' }))
    case 'sparkles':
      return h('svg', base, h('path', { d: 'm12 3-1.9 5.8a2 2 0 0 1-1.3 1.3L3 12l5.8 1.9a2 2 0 0 1 1.3 1.3L12 21l1.9-5.8a2 2 0 0 1 1.3-1.3L21 12l-5.8-1.9a2 2 0 0 1-1.3-1.3Z' }))
    case 'settings':
      return h(
        'svg',
        base,
        h('circle', { cx: '12', cy: '12', r: '3' }),
        h('path', { d: 'M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9c.26.6.85 1 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z' }),
      )
    case 'search':
      return h('svg', base, h('circle', { cx: '11', cy: '11', r: '8' }), h('path', { d: 'm21 21-4.3-4.3' }))
    case 'plus':
      return h('svg', base, h('path', { d: 'M5 12h14' }), h('path', { d: 'M12 5v14' }))
    case 'play':
      return h('svg', base, h('polygon', { points: '6 3 20 12 6 21 6 3' }))
    case 'shield':
      return h('svg', base, h('path', { d: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10' }))
    case 'zap':
      return h('svg', base, h('polygon', { points: '13 2 3 14 12 14 11 22 21 10 12 10 13 2' }))
    case 'x':
      return h('svg', base, h('path', { d: 'M18 6 6 18' }), h('path', { d: 'm6 6 12 12' }))
    case 'lock':
      return h('svg', base, h('rect', { width: '18', height: '11', x: '3', y: '11', rx: '2' }), h('path', { d: 'M7 11V7a5 5 0 0 1 10 0v4' }))
    case 'users':
      return h(
        'svg',
        base,
        h('path', { d: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2' }),
        h('circle', { cx: '9', cy: '7', r: '4' }),
        h('path', { d: 'M22 21v-2a4 4 0 0 0-3-3.87' }),
        h('path', { d: 'M16 3.13a4 4 0 0 1 0 7.75' }),
      )
    case 'gitBranch':
      return h(
        'svg',
        base,
        h('line', { x1: '6', x2: '6', y1: '3', y2: '15' }),
        h('circle', { cx: '18', cy: '6', r: '3' }),
        h('circle', { cx: '6', cy: '18', r: '3' }),
        h('path', { d: 'M18 9a9 9 0 0 1-9 9' }),
      )
    case 'refresh':
      return h(
        'svg',
        base,
        h('path', { d: 'M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8' }),
        h('path', { d: 'M21 3v5h-5' }),
        h('path', { d: 'M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16' }),
        h('path', { d: 'M8 16H3v5' }),
      )
    case 'layers':
      return h(
        'svg',
        base,
        h('polygon', { points: '12 2 2 7 12 12 22 7 12 2' }),
        h('polyline', { points: '2 17 12 22 22 17' }),
        h('polyline', { points: '2 12 12 17 22 12' }),
      )
    case 'check':
      return h('svg', base, h('polyline', { points: '20 6 9 17 4 12' }))
    case 'alertTriangle':
      return h(
        'svg',
        base,
        h('path', { d: 'm21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3Z' }),
        h('path', { d: 'M12 9v4' }),
        h('path', { d: 'M12 17h.01' }),
      )
    case 'terminal':
      return h('svg', base, h('polyline', { points: '4 17 10 11 4 5' }), h('line', { x1: '12', x2: '20', y1: '19', y2: '19' }))
    case 'messageSquare':
      return h('svg', base, h('path', { d: 'M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z' }))
    case 'copy':
      return h('svg', base, h('rect', { width: '14', height: '14', x: '8', y: '8', rx: '2' }), h('path', { d: 'M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2' }))
    case 'bookOpen':
      return h(
        'svg',
        base,
        h('path', { d: 'M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z' }),
        h('path', { d: 'M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z' }),
      )
    case 'activity':
      return h('svg', base, h('path', { d: 'M22 12h-4l-3 9L9 3l-3 9H2' }))
    case 'externalLink':
      return h(
        'svg',
        base,
        h('path', { d: 'M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6' }),
        h('polyline', { points: '15 3 21 3 21 9' }),
        h('line', { x1: '10', x2: '21', y1: '14', y2: '3' }),
      )
  }
}
