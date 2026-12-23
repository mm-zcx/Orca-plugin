/**
 * src/shared/token-budgets.ts — Single source of truth for ADR-0010 hard context budgets,
 * dual-formula token estimators, retired skill hash guards, and AGENTS.md rule templates.
 *
 * Pure ES2020 module (zero Node built-ins), consumed identically by runtime builders,
 * MCP server, migration/rules modules, and automated CI budget gates.
 */

// ---------------------------------------------------------------------------
// 1. Six CI-Enforced Hard Context Budget Constants (ADR-0010 §4.1)
// ---------------------------------------------------------------------------

/** 1a. Persistent MCP tool schemas when `modules.smartRouting === true` (11 tools). */
export const MCP_SCHEMA_MAX_CHARS_ON = 10_500
export const MCP_SCHEMA_MAX_SEG_TOKENS_ON = 3_200

/** 1b. Persistent MCP tool schemas when `modules.smartRouting === false` (10 tools, 0 routing tokens). */
export const MCP_SCHEMA_MAX_CHARS_OFF = 9_500
export const MCP_SCHEMA_MAX_SEG_TOKENS_OFF = 2_900

/** 2. Coordinator startup prompt sent to Coordinator Chat on launch. */
export const COORDINATOR_PROMPT_MAX_CHARS = 512
export const COORDINATOR_PROMPT_MAX_BYTES = 768
export const COORDINATOR_OBJECTIVE_MAX_CHARS = 120

/** 3. Compact `coordinator-pack.md` ceiling: min(16_000, 4_200 + 850 * N) chars. */
export const COORDINATOR_PACK_BASE_CHARS = 4_200
export const COORDINATOR_PACK_PER_TICKET_CHARS = 850
export const COORDINATOR_PACK_ABS_MAX_CHARS = 16_000

/** 4. Per-ticket offline `--spec-file` (`specs/<key>.md`) byte ceilings. */
export const SPEC_FILE_MAX_BYTES = 12_288
export const FLOWDECK_META_MAX_BYTES = 1_024
export const ROLE_BRIEF_MAX_PERSONA_BYTES = 3_072
export const READONLY_MANIFEST_MAX_FILES = 80
export const READONLY_MANIFEST_MAX_BYTES = 2_048
export const SPEC_TICKET_CONTEXT_MAX_BYTES = 6_144

/** 5. Path B standalone local single-ticket Role Brief byte ceiling. */
export const PATH_B_ROLE_BRIEF_MAX_BYTES = 8_192
export const PATH_B_TICKET_CONTEXT_MAX_BYTES = 4_096

/** 6. `AGENTS.md` explicit rule block (`<!-- flowdeck:rules:start v1 -->`) char ceilings. */
export const AGENTS_RULES_MAX_CHARS_ON = 600
export const AGENTS_RULES_MAX_CHARS_OFF = 400

/** Forbidden routing-term matcher when `modules.smartRouting === false` (ADR-0010 §4.4). */
export const SMART_ROUTING_OFF_FORBIDDEN_RE = /routing|cooldown|fallback|tar_/i

/** Computes the exact hard char ceiling for `coordinator-pack.md` given N tickets. */
export function maxCoordinatorPackChars(ticketCount: number): number {
  const n = Number.isFinite(ticketCount) && ticketCount > 0 ? Math.floor(ticketCount) : 1
  return Math.min(
    COORDINATOR_PACK_ABS_MAX_CHARS,
    COORDINATOR_PACK_BASE_CHARS + COORDINATOR_PACK_PER_TICKET_CHARS * n,
  )
}

// ---------------------------------------------------------------------------
// 2. Dual-Formula Token Estimators (ADR-0010 Context / #110 §3.1)
// ---------------------------------------------------------------------------

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g

export interface TokenEstimate {
  chars: number
  bytes: number
  cjkChars: number
  nonCjkChars: number
  tokensByCharsPer35: number
  tokensSegmented: number
}

/** Counts UTF-8 byte length without requiring Node's Buffer global. */
export function utf8ByteLength(text: string): number {
  if (!text) return 0
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).length
  }
  let bytes = 0
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code <= 0x7f) bytes += 1
    else if (code <= 0x7ff) bytes += 2
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      bytes += 4
      i += 1
    } else {
      bytes += 3
    }
  }
  return bytes
}

/** Counts CJK Unified Ideographs and CJK punctuation/fullwidth chars per ADR-0010. */
export function countCjkChars(text: string): number {
  if (!text) return 0
  const matches = text.match(CJK_CHAR_RE)
  return matches ? matches.length : 0
}

/** Formula 1: `Math.ceil(chars / 3.5)`. */
export function estimateTokensCharsPer35(text: string): number {
  if (!text) return 0
  return Math.ceil(text.length / 3.5)
}

/** Formula 2 (segmented): `Math.ceil(cjkChars * 0.67 + nonCjkChars / 4)`. */
export function estimateTokensSegmented(text: string): number {
  if (!text) return 0
  const cjkChars = countCjkChars(text)
  const nonCjkChars = text.length - cjkChars
  return Math.ceil(cjkChars * 0.67 + nonCjkChars / 4)
}

