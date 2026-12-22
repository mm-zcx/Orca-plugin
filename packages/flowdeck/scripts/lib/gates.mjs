// scripts/lib/gates.mjs — Shared build-output gates for Orca FlowDeck (spec §1.3 & flowdeck-ux-flow-and-ui-fit.md §7.1).
//
// Enforces:
//   1. Forbidden upstream/legacy literals across core.mjs, mcp-server.mjs, and panel/app.js.
//   2. Merged panel self-containment, zero-React, zero-CDN, zero hardcoded light/dark background hex,
//      zero T1-T4 visible transport codes, and zero forbidden glyphs (▶/▾/▸/■).
//   3. Four U1 visual-fit build gates:
//        G1. Undefined `--fd-*` token scan (`assertDefinedFdTokens`)
//        G2. 10 required Orca host `--orca-*` CSS variables (`REQUIRED_HOST_CSS_VARS`)
//        G3. WCAG 2.1 contrast >= 4.5:1 for all 5 semantic text colors on worst `--orca-secondary` surface (`assertSemanticTextContrast`)
//        G4. Single-source host tokens fixture check across verification/acceptance harnesses (`assertSingleSourceHostTokens`)

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  ORCA_HOST_TOKENS,
  ORCA_HOST_TOKEN_NAMES,
  ORCA_HOST_TOKENS_VERSION,
} from '../../tests/fixtures/host-tokens.mjs'

const LIB_DIR = path.dirname(fileURLToPath(import.meta.url))
export const PACKAGE_ROOT = path.resolve(LIB_DIR, '..', '..')
export const DEFAULT_HOST_TOKENS_FIXTURE = path.join(PACKAGE_ROOT, 'tests', 'fixtures', 'host-tokens.mjs')
export const DEFAULT_TESTS_DIR = path.join(PACKAGE_ROOT, 'tests')

/** Each literal must occur 0 times in every bundle it is applied to. */
export const FORBIDDEN_LITERALS = Object.freeze([
  'antigravity-session',
  'ANTIGRAVITY_',
  'com.google.antigravity',
  '.gemini/antigravity',
  '.gemini/config/plugins',
  'ui://matt-skills-deck',
  'dsh-mattpocock-skills-deck',
  'DSH harness',
])

/** Panel-only forbidden literals (chunk loader & React runtime residues). */
export const PANEL_FORBIDDEN_LITERALS = Object.freeze([
  '/assets/chunks/',
  '__MSD_CLASSIC_CHUNKS__',
  '__SECRET_INTERNALS_DO_NOT_USE_OR_YOU_WILL_BE_FIRED',
  'react.transitional.element',
  'react-dom',
])

/** Ten required Orca host CSS variables in panel/app.css (ADR-0008 / #140 §11 / spec §7.1). */
export const REQUIRED_HOST_CSS_VARS = Object.freeze([
  '--orca-background',
  '--orca-foreground',
  '--orca-card',
  '--orca-card-foreground',
  '--orca-popover-foreground',
  '--orca-secondary-foreground',
  '--orca-accent-foreground',
  '--orca-border',
  '--orca-primary',
  '--orca-destructive',
])

/** Five semantic text color tokens audited against worst surface (`--orca-secondary`) for WCAG 2.1 AA. */
export const SEMANTIC_TEXT_TOKENS = Object.freeze([
  '--fd-info-text',
  '--fd-success-text',
  '--fd-warning-text',
  '--fd-danger-text',
  '--fd-purple-text',
])

export const MIN_SEMANTIC_TEXT_CONTRAST = 4.5

