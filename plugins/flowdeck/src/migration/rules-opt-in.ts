/**
 * Explicit `AGENTS.md` rule block manager for Orca FlowDeck v1.0
 * (ADR-0008 §4.4, ADR-0010 §4.3, spec §5.4 & §7.2).
 *
 * - Generates `<!-- flowdeck:rules:start v1 -->` ... `<!-- flowdeck:rules:end -->`
 *   with ON <= 600 chars and OFF <= 400 chars (zero routing keywords in OFF mode).
 * - Recognizes both FlowDeck and legacy `<!-- team-agent-router:rules:* -->` markers
 *   for atomic replacement / clean removal without touching surrounding user content.
 * - Preserves strict malformed-marker hard refusal (zero bytes written on corruption).
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import type {
  ActiveLeanCodingLevel,
  LeanCodingLevel,
  LeanCodingRulesRemoveResult,
  LeanCodingRulesStatus,
  LeanCodingRulesStatusResult,
  LeanCodingRulesSyncResult,
  RulesOptInRequest,
  RulesOptInResult,
} from '../orca-types.ts'
import {
  AGENTS_LEAN_CODING_END_MARKER,
  AGENTS_LEAN_CODING_MAX_CHARS,
  AGENTS_LEAN_CODING_START_PREFIX,
} from '../routing/budgets.ts'
import { atomicWriteText, enqueueFileTx, isENOENT, normalizeFsKey } from './atomic-fs.ts'

export {
  AGENTS_LEAN_CODING_END_MARKER,
  AGENTS_LEAN_CODING_MAX_CHARS,
  AGENTS_LEAN_CODING_START_PREFIX,
}

export const RULES_FILE_NAME = 'AGENTS.md'
export const RULES_SCHEMA_VERSION = 1

export const FLOWDECK_RULES_START_MARKER = `<!-- flowdeck:rules:start v${RULES_SCHEMA_VERSION} -->`
export const FLOWDECK_RULES_END_MARKER = '<!-- flowdeck:rules:end -->'

export const LEGACY_TAR_RULES_START_MARKER = '<!-- team-agent-router:rules:start v1 -->'
export const LEGACY_TAR_RULES_END_MARKER = '<!-- team-agent-router:rules:end -->'

export const AGENTS_RULES_MAX_CHARS_ON = 600
export const AGENTS_RULES_MAX_CHARS_OFF = 400
export const SMART_ROUTING_OFF_FORBIDDEN_RE = /routing|cooldown|fallback|tar_/i

export const FLOWDECK_RULES_LINES_ON: readonly string[] = Object.freeze([
  FLOWDECK_RULES_START_MARKER,
  '## Orca FlowDeck',
  '- Manage issues and maps via `flowdeck_*` MCP tools: call `flowdeck_context` first, report work start/finish via `flowdeck_issue_report`, and check `flowdeck_work_route` before touching shared tickets.',
  '- Parallel work uses `coordinator-pack.md` (handbook in Section 4) and `orca orchestration`: merge and close each checked ticket to unblock the next batch; report verified faults via `flowdeck_routing(action="cooldown_set")` / `health`, and let coordinator failover rebind the run on quota/auth loss.',
  FLOWDECK_RULES_END_MARKER,
])

export const FLOWDECK_RULES_LINES_OFF: readonly string[] = Object.freeze([
  FLOWDECK_RULES_START_MARKER,
  '## Orca FlowDeck',
  '- Manage issues and maps via `flowdeck_*` MCP tools: call `flowdeck_context` first, report work start/finish via `flowdeck_issue_report`, and check `flowdeck_work_route` before touching shared tickets.',
  FLOWDECK_RULES_END_MARKER,
])

const FLOWDECK_START_RE = /<!--\s*flowdeck:rules:start(?:\s+v(\d+))?\s*-->/g
const FLOWDECK_END_RE = /<!--\s*flowdeck:rules:end\s*-->/g
const ANY_FLOWDECK_TAG_RE = /flowdeck:rules:/g

const LEGACY_TAR_START_RE = /<!--\s*team-agent-router:rules:start(?:\s+v(\d+))?\s*-->/g
const LEGACY_TAR_END_RE = /<!--\s*team-agent-router:rules:end\s*-->/g
const ANY_LEGACY_TAR_TAG_RE = /team-agent-router:rules:/g

export type RulesEol = '\n' | '\r\n'

export interface RulesBlockSpan {
  family: 'flowdeck' | 'legacy-tar'
  startIndex: number
  endIndex: number
  version: number | null
  block: string
}

export type ParsedRulesMarkers =
  | { kind: 'none' }
  | { kind: 'malformed'; errorCode: 'MALFORMED_MARKERS'; error: string }
  | { kind: 'flowdeck'; flowdeck: RulesBlockSpan }
  | { kind: 'legacy-tar'; legacyTar: RulesBlockSpan }
  | { kind: 'both'; flowdeck: RulesBlockSpan; legacyTar: RulesBlockSpan }

export interface RulesSnippetOptions {
  smartRouting?: boolean
  eol?: RulesEol
}

export interface RulesStatusOptions {
  smartRouting?: boolean
}

export interface RulesWriteOptions {
  smartRouting?: boolean
  eol?: RulesEol
}

export interface RulesRemoveOptions {
  deleteIfEmpty?: boolean
  legacyOnly?: boolean
  smartRouting?: boolean
}

export interface RulesStatusReport extends RulesOptInResult {
  workspacePath: string
  exists: boolean
  version: number | null
  eol: RulesEol
  snippet: string
  errorCode?: string
}

export interface RulesMutationReport extends RulesOptInResult {
  workspacePath: string
  action:
    | 'created'
    | 'appended'
    | 'updated'
    | 'migrated-legacy'
    | 'unchanged'
    | 'removed'
    | 'removed-legacy'
    | 'deleted-empty-file'
    | 'absent'
    | 'not-installed'
    | 'refused'
  changed: boolean
  eol?: RulesEol
  version?: number | null
  errorCode?: string
}

function detectEol(text: string): RulesEol {
  if (!text) return '\n'
  const crlfCount = (text.match(/\r\n/g) ?? []).length
  const lfCount = (text.match(/(?<!\r)\n/g) ?? []).length
  return crlfCount > 0 && crlfCount >= lfCount ? '\r\n' : '\n'
}

export function getRulesSnippet(options: RulesSnippetOptions = {}): string {
  const smartRouting = options.smartRouting !== false
  const eol: RulesEol = options.eol === '\r\n' ? '\r\n' : '\n'
  const lines = smartRouting ? FLOWDECK_RULES_LINES_ON : FLOWDECK_RULES_LINES_OFF
  return lines.join(eol)
}

async function lstatOrNull(target: string) {
  try {
    return await fs.lstat(target)
  } catch (err) {
    if (isENOENT(err)) return null
    throw err
  }
}

async function resolveLocalWorkspace(
  workspacePath: string,
): Promise<
  | { ok: true; workspacePath: string; filePath: string }
  | { ok: false; errorCode: string; error: string }
> {
  if (typeof workspacePath !== 'string' || !workspacePath.trim()) {
    return {
      ok: false,
      errorCode: 'INVALID_WORKSPACE',
      error: 'workspacePath must be a non-empty local directory path',
    }
  }
  const resolved = path.resolve(workspacePath.trim())
  const st = await lstatOrNull(resolved)
  if (!st || !st.isDirectory()) {
    return {
      ok: false,
      errorCode: 'WORKSPACE_NOT_FOUND',
      error: `workspace directory does not exist: ${resolved}`,
    }
  }
  let realWorkspace: string
  try {
    realWorkspace = await fs.realpath(resolved)
  } catch (err) {
    return {
      ok: false,
      errorCode: 'WORKSPACE_UNRESOLVABLE',
      error: `failed to resolve workspace realpath: ${err instanceof Error ? err.message : String(err)}`,
    }
  }
  return {
    ok: true,
    workspacePath: realWorkspace,
    filePath: path.join(realWorkspace, RULES_FILE_NAME),
  }
}

function parseSingleFamily(
  text: string,
  family: 'flowdeck' | 'legacy-tar',
  startRe: RegExp,
  endRe: RegExp,
  anyTagRe: RegExp,
  label: string,
):
  | { kind: 'none' }
  | { kind: 'valid'; span: RulesBlockSpan }
  | { kind: 'malformed'; error: string } {
  const starts = [...text.matchAll(startRe)].map((m) => ({
    index: m.index ?? 0,
    endIndex: (m.index ?? 0) + m[0].length,
    version: m[1] ? Number.parseInt(m[1], 10) : null,
  }))
  const ends = [...text.matchAll(endRe)].map((m) => ({
    index: m.index ?? 0,
    endIndex: (m.index ?? 0) + m[0].length,
  }))
  const allMentions = [...text.matchAll(anyTagRe)]

  if (allMentions.length !== starts.length + ends.length) {
    return {
      kind: 'malformed',
      error: `Found malformed or unclosed ${label} marker in ${RULES_FILE_NAME}; refusing to modify file.`,
    }
  }

  if (starts.length === 0 && ends.length === 0) {
    return { kind: 'none' }
  }

  if (starts.length > 1 || ends.length > 1) {
    return {
      kind: 'malformed',
      error: `Found duplicate ${label} markers (starts=${starts.length}, ends=${ends.length}) in ${RULES_FILE_NAME}; refusing to modify file.`,
    }
  }

  if (starts.length !== 1 || ends.length !== 1) {
    return {
      kind: 'malformed',
      error: `Found unpaired ${label} marker (starts=${starts.length}, ends=${ends.length}) in ${RULES_FILE_NAME}; refusing to modify file.`,
    }
  }

  const start = starts[0]!
  const end = ends[0]!
  if (end.index < start.endIndex) {
    return {
      kind: 'malformed',
      error: `Found ${label} end marker before start marker in ${RULES_FILE_NAME}; refusing to modify file.`,
    }
  }

  return {
    kind: 'valid',
    span: {
      family,
      startIndex: start.index,
      endIndex: end.endIndex,
      version: start.version,
      block: text.slice(start.index, end.endIndex),
    },
  }
}

/**
 * Dual-family marker parser recognizing both `flowdeck:rules:*` and legacy
 * `team-agent-router:rules:*` blocks while hard-refusing any malformed, duplicate,
 * unpaired, reversed, or overlapping markers.
 */
