/**
 * plugins/flowdeck/src/__tests__/lean-coding-l4-hygiene.test.ts —
 * Comprehensive CI gate & M7 `< 5 ms` benchmark for FlowDeck v1.1 L4 Code Hygiene
 * (docs/specs/flowdeck-v1.1-ponytail.md §4 & ADR-0013 §6).
 */
import assert from 'node:assert/strict'
import { execFile as nodeExecFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { performance } from 'node:perf_hooks'
import { describe, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

import type { DeckWorkRouteEngine } from '../core-facade.ts'
import {
  EXTERNAL_BAND_SOURCE_LABEL,
  createHygieneService,
  createTestStateTracker,
  detectBandDir,
  isTestCommand,
  parseBandCsv,
  parseRfc4180Csv,
  readExternalBandSummary,
  testCounts,
} from '../hygiene/index.ts'
import { STRIPPED_ORCA_ENV_VARS, type ExecFileOptionsLike } from '../orca-compat/cli-transport.ts'
import {
  GENERIC_SYMBOLS,
  HYGIENE_DIFF_MAX_BYTES,
  HYGIENE_DIFF_MAX_FILES,
  HYGIENE_GIT_MAX_BUFFER_BYTES,
  HYGIENE_GIT_TIMEOUT_MS,
  SKIP_DIR,
  SKIP_FILE_PATTERNS,
  analyzeShortcutCommentLine,
  buildCleanGitEnv,
  computeReuseMetrics,
  extractTopLevelDefinition,
  isCodeFilePath,
  isHygieneSourceFile,
  parseUnifiedDiff,
  runGitHygieneCommand,
  scanLocalGitHygiene,
  scanShortcutDebtInText,
  shouldSkipHygieneFile,
  truncateDiffByBytes,
} from '../orca-compat/git-hygiene.ts'
import type { LocalOrcaWorkspace } from '../orca-types.ts'
import {
  HYGIENE_HOOK_COMMAND_MAX_CHARS,
  HYGIENE_HOOK_FILEPATH_MAX_CHARS,
  HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES,
} from '../routing/budgets.ts'
import {
  HOOK_QUEUE_MAX,
  createWorkRouteRuntime,
  resolveHygieneHookTool,
  type BoundedHygieneHookRecord,
} from '../work-route-runtime.ts'
import type { WorkspaceSyncController } from '../workspace-sync.ts'

const execFileAsync = promisify(nodeExecFile)
const SRC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

async function runRealGit(cwd: string, args: string[]): Promise<void> {
  await execFileAsync('git', args, {
    cwd,
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'FlowDeck Test',
      GIT_AUTHOR_EMAIL: 'test@flowdeck.local',
      GIT_COMMITTER_NAME: 'FlowDeck Test',
      GIT_COMMITTER_EMAIL: 'test@flowdeck.local',
    },
  })
}

async function initTempGitRepo(prefix = 'fd-l4-git-'): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix))
  await runRealGit(dir, ['init'])
  await runRealGit(dir, ['config', 'user.name', 'FlowDeck Test'])
  await runRealGit(dir, ['config', 'user.email', 'test@flowdeck.local'])
  return dir
}

function createFakeWorkRouteEngine(): { engine: DeckWorkRouteEngine; boundCalls: number } {
  let boundCalls = 0
  const engine = {
    bindFromToolOutput: () => {
      boundCalls += 1
      return 1
    },
    flushBindings: async () => 1,
    observeAgents: () => {},
    agentEvent: () => {},
    syncWorkspaces: async () => {},
    removeWorkspace: () => {},
    touchDeck: () => {},
    snapshot: async () => ({
      at: Date.now(),
      workspaceId: 'ws-1',
      workspaceName: 'repo',
      rootKey: 'repo',
      liveStatusAvailable: true,
      tickets: [],
      counts: { blocked: 0, waiting: 0, working: 0, done: 0, stale: 0, activeSessions: 0, idleTerminals: 0 },
      idleTerminals: [],
    }),
    getTicketLiveBinding: async () => null,
    listIdleAgentTerminals: () => [],
    dispose: () => {},
  } as unknown as DeckWorkRouteEngine

  return {
    engine,
    get boundCalls() {
      return boundCalls
    },
  }
}

function createFakeWorkspaceSync(workspaces: LocalOrcaWorkspace[], dataDir: string): WorkspaceSyncController {
  return {
    filePath: path.join(dataDir, 'host-workspace.json'),
    getSnapshot: () => ({ workspaces, focusedCwd: workspaces[0]?.path ?? null, changed: false }),
    refreshFromHost: async () => ({ workspaces, focusedCwd: workspaces[0]?.path ?? null, changed: false }),
    getWorkspaces: () => workspaces,
    getRemoteWorkspaces: () => [],
    findRemoteWorkspace: () => null,
    getFocusedRemoteWorkspace: () => null,
    getFocusedCwd: () => workspaces[0]?.path ?? null,
    getFocusedWorkspaceId: () => workspaces[0]?.id ?? null,
    resolveHostIdForWorkspace: () => 'local',
    resolveHostKindForWorkspace: () => 'local',
    notifyChanged: () => {},
    dispose: () => {},
  }
}

