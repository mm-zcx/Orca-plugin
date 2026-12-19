/** 内联 Lucide 图标（24 网格、默认 16 px）；路径数据取自宿主 Orca 自带的 Lucide 副本，不新增依赖。 */
import * as React from 'react'

export type IconName =
  | 'more-horizontal'
  | 'sliders-horizontal'
  | 'sparkles'
  | 'lock'
  | 'play'
  | 'chevron-down'
  | 'chevron-up'
  | 'chevron-right'
  | 'chevron-left'
  | 'arrow-left'
  | 'x'
  | 'refresh-cw'
  | 'message-circle'
  | 'palette'
  | 'star'
  | 'check'
  | 'info'
  | 'alert-triangle'
  | 'circle-alert'
  | 'inbox'
  | 'search-x'
  | 'map'
  | 'puzzle'
  | 'plug'
  | 'circle-check'
  | 'plus'
  | 'settings'
  | 'book-open'
  | 'external-link'
  | 'rotate-ccw'

/** One Lucide icon node: `[tag, attributes]` (Lucide's own IconNode shape). */
type IconNode = readonly [tag: string, attrs: Readonly<Record<string, string | number>>]

const path = (d: string): IconNode => ['path', { d }]
const circle = (cx: number, cy: number, r: number, fill?: string): IconNode => [
  'circle',
  fill ? { cx, cy, r, fill } : { cx, cy, r },
]

const ICONS: Readonly<Record<IconName, readonly IconNode[]>> = {
  'more-horizontal': [circle(12, 12, 1), circle(19, 12, 1), circle(5, 12, 1)],
  'sliders-horizontal': [path('M10 5H3'), path('M12 19H3'), path('M14 3v4'), path('M16 17v4'), path('M21 12h-9'), path('M21 19h-5'), path('M21 5h-7'), path('M8 10v4'), path('M8 12H3')],
  'sparkles': [path('M11.017 2.814a1 1 0 0 1 1.966 0l1.051 5.558a2 2 0 0 0 1.594 1.594l5.558 1.051a1 1 0 0 1 0 1.966l-5.558 1.051a2 2 0 0 0-1.594 1.594l-1.051 5.558a1 1 0 0 1-1.966 0l-1.051-5.558a2 2 0 0 0-1.594-1.594l-5.558-1.051a1 1 0 0 1 0-1.966l5.558-1.051a2 2 0 0 0 1.594-1.594z'), path('M20 2v4'), path('M22 4h-4'), circle(4, 20, 2)],
  'lock': [['rect', { width: 18, height: 11, x: 3, y: 11, rx: 2, ry: 2 }], path('M7 11V7a5 5 0 0 1 10 0v4')],
  'play': [path('M5 5a2 2 0 0 1 3.008-1.728l11.997 6.998a2 2 0 0 1 .003 3.458l-12 7A2 2 0 0 1 5 19z')],
  'chevron-down': [path('m6 9 6 6 6-6')],
  'chevron-up': [path('m18 15-6-6-6 6')],
  'chevron-right': [path('m9 18 6-6-6-6')],
  'chevron-left': [path('m15 18-6-6 6-6')],
  'arrow-left': [path('m12 19-7-7 7-7'), path('M19 12H5')],
  'x': [path('M18 6 6 18'), path('m6 6 12 12')],
  'refresh-cw': [path('M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8'), path('M21 3v5h-5'), path('M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16'), path('M8 16H3v5')],
  'message-circle': [path('M2.992 16.342a2 2 0 0 1 .094 1.167l-1.065 3.29a1 1 0 0 0 1.236 1.168l3.413-.998a2 2 0 0 1 1.099.092 10 10 0 1 0-4.777-4.719')],
  'palette': [path('M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z'), circle(13.5, 6.5, 0.5, 'currentColor'), circle(17.5, 10.5, 0.5, 'currentColor'), circle(6.5, 12.5, 0.5, 'currentColor'), circle(8.5, 7.5, 0.5, 'currentColor')],
  'star': [path('M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z')],
  'check': [path('M20 6 9 17l-5-5')],
  'info': [circle(12, 12, 10), path('M12 16v-4'), path('M12 8h.01')],
  'alert-triangle': [path('m21.73 18-8-14a2 2 0 0 0-3.48 0l-8 14A2 2 0 0 0 4 21h16a2 2 0 0 0 1.73-3'), path('M12 9v4'), path('M12 17h.01')],
  'circle-alert': [circle(12, 12, 10), ['line', { x1: 12, x2: 12, y1: 8, y2: 12 }], ['line', { x1: 12, x2: 12.01, y1: 16, y2: 16 }]],
  'inbox': [['polyline', { points: '22 12 16 12 14 15 10 15 8 12 2 12' }], path('M5.45 5.11 2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z')],
  'search-x': [path('m13.5 8.5-5 5'), path('m8.5 8.5 5 5'), circle(11, 11, 8), path('m21 21-4.3-4.3')],
  'map': [path('M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z'), path('M15 5.764v15'), path('M9 3.236v15')],
  'puzzle': [path('M15.39 4.39a1 1 0 0 0 1.68-.474 2.5 2.5 0 1 1 3.014 3.015 1 1 0 0 0-.474 1.68l1.683 1.682a2.414 2.414 0 0 1 0 3.414L19.61 15.39a1 1 0 0 1-1.68-.474 2.5 2.5 0 1 0-3.014 3.015 1 1 0 0 1 .474 1.68l-1.683 1.682a2.414 2.414 0 0 1-3.414 0L8.61 19.61a1 1 0 0 0-1.68.474 2.5 2.5 0 1 1-3.014-3.015 1 1 0 0 0 .474-1.68l-1.683-1.682a2.414 2.414 0 0 1 0-3.414L4.39 8.61a1 1 0 0 1 1.68.474 2.5 2.5 0 1 0 3.014-3.015 1 1 0 0 1-.474-1.68l1.683-1.682a2.414 2.414 0 0 1 3.414 0z')],
  'plug': [path('M12 22v-5'), path('M15 8V2'), path('M17 8a1 1 0 0 1 1 1v4a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1z'), path('M9 8V2')],
  'circle-check': [circle(12, 12, 10), path('m9 12 2 2 4-4')],
  'plus': [path('M5 12h14'), path('M12 5v14')],
  'settings': [
    path('M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z'),
    circle(12, 12, 3),
  ],
  'book-open': [
    path('M12 7v14'),
    path('M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z'),
  ],
  'external-link': [
    path('M15 3h6v6'),
    path('M10 14 21 3'),
    path('M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6'),
  ],
  'rotate-ccw': [
    path('M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8'),
    path('M3 3v5h5'),
  ],
}