export function parseRulesMarkers(raw: string): ParsedRulesMarkers {
  const text = String(raw ?? '')
  const fd = parseSingleFamily(
    text,
    'flowdeck',
    FLOWDECK_START_RE,
    FLOWDECK_END_RE,
    ANY_FLOWDECK_TAG_RE,
    'flowdeck:rules',
  )
  if (fd.kind === 'malformed') {
    return { kind: 'malformed', errorCode: 'MALFORMED_MARKERS', error: fd.error }
  }

  const legacy = parseSingleFamily(
    text,
    'legacy-tar',
    LEGACY_TAR_START_RE,
    LEGACY_TAR_END_RE,
    ANY_LEGACY_TAR_TAG_RE,
    'team-agent-router:rules',
  )
  if (legacy.kind === 'malformed') {
    return { kind: 'malformed', errorCode: 'MALFORMED_MARKERS', error: legacy.error }
  }

  if (fd.kind === 'none' && legacy.kind === 'none') {
    return { kind: 'none' }
  }
  if (fd.kind === 'valid' && legacy.kind === 'none') {
    return { kind: 'flowdeck', flowdeck: fd.span }
  }
  if (fd.kind === 'none' && legacy.kind === 'valid') {
    return { kind: 'legacy-tar', legacyTar: legacy.span }
  }
  if (fd.kind === 'valid' && legacy.kind === 'valid') {
    const overlaps =
      fd.span.startIndex < legacy.span.endIndex && legacy.span.startIndex < fd.span.endIndex
    if (overlaps) {
      return {
        kind: 'malformed',
        errorCode: 'MALFORMED_MARKERS',
        error: `Found overlapping flowdeck:rules and team-agent-router:rules markers in ${RULES_FILE_NAME}; refusing to modify file.`,
      }
    }
    return { kind: 'both', flowdeck: fd.span, legacyTar: legacy.span }
  }

  return { kind: 'none' }
}