describe('L4 Hygiene: 5-language definitions, SKIP_DIR/SKIP_FILE/GENERIC, reuse & real git repo scan', () => {
  test('extracts top-level definitions across Python, JS/TS, Go, Rust, Ruby and enforces SKIP_DIR, SKIP_FILE & 24-word GENERIC', () => {
    // Exact filter set cardinalities
    assert.equal(SKIP_DIR.size, 18)
    assert.equal(SKIP_FILE_PATTERNS.length, 7)
    assert.equal(GENERIC_SYMBOLS.size, 24)

    // 5-language top-level definitions
    assert.equal(extractTopLevelDefinition('def compute_score(x):', 'python'), 'compute_score')
    assert.equal(extractTopLevelDefinition('async def fetch_batch(ids):', 'python'), 'fetch_batch')
    assert.equal(extractTopLevelDefinition('class PolicyEngine:', 'python'), 'PolicyEngine')
    assert.equal(extractTopLevelDefinition('    def nested_helper(self):', 'python'), null)

    assert.equal(extractTopLevelDefinition('export async function buildSnapshot(cwd: string) {', 'jsts'), 'buildSnapshot')
    assert.equal(extractTopLevelDefinition('export default class HygieneCollector {', 'jsts'), 'HygieneCollector')
    assert.equal(extractTopLevelDefinition('export const parseLedger = (raw: string) => raw.trim()', 'jsts'), 'parseLedger')
    assert.equal(extractTopLevelDefinition('const compileSpec = async (x) => {', 'jsts'), 'compileSpec')

    assert.equal(extractTopLevelDefinition('func ResolveWorkspace(id string) string {', 'go'), 'ResolveWorkspace')
    assert.equal(extractTopLevelDefinition('func (s *Store) FlushQueue() error {', 'go'), 'FlushQueue')
    assert.equal(extractTopLevelDefinition('type TrackerConfig struct {', 'go'), 'TrackerConfig')

    assert.equal(extractTopLevelDefinition('pub async fn collect_metrics(path: &str) -> Result<()> {', 'rust'), 'collect_metrics')
    assert.equal(extractTopLevelDefinition('pub(crate) struct DiffBudget {', 'rust'), 'DiffBudget')
    assert.equal(extractTopLevelDefinition('trait HygieneScanner {', 'rust'), 'HygieneScanner')

    assert.equal(extractTopLevelDefinition('def self.compute_delta(rows)', 'ruby'), 'compute_delta')
    assert.equal(extractTopLevelDefinition('class BandParser', 'ruby'), 'BandParser')
    assert.equal(extractTopLevelDefinition('module CodeHygiene', 'ruby'), 'CodeHygiene')

    // All 24 GENERIC names excluded
    for (const genericName of [
      'main', 'init', 'run', 'get', 'set', 'test', 'setup', 'open', 'close', 'read', 'write', 'start',
      'stop', 'load', 'save', 'update', 'create', 'delete', 'handle', 'render', 'index', 'new', 'call', 'apply',
    ]) {
      assert.equal(extractTopLevelDefinition(`export function ${genericName}() {}`, 'jsts'), null, `generic ${genericName} must be skipped`)
    }

    // All 12 JS/TS extensions + py/go/rs/rb recognized
    for (const ext of ['.py', '.js', '.jsx', '.ts', '.tsx', '.mjs', '.mjsx', '.mts', '.mtsx', '.cjs', '.cjsx', '.cts', '.ctsx', '.go', '.rs', '.rb']) {
      assert.equal(isCodeFilePath(`src/mod${ext}`), true, `expected ${ext} to be code file`)
      assert.equal(isHygieneSourceFile(`src/mod${ext}`), true, `expected src/mod${ext} to be hygiene source`)
    }
    assert.equal(isCodeFilePath('README.md'), false)

    // SKIP_DIR & SKIP_FILE checks
    for (const dir of SKIP_DIR) {
      assert.equal(shouldSkipHygieneFile(`${dir}/app.ts`), true, `SKIP_DIR ${dir} must be skipped`)
    }
    for (const skipFile of [
      'src/test_auth.py',
      'src/auth_test.go',
      'src/auth.test.ts',
      'src/auth.spec.tsx',
      'src/schema.gen.ts',
      'src/bundle.min.js',
      'src/types.d.ts',
    ]) {
      assert.equal(shouldSkipHygieneFile(skipFile), true, `SKIP_FILE ${skipFile} must be skipped`)
      assert.equal(isCodeFilePath(skipFile), true, `test/gen code file ${skipFile} still counts as code file for stale detection`)
    }
  })

  test('enforces reuse_pct null when reused + created < 3 (never fake 0%) and computes rounded pct when >= 3', () => {
    const smallDiff = parseUnifiedDiff([
      'diff --git a/src/small.ts b/src/small.ts',
      '--- a/src/small.ts',
      '+++ b/src/small.ts',
      '@@ -1,0 +1,2 @@',
      '+export function helperAlpha() { return 1 }',
      '+export function helperBeta() { return 2 }',
    ].join('\n'))

    const smallMetrics = computeReuseMetrics(smallDiff, new Set(['existingHelper']))
    assert.equal(smallMetrics.reused, 0)
    assert.equal(smallMetrics.created, 2)
    assert.equal(smallMetrics.reusePct, null, 'reused + created < 3 MUST yield null (never fake 0%)')

    const largerDiff = parseUnifiedDiff([
      'diff --git a/src/pipeline.ts b/src/pipeline.ts',
      '--- a/src/pipeline.ts',
      '+++ b/src/pipeline.ts',
      '@@ -1,0 +1,6 @@',
      '+export function runPipeline() {',
      '+  const cfg = parseConfig()',
      '+  const valid = validatePayload(cfg)',
      '+  return formatReport(valid)',
      '+}',
    ].join('\n'))

    const largerMetrics = computeReuseMetrics(
      largerDiff,
      new Set(['parseConfig', 'validatePayload', 'formatReport', 'runPipeline']),
    )
    assert.equal(largerMetrics.reused, 3)
    assert.equal(largerMetrics.created, 1)
    assert.equal(largerMetrics.reusePct, 75)
  })

  test('shortcut: debt analyzer detects triggered vs no-trigger comments across languages', () => {
    assert.deepEqual(
      analyzeShortcutCommentLine('// shortcut: linear scan — revisit when items > 1000', 'jsts'),
      { isShortcut: true, hasTrigger: true },
    )
    assert.deepEqual(
      analyzeShortcutCommentLine('// shortcut: temporary hardcoded timeout', 'jsts'),
      { isShortcut: true, hasTrigger: false },
    )
    assert.deepEqual(
      analyzeShortcutCommentLine('# shortcut: skip cache — revisit when multi-tenant lands', 'python'),
      { isShortcut: true, hasTrigger: true },
    )
    assert.deepEqual(
      analyzeShortcutCommentLine('const regex = /shortcut:/', 'jsts'),
      { isShortcut: false, hasTrigger: false },
    )

    const summary = scanShortcutDebtInText(
      [
        '// shortcut: keep map in memory — revisit when workspace count > 50',
        '// shortcut: skip retry backoff',
        'export function ok() { return true }',
      ].join('\n'),
      'jsts',
    )
    assert.deepEqual(summary, { shortcutCount: 2, noTriggerCount: 1 })
  })

  test('real temp git repo: computes reuse_pct, dangling callers_open file:line, and shortcut: debt accurately', async () => {
    const repoDir = await initTempGitRepo('fd-l4-real-')
    try {
      await fs.mkdir(path.join(repoDir, 'src'), { recursive: true })
      await fs.writeFile(
        path.join(repoDir, 'src', 'utils.ts'),
        [
          'export function parseConfig(raw: string) { return raw.trim() }',
          'export function validatePayload(v: string) { return v.length > 0 }',
          'export function formatReport(ok: boolean) { return ok ? "ok" : "bad" }',
          'export function obsoleteLegacyFn(x: number) { return x * 2 }',
          '',
        ].join('\n'),
        'utf8',
      )
      await fs.writeFile(
        path.join(repoDir, 'src', 'app.ts'),
        [
          'import { obsoleteLegacyFn } from "./utils.ts"',
          '// shortcut: synchronous boot — revisit when startup > 500ms',
          'export function bootApp() {',
          '  return obsoleteLegacyFn(21)',
          '}',
          '',
        ].join('\n'),
        'utf8',
      )
      await runRealGit(repoDir, ['add', '.'])
      await runRealGit(repoDir, ['commit', '-m', 'initial'])

      // Local edit: delete `obsoleteLegacyFn` (leaving dangling call in src/app.ts:4),
      // add new function reusing 3 existing utils, and add 1 no-trigger shortcut comment.
      await fs.writeFile(
        path.join(repoDir, 'src', 'utils.ts'),
        [
          'export function parseConfig(raw: string) { return raw.trim() }',
          'export function validatePayload(v: string) { return v.length > 0 }',
          'export function formatReport(ok: boolean) { return ok ? "ok" : "bad" }',
          '',
        ].join('\n'),
        'utf8',
      )
      await fs.writeFile(
        path.join(repoDir, 'src', 'feature.ts'),
        [
          'import { parseConfig, validatePayload, formatReport } from "./utils.ts"',
          '// shortcut: skip schema cache for now',
          'export function executePipeline(raw: string) {',
          '  const cfg = parseConfig(raw)',
          '  return formatReport(validatePayload(cfg))',
          '}',
          '',
        ].join('\n'),
        'utf8',
      )

      const scan = await scanLocalGitHygiene(repoDir)
      assert.equal(scan.isGitRepo, true)
      assert.equal(scan.gitObserved, true)
      assert.equal(scan.diffTruncated, false)

      assert.equal(scan.reuse.reused, 3)
      assert.equal(scan.reuse.created, 1)
      assert.equal(scan.reuse.reusePct, 75)

      assert.equal(scan.callers.openCount, 1)
      assert.deepEqual(scan.callers.locations, [
        { symbol: 'obsoleteLegacyFn', file: 'src/app.ts', line: 4 },
      ])

      assert.equal(scan.debt.shortcutCount, 2)
      assert.equal(scan.debt.noTriggerCount, 1)
    } finally {
      await fs.rm(repoDir, { recursive: true, force: true })
    }
  })

  test('enforces shell:false, strips all 6 ORCA_* env vars, sets GIT_*_PATHSPECS=0, 3s timeout, 4 MiB maxBuffer, and fails open on timeout', async () => {
    const capturedCalls: Array<{ file: string; args: readonly string[]; options: ExecFileOptionsLike }> = []
    const dirtyEnv: NodeJS.ProcessEnv = {
      PATH: process.env.PATH,
      ORCA_AGENT_SESSION_ID: 'secret-sess',
      ORCA_AGENT_SESSION_SPAWN_TOKEN: 'secret-tok',
      ORCA_TERMINAL_HANDLE: 'term-9',
      ORCA_STRUCTURED_SESSION: 'struct-9',
      ORCA_ENVIRONMENT: 'remote-ssh',
      ORCA_PAIRING_CODE: 'pair-123',
      CUSTOM_SAFE_VAR: 'keep-me',
    }

    const cleanEnv = buildCleanGitEnv(dirtyEnv)
    for (const k of STRIPPED_ORCA_ENV_VARS) {
      assert.equal(cleanEnv[k], undefined, `buildCleanGitEnv must strip ${k}`)
    }
    assert.equal(cleanEnv.GIT_LITERAL_PATHSPECS, '0')
    assert.equal(cleanEnv.GIT_ICASE_PATHSPECS, '0')
    assert.equal(cleanEnv.CUSTOM_SAFE_VAR, 'keep-me')

    const okRes = await runGitHygieneCommand('/tmp/mock-repo', ['rev-parse', '--is-inside-work-tree'], {
      env: dirtyEnv,
      execFile: async (file, args, options) => {
        capturedCalls.push({ file, args, options })
        return { stdout: 'true\n', stderr: '' }
      },
    })
    assert.equal(okRes.ok, true)
    assert.equal(capturedCalls.length, 1)
    const call = capturedCalls[0]!
    assert.equal(call.file, 'git')
    assert.equal(call.options.shell, false)
    assert.equal(call.options.timeout, HYGIENE_GIT_TIMEOUT_MS)
    assert.equal(call.options.maxBuffer, HYGIENE_GIT_MAX_BUFFER_BYTES)
    assert.equal(call.options.env.GIT_LITERAL_PATHSPECS, '0')
    assert.equal(call.options.env.GIT_ICASE_PATHSPECS, '0')
    for (const k of STRIPPED_ORCA_ENV_VARS) {
      assert.equal(call.options.env[k], undefined)
    }

    // Timeout fail-open: never throws
    const timedOutScan = await scanLocalGitHygiene('/tmp/mock-repo', {
      execFile: async () => {
        throw Object.assign(new Error('Command timed out'), { code: 'ETIMEDOUT', killed: true })
      },
    })
    assert.equal(timedOutScan.gitObserved, false)
    assert.equal(timedOutScan.reuse.reusePct, null)
    assert.equal(timedOutScan.callers.openCount, null)
  })

  test('large-diff guard deterministically truncates >50 files or >500 KiB and reports partial + diff_truncated', async () => {
    // 1. > 50 files via mocked git commands
    const fiftyFiveFiles = Array.from({ length: 55 }, (_, i) => `src/file_${String(i).padStart(2, '0')}.ts`)
    let diffArgsReceived: readonly string[] = []
    const scanManyFiles = await scanLocalGitHygiene('/tmp/large-repo', {
      execFile: async (_file, args) => {
        if (args[0] === 'rev-parse') return { stdout: 'true\n', stderr: '' }
        if (args[0] === 'diff' && args[1] === '--name-only') {
          return { stdout: `${fiftyFiveFiles.join('\n')}\n`, stderr: '' }
        }
        if (args[0] === 'ls-files') return { stdout: '', stderr: '' }
        if (args[0] === 'diff' && args[1] === '-U0') {
          diffArgsReceived = args
          return { stdout: '', stderr: '' }
        }
        return { stdout: '', stderr: '' }
      },
    })
    assert.equal(scanManyFiles.isGitRepo, true)
    assert.equal(scanManyFiles.gitObserved, true)
    assert.equal(scanManyFiles.diffTruncated, true)
    const dashDashIdx = diffArgsReceived.indexOf('--')
    assert.ok(dashDashIdx >= 0)
    const passedFiles = diffArgsReceived.slice(dashDashIdx + 1)
    assert.equal(passedFiles.length, HYGIENE_DIFF_MAX_FILES)
    assert.deepEqual(passedFiles, fiftyFiveFiles.slice(0, HYGIENE_DIFF_MAX_FILES))

    // 2. > 500 KiB diff byte truncation
    const hugeLine = `+const payload = "${'x'.repeat(1_000)}"`
    const hugeDiff = Array.from({ length: 600 }, () => hugeLine).join('\n')
    assert.ok(Buffer.byteLength(hugeDiff, 'utf8') > HYGIENE_DIFF_MAX_BYTES)
    const trunc = truncateDiffByBytes(hugeDiff, HYGIENE_DIFF_MAX_BYTES)
    assert.equal(trunc.truncated, true)
    assert.ok(Buffer.byteLength(trunc.text, 'utf8') <= HYGIENE_DIFF_MAX_BYTES)

    // 3. HygieneService reflects partial + diff_truncated
    const repoDir = await initTempGitRepo('fd-l4-trunc-')
    try {
      const tracker = createTestStateTracker()
      tracker.recordToolEvent({ workspaceKey: repoDir, tool: 'Bash', command: 'npm test', isError: false, outputTail: '4 passed' })
      const svc = createHygieneService({
        resolveEffectiveConfig: () => ({ enabled: true, level: 'full', bandBridge: false }),
        testStateTracker: tracker,
        scanGitHygiene: async () => scanManyFiles,
      })
      const snap = await svc.getSnapshot(repoDir)
      assert.equal(snap.coverage.state, 'partial')
      assert.ok(snap.coverage.reasons.includes('diff_truncated'))
      assert.equal(snap.tests.state, 'pass')
      svc.dispose()
    } finally {
      await fs.rm(repoDir, { recursive: true, force: true })
    }
  })
})

