/**
 * packages/flowdeck/src/panel/components/CodeHygieneStrip.ts
 *
 * Compact 1-line collapsible L4 Code Hygiene Strip mounted in WorkRouteView
 * right below the Smart Routing concurrency/cooldown status strip.
 *
 * Strict ADR-0011 & ADR-0013 invariants:
 *   - Mounted ONLY when `effectiveLeanCoding === true` (returns `null` -> 0 DOM nodes when false)
 *   - Collapsed (1 line): Lean Coding Level pill, reuse_pct (or —), tests pill (pass/fail/stale/—),
 *     callers_open warning pill (ONLY when openCount > 0), shortcut: debt count (or —), expand chevron SVG
 *   - Expanded: reuse_pct (reused / created or —), callers_open file:line list with copy button,
 *     tests status & counts (or —), shortcut: total + no-trigger count, manual refresh button,
 *     explicit 3-state Observation Coverage pill (observed | partial | unobserved) & honest reasons,
 *     and conditional 1-row read-only External Band Bridge summary explicitly labeled
 *     "外部 Ponytail 账本（仅 Claude Code）" / "External Ponytail Ledger (Claude Code only)"
 *   - NEVER renders unobserved as 0%, 0 issues, pass, or $0.00.
 */
import { h, type VNode } from '../ui-runtime.ts'
import type { FlowDeckPanelState } from '../store.ts'
import type { FlowDeckPanelActions } from '../actions.ts'
import {
  formatCodeHygieneDisplay,
  getEffectiveLeanCoding,
  resolveEffectiveLeanCodingLevel,
} from '../domain/lean-coding-preview.ts'
import { Icon } from './Icons.ts'