function appendBlockPreservingBytes(raw: string, block: string, eol: RulesEol): string {
  if (raw.length === 0) {
    return `${block}${eol}`
  }
  const hasDoubleTrailingNewline =
    raw.endsWith(`${eol}${eol}`) || raw.endsWith('\r\n\r\n') || raw.endsWith('\n\n')
  if (hasDoubleTrailingNewline) {
    return `${raw}${block}${eol}`
  }
  const hasSingleTrailingNewline = raw.endsWith('\r\n') || raw.endsWith('\n')
  if (hasSingleTrailingNewline) {
    return `${raw}${eol}${block}${eol}`
  }
  return `${raw}${eol}${eol}${block}${eol}`
}

function removeSpanPreservingBytes(
  raw: string,
  startIndex: number,
  endIndex: number,
  eol: RulesEol,
): { empty: boolean; content: string } {
  const before = raw.slice(0, startIndex)
  const after = raw.slice(endIndex)

  const beforeBody = before.replace(/^\uFEFF/, '')
  if (beforeBody.trim() === '' && after.trim() === '') {
    return { empty: true, content: '' }
  }

  if (beforeBody.trim() === '') {
    const bom = before.startsWith('\uFEFF') ? '\uFEFF' : ''
    const cleanedAfter = after.replace(/^(?:\r?\n){1,2}/, '')
    return { empty: false, content: `${bom}${cleanedAfter}` }
  }

  if (after.trim() === '') {
    let cleanedBefore = before
    if (cleanedBefore.endsWith(`${eol}${eol}`)) {
      cleanedBefore = cleanedBefore.slice(0, -eol.length)
    } else if (cleanedBefore.endsWith('\r\n\r\n')) {
      cleanedBefore = cleanedBefore.slice(0, -2)
    } else if (cleanedBefore.endsWith('\n\n')) {
      cleanedBefore = cleanedBefore.slice(0, -1)
    }
    return { empty: false, content: cleanedBefore }
  }

  let cleanedAfter = after
  if ((before.endsWith('\r\n\r\n') || before.endsWith('\n\n')) && /^(?:\r?\n)/.test(cleanedAfter)) {
    cleanedAfter = cleanedAfter.replace(/^(?:\r?\n){1,2}/, '')
  } else if ((before.endsWith('\r\n') || before.endsWith('\n')) && /^(?:\r?\n)/.test(cleanedAfter)) {
    cleanedAfter = cleanedAfter.replace(/^(?:\r?\n)/, '')
  }
  return { empty: false, content: `${before}${cleanedAfter}` }
}

function removeMultipleSpansPreservingBytes(
  raw: string,
  spans: readonly RulesBlockSpan[],
  eol: RulesEol,
): { empty: boolean; content: string } {
  // Remove from right to left so earlier indices remain valid.
  const ordered = [...spans].sort((a, b) => b.startIndex - a.startIndex)
  let current = raw
  for (const span of ordered) {
    const res = removeSpanPreservingBytes(current, span.startIndex, span.endIndex, eol)
    current = res.content
    if (res.empty) return { empty: true, content: '' }
  }
  const stripped = current.replace(/^\uFEFF/, '')
  return { empty: stripped.trim() === '', content: stripped.trim() === '' ? '' : current }
}

/**
 * Read-only inspection of `<workspacePath>/AGENTS.md`. Never writes to disk.
 */
export async function getRulesStatus(
  workspacePath: string,
  options: RulesStatusOptions = {},
): Promise<RulesStatusReport> {
  const smartRouting = options.smartRouting !== false
  const ws = await resolveLocalWorkspace(workspacePath)
  if (!ws.ok) {
    return {
      ok: false,
      status: 'error',
      workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
      exists: false,
      version: null,
      eol: '\n',
      smartRoutingMode: smartRouting,
      hasLegacyTarBlock: false,
      snippet: getRulesSnippet({ smartRouting }),
      errorCode: ws.errorCode,
      message: ws.error,
    }
  }

  const st = await lstatOrNull(ws.filePath)
  if (!st) {
    return {
      ok: true,
      status: 'absent',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: false,
      version: null,
      eol: '\n',
      smartRoutingMode: smartRouting,
      hasLegacyTarBlock: false,
      snippet: getRulesSnippet({ smartRouting }),
    }
  }

  if (st.isSymbolicLink() || !st.isFile()) {
    return {
      ok: false,
      status: 'error',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      version: null,
      eol: '\n',
      smartRoutingMode: smartRouting,
      hasLegacyTarBlock: false,
      snippet: getRulesSnippet({ smartRouting }),
      errorCode: 'SYMLINK_NOT_ALLOWED',
      message: `Refusing to operate on symbolic link or non-regular file: ${ws.filePath}`,
    }
  }

  const raw = await fs.readFile(ws.filePath, 'utf8')
  const eol = detectEol(raw)
  const expected = getRulesSnippet({ smartRouting, eol })
  const parsed = parseRulesMarkers(raw)

  if (parsed.kind === 'malformed') {
    return {
      ok: false,
      status: 'malformed',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      version: null,
      eol,
      smartRoutingMode: smartRouting,
      hasLegacyTarBlock: false,
      snippet: expected,
      errorCode: parsed.errorCode,
      message: parsed.error,
    }
  }

  if (parsed.kind === 'none') {
    return {
      ok: true,
      status: 'absent',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      version: null,
      eol,
      smartRoutingMode: smartRouting,
      hasLegacyTarBlock: false,
      snippet: expected,
    }
  }

  if (parsed.kind === 'legacy-tar' || parsed.kind === 'both') {
    return {
      ok: true,
      status: 'legacy_tar_present',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      version: parsed.kind === 'both' ? parsed.flowdeck.version : parsed.legacyTar.version,
      eol,
      smartRoutingMode: smartRouting,
      hasLegacyTarBlock: true,
      snippet: expected,
    }
  }

  const upToDate = parsed.flowdeck.block === expected
  return {
    ok: true,
    status: upToDate ? 'present' : 'outdated_smart_routing',
    workspacePath: ws.workspacePath,
    filePath: ws.filePath,
    exists: true,
    version: parsed.flowdeck.version,
    eol,
    smartRoutingMode: smartRouting,
    hasLegacyTarBlock: false,
    snippet: expected,
  }
}

