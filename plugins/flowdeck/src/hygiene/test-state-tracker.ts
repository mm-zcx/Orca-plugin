/**
 * plugins/flowdeck/src/hygiene/test-state-tracker.ts — Post-Edit Test State Machine
 * for FlowDeck v1.1 L4 Code Hygiene (ADR-0013 §2.3).
 *
 * Dual-source fusion:
 *   1. Bounded observe-only `agent.tool.after` records (`Bash`, `Edit`, `Write`) drained
 *      asynchronously on `queueMicrotask` from `work-route-runtime.ts`.
 *   2. Read-only `worker-read` messages from supervised Orchestration Run Workers.
 *
 * State machine per workspace:
 *   - Unobserved initial state: `{ state: null, observed: false }` (renders `—`, never fake `pass`).
 *   - Matching test command (`TEST_CMD`, 18 runners) -> `'pass'` or `'fail'` + `observed: true`.
 *   - Subsequent non-error `Edit` / `Write` touching a 5-language code file (including test files)
 *     -> flips `'pass' | 'fail'` to `'stale'`.
 *
 * Strictly zero `node:child_process` imports.
 */
import path from 'node:path'
import { isCodeFilePath } from '../orca-compat/git-hygiene.ts'
import type { CodeHygieneTestState } from '../orca-types.ts'

export interface WorkspaceTestState {
  readonly state: CodeHygieneTestState | null
  readonly passed?: number
  readonly failed?: number
  readonly updatedAt?: number
  readonly observed: boolean
}

export interface HygieneToolEventInput {
  readonly workspaceKey: string
  readonly tool: string
  readonly command?: string
  readonly filePath?: string
  readonly isError?: boolean
  readonly outputTail?: string
  readonly at?: number
}

export interface TestCounts {
  readonly passed?: number
  readonly failed?: number
}

export interface TestStateTrackerDeps {
  readonly now?: () => number
  readonly onStateChanged?: (workspaceKey: string, state: WorkspaceTestState) => void
}

export interface TestStateTracker {
  recordToolEvent(event: HygieneToolEventInput): { readonly changed: boolean; readonly state: WorkspaceTestState }
  ingestWorkerReadMessages(
    workspaceKey: string,
    messages: readonly Record<string, unknown>[],
  ): { readonly changed: boolean; readonly state: WorkspaceTestState }
  getState(workspaceKey: string): WorkspaceTestState
  clearWorkspace(workspaceKey: string): void
  clearAll(): void
}

/**
 * Ponytail's 18-runner test command matcher (ADR-0013 §2.3):
 *   npm [run] test, pnpm [run] test, yarn test, bun test, npx jest/vitest,
 *   jest, vitest, pytest, python[3] -m pytest, go test, cargo test,
 *   mvn test, gradle test, rspec, phpunit, dotnet test, node --test, deno test, make test.
 */
export const TEST_CMD_SEGMENT_RE =
  /^(?:(?:npm|pnpm)\s+(?:run\s+)?test(?:\b|:)|npm\s+t(?:\s|$)|yarn\s+(?:run\s+)?test(?:\b|:)|bun\s+test\b|(?:npx|bunx)\s+(?:jest|vitest)\b|(?:jest|vitest|pytest|rspec|phpunit)\b|python3?\s+-m\s+pytest\b|(?:go|cargo|mvn|mvnw|gradle|gradlew|dotnet|deno|make)\s+test\b|node\s+(?:[^\n]*?\s)?--test\b)/i

const SHELL_SPLIT_RE = /\s*(?:&&|\|\||;|\||\n)\s*/
const LEADING_ENV_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*=(?:"[^"]*"|'[^']*'|[^\s]+)\s+)+/
const LEADING_WRAPPER_RE = /^(?:sudo|env|command|time|bundle\s+exec|poetry\s+run|uv\s+run|pipenv\s+run|pnpm\s+exec|yarn\s+exec)\s+/i

function normalizeCommandSegment(raw: string): string {
  let seg = raw.trim()
  if (!seg) return ''
  // Strip leading env var assignments and common transparent wrappers
  for (let i = 0; i < 4; i += 1) {
    const prev = seg
    seg = seg.replace(LEADING_ENV_RE, '').replace(LEADING_WRAPPER_RE, '').trim()
    if (seg === prev) break
  }
  // Normalize leading `./` or path prefix on executables like `./gradlew test` or `./vendor/bin/phpunit`
  seg = seg.replace(/^(?:\.\/|[^\s/]+\/)+([A-Za-z0-9_.-]+)(\s|$)/, '$1$2')
  return seg
}

