/**
 * src/shared/prompt-classifier.ts —— 提示词分类器（Spec §4.1）
 *
 * 纯函数、零 Node 依赖，供面板预检 / Confirm Dispatch 占位符选区与测试共用。
 * 规则逐字对齐 plugins/mattpocock-deck/src/delivery.ts 的 classifyPrompt（M1 / M2）。
 */

export const SEND_TEXT_SAFE_MAX_LENGTH = 2_048
export const HOST_PROMPT_CAP = 4_096

const NEWLINE_RE = /[\r\n]/
const PLACEHOLDER_BRACKET_RE = /【[^【】\n]*】/
const PLACEHOLDER_FILL_RE = /\[在此填写/
const PLACEHOLDER_FILL_FULL_RE = /\[在此填写[^\]\n]*\]?/
const TRAILING_COLON_RE = /[：:]\s*$/
const CONTROL_CHAR_RE = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/

export interface PromptClassification {
  singleLine: boolean
  length: number
  hasPlaceholder: boolean
  needsInput: boolean
  hasControlChars: boolean
  overHostCap: boolean
  safeForSendText: boolean
}

export interface PlaceholderRange {
  readonly start: number
  readonly end: number
  readonly text: string
}

export function classifyPrompt(text: string): PromptClassification {
  const value = typeof text === 'string' ? text : ''
  const singleLine = !NEWLINE_RE.test(value)
  const length = value.length
  const hasPlaceholder = PLACEHOLDER_BRACKET_RE.test(value) || PLACEHOLDER_FILL_RE.test(value)
  const needsInput = hasPlaceholder || TRAILING_COLON_RE.test(value.trimEnd())
  const hasControlChars = CONTROL_CHAR_RE.test(value)
  const overHostCap = length > HOST_PROMPT_CAP
  const safeForSendText = singleLine && length <= SEND_TEXT_SAFE_MAX_LENGTH && !hasControlChars && !hasPlaceholder
  return {
    singleLine,
    length,
    hasPlaceholder,
    needsInput,
    hasControlChars,
    overHostCap,
    safeForSendText,
  }
}

/** 定位首个待填占位符区间（优先按出现位置靠前的 `【…】` 或 `[在此填写…]`），供 Confirm Dispatch 自动选中。 */
export function findFirstPlaceholderRange(text: string): PlaceholderRange | null {
  if (typeof text !== 'string' || text.length === 0) return null
  const bracketMatch = PLACEHOLDER_BRACKET_RE.exec(text)
  const fillMatch = PLACEHOLDER_FILL_FULL_RE.exec(text)
  let best: RegExpExecArray | null = null
  if (bracketMatch && fillMatch) {
    best = bracketMatch.index <= fillMatch.index ? bracketMatch : fillMatch
  } else {
    best = bracketMatch ?? fillMatch
  }
  if (!best) return null
  return {
    start: best.index,
    end: best.index + best[0].length,
    text: best[0],
  }
}