describe('L4 Hygiene: TestStateTracker 18 runners, state machine & worker-read fusion', () => {
  test('recognizes all 18 test runners and parses pass/fail counts accurately', () => {
    const positiveCommands = [
      'npm test',
      'npm run test',
      'pnpm test',
      'pnpm run test',
      'yarn test',
      'bun test',
      'npx jest src/foo.test.ts',
      'npx vitest run',
      'jest --watchAll=false',
      'vitest run',
      'pytest tests/',
      'python -m pytest -q',
      'python3 -m pytest',
      'go test ./...',
      'cargo test --workspace',
      'mvn test',
      'gradle test',
      './gradlew test',
      'rspec spec/',
      'bundle exec rspec',
      'phpunit tests/',
      'dotnet test',
      'node --test src/a.test.mjs',
      'deno test --allow-read',
      'make test',
      'cd packages/flowdeck && NODE_ENV=test npm run test',
    ]
    for (const cmd of positiveCommands) {
      assert.equal(isTestCommand(cmd), true, `expected TEST_CMD match for: ${cmd}`)
    }

    for (const nonTest of ['git status', 'npm install', 'ls -la', 'git commit -m "fix pytest"', 'echo "cargo test"']) {
      assert.equal(isTestCommand(nonTest), false, `expected non-test command to NOT match: ${nonTest}`)
    }

    assert.deepEqual(testCounts('Tests: 12 passed, 2 failed, 14 total'), { passed: 12, failed: 2 })
    assert.deepEqual(testCounts('# tests 9\n# pass 8\n# fail 1'), { passed: 8, failed: 1 })
    assert.deepEqual(testCounts('25 passing (120ms)'), { passed: 25 })
    assert.deepEqual(testCounts('3 failing'), { failed: 3 })
  })

  test('tracks none -> pass/fail -> stale on 5-language edit (including test files) and ingests worker-read messages', () => {
    let clock = 1_000
    const changes: string[] = []
    const tracker = createTestStateTracker({
      now: () => clock,
      onStateChanged: (_ws, st) => changes.push(String(st.state)),
    })
    const ws = '/tmp/ws-test-tracker'

    // Unobserved initially
    assert.deepEqual(tracker.getState(ws), { state: null, observed: false })

    // Passing test
    clock = 2_000
    tracker.recordToolEvent({
      workspaceKey: ws,
      tool: 'Bash',
      command: 'pnpm test',
      isError: false,
      outputTail: '14 passed',
    })
    assert.deepEqual(tracker.getState(ws), { state: 'pass', passed: 14, updatedAt: 2_000, observed: true })

    // Editing non-code markdown does NOT stale tests
    clock = 2_500
    tracker.recordToolEvent({ workspaceKey: ws, tool: 'Edit', filePath: 'README.md', isError: false })
    assert.equal(tracker.getState(ws).state, 'pass')

    // Failed Edit does NOT stale tests
    tracker.recordToolEvent({ workspaceKey: ws, tool: 'Edit', filePath: 'src/app.ts', isError: true })
    assert.equal(tracker.getState(ws).state, 'pass')

    // Non-error Edit on a test file (5-language) flips pass -> stale
    clock = 3_000
    tracker.recordToolEvent({ workspaceKey: ws, tool: 'Edit', filePath: 'src/app.test.ts', isError: false })
    assert.equal(tracker.getState(ws).state, 'stale')
    assert.equal(tracker.getState(ws).updatedAt, 3_000)

    // Worker-read ingestion: failing test followed by Write on .py -> fail -> stale
    clock = 4_000
    const ingestedFail = tracker.ingestWorkerReadMessages(ws, [
      {
        id: 'm1',
        role: 'assistant',
        timestamp: 4_000,
        blocks: [
          { type: 'tool-call', id: 'tc-1', name: 'Bash', input: { command: 'python3 -m pytest' } },
          { type: 'tool-result', toolUseId: 'tc-1', isError: true, content: '1 failed, 5 passed' },
        ],
      },
    ])
    assert.equal(ingestedFail.changed, true)
    assert.equal(ingestedFail.state.state, 'fail')
    assert.equal(ingestedFail.state.passed, 5)
    assert.equal(ingestedFail.state.failed, 1)

    const ingestedStale = tracker.ingestWorkerReadMessages(ws, [
      {
        id: 'm2',
        role: 'assistant',
        timestamp: 5_000,
        blocks: [
          { type: 'tool-call', id: 'tc-2', name: 'Write', input: { file_path: 'pkg/service.py' } },
          { type: 'tool-result', toolUseId: 'tc-2', isError: false, content: 'ok' },
        ],
      },
    ])
    assert.equal(ingestedStale.changed, true)
    assert.equal(ingestedStale.state.state, 'stale')
    assert.deepEqual(changes, ['pass', 'stale', 'fail', 'stale'])

    tracker.clearWorkspace(ws)
    assert.deepEqual(tracker.getState(ws), { state: null, observed: false })
  })
})

