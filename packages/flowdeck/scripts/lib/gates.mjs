// scripts/lib/gates.mjs — Shared build-output gates for Orca FlowDeck v1.0 (spec §1.3).
//
// Enforces:
//   1. Forbidden upstream/legacy literals across core.mjs, mcp-server.mjs, and panel/app.js.
//   2. Merged panel self-containment, zero-React, zero-CDN, host CSS variable (--orca-*),
//      zero hardcoded light/dark background hex, zero T1-T4 visible transport codes, and
//      zero forbidden glyphs (▶/▾/▸/■) assertions.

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

/** Six required Orca host CSS variables in panel/app.css (ADR-0008 / spec §1.3). */
export const REQUIRED_HOST_CSS_VARS = Object.freeze([
  '--orca-background',
  '--orca-foreground',
  '--orca-card',
  '--orca-border',
  '--orca-primary',
  '--orca-destructive',
])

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

/**
 * Unified panel static gate covering self-contained classic IIFE, zero React,
 * zero CDN, 6 required `--orca-*` CSS variables, zero hardcoded surface hex,
 * zero legacy tokens, zero T1-T4 visible transport codes, and zero ▶/▾/▸/■ glyphs.
 */
export function assertPanelBundleGates({ html, js, css }) {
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
}
