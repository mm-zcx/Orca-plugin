// TDD unit tests for the U5 78-cell Side-by-Side Acceptance Matrix & Wide-Screen Card-Grid harness.
import assert from 'node:assert/strict'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import { assertSingleSourceHostTokens } from '../../scripts/lib/gates.mjs'
import {
  ACCEPTANCE_SCENARIOS,
  ACCEPTANCE_THEMES,
  ACCEPTANCE_WIDTHS,
  WIDESCREEN_WIDTHS,
  buildMatrixCells,
  compositeOver,
  computeContrastRatio,
  evaluateCellMetrics,
  evaluateP5Shift,
  evaluateWideGridMetrics,
  parseCssColor,
} from '../acceptance-matrix.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const MATRIX_SCRIPT = path.resolve(HERE, '..', 'acceptance-matrix.mjs')

test('U5 matrix defines exactly 13 spec scenarios x 3 widths x 2 themes = 78 cells and >=720px wide-screen targets', () => {
  assert.deepEqual(ACCEPTANCE_SCENARIOS, [
    'board',
    'map',
    'map-archived',
    'map-closed',
    'detail',
    'confirm',
    'demand',
    'workroute',
    'wr-empty',
    'empty',
    'error',
    'loading',
    'pinned',
  ])
  assert.deepEqual(ACCEPTANCE_WIDTHS, [280, 320, 380])
  assert.deepEqual(ACCEPTANCE_THEMES, ['light', 'dark'])
  assert.ok(WIDESCREEN_WIDTHS.every((w) => w >= 720) && WIDESCREEN_WIDTHS.length >= 1)

  const cells = buildMatrixCells()
  assert.equal(cells.length, 78)
  const keys = new Set(cells.map((c) => c.id))
  assert.equal(keys.size, 78)
})

test('WCAG 2.1 color parsing, alpha compositing, and contrast computation match spec thresholds', () => {
  const white = parseCssColor('rgb(255, 255, 255)')
  const halfBlack = parseCssColor('rgba(0, 0, 0, 0.5)')
  assert.deepEqual(compositeOver(halfBlack, white), { r: 128, g: 128, b: 128, a: 1 })

  const infoLight = parseCssColor('#0969da')
  const secLight = parseCssColor('#f5f5f5')
  assert.ok(computeContrastRatio(infoLight, secLight) >= 4.7)

  const warnDark = parseCssColor('#fbbf24')
  const secDark = parseCssColor('#262626')
  assert.ok(computeContrastRatio(warnDark, secDark) >= 9.0)

  const lowContrast = parseCssColor('#999999')
  assert.ok(computeContrastRatio(lowContrast, white) < 4.5)
})