function withWorkspaceRulesTx<T>(
  workspacePath: string,
  txFn: (ws: Awaited<ReturnType<typeof resolveLocalWorkspace>>) => Promise<T>,
): Promise<T> {
  if (typeof workspacePath !== 'string' || !workspacePath.trim()) {
    return resolveLocalWorkspace(workspacePath).then(txFn)
  }
  const initialFilePath = path.join(path.resolve(workspacePath.trim()), RULES_FILE_NAME)
  const initialKey = normalizeFsKey(initialFilePath)
  // Key the queue synchronously before any await so concurrent calls serialize in invocation order.
  return enqueueFileTx(initialFilePath, async () => {
    const ws = await resolveLocalWorkspace(workspacePath)
    if (!ws.ok || normalizeFsKey(ws.filePath) === initialKey) {
      return txFn(ws)
    }
    // Parent dir resolved through a symlink to a different canonical path; serialize on realpath too.
    // Realpath resolution always moves strictly toward canonical paths, so chaining cannot AB-BA deadlock.
    return enqueueFileTx(ws.filePath, () => txFn(ws))
  })
}

/**
 * Explicit, idempotent write / sync / legacy-TAR migration for `<workspacePath>/AGENTS.md`.
 * Atomically replaces legacy `team-agent-router:rules:*` blocks with `flowdeck:rules:start v1`.
 */
export function writeRules(
  workspacePath: string,
  options: RulesWriteOptions = {},
): Promise<RulesMutationReport> {
  const smartRouting = options.smartRouting !== false
  return withWorkspaceRulesTx(workspacePath, async (ws) => {
    if (!ws.ok) {
      return {
        ok: false,
        status: 'error',
        action: 'refused',
        changed: false,
        workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
        errorCode: ws.errorCode,
        message: ws.error,
      }
    }

    const st = await lstatOrNull(ws.filePath)
    if (!st) {
      const eol: RulesEol = options.eol === '\r\n' ? '\r\n' : '\n'
      const snippet = getRulesSnippet({ smartRouting, eol })
      await atomicWriteText(ws.filePath, `${snippet}${eol}`, { fileMode: 0o644, dirMode: 0o755 })
      return {
        ok: true,
        status: 'written',
        action: 'created',
        changed: true,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
        version: RULES_SCHEMA_VERSION,
        eol,
      }
    }

    if (st.isSymbolicLink() || !st.isFile()) {
      return {
        ok: false,
        status: 'error',
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
        errorCode: 'SYMLINK_NOT_ALLOWED',
        message: `Refusing to write symbolic link or non-regular file: ${ws.filePath}`,
      }
    }

    const raw = await fs.readFile(ws.filePath, 'utf8')
    const eol: RulesEol = options.eol ?? detectEol(raw)
    const parsed = parseRulesMarkers(raw)

    if (parsed.kind === 'malformed') {
      return {
        ok: false,
        status: 'malformed',
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
        errorCode: parsed.errorCode,
        message: parsed.error,
      }
    }

    const snippet = getRulesSnippet({ smartRouting, eol })
    let nextContent: string
    let action: RulesMutationReport['action']

    if (parsed.kind === 'none') {
      nextContent = appendBlockPreservingBytes(raw, snippet, eol)
      action = 'appended'
    } else if (parsed.kind === 'legacy-tar') {
      nextContent = `${raw.slice(0, parsed.legacyTar.startIndex)}${snippet}${raw.slice(parsed.legacyTar.endIndex)}`
      action = 'migrated-legacy'
    } else if (parsed.kind === 'both') {
      // Replace FlowDeck block with fresh snippet and remove legacy TAR block cleanly in one atomic pass.
      const replacedFlowdeck =
        `${raw.slice(0, parsed.flowdeck.startIndex)}${snippet}${raw.slice(parsed.flowdeck.endIndex)}`
      const delta = snippet.length - (parsed.flowdeck.endIndex - parsed.flowdeck.startIndex)
      const shiftedLegacyStart =
        parsed.legacyTar.startIndex > parsed.flowdeck.startIndex
          ? parsed.legacyTar.startIndex + delta
          : parsed.legacyTar.startIndex
      const shiftedLegacyEnd =
        parsed.legacyTar.startIndex > parsed.flowdeck.startIndex
          ? parsed.legacyTar.endIndex + delta
          : parsed.legacyTar.endIndex
      const cleaned = removeSpanPreservingBytes(replacedFlowdeck, shiftedLegacyStart, shiftedLegacyEnd, eol)
      nextContent = cleaned.content
      action = 'migrated-legacy'
    } else {
      nextContent = `${raw.slice(0, parsed.flowdeck.startIndex)}${snippet}${raw.slice(parsed.flowdeck.endIndex)}`
      if (nextContent === raw) {
        return {
          ok: true,
          status: 'present',
          action: 'unchanged',
          changed: false,
          workspacePath: ws.workspacePath,
          filePath: ws.filePath,
          smartRoutingMode: smartRouting,
          hasLegacyTarBlock: false,
          version: RULES_SCHEMA_VERSION,
          eol,
        }
      }
      action = 'updated'
    }

    const mode = st.mode & 0o777
    await atomicWriteText(ws.filePath, nextContent, { fileMode: mode || 0o644, dirMode: 0o755 })
    return {
      ok: true,
      status: 'written',
      action,
      changed: true,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      smartRoutingMode: smartRouting,
      hasLegacyTarBlock: false,
      version: RULES_SCHEMA_VERSION,
      eol,
    }
  })
}