export function CodeHygieneStrip(props: {
  readonly state: FlowDeckPanelState
  readonly actions: FlowDeckPanelActions
}): VNode | null {
  const { state, actions } = props
  const effectiveEnabled = getEffectiveLeanCoding(state.routing.config, state.workspace.preset)
  if (!effectiveEnabled) return null

  const { level } = resolveEffectiveLeanCodingLevel(state.routing.config, state.workspace.preset)
  const display = formatCodeHygieneDisplay({
    effectiveEnabled,
    effectiveLevel: level,
    snapshot: state.workroute.hygieneSnapshot,
    bandBridgeEnabled: Boolean(state.routing.config.leanCoding?.bandBridge),
    hostKind: state.workspace.hostKind,
    omittedHostIds: state.workspace.omittedHostIds,
  })
  if (!display.mounted) return null

  const expanded = state.workroute.hygieneExpanded
  const isUnobserved = display.coverageState === 'unobserved'

  return h(
    'section',
    {
      className: `fd-hygiene-card ${isUnobserved ? 'is-unobserved' : ''}`,
      'data-testid': 'wr-code-hygiene-strip',
      'data-lean-coding-dom': 'true',
      'data-coverage': display.coverageState,
    },
    h(
      'div',
      { className: 'fd-hygiene-head' },
      h(
        'div',
        { className: 'fd-hygiene-chips', 'data-testid': 'hygiene-collapsed-summary' },
        h(
          'span',
          { className: 'fd-hchip is-level', 'data-testid': 'hygiene-chip-level' },
          `精简: ${display.level}`,
        ),
        h(
          'span',
          { className: `fd-hchip is-${display.reuseTone}`, 'data-testid': 'hygiene-chip-reuse' },
          `复用 ${display.reuseDisplay}`,
        ),
        h(
          'span',
          { className: `fd-hchip is-${display.testsTone}`, 'data-testid': 'hygiene-chip-tests' },
          display.testsChipText,
        ),
        display.showCallersWarningPill
          ? h(
              'span',
              { className: 'fd-hchip is-warning', 'data-testid': 'hygiene-chip-callers' },
              h(Icon, { name: 'alertTriangle', size: 'sm' }),
              ` 悬空 ${display.callersOpenCount}`,
            )
          : null,
        h(
          'span',
          { className: 'fd-hchip is-muted', 'data-testid': 'hygiene-chip-debt' },
          display.debtChipText,
        ),
      ),
      h(
        'button',
        {
          type: 'button',
          className: 'fd-btn is-xs is-ghost',
          'data-testid': 'toggle-hygiene-strip-btn',
          title: expanded ? '收起代码卫生快照' : '展开代码卫生快照',
          onClick: () => actions.toggleHygieneStrip(),
        },
        h(Icon, { name: expanded ? 'chevronUp' : 'chevronDown', size: 'sm' }),
      ),
    ),
    expanded
      ? [
          h('div', { key: 'div', className: 'fd-divider' }),
          h(
            'div',
            { key: 'cov', className: 'fd-row-between fd-align-start' },
            h(
              'span',
              {
                className: `fd-pill is-wrap is-${display.coverageTone} fd-flex-1`,
                'data-testid': 'hygiene-coverage-badge',
              },
              `Observation Coverage: ${display.coverageBadge}`,
            ),
            h(
              'button',
              {
                type: 'button',
                className: 'fd-btn is-xs fd-no-shrink',
                'data-testid': 'hygiene-refresh-btn',
                disabled: state.workroute.hygieneLoading,
                title: '绕过 15s TTL 手动刷新本机 Git 代码卫生快照',
                onClick: () => actions.refreshHygiene(),
              },
              h(Icon, { name: 'refresh', size: 'sm' }),
              state.workroute.hygieneLoading ? ' 刷新中' : ' 刷新',
            ),
          ),
          display.coverageReasons.length > 0
            ? h(
                'div',
                { key: 'reasons', className: 'fd-muted', 'data-testid': 'hygiene-coverage-reasons' },
                display.coverageReasons.join(' · '),
              )
            : null,
          display.remoteBannerText
            ? h(
                'div',
                { key: 'remote', className: 'fd-callout is-warning', 'data-testid': 'hygiene-unobserved-banner' },
                h(
                  'div',
                  { className: 'fd-row fd-gap-4' },
                  h(Icon, { name: 'alertTriangle', size: 'sm' }),
                  h('strong', null, display.remoteBannerText),
                ),
                h(
                  'div',
                  null,
                  '所有未观测指标均诚实降级为 ',
                  h('span', { className: 'fd-code-chip' }, '—'),
                  '，不展示虚假零值或通过状态。',
                ),
              )
            : null,
          // 1. reuse_pct
          h(
            'div',
            { key: 'reuse', className: 'fd-hygiene-section', 'data-testid': 'hygiene-reuse-box' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-label' }, 'reuse_pct（符号复用率）'),
              h('strong', { className: 'fd-mono', 'data-testid': 'hygiene-reuse-value' }, display.reuseDisplay),
            ),
            display.reusePct !== null
              ? h(
                  'div',
                  { className: 'fd-meter' },
                  h('div', {
                    className: `fd-meter-fill is-${display.reuseTone}`,
                    style: { width: `${Math.min(100, Math.max(0, display.reusePct))}%` },
                  }),
                )
              : null,
            h('div', { className: 'fd-muted', 'data-testid': 'hygiene-reuse-note' }, display.reuseNote),
          ),
          // 2. tests
          h(
            'div',
            { key: 'tests', className: 'fd-hygiene-section', 'data-testid': 'hygiene-tests-box' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-label' }, 'tests（编辑后测试状态）'),
              h(
                'span',
                { className: `fd-pill is-${display.testsTone}`, 'data-testid': 'hygiene-tests-value' },
                display.testsChipText,
              ),
            ),
            h('div', { className: 'fd-muted', 'data-testid': 'hygiene-tests-note' }, display.testsNote),
          ),
          // 3. callers_open
          h(
            'div',
            { key: 'callers', className: 'fd-hygiene-section', 'data-testid': 'hygiene-callers-box' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-label' }, 'callers_open（悬空调用点）'),
              h('strong', { className: 'fd-mono', 'data-testid': 'hygiene-callers-count' }, display.callersDisplay),
            ),
            display.callersLocations.length > 0
              ? display.callersLocations.map((loc, idx) => {
                  const fileLine = `${loc.file}:${loc.line}`
                  return h(
                    'button',
                    {
                      key: `${fileLine}-${loc.symbol}-${idx}`,
                      type: 'button',
                      className: 'fd-caller-btn',
                      'data-testid': `hygiene-caller-${idx}`,
                      title: `点击复制 ${fileLine}`,
                      onClick: () => actions.copyText(fileLine, fileLine),
                    },
                    h(
                      'span',
                      { className: 'fd-caller-meta' },
                      h('span', { className: 'fd-caller-path' }, fileLine),
                      h('span', { className: 'fd-muted fd-ellipsis' }, `${loc.symbol}()`),
                    ),
                    h(Icon, { name: 'copy', size: 'sm' }),
                  )
                })
              : h(
                  'div',
                  { className: 'fd-muted', 'data-testid': 'hygiene-callers-empty' },
                  isUnobserved ? '—（未观测，跳过本地扫描）' : '当前无悬空调用点',
                ),
          ),
          // 4. shortcut: debt
          h(
            'div',
            { key: 'debt', className: 'fd-hygiene-section', 'data-testid': 'hygiene-debt-box' },
            h(
              'div',
              { className: 'fd-row-between' },
              h('span', { className: 'fd-label' }, 'shortcut: 技术债'),
              !isUnobserved
                ? h(
                    'button',
                    {
                      type: 'button',
                      className: 'fd-btn is-xs',
                      'data-testid': 'hygiene-run-debt-skill-btn',
                      onClick: () => actions.runQuickSkill('ponytail-debt'),
                    },
                    '/ponytail-debt',
                  )
                : null,
            ),
            h(
              'div',
              { className: 'fd-mono fd-fs-11 fd-fw-700', 'data-testid': 'hygiene-debt-summary' },
              display.debtSummary,
            ),
          ),
          // 5. Conditional 1-row Read-Only External Band Bridge
          display.bandBridge
            ? h(
                'div',
                { key: 'band', className: 'fd-band-box', 'data-testid': 'band-bridge-summary' },
                h(
                  'div',
                  { className: 'fd-wrap' },
                  h(
                    'span',
                    { className: 'fd-pill is-wrap is-info', 'data-testid': 'band-bridge-readonly-label' },
                    display.bandBridge.sourceLabelZh,
                  ),
                ),
                h(
                  'div',
                  { className: 'fd-muted fd-fs-105', 'data-testid': 'band-bridge-en-label' },
                  display.bandBridge.sourceLabelEn,
                ),
                h(
                  'div',
                  { className: 'fd-wrap fd-row-between' },
                  h(
                    'span',
                    { className: 'fd-band-metrics', 'data-testid': 'band-bridge-metrics' },
                    display.bandBridge.metricsLine,
                  ),
                  display.bandBridge.boardHtmlPath
                    ? h(
                        'button',
                        {
                          type: 'button',
                          className: 'fd-btn is-xs',
                          'data-testid': 'copy-band-board-btn',
                          onClick: () => actions.copyText(display.bandBridge!.boardHtmlPath!, 'board.html 路径'),
                        },
                        h(Icon, { name: 'copy', size: 'sm' }),
                        ' 复制 board.html 路径',
                      )
                    : null,
                ),
                h(
                  'div',
                  { className: 'fd-muted', 'data-testid': 'band-bridge-caveat' },
                  `${display.bandBridge.twelveWeekText} · ${display.bandBridge.caveat}`,
                ),
              )
            : null,
        ]
      : null,
  )
}