/** Returns true when `command` invokes one of the 18 supported test runners. */
export function isTestCommand(command: string | null | undefined): boolean {
  if (typeof command !== 'string' || !command.trim()) return false
  for (const rawSeg of command.split(SHELL_SPLIT_RE)) {
    const seg = normalizeCommandSegment(rawSeg)
    if (seg && TEST_CMD_SEGMENT_RE.test(seg)) return true
  }
  return false
}

const PASSED_BEFORE_RE = /(?:^|[\s,(#])(\d+)\s+(?:tests?\s+)?(?:passed|passing)\b/gi
const PASSED_AFTER_RE = /(?:^|[\s,(#])(?:passed|passing|pass)\s*[:=]?\s*(\d+)\b/gi
const FAILED_BEFORE_RE = /(?:^|[\s,(#])(\d+)\s+(?:tests?\s+)?(?:failed|failing)\b/gi
const FAILED_AFTER_RE = /(?:^|[\s,(#])(?:failed|failing|fail)\s*[:=]?\s*(\d+)\b/gi

function extractLastCount(text: string, patterns: readonly RegExp[]): number | undefined {
  let bestPos = -1
  let bestVal: number | undefined
  for (const re of patterns) {
    re.lastIndex = 0
    let match: RegExpExecArray | null
    while ((match = re.exec(text)) !== null) {
      const n = Number.parseInt(match[1] ?? '', 10)
      if (Number.isFinite(n) && n >= 0 && match.index >= bestPos) {
        bestPos = match.index
        bestVal = n
      }
    }
  }
  return bestVal
}

/** Extracts passed/failed test counts from bounded test runner output (`passed|passing|pass N`, `failed|failing|fail N`). */
export function testCounts(output: string | null | undefined): TestCounts {
  if (typeof output !== 'string' || !output.trim()) return {}
  const passed = extractLastCount(output, [PASSED_BEFORE_RE, PASSED_AFTER_RE])
  const failed = extractLastCount(output, [FAILED_BEFORE_RE, FAILED_AFTER_RE])
  return {
    ...(passed !== undefined ? { passed } : {}),
    ...(failed !== undefined ? { failed } : {}),
  }
}

const CANONICAL_TOOL_MAP: Readonly<Record<string, 'Bash' | 'Edit' | 'Write'>> = Object.freeze({
  bash: 'Bash',
  run_command: 'Bash',
  shell: 'Bash',
  execute_command: 'Bash',
  edit: 'Edit',
  edit_file: 'Edit',
  multiedit: 'Edit',
  multi_edit: 'Edit',
  replace_file_content: 'Edit',
  write: 'Write',
  write_file: 'Write',
  write_to_file: 'Write',
})

function canonicalizeHygieneTool(raw: unknown): 'Bash' | 'Edit' | 'Write' | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const stripped = trimmed.startsWith('mcp__') && trimmed.indexOf('__', 5) > 5
    ? trimmed.slice(trimmed.indexOf('__', 5) + 2)
    : trimmed
  return CANONICAL_TOOL_MAP[stripped.toLowerCase()] ?? null
}

export function normalizeWorkspaceKey(workspaceKey: string): string {
  const trimmed = typeof workspaceKey === 'string' ? workspaceKey.trim() : ''
  if (!trimmed) return ''
  return path.isAbsolute(trimmed) ? path.resolve(trimmed) : trimmed
}

const UNOBSERVED_TEST_STATE: WorkspaceTestState = Object.freeze({
  state: null,
  observed: false,
})

function statesEqual(a: WorkspaceTestState, b: WorkspaceTestState): boolean {
  return (
    a.state === b.state
    && a.observed === b.observed
    && a.passed === b.passed
    && a.failed === b.failed
    && a.updatedAt === b.updatedAt
  )
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function firstString(...values: unknown[]): string | undefined {
  for (const v of values) {
    if (typeof v === 'string' && v.trim()) return v
  }
  return undefined
}

function extractToolEventsFromWorkerMessage(
  msg: Record<string, unknown>,
  workspaceKey: string,
  defaultAt: number,
): HygieneToolEventInput[] {
  const events: HygieneToolEventInput[] = []
  const at = typeof msg.timestamp === 'number' && Number.isFinite(msg.timestamp) ? msg.timestamp : defaultAt

  // Shape 1: Direct flat tool event record (e.g. `{ tool: 'Bash', command, isError, outputTail }`)
  const directTool = canonicalizeHygieneTool(msg.tool ?? msg.toolName ?? msg.name)
  if (directTool) {
    const inputRec = asRecord(msg.input ?? msg.args)
    const outputRec = asRecord(msg.output ?? msg.result)
    events.push({
      workspaceKey,
      tool: directTool,
      command: firstString(msg.command, inputRec?.command, inputRec?.cmd, inputRec?.CommandLine),
      filePath: firstString(msg.filePath, msg.file_path, inputRec?.filePath, inputRec?.file_path, inputRec?.path, inputRec?.Path),
      isError:
        msg.isError === true
        || msg.is_error === true
        || outputRec?.isError === true
        || outputRec?.ok === false
        || (typeof outputRec?.exitCode === 'number' && outputRec.exitCode !== 0),
      outputTail: firstString(
        msg.outputTail,
        typeof msg.output === 'string' ? msg.output : undefined,
        outputRec?.stdout,
        outputRec?.stderr,
        outputRec?.text,
        msg.text,
      ),
      at,
    })
    return events
  }

  // Shape 2: Structured transcript message with `blocks: Array<tool-call | tool-result | ...>`
  if (Array.isArray(msg.blocks)) {
    const pendingById = new Map<string, { tool: 'Bash' | 'Edit' | 'Write'; command?: string; filePath?: string }>()
    const unmatchedCalls: Array<{ tool: 'Bash' | 'Edit' | 'Write'; command?: string; filePath?: string }> = []

    for (const rawBlock of msg.blocks) {
      const b = asRecord(rawBlock)
      if (!b) continue
      const bType = typeof b.type === 'string' ? b.type.toLowerCase() : ''
      if (bType === 'tool-call' || bType === 'tool_use' || bType === 'toolcall') {
        const tool = canonicalizeHygieneTool(b.name ?? b.toolName ?? b.tool)
        if (!tool) continue
        const inp = asRecord(b.input ?? b.args ?? b.arguments)
        const info = {
          tool,
          command: firstString(inp?.command, inp?.cmd, inp?.CommandLine, b.command),
          filePath: firstString(inp?.file_path, inp?.filePath, inp?.path, inp?.Path, b.filePath),
        }
        const callId = firstString(b.id, b.toolUseId, b.callId)
        if (callId) pendingById.set(callId, info)
        else unmatchedCalls.push(info)
      } else if (bType === 'tool-result' || bType === 'tool_result' || bType === 'toolresult') {
        const callId = firstString(b.toolUseId, b.tool_use_id, b.callId, b.id)
        const info = (callId ? pendingById.get(callId) : undefined) ?? unmatchedCalls.shift()
        if (callId) pendingById.delete(callId)
        if (!info) continue
        const contentStr = firstString(
          typeof b.content === 'string' ? b.content : undefined,
          typeof b.output === 'string' ? b.output : undefined,
          typeof b.text === 'string' ? b.text : undefined,
        )
        events.push({
          workspaceKey,
          tool: info.tool,
          command: info.command,
          filePath: info.filePath,
          isError: b.isError === true || b.is_error === true || b.ok === false,
          outputTail: contentStr,
          at,
        })
      }
    }

    // Flush any Edit/Write/Bash calls that had inline results or no separate tool-result block
    for (const info of [...pendingById.values(), ...unmatchedCalls]) {
      events.push({
        workspaceKey,
        tool: info.tool,
        command: info.command,
        filePath: info.filePath,
        isError: false,
        at,
      })
    }
    if (events.length > 0) return events
  }

  // Shape 3: Summarized `OrchestrationWorkerReadMessage` (`{ tools?: string[], text: string }`)
  if (Array.isArray(msg.tools) && msg.tools.length > 0 && typeof msg.text === 'string') {
    const text = msg.text
    for (const rawTool of msg.tools) {
      const tool = canonicalizeHygieneTool(rawTool)
      if (!tool) continue
      if (tool === 'Bash') {
        if (isTestCommand(text)) {
          const counts = testCounts(text)
          const hasFailureSignal =
            (counts.failed !== undefined && counts.failed > 0)
            || /\b(?:FAIL|FAILED|exit code [1-9])\b/.test(text)
          events.push({
            workspaceKey,
            tool: 'Bash',
            command: text.slice(0, 256),
            isError: hasFailureSignal,
            outputTail: text.slice(-4096),
            at,
          })
        }
      } else {
        const pathMatch = /([A-Za-z0-9_./-]+\.(?:py|jsx?|tsx?|m[jt]sx?|c[jt]sx?|go|rs|rb))\b/.exec(text)
        if (pathMatch?.[1]) {
          events.push({
            workspaceKey,
            tool,
            filePath: pathMatch[1],
            isError: false,
            at,
          })
        }
      }
    }
  }

  return events
}

export function createTestStateTracker(deps: TestStateTrackerDeps = {}): TestStateTracker {
  const now = deps.now ?? (() => Date.now())
  const byWorkspace = new Map<string, WorkspaceTestState>()

  function getState(workspaceKey: string): WorkspaceTestState {
    const key = normalizeWorkspaceKey(workspaceKey)
    if (!key) return UNOBSERVED_TEST_STATE
    return byWorkspace.get(key) ?? UNOBSERVED_TEST_STATE
  }

  function recordToolEvent(event: HygieneToolEventInput): { readonly changed: boolean; readonly state: WorkspaceTestState } {
    const key = normalizeWorkspaceKey(event.workspaceKey)
    if (!key) return { changed: false, state: UNOBSERVED_TEST_STATE }

    const prev = byWorkspace.get(key) ?? UNOBSERVED_TEST_STATE
    const tool = canonicalizeHygieneTool(event.tool)
    if (!tool) return { changed: false, state: prev }

    const ts = typeof event.at === 'number' && Number.isFinite(event.at) ? event.at : now()

    if (tool === 'Bash') {
      if (!isTestCommand(event.command)) {
        return { changed: false, state: prev }
      }
      const counts = testCounts(event.outputTail)
      const failed = event.isError === true || (counts.failed !== undefined && counts.failed > 0)
      const next: WorkspaceTestState = {
        state: failed ? 'fail' : 'pass',
        ...(counts.passed !== undefined ? { passed: counts.passed } : {}),
        ...(counts.failed !== undefined ? { failed: counts.failed } : {}),
        updatedAt: ts,
        observed: true,
      }
      byWorkspace.set(key, next)
      const changed = !statesEqual(prev, next)
      if (changed) deps.onStateChanged?.(key, next)
      return { changed, state: next }
    }

    // Edit or Write: non-error edit to any 5-language code file (including test files) flips pass|fail -> stale
    if (!event.isError && event.filePath && isCodeFilePath(event.filePath)) {
      if (prev.state === 'pass' || prev.state === 'fail') {
        const next: WorkspaceTestState = {
          state: 'stale',
          ...(prev.passed !== undefined ? { passed: prev.passed } : {}),
          ...(prev.failed !== undefined ? { failed: prev.failed } : {}),
          updatedAt: ts,
          observed: true,
        }
        byWorkspace.set(key, next)
        deps.onStateChanged?.(key, next)
        return { changed: true, state: next }
      }
    }

    return { changed: false, state: prev }
  }

  function ingestWorkerReadMessages(
    workspaceKey: string,
    messages: readonly Record<string, unknown>[],
  ): { readonly changed: boolean; readonly state: WorkspaceTestState } {
    const key = normalizeWorkspaceKey(workspaceKey)
    if (!key || !Array.isArray(messages) || messages.length === 0) {
      return { changed: false, state: getState(workspaceKey) }
    }

    let anyChanged = false
    const defaultAt = now()
    for (const rawMsg of messages) {
      const rec = asRecord(rawMsg)
      if (!rec) continue
      const extracted = extractToolEventsFromWorkerMessage(rec, key, defaultAt)
      for (const ev of extracted) {
        const res = recordToolEvent(ev)
        if (res.changed) anyChanged = true
      }
    }
    return { changed: anyChanged, state: getState(key) }
  }

  function clearWorkspace(workspaceKey: string): void {
    const key = normalizeWorkspaceKey(workspaceKey)
    if (key) byWorkspace.delete(key)
  }

  function clearAll(): void {
    byWorkspace.clear()
  }

  return {
    recordToolEvent,
    ingestWorkerReadMessages,
    getState,
    clearWorkspace,
    clearAll,
  }
}