/**
 * Explicit, idempotent removal of FlowDeck and/or legacy TAR rule blocks from `<workspacePath>/AGENTS.md`.
 * Preserves all surrounding bytes and line endings; hard-refuses malformed markers.
 */
export function removeRules(
  workspacePath: string,
  options: RulesRemoveOptions = {},
): Promise<RulesMutationReport> {
  const smartRouting = options.smartRouting !== false
  const legacyOnly = options.legacyOnly === true
  return withWorkspaceRulesTx(workspacePath, async (ws) => {
    if (!ws.ok) {
      return {
        ok: false,
        status: 'error',
        action: 'refused',
        changed: false,
        workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
        errorCode: ws.errorCode,
        message: ws.error,
      }
    }

    const st = await lstatOrNull(ws.filePath)
    if (!st) {
      return {
        ok: true,
        status: 'absent',
        action: 'absent',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
      }
    }

    if (st.isSymbolicLink() || !st.isFile()) {
      return {
        ok: false,
        status: 'error',
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
        errorCode: 'SYMLINK_NOT_ALLOWED',
        message: `Refusing to modify symbolic link or non-regular file: ${ws.filePath}`,
      }
    }

    const raw = await fs.readFile(ws.filePath, 'utf8')
    const eol = detectEol(raw)
    const parsed = parseRulesMarkers(raw)

    if (parsed.kind === 'malformed') {
      return {
        ok: false,
        status: 'malformed',
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
        errorCode: parsed.errorCode,
        message: parsed.error,
      }
    }

    if (parsed.kind === 'none' || (legacyOnly && parsed.kind === 'flowdeck')) {
      return {
        ok: true,
        status: parsed.kind === 'flowdeck' ? 'present' : 'absent',
        action: 'not-installed',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
        eol,
      }
    }

    const spansToRemove: RulesBlockSpan[] = []
    if (parsed.kind === 'legacy-tar') {
      spansToRemove.push(parsed.legacyTar)
    } else if (parsed.kind === 'flowdeck') {
      spansToRemove.push(parsed.flowdeck)
    } else if (parsed.kind === 'both') {
      if (legacyOnly) {
        spansToRemove.push(parsed.legacyTar)
      } else {
        spansToRemove.push(parsed.flowdeck, parsed.legacyTar)
      }
    }

    const cleaned = removeMultipleSpansPreservingBytes(raw, spansToRemove, eol)
    if (cleaned.empty && options.deleteIfEmpty !== false) {
      await fs.unlink(ws.filePath)
      return {
        ok: true,
        status: 'removed',
        action: 'deleted-empty-file',
        changed: true,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        smartRoutingMode: smartRouting,
        hasLegacyTarBlock: false,
        eol,
      }
    }

    const mode = st.mode & 0o777
    await atomicWriteText(ws.filePath, cleaned.content, { fileMode: mode || 0o644, dirMode: 0o755 })
    return {
      ok: true,
      status: 'removed',
      action: legacyOnly ? 'removed-legacy' : 'removed',
      changed: true,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      smartRoutingMode: smartRouting,
      hasLegacyTarBlock: false,
      eol,
    }
  })
}

/**
 * Unified RPC entry matching `flowdeck.rules.optIn` (`RulesOptInRequest` -> `RulesOptInResult`).
 */
export async function handleRulesOptIn(
  req: RulesOptInRequest,
  opts: { smartRouting?: boolean; fallbackCwd?: string } = {},
): Promise<RulesOptInResult> {
  const workspacePath = req.workspacePath || req.cwd || opts.fallbackCwd || ''
  const smartRouting = opts.smartRouting !== false

  if (req.action === 'status') {
    return getRulesStatus(workspacePath, { smartRouting })
  }
  if (req.action === 'write' || req.action === 'migrate_legacy') {
    return writeRules(workspacePath, { smartRouting })
  }
  if (req.action === 'remove') {
    return removeRules(workspacePath, { smartRouting })
  }
  return {
    ok: false,
    status: 'error',
    smartRoutingMode: smartRouting,
    message: `Unsupported rules opt-in action: ${String(req.action)}`,
  }
}

// ---------------------------------------------------------------------------
// Independent `flowdeck:lean-coding` Explicit Rule Opt-in Block (ADR-0012 §2.2)
// ---------------------------------------------------------------------------

export const FLOWDECK_LEAN_CODING_END_MARKER = AGENTS_LEAN_CODING_END_MARKER

const LEAN_CODING_START_RE =
  /<!--\s*flowdeck:lean-coding:start\s+v(\d+)(?:\s+level=(lite|full|ultra))?\s*-->/g
const LEAN_CODING_END_RE = /<!--\s*flowdeck:lean-coding:end\s*-->/g
const ANY_LEAN_CODING_TAG_RE = /flowdeck:lean-coding:/g