test('evaluateCellMetrics passes clean cell and catches overflow, nested scroll, font size, contrast, P-2/P-3/P-4/P-8', () => {
  const cleanBase = {
    scenario: 'board',
    width: 280,
    theme: 'light',
    horizontalOverflowPx: 0,
    overflowCulprits: [],
    nestedVerticalScrolls: [],
    minFontSizePx: 12,
    smallFontCulprits: [],
    minTextContrast: 4.76,
    lowContrastCulprits: [],
    minControlHeightPx: 24,
    controlHeightCulprits: [],
    p2MaxTitleLines: 2,
    p2FirstCardTopAfter: 34,
    p2FirstCardTopBefore: 70,
    p3MetaWrappedCount: 0,
    p3MaxAnomalyPills: 2,
    p4CodeOverflowPx: 0,
    p4LinkOverflowPx: 0,
    p8BoardSegWrapCount: 0,
    p8BoardSegClipCount: 0,
  }

  assert.deepEqual(evaluateCellMetrics(cleanBase), [])

  assert.ok(
    evaluateCellMetrics({ ...cleanBase, horizontalOverflowPx: 3 }).some((e) => e.includes('overflow')),
    'must flag horizontal overflow > 0',
  )
  assert.ok(
    evaluateCellMetrics({ ...cleanBase, nestedVerticalScrolls: [{ selector: '.fd-detail-body', scrollHeight: 400, clientHeight: 200 }] })
      .some((e) => e.includes('nested vertical scroll')),
    'must flag nested vertical scroll inside .fd-main',
  )
  assert.ok(
    evaluateCellMetrics({ ...cleanBase, minFontSizePx: 11 }).some((e) => e.includes('font size')),
    'must flag font size < 12px',
  )
  assert.ok(
    evaluateCellMetrics({ ...cleanBase, minTextContrast: 4.1 }).some((e) => e.includes('contrast')),
    'must flag text contrast < 4.5:1',
  )
  assert.ok(
    evaluateCellMetrics({ ...cleanBase, p2MaxTitleLines: 3 }).some((e) => e.includes('P-2')),
    'must flag 280px board title > 2 lines',
  )
  assert.ok(
    evaluateCellMetrics({ ...cleanBase, width: 380, p2FirstCardTopAfter: 96, p2FirstCardTopBefore: 70 }).some((e) => e.includes('P-2')),
    'must flag 380px after first-card top > 80px ceiling',
  )
  assert.ok(
    evaluateCellMetrics({ ...cleanBase, p3MetaWrappedCount: 1 }).some((e) => e.includes('P-3')),
    'must flag wrapped FD-SC8 meta row',
  )
  assert.ok(
    evaluateCellMetrics({ ...cleanBase, p3MaxAnomalyPills: 3 }).some((e) => e.includes('P-3')),
    'must flag > 2 anomaly pills per card',
  )
  assert.ok(
    evaluateCellMetrics({ ...cleanBase, scenario: 'detail', p4CodeOverflowPx: 12 }).some((e) => e.includes('P-4')),
    'must flag code block horizontal overflow in detail',
  )
  assert.ok(
    evaluateCellMetrics({ ...cleanBase, p8BoardSegClipCount: 1 }).some((e) => e.includes('P-8')),
    'must flag clipped 280px board segment count',
  )
})

test('evaluateP5Shift enforces 0px top coordinate shift from loading skeleton to board first card', () => {
  assert.deepEqual(evaluateP5Shift({ width: 320, theme: 'dark', loadingTop: 146, contentTop: 146 }), [])
  assert.ok(
    evaluateP5Shift({ width: 320, theme: 'dark', loadingTop: 146, contentTop: 152 }).some((e) => e.includes('P-5')),
    'must reject non-zero skeleton-to-content top shift',
  )
})

test('evaluateWideGridMetrics verifies multi-column card wall, footer alignment, zero nesting frames & zero overflow', () => {
  const cleanWide = {
    view: 'map',
    width: 720,
    theme: 'dark',
    cardCount: 4,
    columns: 3,
    maxFooterDeltaPx: 0,
    nestedWaveBoxCount: 0,
    flatMrowCount: 0,
    horizontalOverflowPx: 0,
  }
  assert.deepEqual(evaluateWideGridMetrics(cleanWide), [])
  assert.ok(evaluateWideGridMetrics({ ...cleanWide, columns: 1 }).some((e) => e.includes('multi-column')))
  assert.ok(evaluateWideGridMetrics({ ...cleanWide, maxFooterDeltaPx: 4 }).some((e) => e.includes('footer')))
  assert.ok(evaluateWideGridMetrics({ ...cleanWide, nestedWaveBoxCount: 1 }).some((e) => e.includes('wave-box')))
  assert.ok(evaluateWideGridMetrics({ ...cleanWide, flatMrowCount: 2 }).some((e) => e.includes('mrow')))
})

test('U1 Gate 4 discovers acceptance-matrix.mjs and enforces single-source host-tokens.mjs', () => {
  const report = assertSingleSourceHostTokens()
  assert.ok(
    report.consumersChecked.includes(MATRIX_SCRIPT),
    'assertSingleSourceHostTokens must include acceptance-matrix.mjs',
  )
})