export interface IconProps {
  readonly name?: IconName
  /** Raw inner SVG markup or a list of `d` values for icons outside the built-in set; wins over `name`. */
  readonly path?: string | readonly string[]
  readonly size?: number
  readonly className?: string
  readonly stroke?: number
  readonly strokeWidth?: number
}

const RAW_NODES = new Map<string, readonly IconNode[]>()

// The panel never injects HTML (see safe-markdown.ts): raw markup is parsed into nodes and rendered as React elements.
function parseRaw(markup: string): readonly IconNode[] {
  const cached = RAW_NODES.get(markup)
  if (cached) return cached
  let nodes: readonly IconNode[] = []
  if (typeof DOMParser !== 'undefined') {
    const doc = new DOMParser().parseFromString(`<svg xmlns="http://www.w3.org/2000/svg">${markup}</svg>`, 'image/svg+xml')
    if (doc.documentElement.nodeName === 'svg') {
      nodes = Array.from(doc.documentElement.children, (el): IconNode => {
        const attrs: Record<string, string> = {}
        for (const attr of Array.from(el.attributes)) {
          attrs[attr.name.replace(/-([a-z])/g, (_m, c: string) => c.toUpperCase())] = attr.value
        }
        return [el.tagName, attrs]
      })
    }
  }
  RAW_NODES.set(markup, nodes)
  return nodes
}

function nodesFor(props: IconProps): readonly IconNode[] {
  if (typeof props.path === 'string') return parseRaw(props.path)
  if (props.path) return props.path.map((d) => path(d))
  return props.name ? ICONS[props.name] : []
}

export function Icon(props: IconProps): React.JSX.Element {
  const { size = 16, className, stroke, strokeWidth } = props
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={stroke ?? strokeWidth ?? 2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className}
    >
      {nodesFor(props).map(([tag, attrs], index) => React.createElement(tag, { ...attrs, key: index }))}
    </svg>
  )
}