function isActiveLeanCodingRulesLevel(value: unknown): value is ActiveLeanCodingLevel {
  return value === 'lite' || value === 'full' || value === 'ultra'
}

export function formatLeanCodingStartMarker(level: ActiveLeanCodingLevel): string {
  return `${AGENTS_LEAN_CODING_START_PREFIX} level=${level} -->`
}

/**
 * Generates the high-density distilled `AGENTS.md` Lean Coding discipline block
 * strictly `<= 900 chars` (`AGENTS_LEAN_CODING_MAX_CHARS`) for `lite`, `full`, and `ultra`.
 * Completely independent from `<!-- flowdeck:rules:start v1 -->`.
 */
export function getLeanCodingRulesSnippet(
  level: ActiveLeanCodingLevel,
  options: { eol?: RulesEol } = {},
): string {
  if (!isActiveLeanCodingRulesLevel(level)) {
    throw new Error(`Invalid active Lean Coding level: ${String(level)}`)
  }
  const eol: RulesEol = options.eol === '\r\n' ? '\r\n' : '\n'
  const levelRule =
    level === 'lite'
      ? '- Level `lite`: write minimal necessary code for the requested change; avoid unrelated refactors and speculative abstractions.'
      : level === 'full'
        ? '- Level `full`: write minimal necessary code, reuse existing abstractions, and explicitly name skipped scope, edge cases, and risks.'
        : '- Level `ultra`: challenge requirement, abstraction, and dependency necessity first; write minimal code, reuse abstractions, and name skipped scope & risks.'

  const lines: readonly string[] = [
    formatLeanCodingStartMarker(level),
    `## Lean Coding Discipline (${level})`,
    levelRule,
    '- Ladder: edit existing symbols first → inline simple logic → extract only when reused or isolating clear complexity.',
    '- Inviolable: never remove input validation, error handling, security checks, or tests to save lines.',
    '- Debt marker: annotate deliberate simplifications verbatim as `shortcut: <compromise> — revisit when <trigger>`.',
    '- Precedence: explicit `/tdd` (red→green test-first) and `/codebase-design` (deep modules & seams) override micro-minimalism.',
    FLOWDECK_LEAN_CODING_END_MARKER,
  ]
  return lines.join(eol)
}

export interface LeanCodingRulesBlockSpan {
  startIndex: number
  endIndex: number
  version: number
  level: ActiveLeanCodingLevel | null
  block: string
}

export type ParsedLeanCodingRulesMarkers =
  | { kind: 'none' }
  | { kind: 'malformed'; errorCode: 'MALFORMED_MARKERS'; error: string }
  | { kind: 'present'; span: LeanCodingRulesBlockSpan }

/**
 * Parses `<!-- flowdeck:lean-coding:start v1 level=(lite|full|ultra) -->` ...
 * `<!-- flowdeck:lean-coding:end -->` markers.
 * Also tolerates bare `<!-- flowdeck:lean-coding:start v1 -->` (`level: null`) so
 * callers can flag it as `'outdated'` for 1-click sync.
 * Hard-refuses any malformed, unclosed, duplicate, unpaired, reversed, or nested/overlapping markers.
 */
export function parseLeanCodingRulesMarkers(content: string): ParsedLeanCodingRulesMarkers {
  const text = String(content ?? '')
  const starts = [...text.matchAll(LEAN_CODING_START_RE)].map((m) => ({
    index: m.index ?? 0,
    endIndex: (m.index ?? 0) + m[0].length,
    version: Number.parseInt(m[1], 10),
    level: isActiveLeanCodingRulesLevel(m[2]) ? m[2] : null,
  }))
  const ends = [...text.matchAll(LEAN_CODING_END_RE)].map((m) => ({
    index: m.index ?? 0,
    endIndex: (m.index ?? 0) + m[0].length,
  }))
  const allMentions = [...text.matchAll(ANY_LEAN_CODING_TAG_RE)]

  if (allMentions.length !== starts.length + ends.length) {
    return {
      kind: 'malformed',
      errorCode: 'MALFORMED_MARKERS',
      error: `Found malformed or unclosed flowdeck:lean-coding marker in ${RULES_FILE_NAME}; refusing to modify file.`,
    }
  }

  if (starts.length === 0 && ends.length === 0) {
    return { kind: 'none' }
  }

  if (starts.length > 1 || ends.length > 1) {
    return {
      kind: 'malformed',
      errorCode: 'MALFORMED_MARKERS',
      error: `Found duplicate or nested flowdeck:lean-coding markers (starts=${starts.length}, ends=${ends.length}) in ${RULES_FILE_NAME}; refusing to modify file.`,
    }
  }

  if (starts.length !== 1 || ends.length !== 1) {
    return {
      kind: 'malformed',
      errorCode: 'MALFORMED_MARKERS',
      error: `Found unpaired flowdeck:lean-coding marker (starts=${starts.length}, ends=${ends.length}) in ${RULES_FILE_NAME}; refusing to modify file.`,
    }
  }

  const start = starts[0]!
  const end = ends[0]!
  if (end.index < start.endIndex) {
    return {
      kind: 'malformed',
      errorCode: 'MALFORMED_MARKERS',
      error: `Found flowdeck:lean-coding end marker before start marker in ${RULES_FILE_NAME}; refusing to modify file.`,
    }
  }

  const block = text.slice(start.index, end.endIndex)
  if (ANY_FLOWDECK_TAG_RE.test(block) || ANY_LEGACY_TAR_TAG_RE.test(block)) {
    ANY_FLOWDECK_TAG_RE.lastIndex = 0
    ANY_LEGACY_TAR_TAG_RE.lastIndex = 0
    return {
      kind: 'malformed',
      errorCode: 'MALFORMED_MARKERS',
      error: `Found nested or overlapping flowdeck:rules and flowdeck:lean-coding markers in ${RULES_FILE_NAME}; refusing to modify file.`,
    }
  }
  ANY_FLOWDECK_TAG_RE.lastIndex = 0
  ANY_LEGACY_TAR_TAG_RE.lastIndex = 0

  return {
    kind: 'present',
    span: {
      startIndex: start.index,
      endIndex: end.endIndex,
      version: start.version,
      level: start.level,
      block,
    },
  }
}