/** Returns both formulas plus char/byte/CJK breakdown in one pass. */
export function estimateTokens(text: string): TokenEstimate {
  const safe = typeof text === 'string' ? text : ''
  const chars = safe.length
  const bytes = utf8ByteLength(safe)
  const cjkChars = countCjkChars(safe)
  const nonCjkChars = chars - cjkChars
  return {
    chars,
    bytes,
    cjkChars,
    nonCjkChars,
    tokensByCharsPer35: chars === 0 ? 0 : Math.ceil(chars / 3.5),
    tokensSegmented: chars === 0 ? 0 : Math.ceil(cjkChars * 0.67 + nonCjkChars / 4),
  }
}

// ---------------------------------------------------------------------------
// 3. Retired Legacy Skill Hash Guard (ADR-0010 §3.2)
// ---------------------------------------------------------------------------

export const RETIRED_SKILL_NAMES: readonly string[] = Object.freeze([
  'skillopt-review',
  'team-off',
  'team-on',
  'team-role',
  'team-router',
])

export const KNOWN_RETIRED_SKILL_HASHES: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  'team-router': Object.freeze(new Set([
    '7f559a409c8f2cfb5826931f9e524c69e64eb3e9a59d72e4b6fe33b8dfb89d73', // v0.5.0 LF
    '7d6d41253156c8a8a290f690de6be9092596ae4e835a31343c1ab523a7a8ba5b', // v0.5.0 CRLF
  ])),
  'team-role': Object.freeze(new Set([
    '9df6edb5c81fa68ee40d49ed284aa145509e1f09077ac7502742eb014a8734a1', // v0.5.0 LF
    '3174c11a4f20dc17627c51dea1fa1d1a5ce2fa8d70bc80e0f0c9dc3fedc61618', // v0.5.0 CRLF
  ])),
})

// ---------------------------------------------------------------------------
// 4. Canonical `AGENTS.md` Rule Block Templates (ADR-0010 §4.3)
// ---------------------------------------------------------------------------

export const AGENTS_RULES_START_MARKER = '<!-- flowdeck:rules:start v1 -->'
export const AGENTS_RULES_END_MARKER = '<!-- flowdeck:rules:end -->'

export const AGENTS_RULES_TEMPLATE_ON = [
  AGENTS_RULES_START_MARKER,
  '## Orca FlowDeck',
  '- Manage issues and maps via `flowdeck_*` MCP tools: call `flowdeck_context` first, report work start/finish via `flowdeck_issue_report`, and check `flowdeck_work_route` before touching shared tickets.',
  '- Parallel work uses `coordinator-pack.md` (handbook in Section 4) and `orca orchestration`: merge and close each checked ticket to unblock the next batch; report verified faults via `flowdeck_routing(action="cooldown_set")` / `health`, and let coordinator failover rebind the run on quota/auth loss.',
  AGENTS_RULES_END_MARKER,
].join('\n')

export const AGENTS_RULES_TEMPLATE_OFF = [
  AGENTS_RULES_START_MARKER,
  '## Orca FlowDeck',
  '- Manage issues and maps via `flowdeck_*` MCP tools: call `flowdeck_context` first, report work start/finish via `flowdeck_issue_report`, and check `flowdeck_work_route` before touching shared tickets.',
  AGENTS_RULES_END_MARKER,
].join('\n')

// ---------------------------------------------------------------------------
// 5. FlowDeck v1.1 Lean Coding & L4 Hygiene Additive Budgets (ADR-0011..0013)
// ---------------------------------------------------------------------------

/** Independent AGENTS.md Lean Coding opt-in block ceiling (zero impact on flowdeck:rules 600c/400c). */
export const AGENTS_LEAN_CODING_MAX_CHARS = 900
export const AGENTS_LEAN_CODING_START_PREFIX = '<!-- flowdeck:lean-coding:start v1'
export const AGENTS_LEAN_CODING_END_MARKER = '<!-- flowdeck:lean-coding:end -->'

/** Differential Role Persona injection byte caps (strictly inside ADR-0010 totals). */
export const LEAN_CODING_BRIEF_MAX_BYTES_WRITER = 600
export const LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER = 250
export const LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA = 200

/** Optional Skill Pack `skills-packs/` size & file sub-gate limits. */
export const OPTIONAL_SKILL_PACKS_MAX_FILES = 32
export const OPTIONAL_SKILL_PACKS_MAX_BYTES = 524_288 // 512 KiB

/** L4 Native Code Hygiene Snapshot guardrails (ADR-0013 §2–§3). */
export const HYGIENE_MIN_REUSE_SYMBOLS = 3
export const HYGIENE_DIFF_MAX_FILES = 50
export const HYGIENE_DIFF_MAX_BYTES = 512_000 // 500 KiB
export const HYGIENE_GIT_TIMEOUT_MS = 3_000
export const HYGIENE_GIT_MAX_BUFFER_BYTES = 4_194_304 // 4 MiB
export const HYGIENE_DEBOUNCE_MS = 3_000
export const HYGIENE_CACHE_TTL_MS = 15_000
export const HYGIENE_HOOK_COMMAND_MAX_CHARS = 256
export const HYGIENE_HOOK_FILEPATH_MAX_CHARS = 512
export const HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES = 4_096 // 4 KiB