describe('L4 Hygiene: agent.tool.after M7 < 5ms benchmark, bounded truncation & queue cap', () => {
  test('200 synthetic Bash/Edit/Write/flowdeck_* events with 128 KiB outputs: avg < 5ms, P95 < 5ms, bounded primitives & <= 500 queue cap', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-l4-bench-'))
    try {
      const fakeEngine = createFakeWorkRouteEngine()
      const capturedHygiene: BoundedHygieneHookRecord[] = []
      let syncCallbackCalls = 0
      let syncHostCalls = 0
      let syncPanelPosts = 0
      let inHookSyncStack = false

      const runtime = createWorkRouteRuntime({
        orca: {
          host: {
            has: () => {
              if (inHookSyncStack) syncHostCalls += 1
              return true
            },
            call: async () => {
              if (inHookSyncStack) syncHostCalls += 1
              return { ok: true }
            },
          },
          panels: {
            post: () => {
              if (inHookSyncStack) syncPanelPosts += 1
            },
          },
        } as unknown as Parameters<typeof createWorkRouteRuntime>[0]['orca'],
        engine: fakeEngine.engine,
        workspaceSync: createFakeWorkspaceSync(
          [{ id: 'ws-1', name: 'repo', path: tmpDir, branch: 'main', kind: 'worktree', projectId: 'p1', hostId: 'local' }],
          tmpDir,
        ),
        refreshStatusBar: async () => {},
        setEnvHint: () => {},
        hookDebounceMs: 50,
        onHygieneToolEvent: (rec) => {
          if (inHookSyncStack) syncCallbackCalls += 1
          capturedHygiene.push(rec)
        },
      })

      // Tool alias normalization sanity
      assert.equal(resolveHygieneHookTool('Bash'), 'Bash')
      assert.equal(resolveHygieneHookTool('run_command'), 'Bash')
      assert.equal(resolveHygieneHookTool('Edit'), 'Edit')
      assert.equal(resolveHygieneHookTool('edit_file'), 'Edit')
      assert.equal(resolveHygieneHookTool('Write'), 'Write')
      assert.equal(resolveHygieneHookTool('write_file'), 'Write')
      assert.equal(resolveHygieneHookTool('Read'), null)

      // Off-state shutter: Bash/Edit/Write completely ignored when not enabled
      runtime.handleToolAfterHook(
        {
          toolName: 'Bash',
          input: { command: 'npm test' },
          output: '10 passed',
          workspaceId: 'ws-1',
        } as unknown as Parameters<typeof runtime.handleToolAfterHook>[0],
        (e) => ({ action: 'continue', event: e }) as unknown as ReturnType<typeof runtime.handleToolAfterHook>,
      )
      await new Promise((r) => setTimeout(r, 10))
      assert.equal(capturedHygiene.length, 0, 'off-state shutter must capture 0 hygiene events')

      // Enable Lean Coding in memory for ws-1
      runtime.setLeanCodingWorkspaces(['ws-1'])

      const hugeOutput = `${'A'.repeat(128 * 1024)}\n# pass 42\n# fail 0`
      const hugeCmd = `npm run test -- ${'flag '.repeat(100)}`
      const hugePath = `src/${'deep/'.repeat(140)}module.ts`
      const syntheticEvents = [
        { toolName: 'Bash', input: { command: hugeCmd }, output: hugeOutput, workspaceId: 'ws-1', terminalId: 't1', agent: 'claude' },
        { toolName: 'Edit', input: { file_path: hugePath }, output: hugeOutput, workspaceId: 'ws-1', terminalId: 't1', agent: 'claude' },
        { toolName: 'write_file', input: { filePath: hugePath }, output: hugeOutput, workspaceId: 'ws-1', terminalId: 't1', agent: 'codex' },
        { toolName: 'mcp__flowdeck__flowdeck_issue_report', input: { key: '133' }, output: { key: '133' }, workspaceId: 'ws-1', terminalId: 't1', agent: 'claude' },
      ]

      const durationsMs: number[] = []
      for (let i = 0; i < 200; i += 1) {
        const ev = syntheticEvents[i % syntheticEvents.length]!
        inHookSyncStack = true
        const t0 = performance.now()
        runtime.handleToolAfterHook(
          ev as unknown as Parameters<typeof runtime.handleToolAfterHook>[0],
          (e) => ({ action: 'continue', event: e }) as unknown as ReturnType<typeof runtime.handleToolAfterHook>,
        )
        const elapsed = performance.now() - t0
        inHookSyncStack = false
        durationsMs.push(elapsed)
      }

      assert.equal(syncHostCalls, 0)
      assert.equal(syncPanelPosts, 0)
      assert.equal(syncCallbackCalls, 0, 'hygiene callback must run ONLY asynchronously in queueMicrotask')

      const sorted = [...durationsMs].sort((a, b) => a - b)
      const avgMs = durationsMs.reduce((s, v) => s + v, 0) / durationsMs.length
      const p95Ms = sorted[Math.floor(sorted.length * 0.95)]!
      console.log(`[bench] L4 agent.tool.after 200x (128 KiB): avg=${avgMs.toFixed(4)}ms p95=${p95Ms.toFixed(4)}ms max=${sorted[sorted.length - 1]!.toFixed(4)}ms`)
      assert.ok(avgMs < 5, `avg ${avgMs.toFixed(4)}ms exceeded 5ms M7 ceiling`)
      assert.ok(p95Ms < 5, `P95 ${p95Ms.toFixed(4)}ms exceeded 5ms M7 ceiling`)

      await new Promise((r) => setTimeout(r, 20))
      assert.equal(fakeEngine.boundCalls, 50)
      assert.equal(capturedHygiene.length, 150)

      for (const rec of capturedHygiene) {
        if (rec.tool === 'Bash') {
          assert.ok((rec.command?.length ?? 0) <= HYGIENE_HOOK_COMMAND_MAX_CHARS)
          assert.ok(Buffer.byteLength(rec.outputTail ?? '', 'utf8') <= HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES)
          assert.ok(rec.outputTail?.includes('# pass 42'), 'outputTail must keep the end of the 128 KiB output')
        } else {
          assert.ok((rec.filePath?.length ?? 0) <= HYGIENE_HOOK_FILEPATH_MAX_CHARS)
          assert.equal(rec.outputTail, undefined, 'Edit/Write must not retain outputTail')
        }
      }

      // Queue cap <= 500 under burst before microtask drain
      capturedHygiene.length = 0
      for (let i = 0; i < HOOK_QUEUE_MAX + 120; i += 1) {
        runtime.handleToolAfterHook(
          { toolName: 'Bash', input: { command: 'npm test' }, output: '1 passed', workspaceId: 'ws-1' } as unknown as Parameters<typeof runtime.handleToolAfterHook>[0],
          (e) => ({ action: 'continue', event: e }) as unknown as ReturnType<typeof runtime.handleToolAfterHook>,
        )
      }
      await new Promise((r) => setTimeout(r, 20))
      assert.equal(capturedHygiene.length, HOOK_QUEUE_MAX, 'hookQueue must hard-cap at 500 entries')

      runtime.dispose()
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })
})

