// scripts/lib/gates.mjs — build-output gates shared by every bundle target (spec §2.4 / §2.5).
//
// Two kinds of check, both over the emitted text of a bundle:
//   1. forbidden literals: plain substring counting (no regex), each must count 0. The list is the
//      "left upstream" contract: no Antigravity host, no DSH harness wording, no MCP UI resources,
//      no upstream package name. Stage 2 switches the same gate on for panel/app.js.
//   2. bundle-specific structural assertions (sidecar_sdk, signal handlers, ext-apps) live in build.mjs.
//
// Negative gates must not hit the DSH-* parser anchors kept in issue bodies (DSH-IDEMPOTENCY-KEY,
// DSH-ISSUE-KIND, …): they are not in this list on purpose, and `DSH harness` is matched as a whole.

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
]);

/** Panel-only literal: the classic-bundler chunk path must not come back with the React panel. */
export const PANEL_FORBIDDEN_LITERALS = Object.freeze(['/assets/chunks/']);

/** Plain substring count (non-overlapping is irrelevant: any occurrence fails). */
export function countOccurrences(text, literal) {
  if (!text) return 0;
  let count = 0;
  let at = text.indexOf(literal);
  while (at !== -1) {
    count += 1;
    at = text.indexOf(literal, at + literal.length);
  }
  return count;
}

/**
 * Count every literal in `text`. Returns { literal: count } for all literals passed in
 * (defaults to FORBIDDEN_LITERALS), including the zeros, so a report can show the whole table.
 */
export function forbiddenLiteralCounts(text, literals = FORBIDDEN_LITERALS) {
  const out = {};
  for (const literal of literals) out[literal] = countOccurrences(text, literal);
  return out;
}

/**
 * Throw when any literal occurs in `text`; the message names every offending literal and its count.
 * `label` is the bundle name the operator sees (e.g. "core.mjs").
 */
export function assertNoForbiddenLiterals(text, label, literals = FORBIDDEN_LITERALS) {
  const counts = forbiddenLiteralCounts(text, literals);
  const hits = Object.entries(counts).filter(([, count]) => count > 0);
  if (hits.length === 0) return counts;
  const detail = hits.map(([literal, count]) => `${JSON.stringify(literal)} x${count}`).join(', ');
  throw new Error(`${label}: forbidden literal(s) present: ${detail}`);
}

/** One line per literal, for the build log and the evidence report. */
export function formatLiteralCounts(label, counts) {
  return Object.entries(counts)
    .map(([literal, count]) => `${literal}=${count}`)
    .join(' ');
}
