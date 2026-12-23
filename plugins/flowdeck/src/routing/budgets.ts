/**
 * Hard context volume budgets & UTF-8-safe truncation primitives for FlowDeck Smart Routing.
 * Mirrors `packages/flowdeck/src/shared/token-budgets.ts` (ADR-0010 §4.1 & §4.2) 1:1 inside
 * the self-contained installable `plugins/flowdeck` directory.
 */

export const COORDINATOR_PROMPT_MAX_CHARS = 512
export const COORDINATOR_PROMPT_MAX_BYTES = 768
export const COORDINATOR_OBJECTIVE_MAX_CHARS = 120

export const COORDINATOR_PACK_BASE_CHARS = 4_200
export const COORDINATOR_PACK_PER_TICKET_CHARS = 850
export const COORDINATOR_PACK_ABS_MAX_CHARS = 16_000
export const COORDINATOR_HANDBOOK_MAX_CHARS = 2_400

export const SPEC_FILE_MAX_BYTES = 12_288
export const FLOWDECK_META_MAX_BYTES = 1_024
export const ROLE_BRIEF_MAX_PERSONA_BYTES = 3_072
export const READONLY_MANIFEST_MAX_FILES = 80
export const READONLY_MANIFEST_MAX_BYTES = 2_048
export const SPEC_TICKET_CONTEXT_MAX_BYTES = 6_144

export const PATH_B_ROLE_BRIEF_MAX_BYTES = 8_192
export const PATH_B_TICKET_CONTEXT_MAX_BYTES = 4_096

// FlowDeck v1.1 Lean Coding & L4 Hygiene additive constants (ADR-0011..0013)
export const AGENTS_LEAN_CODING_MAX_CHARS = 900
export const AGENTS_LEAN_CODING_START_PREFIX = '<!-- flowdeck:lean-coding:start v1'
export const AGENTS_LEAN_CODING_END_MARKER = '<!-- flowdeck:lean-coding:end -->'

export const LEAN_CODING_BRIEF_MAX_BYTES_WRITER = 600
export const LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER = 250
export const LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA = 200

export const HYGIENE_MIN_REUSE_SYMBOLS = 3
export const HYGIENE_DIFF_MAX_FILES = 50
export const HYGIENE_DIFF_MAX_BYTES = 512_000
export const HYGIENE_GIT_TIMEOUT_MS = 3_000
export const HYGIENE_GIT_MAX_BUFFER_BYTES = 4_194_304
export const HYGIENE_DEBOUNCE_MS = 3_000
export const HYGIENE_CACHE_TTL_MS = 15_000
export const HYGIENE_HOOK_COMMAND_MAX_CHARS = 256
export const HYGIENE_HOOK_FILEPATH_MAX_CHARS = 512
export const HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES = 4_096

export const SMART_ROUTING_OFF_FORBIDDEN_RE = /routing|cooldown|fallback|tar_/i

export function maxCoordinatorPackChars(ticketCount: number): number {
  const n = Number.isFinite(ticketCount) && ticketCount > 0 ? Math.floor(ticketCount) : 1
  return Math.min(
    COORDINATOR_PACK_ABS_MAX_CHARS,
    COORDINATOR_PACK_BASE_CHARS + COORDINATOR_PACK_PER_TICKET_CHARS * n,
  )
}

export function utf8ByteLength(text: string): number {
  if (!text) return 0
  return Buffer.byteLength(text, 'utf8')
}

/**
 * Slice a string from the start so its UTF-8 byte length is strictly <= `maxBytes`
 * without ever splitting a UTF-16 surrogate pair or multi-byte UTF-8 sequence.
 */
export function sliceUtf8Prefix(text: string, maxBytes: number): string {
  if (!text || maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text

  let bytes = 0
  let i = 0
  const len = text.length
  while (i < len) {
    const code = text.charCodeAt(i)
    let charLen = 1
    let charBytes = 1
    if (code <= 0x7f) {
      charBytes = 1
    } else if (code <= 0x7ff) {
      charBytes = 2
    } else if (code >= 0xd800 && code <= 0xdbff && i + 1 < len) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        charLen = 2
        charBytes = 4
      } else {
        charBytes = 3
      }
    } else {
      charBytes = 3
    }
    if (bytes + charBytes > maxBytes) break
    bytes += charBytes
    i += charLen
  }
  return text.slice(0, i)
}

/**
 * Slice a string from the end so its UTF-8 byte length is strictly <= `maxBytes`
 * without ever splitting a UTF-16 surrogate pair or multi-byte UTF-8 sequence.
 */
export function sliceUtf8Suffix(text: string, maxBytes: number): string {
  if (!text || maxBytes <= 0) return ''
  if (Buffer.byteLength(text, 'utf8') <= maxBytes) return text

  let bytes = 0
  let i = text.length
  while (i > 0) {
    let charStart = i - 1
    const code = text.charCodeAt(charStart)
    let charBytes = 1
    if (code <= 0x7f) {
      charBytes = 1
    } else if (code <= 0x7ff) {
      charBytes = 2
    } else if (code >= 0xdc00 && code <= 0xdfff && charStart - 1 >= 0) {
      const prev = text.charCodeAt(charStart - 1)
      if (prev >= 0xd800 && prev <= 0xdbff) {
        charStart -= 1
        charBytes = 4
      } else {
        charBytes = 3
      }
    } else {
      charBytes = 3
    }
    if (bytes + charBytes > maxBytes) break
    bytes += charBytes
    i = charStart
  }
  return text.slice(i)
}

const CJK_CHAR_RE = /[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g

export interface TokenEstimate {
  chars: number
  bytes: number
  cjkChars: number
  nonCjkChars: number
  tokensByCharsPer35: number
  tokensSegmented: number
}

export function countCjkChars(text: string): number {
  if (!text) return 0
  const matches = text.match(CJK_CHAR_RE)
  return matches ? matches.length : 0
}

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