describe('L4 Hygiene: HygieneService fail-closed non-local/non-Git/off-state, debounce, single-flight & TTL', () => {
  test('non-local hosts (relayed-wsl, wsl, ssh, paired-server), non-Git dirs, and off-state run 0 subprocesses & 0 band reads', async () => {
    const nonGitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-l4-nongit-'))
    try {
      let gitScanCalls = 0
      let bandReadCalls = 0
      const tracker = createTestStateTracker()

      // 1. All 4 non-local host classifications -> 0 subprocesses, unobserved + remote_host_skipped
      for (const hostId of ['relayed-wsl:Ubuntu', 'wsl:Ubuntu', 'ssh:prod', 'paired-server:mac']) {
        const svc = createHygieneService({
          resolveEffectiveConfig: () => ({ enabled: true, level: 'full', bandBridge: true }),
          resolveHostId: () => hostId,
          testStateTracker: tracker,
          scanGitHygiene: async () => {
            gitScanCalls += 1
            throw new Error('must never be called on remote host')
          },
          readBandSummary: async () => {
            bandReadCalls += 1
            throw new Error('must never be called on remote host')
          },
        })
        const snap = await svc.getSnapshot('/remote/workspace')
        assert.equal(snap.coverage.state, 'unobserved', `${hostId} must be unobserved`)
        assert.deepEqual(snap.coverage.reasons, ['remote_host_skipped'])
        assert.equal(snap.coverage.gitObserved, false)
        assert.equal(snap.coverage.testsObserved, false)
        assert.equal(snap.coverage.externalBandObserved, false)
        assert.equal(snap.reuse.reusePct, null)
        assert.equal(snap.reuse.reused, null)
        assert.equal(snap.reuse.created, null)
        assert.equal(snap.callers.openCount, null)
        assert.deepEqual(snap.callers.locations, [])
        assert.equal(snap.tests.state, null)
        assert.equal(snap.debt.shortcutCount, null)
        assert.equal(snap.debt.noTriggerCount, null)
        assert.equal(snap.externalBand, null)
        svc.dispose()
      }

      // 2. Local non-Git directory -> 0 subprocesses, unobserved + non_git_workspace
      const nonGitSvc = createHygieneService({
        resolveEffectiveConfig: () => ({ enabled: true, level: 'full', bandBridge: true }),
        resolveHostId: () => 'local',
        testStateTracker: tracker,
        scanGitHygiene: async () => {
          gitScanCalls += 1
          throw new Error('must never be called on non-git dir')
        },
        readBandSummary: async () => {
          bandReadCalls += 1
          throw new Error('must never be called on non-git dir')
        },
      })
      const nonGitSnap = await nonGitSvc.getSnapshot(nonGitDir)
      assert.equal(nonGitSnap.coverage.state, 'unobserved')
      assert.deepEqual(nonGitSnap.coverage.reasons, ['non_git_workspace'])
      assert.equal(nonGitSnap.reuse.reusePct, null)
      assert.equal(nonGitSnap.callers.openCount, null)
      assert.equal(nonGitSnap.tests.state, null)
      assert.equal(nonGitSnap.debt.shortcutCount, null)
      assert.equal(nonGitSnap.externalBand, null)
      nonGitSvc.dispose()

      // 3. Off-state (leanCoding: false) -> 0 subprocesses, 0 band reads, unobserved + module_disabled
      const offSvc = createHygieneService({
        resolveEffectiveConfig: () => ({ enabled: false, level: 'off', bandBridge: false }),
        resolveHostId: () => 'local',
        testStateTracker: tracker,
        scanGitHygiene: async () => {
          gitScanCalls += 1
          throw new Error('must never be called when module disabled')
        },
        readBandSummary: async () => {
          bandReadCalls += 1
          throw new Error('must never be called when module disabled')
        },
      })
      const offSnap = await offSvc.getSnapshot(nonGitDir)
      assert.equal(offSnap.level, 'off')
      assert.equal(offSnap.coverage.state, 'unobserved')
      assert.deepEqual(offSnap.coverage.reasons, ['module_disabled'])
      assert.equal(offSnap.reuse.reusePct, null)
      assert.equal(offSnap.callers.openCount, null)
      assert.equal(offSnap.tests.state, null)
      assert.equal(offSnap.debt.shortcutCount, null)
      assert.equal(offSnap.externalBand, null)
      offSvc.dispose()

      assert.equal(gitScanCalls, 0)
      assert.equal(bandReadCalls, 0)
    } finally {
      await fs.rm(nonGitDir, { recursive: true, force: true })
    }
  })

  test('supports single-flight deduplication, 15s TTL cache, manual refresh bypass, honest partial/observed coverage & debounced done/waiting trigger', async () => {
    const repoDir = await initTempGitRepo('fd-l4-svc-')
    try {
      let clock = 100_000
      let scanCount = 0
      const emitted: Array<{ workspacePath: string; state: string }> = []
      const tracker = createTestStateTracker({ now: () => clock })

      const svc = createHygieneService({
        resolveEffectiveConfig: () => ({ enabled: true, level: 'full', bandBridge: false }),
        resolveHostId: () => 'local',
        testStateTracker: tracker,
        now: () => clock,
        debounceMs: 30,
        cacheTtlMs: 15_000,
        scanGitHygiene: async () => {
          scanCount += 1
          await new Promise((r) => setTimeout(r, 15))
          return {
            isGitRepo: true,
            gitObserved: true,
            diffTruncated: false,
            reuse: { reusePct: 67, reused: 2, created: 1 },
            callers: { openCount: 0, locations: [] },
            debt: { shortcutCount: 1, noTriggerCount: 0 },
          }
        },
      })
      svc.onSnapshotChanged(({ workspacePath, snapshot }) => {
        emitted.push({ workspacePath, state: snapshot.coverage.state })
      })

      // Single-flight deduplication on concurrent getSnapshot calls
      const [s1, s2] = await Promise.all([svc.getSnapshot(repoDir), svc.getSnapshot(repoDir)])
      assert.equal(scanCount, 1)
      assert.equal(s1.coverage.state, 'partial')
      assert.deepEqual(s1.coverage.reasons, ['git_only_no_test_hook'])
      assert.equal(s1.tests.state, null, 'unobserved test hook must stay null (never fake pass)')
      assert.equal(s2.reuse.reusePct, 67)

      // Within 15s TTL -> cache hit (0 new scans)
      clock += 5_000
      await svc.getSnapshot(repoDir)
      assert.equal(scanCount, 1)

      // Manual refresh bypasses TTL
      await svc.refresh(repoDir)
      assert.equal(scanCount, 2)

      // Record test run -> coverage upgrades to observed + local_git_and_hook
      tracker.recordToolEvent({ workspaceKey: repoDir, tool: 'Bash', command: 'npm test', isError: false, outputTail: '5 passed' })
      svc.notifyTestStateChanged(repoDir)
      const observedSnap = await svc.getSnapshot(repoDir)
      assert.equal(observedSnap.coverage.state, 'observed')
      assert.deepEqual(observedSnap.coverage.reasons, ['local_git_and_hook'])
      assert.equal(observedSnap.tests.state, 'pass')

      // Debounced done/waiting trigger (ignores 'working')
      const beforeDebounce = scanCount
      svc.notifyAgentStatusChanged(repoDir, 'working')
      await new Promise((r) => setTimeout(r, 50))
      assert.equal(scanCount, beforeDebounce, 'working status must not trigger scan')

      svc.notifyAgentStatusChanged(repoDir, 'waiting')
      svc.notifyAgentStatusChanged(repoDir, 'done')
      await new Promise((r) => setTimeout(r, 70))
      assert.equal(scanCount, beforeDebounce + 1, 'rapid waiting+done must debounce into a single refresh')
      assert.ok(emitted.length >= 2)

      svc.dispose()
    } finally {
      await fs.rm(repoDir, { recursive: true, force: true })
    }
  })
})