export const FORBIDDEN_IN_PANEL_JS = Object.freeze([
  [/^\s*(?:import|export)\s/m, 'a top-level ESM import/export'],
  [/\bimport\s*\(/, 'a dynamic import()'],
  [/\/preload\.js/, 'a reference to /preload.js'],
  [/\btype\s*=\s*["']?module\b/i, 'a type=module script'],
  [/__MSD_CLASSIC_CHUNKS__/, 'the classic-chunk switch __MSD_CLASSIC_CHUNKS__'],
  [/\/assets\/chunks\//, 'a /assets/chunks/ chunk URL'],
  [/\bapprovalToken\b/, 'legacy approvalToken reference'],
  [/Team:\s*(?:ON|OFF)\b/, 'legacy Team: ON/OFF toggle text'],
  [/https?:\/\/(?:fonts\.googleapis|cdn\.jsdelivr|unpkg\.com|cdnjs\.cloudflare)/i, 'external CDN URL'],
  [/\bReactDOM\b/, 'ReactDOM runtime residue'],
  [/[▶▾▸■]/, 'forbidden UI glyph (▶/▾/▸/■)'],
  [/\b(?:T1|T2|T3a|T3b|T3c|T4)\b/, 'internal transport code (T1-T4)'],
])

export const FORBIDDEN_IN_PANEL_HTML = Object.freeze([
  [/preload\.js/i, 'a reference to preload.js'],
  [/\btype\s*=\s*["']?module\b/i, 'a type=module script'],
  [/https?:\/\//i, 'external HTTP(S) resource URL in index.html'],
  [/[▶▾▸■]/, 'forbidden UI glyph (▶/▾/▸/■) in index.html'],
])

export const FORBIDDEN_IN_PANEL_CSS = Object.freeze([
  [/@import\s+url\s*\(\s*["']?https?:\/\//i, 'external CDN @import in app.css'],
  [/url\s*\(\s*["']?https?:\/\//i, 'external HTTP(S) url() in app.css'],
  [/(?:background|background-color)\s*:\s*#(?:fff|ffffff|000|000000|0d1117|161b22|f6f8fa|151517|1c1e24)\b/i, 'hardcoded light/dark background hex in app.css'],
  [/[▶▾▸■]/, 'forbidden UI glyph (▶/▾/▸/■) in app.css'],
])

/** Plain substring count. */
export function countOccurrences(text, literal) {
  if (!text) return 0
  let count = 0
  let at = text.indexOf(literal)
  while (at !== -1) {
    count += 1
    at = text.indexOf(literal, at + literal.length)
  }
  return count
}

export function forbiddenLiteralCounts(text, literals = FORBIDDEN_LITERALS) {
  const out = {}
  for (const literal of literals) out[literal] = countOccurrences(text, literal)
  return out
}

export function assertNoForbiddenLiterals(text, label, literals = FORBIDDEN_LITERALS) {
  const counts = forbiddenLiteralCounts(text, literals)
  const hits = Object.entries(counts).filter(([, count]) => count > 0)
  if (hits.length === 0) return counts
  const detail = hits.map(([literal, count]) => `${JSON.stringify(literal)} x${count}`).join(', ')
  throw new Error(`${label}: forbidden literal(s) present: ${detail}`)
}

export function formatLiteralCounts(_label, counts) {
  return Object.entries(counts)
    .map(([literal, count]) => `${literal}=${count}`)
    .join(' ')
}

function stripCssComments(css) {
  return String(css || '').replace(/\/\*[\s\S]*?\*\//g, '')
}

/**
 * Gate 1: Scans `css` for every `var(--fd-...)` reference and asserts that each
 * custom property is defined within the same stylesheet (prevents FD-R06 regressions).
 */
export function assertDefinedFdTokens(css) {
  const clean = stripCssComments(css)
  const defined = new Set()
  const defRe = /(?:^|[{;}\s])(--fd-[a-z0-9-]+)\s*:/gi
  let m
  while ((m = defRe.exec(clean)) !== null) {
    defined.add(m[1])
  }

  const referenced = new Set()
  const missing = new Set()
  const refRe = /var\(\s*(--fd-[a-z0-9-]+)\b/gi
  while ((m = refRe.exec(clean)) !== null) {
    const name = m[1]
    referenced.add(name)
    if (!defined.has(name)) missing.add(name)
  }

  if (missing.size > 0) {
    throw new Error(`panel/app.css references undefined --fd-* token(s): ${[...missing].sort().join(', ')}`)
  }
  return { definedCount: defined.size, referencedCount: referenced.size }
}

/** Extracts top-level CSS rule blocks (selector + declaration body) from stripped CSS. */
function extractTopLevelRules(css) {
  const clean = stripCssComments(css)
  const rules = []
  let i = 0
  const n = clean.length
  while (i < n) {
    while (i < n && /\s/.test(clean[i])) i += 1
    if (i >= n) break
    const selStart = i
    while (i < n && clean[i] !== '{' && clean[i] !== ';') i += 1
    if (i >= n) break
    if (clean[i] === ';') {
      i += 1
      continue
    }
    const selector = clean.slice(selStart, i).trim()
    i += 1 // skip '{'
    const bodyStart = i
    let depth = 1
    while (i < n && depth > 0) {
      if (clean[i] === '{') depth += 1
      else if (clean[i] === '}') depth -= 1
      i += 1
    }
    const body = clean.slice(bodyStart, i - 1)
    if (!selector.startsWith('@')) {
      rules.push({ selector, body })
    }
  }
  return rules
}

/** Parses custom property declarations (`--foo: val;`) inside a CSS declaration block. */
function parseCustomProperties(body) {
  const props = {}
  let i = 0
  const n = body.length
  while (i < n) {
    while (i < n && /[\s;]/.test(body[i])) i += 1
    if (i >= n) break
    const colon = body.indexOf(':', i)
    if (colon === -1) break
    const name = body.slice(i, colon).trim()
    let j = colon + 1
    let parenDepth = 0
    while (j < n) {
      const ch = body[j]
      if (ch === '(') parenDepth += 1
      else if (ch === ')') parenDepth = Math.max(0, parenDepth - 1)
      else if (ch === ';' && parenDepth === 0) break
      j += 1
    }
    const val = body.slice(colon + 1, j).trim()
    if (name.startsWith('--')) props[name] = val
    i = j + 1
  }
  return props
}

function isDarkRootSelector(selector) {
  const parts = selector.split(',').map((s) => s.trim())
  return parts.some((s) => /:root(?:\.dark|\[data-theme\s*=\s*["']?dark["']?\])/.test(s) || /^\[data-theme\s*=\s*["']?dark["']?\]$/.test(s))
}

function isLightRootSelector(selector) {
  const parts = selector.split(',').map((s) => s.trim())
  return parts.some((s) => /^:root(?:\.light|\[data-theme\s*=\s*["']?light["']?\])?$/.test(s))
}

function parseRgbColor(raw) {
  const s = String(raw || '').trim().toLowerCase()
  const hex3 = /^#([0-9a-f]{3})$/i.exec(s)
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((c) => parseInt(c + c, 16))
    return { r, g, b }
  }
  const hex6 = /^#([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(s)
  if (hex6) {
    return {
      r: parseInt(hex6[1].slice(0, 2), 16),
      g: parseInt(hex6[1].slice(2, 4), 16),
      b: parseInt(hex6[1].slice(4, 6), 16),
    }
  }
  const rgb = /^rgba?\(\s*([\d.]+)\s*[,\s]\s*([\d.]+)\s*[,\s]\s*([\d.]+)(?:\s*[,/]\s*[\d.%]+)?\s*\)$/i.exec(s)
  if (rgb) {
    return { r: Number(rgb[1]), g: Number(rgb[2]), b: Number(rgb[3]) }
  }
  return null
}

function splitTopLevelComma(str) {
  const parts = []
  let depth = 0
  let start = 0
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i]
    if (ch === '(') depth += 1
    else if (ch === ')') depth = Math.max(0, depth - 1)
    else if (ch === ',' && depth === 0) {
      parts.push(str.slice(start, i).trim())
      start = i + 1
    }
  }
  parts.push(str.slice(start).trim())
  return parts
}

function resolveColorValue(expr, tokenMap, hostMap, depth = 0) {
  if (depth > 12) return null
  const s = String(expr || '').trim()
  if (!s) return null

  const direct = parseRgbColor(s)
  if (direct) return direct

  if (/^var\(/i.test(s) && s.endsWith(')')) {
    const inner = s.slice(4, -1).trim()
    const parts = splitTopLevelComma(inner)
    const name = parts[0]
    const fallback = parts.slice(1).join(', ').trim()
    const looked = tokenMap[name] ?? hostMap[name]
    if (looked !== undefined) {
      const resolved = resolveColorValue(looked, tokenMap, hostMap, depth + 1)
      if (resolved) return resolved
    }
    if (fallback) {
      return resolveColorValue(fallback, tokenMap, hostMap, depth + 1)
    }
    return null
  }

  const mixMatch = /^color-mix\(\s*in\s+srgb\s*,(.+)\)$/i.exec(s)
  if (mixMatch) {
    const args = splitTopLevelComma(mixMatch[1])
    if (args.length === 2) {
      const parseMixArg = (arg) => {
        const pctMatch = /([\d.]+)%\s*$/.exec(arg)
        const pct = pctMatch ? Number(pctMatch[1]) / 100 : null
        const colorExpr = pctMatch ? arg.slice(0, pctMatch.index).trim() : arg.trim()
        return { color: resolveColorValue(colorExpr, tokenMap, hostMap, depth + 1), pct }
      }
      const a = parseMixArg(args[0])
      const b = parseMixArg(args[1])
      if (a.color && b.color) {
        const w1 = a.pct !== null ? a.pct : (b.pct !== null ? 1 - b.pct : 0.5)
        const w2 = b.pct !== null ? b.pct : 1 - w1
        const total = w1 + w2 || 1
        return {
          r: Math.round((a.color.r * w1 + b.color.r * w2) / total),
          g: Math.round((a.color.g * w1 + b.color.g * w2) / total),
          b: Math.round((a.color.b * w1 + b.color.b * w2) / total),
        }
      }
    }
  }

  return null
}

function relativeLuminance({ r, g, b }) {
  const lin = (channel) => {
    const v = channel / 255
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b)
}

export function wcagContrastRatio(fg, bg) {
  const l1 = relativeLuminance(fg)
  const l2 = relativeLuminance(bg)
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
}

function rgbToHex({ r, g, b }) {
  const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`
}

/**
 * Gate 3: Computes WCAG 2.1 contrast ratio for all 5 semantic text colors in
 * both light and dark themes against the worst surface (`--orca-secondary`),
 * enforcing `>= 4.5:1` across all 10 combinations.
 */
export function assertSemanticTextContrast(css, hostTokens = ORCA_HOST_TOKENS) {
  const rules = extractTopLevelRules(css)
  const lightTokens = {}
  const darkOverrides = {}
  for (const rule of rules) {
    const props = parseCustomProperties(rule.body)
    if (isDarkRootSelector(rule.selector)) {
      Object.assign(darkOverrides, props)
    }
    if (isLightRootSelector(rule.selector)) {
      Object.assign(lightTokens, props)
    }
  }
  const themeTokenMaps = {
    light: lightTokens,
    dark: { ...lightTokens, ...darkOverrides },
  }

  const report = { light: {}, dark: {} }
  const failures = []

  for (const theme of ['light', 'dark']) {
    const hostMap = hostTokens[theme]
    const bgHex = hostMap?.['--orca-secondary']
    const bgRgb = parseRgbColor(bgHex)
    if (!bgRgb) {
      throw new Error(`Invalid host --orca-secondary color for theme ${theme}: ${String(bgHex)}`)
    }
    const fdMap = themeTokenMaps[theme]
    for (const token of SEMANTIC_TEXT_TOKENS) {
      const expr = fdMap[token]
      if (!expr) {
        failures.push(`${theme} ${token} is not defined`)
        continue
      }
      const fgRgb = resolveColorValue(expr, fdMap, hostMap)
      if (!fgRgb) {
        failures.push(`${theme} ${token} (${expr}) could not be resolved to an RGB color`)
        continue
      }
      const ratio = wcagContrastRatio(fgRgb, bgRgb)
      report[theme][token] = {
        fg: rgbToHex(fgRgb),
        bg: rgbToHex(bgRgb),
        ratio: Number(ratio.toFixed(2)),
      }
      if (ratio < MIN_SEMANTIC_TEXT_CONTRAST) {
        failures.push(
          `${theme} ${token} (${rgbToHex(fgRgb)} on ${rgbToHex(bgRgb)}) contrast ${ratio.toFixed(2)}:1 < ${MIN_SEMANTIC_TEXT_CONTRAST}:1`,
        )
      }
    }
  }

  if (failures.length > 0) {
    throw new Error(`panel/app.css failed WCAG 2.1 semantic text contrast gate (>= ${MIN_SEMANTIC_TEXT_CONTRAST}:1): ${failures.join('; ')}`)
  }
  return report
}

function stripJsComments(source) {
  return String(source || '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:\\])\/\/[^\n]*/g, '$1')
}

function discoverDefaultHarnessConsumers(testsDir) {
  const consumers = [path.join(testsDir, 'verify-panel.mjs')]
  if (existsSync(testsDir)) {
    for (const entry of readdirSync(testsDir, { withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.mjs')) continue
      if (entry.name === 'verify-panel.mjs') continue
      if (/^(?:verify-|acceptance-|matrix-)/.test(entry.name)) {
        consumers.push(path.join(testsDir, entry.name))
      }
    }
  }
  return consumers
}

/**
 * Gate 4: Enforces single-source Orca host tokens fixture (`host-tokens.mjs`)
 * annotated with measured Orca version, and verifies all verification/acceptance
 * harnesses import it with zero inline `--orca-*` CSS token declarations.
 */
export function assertSingleSourceHostTokens({
  fixturePath = DEFAULT_HOST_TOKENS_FIXTURE,
  consumerPaths = discoverDefaultHarnessConsumers(DEFAULT_TESTS_DIR),
} = {}) {
  if (!existsSync(fixturePath)) {
    throw new Error(`Host tokens fixture is missing: ${fixturePath}`)
  }
  const fixtureText = readFileSync(fixturePath, 'utf8')
  if (!/ORCA_HOST_TOKENS_VERSION\s*=\s*['"]\d+\.\d+\.\d+['"]/.test(fixtureText)) {
    throw new Error(`Host tokens fixture ${fixturePath} must annotate measured ORCA_HOST_TOKENS_VERSION (semver)`)
  }
  if (!/^\d+\.\d+\.\d+$/.test(String(ORCA_HOST_TOKENS_VERSION || ''))) {
    throw new Error(`Invalid ORCA_HOST_TOKENS_VERSION: ${String(ORCA_HOST_TOKENS_VERSION)}`)
  }
  if (ORCA_HOST_TOKEN_NAMES.length !== 22) {
    throw new Error(`Host tokens fixture must declare all 22 --orca-* variables, found ${ORCA_HOST_TOKEN_NAMES.length}`)
  }
  for (const theme of ['light', 'dark']) {
    const map = ORCA_HOST_TOKENS[theme]
    for (const name of ORCA_HOST_TOKEN_NAMES) {
      if (!map || typeof map[name] !== 'string' || map[name].trim() === '') {
        throw new Error(`Host tokens fixture missing ${theme} value for ${name}`)
      }
    }
  }

  if (!Array.isArray(consumerPaths) || consumerPaths.length === 0) {
    throw new Error('assertSingleSourceHostTokens requires at least one harness consumer path')
  }

  const checked = []
  for (const file of consumerPaths) {
    if (!existsSync(file)) {
      throw new Error(`Harness consumer file is missing: ${file}`)
    }
    const raw = readFileSync(file, 'utf8')
    const clean = stripJsComments(raw)
    if (!/from\s+['"][^'"]*fixtures\/host-tokens\.mjs['"]/.test(clean)) {
      throw new Error(`${path.basename(file)} must import Orca host tokens from fixtures/host-tokens.mjs`)
    }
    const inlineMatch = /--orca-[a-z0-9-]+\s*:/i.exec(clean)
    if (inlineMatch) {
      throw new Error(`${path.basename(file)} must not inline hardcoded host CSS token (${inlineMatch[0]}); use fixtures/host-tokens.mjs`)
    }
    checked.push(file)
  }

  return {
    version: ORCA_HOST_TOKENS_VERSION,
    tokenCount: ORCA_HOST_TOKEN_NAMES.length,
    consumersChecked: checked,
  }
}

/**
 * Unified panel static gate covering self-contained classic IIFE, zero React,
 * zero CDN, 10 required `--orca-*` CSS variables, zero undefined `--fd-*` tokens,
 * WCAG 2.1 >= 4.5:1 contrast for 5 semantic text colors (light & dark),
 * zero hardcoded surface hex, zero legacy tokens, zero T1-T4 visible transport codes,
 * and zero ▶/▾/▸/■ glyphs.
 */
export function assertPanelBundleGates({ html, js, css, hostTokens = ORCA_HOST_TOKENS }) {
  for (const [pattern, problem] of FORBIDDEN_IN_PANEL_JS) {
    const match = pattern.exec(js)
    if (match) {
      const start = Math.max(0, match.index - 60)
      throw new Error(`panel/app.js contains ${problem}: ${JSON.stringify(js.slice(start, match.index + 60))}`)
    }
  }

  for (const [pattern, problem] of FORBIDDEN_IN_PANEL_HTML) {
    if (pattern.test(html)) {
      throw new Error(`panel/index.html contains ${problem}`)
    }
  }

  for (const [pattern, problem] of FORBIDDEN_IN_PANEL_CSS) {
    const match = pattern.exec(css)
    if (match) {
      const start = Math.max(0, match.index - 60)
      throw new Error(`panel/app.css contains ${problem}: ${JSON.stringify(css.slice(start, match.index + 60))}`)
    }
  }

  for (const cssVar of REQUIRED_HOST_CSS_VARS) {
    if (!css.includes(cssVar)) {
      throw new Error(`panel/app.css must consume Orca host CSS variable ${cssVar}`)
    }
  }

  const fdTokens = assertDefinedFdTokens(css)
  const contrast = assertSemanticTextContrast(css, hostTokens)
  return { fdTokens, contrast, requiredHostVars: REQUIRED_HOST_CSS_VARS.length }
}