export interface LeanCodingRulesStatusReport extends LeanCodingRulesStatusResult {
  workspacePath: string
  exists: boolean
  blockLevel: ActiveLeanCodingLevel | null
  eol: RulesEol
  errorCode?: string
}

export interface LeanCodingRulesSyncReport extends LeanCodingRulesSyncResult {
  workspacePath: string
  action: 'created' | 'appended' | 'updated' | 'unchanged' | 'refused'
  changed: boolean
  blockLevel: ActiveLeanCodingLevel | null
  eol?: RulesEol
  errorCode?: string
}

export interface LeanCodingRulesRemoveReport extends LeanCodingRulesRemoveResult {
  workspacePath: string
  action: 'removed' | 'deleted-empty-file' | 'absent' | 'not-installed' | 'refused'
  changed: boolean
  removed: boolean
  eol?: RulesEol
  errorCode?: string
}

/**
 * Read-only inspection of `<workspacePath>/AGENTS.md` for the independent
 * `flowdeck:lean-coding` rule block. Never writes to disk.
 */
export async function getLeanCodingRulesStatus(
  workspacePath: string,
  effectiveEnabled: boolean,
  effectiveLevel: LeanCodingLevel,
): Promise<LeanCodingRulesStatusReport> {
  const ws = await resolveLocalWorkspace(workspacePath)
  if (!ws.ok) {
    return {
      ok: false,
      status: 'absent',
      workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
      exists: false,
      blockLevel: null,
      effectiveLevel,
      effectiveEnabled,
      eol: '\n',
      errorCode: ws.errorCode,
      message: ws.error,
    }
  }

  const st = await lstatOrNull(ws.filePath)
  if (!st) {
    return {
      ok: true,
      status: 'absent',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: false,
      blockLevel: null,
      effectiveLevel,
      effectiveEnabled,
      eol: '\n',
    }
  }

  if (st.isSymbolicLink() || !st.isFile()) {
    return {
      ok: false,
      status: 'malformed',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      blockLevel: null,
      effectiveLevel,
      effectiveEnabled,
      eol: '\n',
      errorCode: 'SYMLINK_NOT_ALLOWED',
      message: `Refusing to operate on symbolic link or non-regular file: ${ws.filePath}`,
    }
  }

  const raw = await fs.readFile(ws.filePath, 'utf8')
  const eol = detectEol(raw)
  const parsed = parseLeanCodingRulesMarkers(raw)

  if (parsed.kind === 'malformed') {
    return {
      ok: false,
      status: 'malformed',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      blockLevel: null,
      effectiveLevel,
      effectiveEnabled,
      eol,
      errorCode: parsed.errorCode,
      message: parsed.error,
    }
  }

  if (parsed.kind === 'none') {
    return {
      ok: true,
      status: 'absent',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      blockLevel: null,
      effectiveLevel,
      effectiveEnabled,
      eol,
    }
  }

  if (!effectiveEnabled || !isActiveLeanCodingRulesLevel(effectiveLevel)) {
    return {
      ok: true,
      status: 'stale_disabled',
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      exists: true,
      blockLevel: parsed.span.level,
      effectiveLevel,
      effectiveEnabled,
      eol,
    }
  }

  const expected = getLeanCodingRulesSnippet(effectiveLevel, { eol })
  const status: LeanCodingRulesStatus =
    parsed.span.version === RULES_SCHEMA_VERSION &&
    parsed.span.level === effectiveLevel &&
    parsed.span.block === expected
      ? 'present'
      : 'outdated'

  return {
    ok: true,
    status,
    workspacePath: ws.workspacePath,
    filePath: ws.filePath,
    exists: true,
    blockLevel: parsed.span.level,
    effectiveLevel,
    effectiveEnabled,
    eol,
  }
}

/**
 * Explicit, non-silent sync of the independent `flowdeck:lean-coding` block in
 * `<workspacePath>/AGENTS.md`.
 * - Hard-refuses when `!effectiveEnabled || effectiveLevel === 'off'` (must use `removeLeanCodingRules`).
 * - Hard-refuses malformed/unclosed/nested/duplicate markers with 0 bytes modified.
 * - Uses atomic file tx lock; never modifies `flowdeck:rules` or unrelated user prose.
 */