describe('L4 Hygiene: Strictly Read-Only External Band Bridge & static child_process boundary', () => {
  test('parses 17-col RFC 4180 CSV + extra future columns + board-threads.json with ZERO writes and Claude-only attribution', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-l4-band-'))
    const xdgDir = path.join(tmpRoot, 'xdg')
    const bandDir = path.join(xdgDir, 'ponytail', 'band')
    const repoDir = await initTempGitRepo('fd-l4-bandrepo-')
    const projectName = path.basename(repoDir)

    try {
      await fs.mkdir(bandDir, { recursive: true })
      const nowMs = Date.parse('2026-12-21T12:00:00Z')
      const csvPath = path.join(bandDir, `${projectName}.csv`)
      const csvContent = [
        'key,started,project,name,cost_usd,turns,agent_minutes,tokens_total,tokens_output,reuse_pct,reused,new,callers_open,tests,level,model,import_usage,future_col_v6',
        `k1,2026-12-19T10:00:00Z,${projectName},"Fix, ""quoted"" parser",1.25,6,4.5,12000,1500,80,4,1,0,pass,full,claude-opus,ok,extra_val_1`,
        `k2,2026-12-10T10:00:00Z,${projectName},Add hygiene,0.75,4,2.5,8000,900,50,2,2,0,stale,lite,claude-sonnet,ok,extra_val_2`,
        `k3,2025-01-01T10:00:00Z,${projectName},Old session,0.50,2,1.0,2000,200,100,3,0,0,pass,full,claude-sonnet,ok,extra_val_3`,
      ].join('\n')
      await fs.writeFile(csvPath, csvContent, 'utf8')
      await fs.writeFile(path.join(bandDir, 'board-threads.json'), JSON.stringify({ threads: [{ id: 't1' }] }), 'utf8')
      await fs.writeFile(path.join(bandDir, 'board.html'), '<html></html>', 'utf8')

      const statBefore = await fs.stat(csvPath)
      const filesBefore = (await fs.readdir(bandDir)).sort()

      assert.equal((await detectBandDir({ xdgConfigHome: xdgDir })).exists, true)

      const parsedRows = parseBandCsv(csvContent)
      assert.equal(parsedRows?.length, 3)
      assert.equal(parsedRows?.[0]?.name, 'Fix, "quoted" parser')

      const summary = await readExternalBandSummary({
        workspacePath: repoDir,
        xdgConfigHome: xdgDir,
        now: () => nowMs,
      })
      assert.ok(summary)
      assert.equal(summary.sourceLabel, EXTERNAL_BAND_SOURCE_LABEL)
      assert.equal(summary.projectKey, projectName)
      assert.equal(summary.costUsd, 2.5)
      assert.equal(summary.tokensTotal, 22_000)
      assert.equal(summary.tokensOutput, 2_600)
      assert.equal(summary.agentMinutes, 8)
      assert.deepEqual(summary.twelveWeekSummary, { sessions: 2, activeWeeks: 2 })
      assert.equal(summary.boardHtmlPath, path.join(bandDir, 'board.html'))

      // Wire through HygieneService and verify external_claude_band_only coverage reason
      const tracker = createTestStateTracker()
      const svc = createHygieneService({
        resolveEffectiveConfig: () => ({ enabled: true, level: 'full', bandBridge: true }),
        resolveHostId: () => 'local',
        testStateTracker: tracker,
        xdgConfigHome: xdgDir,
        now: () => nowMs,
      })
      const snap = await svc.getSnapshot(repoDir)
      assert.equal(snap.coverage.externalBandObserved, true)
      assert.ok(snap.coverage.reasons.includes('external_claude_band_only'))
      assert.equal(snap.externalBand?.sourceLabel, 'External Ponytail Ledger (Claude Code only)')
      svc.dispose()

      // ZERO disk writes verification: mtime unchanged & no lock files created
      const statAfter = await fs.stat(csvPath)
      const filesAfter = (await fs.readdir(bandDir)).sort()
      assert.equal(statAfter.mtimeMs, statBefore.mtimeMs, 'CSV mtime must be strictly unchanged')
      assert.deepEqual(filesAfter, filesBefore, 'band directory must have zero files created')
      assert.equal(filesAfter.includes('.ponytail-writer'), false)
      assert.equal(filesAfter.includes('.agy-band.lock'), false)
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
      await fs.rm(repoDir, { recursive: true, force: true })
    }
  })

  test('fails open (returns null, never throws) on missing, empty, or corrupt CSV and tolerates corrupt board-threads.json', async () => {
    const tmpRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'fd-l4-band-corrupt-'))
    const xdgDir = path.join(tmpRoot, 'xdg')
    const bandDir = path.join(xdgDir, 'ponytail', 'band')

    try {
      // Missing band dir
      assert.equal(await readExternalBandSummary({ workspacePath: '/tmp/no-such-proj', xdgConfigHome: xdgDir }), null)

      await fs.mkdir(bandDir, { recursive: true })
      // Empty CSV
      await fs.writeFile(path.join(bandDir, 'empty-proj.csv'), '', 'utf8')
      assert.equal(await readExternalBandSummary({ workspacePath: '/tmp/empty-proj', xdgConfigHome: xdgDir }), null)

      // Corrupt unclosed quote CSV
      assert.equal(parseRfc4180Csv('a,b\n"unclosed'), null)
      await fs.writeFile(path.join(bandDir, 'corrupt-proj.csv'), 'key,started,cost_usd\nk1,"broken\n', 'utf8')
      assert.equal(await readExternalBandSummary({ workspacePath: '/tmp/corrupt-proj', xdgConfigHome: xdgDir }), null)

      // Corrupt board-threads.json must NOT break valid CSV
      await fs.writeFile(path.join(bandDir, 'board-threads.json'), '{not-valid-json', 'utf8')
      await fs.writeFile(
        path.join(bandDir, 'good-proj.csv'),
        'key,started,project,name,cost_usd,turns,agent_minutes,tokens_total,tokens_output,reuse_pct,reused,new,callers_open,tests,level,model,import_usage\n'
          + 'k1,2026-12-20T00:00:00Z,good-proj,task,0.42,2,1.5,1000,100,50,2,2,0,pass,full,claude,ok\n',
        'utf8',
      )
      const res = await readExternalBandSummary({
        workspacePath: '/tmp/good-proj',
        xdgConfigHome: xdgDir,
        now: () => Date.parse('2026-12-21T00:00:00Z'),
      })
      assert.ok(res)
      assert.equal(res.costUsd, 0.42)
      assert.equal(res.sourceLabel, EXTERNAL_BAND_SOURCE_LABEL)
    } finally {
      await fs.rm(tmpRoot, { recursive: true, force: true })
    }
  })

  test('static boundary: zero node:child_process imports anywhere in src/hygiene/** or band-bridge write APIs', async () => {
    const hygieneDir = path.join(SRC_DIR, 'hygiene')
    const entries = await fs.readdir(hygieneDir)
    assert.ok(entries.length >= 4)
    for (const file of entries) {
      if (!file.endsWith('.ts')) continue
      const content = await fs.readFile(path.join(hygieneDir, file), 'utf8')
      assert.equal(
        /(?:from|import|require)\s*\(?\s*['"](?:node:)?child_process['"]/.test(content),
        false,
        `src/hygiene/${file} must NEVER import node:child_process`,
      )
    }
    const bandSrc = await fs.readFile(path.join(hygieneDir, 'band-bridge.ts'), 'utf8')
    assert.equal(/\b(?:writeFile|appendFile|mkdir|unlink|rm|rename)\s*\(/.test(bandSrc), false, 'band-bridge.ts must be strictly read-only')
  })
})