export async function syncLeanCodingRules(
  workspacePath: string,
  effectiveEnabled: boolean,
  effectiveLevel: LeanCodingLevel,
  options: { eol?: RulesEol } = {},
): Promise<LeanCodingRulesSyncReport> {
  if (!effectiveEnabled || !isActiveLeanCodingRulesLevel(effectiveLevel)) {
    const current = await getLeanCodingRulesStatus(workspacePath, effectiveEnabled, effectiveLevel)
    return {
      ok: false,
      status: current.status,
      action: 'refused',
      changed: false,
      workspacePath: current.workspacePath,
      ...(current.filePath ? { filePath: current.filePath } : {}),
      blockLevel: current.blockLevel,
      effectiveLevel,
      effectiveEnabled,
      errorCode: 'LEAN_CODING_DISABLED',
      message: 'Refusing to sync Lean Coding rules block while Lean Coding is disabled or level is "off"; use remove instead.',
    }
  }

  const ws = await resolveLocalWorkspace(workspacePath)
  if (!ws.ok) {
    return {
      ok: false,
      status: 'absent',
      action: 'refused',
      changed: false,
      workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
      blockLevel: null,
      effectiveLevel,
      effectiveEnabled,
      errorCode: ws.errorCode,
      message: ws.error,
    }
  }

  return enqueueFileTx(ws.filePath, async () => {
    const st = await lstatOrNull(ws.filePath)
    if (!st) {
      const eol: RulesEol = options.eol === '\r\n' ? '\r\n' : '\n'
      const snippet = getLeanCodingRulesSnippet(effectiveLevel, { eol })
      await atomicWriteText(ws.filePath, `${snippet}${eol}`, { fileMode: 0o644, dirMode: 0o755 })
      return {
        ok: true,
        status: 'present',
        action: 'created',
        changed: true,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        blockLevel: effectiveLevel,
        effectiveLevel,
        effectiveEnabled,
        eol,
      }
    }

    if (st.isSymbolicLink() || !st.isFile()) {
      return {
        ok: false,
        status: 'malformed',
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        blockLevel: null,
        effectiveLevel,
        effectiveEnabled,
        errorCode: 'SYMLINK_NOT_ALLOWED',
        message: `Refusing to write symbolic link or non-regular file: ${ws.filePath}`,
      }
    }

    const raw = await fs.readFile(ws.filePath, 'utf8')
    const eol: RulesEol = options.eol ?? detectEol(raw)
    const parsed = parseLeanCodingRulesMarkers(raw)

    if (parsed.kind === 'malformed') {
      return {
        ok: false,
        status: 'malformed',
        action: 'refused',
        changed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        blockLevel: null,
        effectiveLevel,
        effectiveEnabled,
        eol,
        errorCode: parsed.errorCode,
        message: parsed.error,
      }
    }

    const snippet = getLeanCodingRulesSnippet(effectiveLevel, { eol })
    let nextContent: string
    let action: LeanCodingRulesSyncReport['action']

    if (parsed.kind === 'none') {
      nextContent = appendBlockPreservingBytes(raw, snippet, eol)
      action = 'appended'
    } else {
      nextContent = `${raw.slice(0, parsed.span.startIndex)}${snippet}${raw.slice(parsed.span.endIndex)}`
      if (nextContent === raw) {
        return {
          ok: true,
          status: 'present',
          action: 'unchanged',
          changed: false,
          workspacePath: ws.workspacePath,
          filePath: ws.filePath,
          blockLevel: effectiveLevel,
          effectiveLevel,
          effectiveEnabled,
          eol,
        }
      }
      action = 'updated'
    }

    const mode = st.mode & 0o777
    await atomicWriteText(ws.filePath, nextContent, { fileMode: mode || 0o644, dirMode: 0o755 })
    return {
      ok: true,
      status: 'present',
      action,
      changed: true,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      blockLevel: effectiveLevel,
      effectiveLevel,
      effectiveEnabled,
      eol,
    }
  })
}

/**
 * Explicit, idempotent removal of ONLY the `flowdeck:lean-coding` block from
 * `<workspacePath>/AGENTS.md`. Preserves `flowdeck:rules` and all surrounding prose
 * byte-for-byte; hard-refuses malformed markers with 0 bytes modified.
 */
export async function removeLeanCodingRules(
  workspacePath: string,
  options: { deleteIfEmpty?: boolean } = {},
): Promise<LeanCodingRulesRemoveReport> {
  const ws = await resolveLocalWorkspace(workspacePath)
  if (!ws.ok) {
    return {
      ok: false,
      status: 'absent',
      action: 'refused',
      changed: false,
      removed: false,
      workspacePath: typeof workspacePath === 'string' ? workspacePath : '',
      errorCode: ws.errorCode,
      message: ws.error,
    }
  }

  return enqueueFileTx(ws.filePath, async () => {
    const st = await lstatOrNull(ws.filePath)
    if (!st) {
      return {
        ok: true,
        status: 'absent',
        action: 'absent',
        changed: false,
        removed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
      }
    }

    if (st.isSymbolicLink() || !st.isFile()) {
      return {
        ok: false,
        status: 'malformed',
        action: 'refused',
        changed: false,
        removed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        errorCode: 'SYMLINK_NOT_ALLOWED',
        message: `Refusing to modify symbolic link or non-regular file: ${ws.filePath}`,
      }
    }

    const raw = await fs.readFile(ws.filePath, 'utf8')
    const eol = detectEol(raw)
    const parsed = parseLeanCodingRulesMarkers(raw)

    if (parsed.kind === 'malformed') {
      return {
        ok: false,
        status: 'malformed',
        action: 'refused',
        changed: false,
        removed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        eol,
        errorCode: parsed.errorCode,
        message: parsed.error,
      }
    }

    if (parsed.kind === 'none') {
      return {
        ok: true,
        status: 'absent',
        action: 'not-installed',
        changed: false,
        removed: false,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        eol,
      }
    }

    const cleaned = removeSpanPreservingBytes(raw, parsed.span.startIndex, parsed.span.endIndex, eol)
    if (cleaned.empty && options.deleteIfEmpty !== false) {
      await fs.unlink(ws.filePath)
      return {
        ok: true,
        status: 'absent',
        action: 'deleted-empty-file',
        changed: true,
        removed: true,
        workspacePath: ws.workspacePath,
        filePath: ws.filePath,
        eol,
      }
    }

    const mode = st.mode & 0o777
    await atomicWriteText(ws.filePath, cleaned.content, { fileMode: mode || 0o644, dirMode: 0o755 })
    return {
      ok: true,
      status: 'absent',
      action: 'removed',
      changed: true,
      removed: true,
      workspacePath: ws.workspacePath,
      filePath: ws.filePath,
      eol,
    }
  })
}
