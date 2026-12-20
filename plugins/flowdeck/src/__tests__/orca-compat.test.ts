import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing'
import type { OrcaAgentCatalog } from '../orca-types.ts'
import {
  AGENT_CATALOG_TTL_MS,
  CONCURRENCY_SNAPSHOT_TTL_MS,
  ORCA_CAPABILITIES_CACHE_TTL_MS,
  ORCA_CLI_CACHE_TTL_MS,
  ORCA_CLI_MAX_BUFFER_BYTES,
  ORCA_CLI_TIMEOUT_LAUNCH_MS,
  ORCA_CLI_TIMEOUT_QUERY_MS,
  ORCA_CLI_TIMEOUT_READ_MS,
  ORCA_CLI_TIMEOUT_WORKTREE_MS,
  POSIX_ARGV_TEXT_LIMIT_BYTES,
  STRIPPED_ORCA_ENV_VARS,
  WINDOWS_ARGV_TEXT_LIMIT_BYTES,
  attachReference,
  buildRetryCommand,
  buildRetryRecreateWorktreeCommand,
  buildRunCreateCommand,
  buildTaskCreateCommand,
  buildWindowsBatchInvocation,
  buildWorkerStartCommand,
  checkCliTextGuard,
  classifyEnvironmentCapability,
  classifyHostKind,
  classifyOrcaDispatchFailure,
  classifyPathBPreLaunchFailure,
  createWorktree,
  evaluateRouteFidelity,
  getAgentCatalog,
  getBrief,
  getConcurrencySnapshot,
  invalidateAgentCatalog,
  invalidateConcurrencySnapshot,
  invalidateOrcaCliCache,
  invalidateRuntimeCapabilitiesCache,
  isOrcaVersionSupported,
  launchAgent,
  listGates,
  listOrcaCliCandidates,
  listReferences,
  listRuns,
  listTasks,
  listWorkers,
  listWorktreePs,
  normalizeOrcaSessionArg,
  prepareGuardedCliText,
  probeRuntimeCapabilities,
  readStructuredAgentSession,
  readWorker,
  releaseWorker,
  renameChatTab,
  resolveOrcaCliPath,
  runOrcaCliJson,
  runVmEnvDoctor,
  sanitizeChildEnv,
  sanitizeCliErrorText,
  sendChatMessage,
  sendTerminalPrompt,
  showRun,
  stopWorker,
  stripOrcaSessionPrefix,
  type ExecFileOptionsLike,
  type ExecFileRunner,
} from '../orca-compat/index.ts'

interface RecordedExec {
  readonly file: string
  readonly args: readonly string[]
  readonly options: ExecFileOptionsLike
}

function makeFakeExec(
  impl: (
    file: string,
    args: readonly string[],
    options: ExecFileOptionsLike,
  ) => Promise<{ stdout: string; stderr: string }> | { stdout: string; stderr: string },
): { readonly calls: RecordedExec[]; readonly runner: ExecFileRunner } {
  const calls: RecordedExec[] = []
  const runner: ExecFileRunner = async (file, args, options) => {
    calls.push({ file, args: [...args], options: { ...options, env: { ...options.env } } })
    return impl(file, args, options)
  }
  return { calls, runner }
}

function makeSampleCatalog(): OrcaAgentCatalog {
  return {
    probedAt: Date.now(),
    source: 'orca-cli',
    agents: [
      {
        id: 'claude',
        name: 'Claude',
        isDefault: true,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'claude-opus-4-6',
            resolvedModel: 'claude-opus-4-6',
            label: 'Opus 4.6',
            description: '',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
              { value: 'max', label: 'Max' },
            ],
            chatEfforts: [{ value: 'ultracode', label: 'UltraCode' }],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'dsh',
        name: 'DeepSeek Harness',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'deepseek-reasoner',
            resolvedModel: 'deepseek-reasoner',
            label: 'DeepSeek Reasoner',
            description: '',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [{ value: 'high', label: 'High' }],
            chatEfforts: [],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'opencode',
        name: 'OpenCode',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'anthropic/claude-sonnet-4-5',
            resolvedModel: 'anthropic/claude-sonnet-4-5',
            label: 'Sonnet',
            description: '',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: [
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
            chatEfforts: [],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'opencode2',
        name: 'OpenCode 2',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'openai/gpt-5',
            resolvedModel: 'openai/gpt-5',
            label: 'GPT-5',
            description: '',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: [
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
            chatEfforts: [],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'antigravity',
        name: 'Antigravity',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'gemini-4-neon',
            resolvedModel: 'gemini-4-neon',
            label: 'Gemini 4 Neon',
            description: '',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' },
            ],
            chatEfforts: [],
            effortsKnown: true,
          },
          {
            id: 'gemini-unknown-effort',
            resolvedModel: 'gemini-unknown-effort',
            label: 'Gemini Unknown',
            description: '',
            isDefault: false,
            defaultEffort: null,
            efforts: [],
            chatEfforts: [],
            effortsKnown: false,
          },
        ],
      },
      {
        id: 'pi',
        name: 'Pi',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'openai/gpt-5.4',
            resolvedModel: 'openai/gpt-5.4',
            label: 'GPT-5.4',
            description: '',
            isDefault: true,
            defaultEffort: 'high',
            efforts: [{ value: 'high', label: 'High' }],
            chatEfforts: [],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'omp',
        name: 'OMP',
        isDefault: false,
        available: true,
        unavailableReason: null,
        supportsModel: true,
        models: [
          {
            id: 'omp-fast',
            resolvedModel: 'omp-fast',
            label: 'OMP Fast',
            description: '',
            isDefault: true,
            defaultEffort: 'medium',
            efforts: [{ value: 'medium', label: 'Medium' }],
            chatEfforts: [],
            effortsKnown: true,
          },
        ],
      },
      {
        id: 'zcode',
        name: 'ZCode',
        isDefault: false,
        available: true,
        unavailableReason: 'model_flag_unsupported',
        supportsModel: false,
        models: [],
      },
    ],
  }
}

beforeEach(() => {
  invalidateOrcaCliCache()
  invalidateRuntimeCapabilitiesCache()
  invalidateAgentCatalog()
  invalidateConcurrencySnapshot()
})

afterEach(() => {
  invalidateOrcaCliCache()
  invalidateRuntimeCapabilitiesCache()
  invalidateAgentCatalog()
  invalidateConcurrencySnapshot()
})

// ---------------------------------------------------------------------------
// 1. cli-transport.ts
// ---------------------------------------------------------------------------

describe('orca-compat/cli-transport', () => {
  test('resolves CLI path in priority order with 10-min TTL cache and invalidates on ENOENT', async () => {
    assert.equal(
      await resolveOrcaCliPath({
        env: { ORCA_CLI_COMMAND: ' /custom/bin/orca ' },
        platform: 'darwin',
        bypassCache: true,
      }),
      '/custom/bin/orca',
    )

    const devPath = await resolveOrcaCliPath({
      env: { ORCA_DEV_REPO_ROOT: '/dev/orca', PATH: '/opt/dev/bin:/usr/bin' },
      platform: 'darwin',
      checkExecutable: async (p) => p === '/opt/dev/bin/orca-dev',
      bypassCache: true,
    })
    assert.equal(devPath, '/opt/dev/bin/orca-dev')

    const winCandidates = listOrcaCliCandidates({
      env: {
        PATH: 'C:\\Windows\\System32',
        LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local',
        PROGRAMFILES: 'C:\\Program Files',
      },
      platform: 'win32',
      homedir: 'C:\\Users\\u',
    })
    assert.ok(winCandidates.includes('C:\\Users\\u\\AppData\\Local\\Programs\\Orca\\resources\\cli\\orca.cmd'))

    // 10-minute TTL caching + ENOENT auto-invalidation
    let nowMs = 1_000_000
    let probeCalls = 0
    const checkExec = async (p: string): Promise<boolean> => {
      if (p === '/Applications/Orca.app/Contents/Resources/bin/orca') {
        probeCalls += 1
        return true
      }
      return false
    }

    const first = await resolveOrcaCliPath({
      env: { PATH: '/usr/bin' },
      platform: 'darwin',
      homedir: '/Users/tester',
      now: () => nowMs,
      checkExecutable: checkExec,
    })
    assert.equal(first, '/Applications/Orca.app/Contents/Resources/bin/orca')
    assert.equal(probeCalls, 1)

    nowMs += ORCA_CLI_CACHE_TTL_MS - 1
    const second = await resolveOrcaCliPath({
      env: { PATH: '/usr/bin' },
      platform: 'darwin',
      homedir: '/Users/tester',
      now: () => nowMs,
      checkExecutable: checkExec,
    })
    assert.equal(second, first)
    assert.equal(probeCalls, 1)

    // Trigger ENOENT inside runOrcaCliJson -> cache must invalidate immediately
    const { runner } = makeFakeExec(() => {
      throw Object.assign(new Error('spawn orca ENOENT'), { code: 'ENOENT' })
    })
    const enoentRes = await runOrcaCliJson(
      { args: ['status', '--json'] },
      {
        env: { PATH: '/usr/bin' },
        platform: 'darwin',
        homedir: '/Users/tester',
        now: () => nowMs,
        checkExecutable: checkExec,
        execFile: runner,
      },
    )
    assert.equal(enoentRes.ok, false)
    if (!enoentRes.ok) assert.equal(enoentRes.reason, 'enoent')

    // Next resolve re-probes immediately even within TTL
    await resolveOrcaCliPath({
      env: { PATH: '/usr/bin' },
      platform: 'darwin',
      homedir: '/Users/tester',
      now: () => nowMs,
      checkExecutable: checkExec,
    })
    assert.equal(probeCalls, 2)
  })

  test('strips all 6 ambient ORCA_* env vars, pins --environment local, enforces shell:false and 8 MiB maxBuffer', async () => {
    const dirtyEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      HOME: '/Users/tester',
      ORCA_AGENT_SESSION_ID: 'sess-secret',
      ORCA_AGENT_SESSION_SPAWN_TOKEN: 'tok-secret',
      ORCA_TERMINAL_HANDLE: 'term-1',
      ORCA_STRUCTURED_SESSION: 'struct-1',
      ORCA_ENVIRONMENT: 'paired:remote-box',
      ORCA_PAIRING_CODE: 'orca://pair?code=xyz',
    }
    const clean = sanitizeChildEnv(dirtyEnv)
    for (const key of STRIPPED_ORCA_ENV_VARS) {
      assert.equal(clean[key], undefined, `${key} must be stripped`)
    }
    assert.equal(clean.PATH, '/usr/bin')
    assert.equal(clean.HOME, '/Users/tester')

    const { calls, runner } = makeFakeExec(() => ({
      stdout: JSON.stringify({ ok: true, result: { alive: true } }),
      stderr: '',
    }))
    const res = await runOrcaCliJson(
      { args: ['agent', 'list', '--json'] },
      { env: dirtyEnv, resolveCli: async () => '/bin/orca', execFile: runner },
    )
    assert.equal(res.ok, true)
    assert.equal(calls.length, 1)
    const call = calls[0]!
    assert.equal(call.options.shell, false)
    assert.equal(call.options.maxBuffer, ORCA_CLI_MAX_BUFFER_BYTES)
    assert.equal(call.options.timeout, ORCA_CLI_TIMEOUT_QUERY_MS)
    for (const key of STRIPPED_ORCA_ENV_VARS) {
      assert.equal(call.options.env[key], undefined)
    }
    const envIdx = call.args.indexOf('--environment')
    assert.ok(envIdx >= 0 && call.args[envIdx + 1] === 'local', 'must pin --environment local')
  })

  test('enforces UTF-8 byte limits, Windows .cmd CMD_UNSAFE_RE guard, and atomic 0600 prompt spill', async () => {
    const posixOversized = '中'.repeat(Math.ceil(POSIX_ARGV_TEXT_LIMIT_BYTES / 3) + 5)
    const posixCheck = checkCliTextGuard(posixOversized, { platform: 'darwin', cliPath: '/bin/orca' })
    assert.equal(posixCheck.ok, false)
    if (!posixCheck.ok) {
      assert.equal(posixCheck.reason, 'argv_too_large')
      assert.equal(posixCheck.limit, POSIX_ARGV_TEXT_LIMIT_BYTES)
    }

    const winOversized = 'a'.repeat(WINDOWS_ARGV_TEXT_LIMIT_BYTES + 1)
    const winCheck = checkCliTextGuard(winOversized, { platform: 'win32', cliPath: 'C:\\orca.cmd' })
    assert.equal(winCheck.ok, false)
    if (!winCheck.ok) assert.equal(winCheck.reason, 'argv_too_large')

    const unsafeWin = checkCliTextGuard('hello %USERPROFILE%!', { platform: 'win32', cliPath: 'C:\\orca.cmd' })
    assert.equal(unsafeWin.ok, false)
    if (!unsafeWin.ok) assert.equal(unsafeWin.reason, 'cmd_unsafe')

    assert.throws(() => buildWindowsBatchInvocation('orca.cmd', ['--text', 'bad%var']), /Unsafe character/)
    const safeWinInv = buildWindowsBatchInvocation('orca.cmd', ['agent', 'list', '--json'], { ComSpec: 'cmd.exe' })
    assert.equal(safeWinInv.file, 'cmd.exe')
    assert.equal(safeWinInv.args[0], '/d')

    // Atomic 0600 spill-to-file
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flowdeck-spill-'))
    try {
      const prepared = await prepareGuardedCliText(posixOversized, {
        platform: 'darwin',
        cliPath: '/bin/orca',
        spillDir: tmpDir,
        now: () => 1700000000000,
      })
      assert.equal(prepared.ok, true)
      assert.equal(prepared.ok && prepared.spilled, true)
      if (prepared.ok && prepared.spilled) {
        const content = await fs.readFile(prepared.promptFile, 'utf8')
        assert.equal(content, posixOversized)
        assert.ok(prepared.text.includes(prepared.promptFile))
        assert.ok(Buffer.byteLength(prepared.text, 'utf8') < 512)
        if (process.platform !== 'win32') {
          const stat = await fs.stat(prepared.promptFile)
          assert.equal(stat.mode & 0o777, 0o600)
        }
      }
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true })
    }
  })

  test('sanitizes CLI stderr by stripping Command failed, --prompt payload, and session handles', () => {
    const dirty = [
      'Command failed: /Applications/Orca.app/Contents/Resources/bin/orca agent launch --prompt secret instructions',
      'Error: invalid session orca_session_id:11111111-2222-3333-4444-555555555555 and structured-agent-session-abc123 --prompt do not leak this',
    ].join('\n')
    const sanitized = sanitizeCliErrorText(dirty)
    assert.ok(!sanitized.includes('Command failed:'))
    assert.ok(!sanitized.includes('do not leak this'))
    assert.ok(!sanitized.includes('11111111-2222-3333-4444-555555555555'))
    assert.ok(sanitized.includes('orca_session_id:<redacted>'))
    assert.ok(sanitized.includes('<session>'))
  })

  test('5-level host classification accurately separates local, relayed-wsl, wsl, paired-server, and ssh (zero WSL wakeup)', async () => {
    assert.equal(classifyHostKind(undefined), 'local')
    assert.equal(classifyHostKind(null), 'local')
    assert.equal(classifyHostKind(''), 'local')
    assert.equal(classifyHostKind('local'), 'local')

    // Fixing Orca 1.4.315 relayed-wsl: gap — MUST NOT misclassify as ssh or wsl
    assert.equal(classifyHostKind('relayed-wsl:Ubuntu-24.04'), 'relayed-wsl')
    assert.equal(classifyHostKind('RELAYED-WSL:Debian'), 'relayed-wsl')

    assert.equal(classifyHostKind('wsl:Ubuntu'), 'wsl')
    assert.equal(classifyHostKind('wsl'), 'wsl')
    assert.equal(classifyHostKind('local', { workspacePath: '\\\\wsl$\\Ubuntu\\home\\dev' }), 'wsl')

    assert.equal(classifyHostKind('paired:studio-mac'), 'paired-server')
    assert.equal(classifyHostKind('server:build-01'), 'paired-server')
    assert.equal(classifyHostKind('orca-server:prod'), 'paired-server')
    assert.equal(classifyHostKind('local', { targetServer: 'studio-mac' }), 'paired-server')

    assert.equal(classifyHostKind('ssh:devbox'), 'ssh')
    assert.equal(classifyHostKind('my-remote-linux-host'), 'ssh')

    const relayedCap = await classifyEnvironmentCapability({
      hostId: 'relayed-wsl:Ubuntu-24.04',
      workspacePath: '/home/dev/project',
    })
    assert.equal(relayedCap.hostKind, 'relayed-wsl')
    assert.equal(relayedCap.quickDispatchAllowed, false)
    assert.equal(relayedCap.canScanLocalManifest, false)
    assert.ok(relayedCap.degradedCapabilities.includes('path_a_on_target_refused'))

    const wslCap = await classifyEnvironmentCapability({
      hostId: 'wsl:Ubuntu',
      workspacePath: '\\\\wsl$\\Ubuntu\\nonexistent',
    })
    assert.equal(wslCap.hostKind, 'wsl')
    assert.equal(wslCap.quickDispatchAllowed, false)
    assert.equal(wslCap.canScanLocalManifest, false)

    const pairedCap = await classifyEnvironmentCapability({ hostId: 'paired:studio-mac' })
    assert.equal(pairedCap.hostKind, 'paired-server')
    assert.equal(pairedCap.serverName, 'studio-mac')
    assert.equal(pairedCap.quickDispatchAllowed, false)

    const sshCap = await classifyEnvironmentCapability({ hostId: 'ssh:gpu-box' })
    assert.equal(sshCap.hostKind, 'ssh')
    assert.equal(sshCap.quickDispatchAllowed, false)
  })

  test('probeRuntimeCapabilities caches 10 min single-flight, exposes Host API hooks, and fails open on transient error', async () => {
    let nowMs = 5_000_000
    const { calls, runner } = makeFakeExec(async () => ({
      stdout: JSON.stringify({
        ok: true,
        result: {
          runtime: {
            appVersion: '1.4.315',
            capabilities: [
              'orchestration.contract.v1',
              'orchestration.worker-launch-preferences.v1',
              'orchestration.worker-auto-release.v1',
              'orchestration.chat-lineage.v1',
              'agent.launch.surface.v1',
              'agent.launch.dsh-model.v1',
              'agent-session.opencode2-resume.v1',
            ],
          },
        },
      }),
      stderr: '',
    }))

    // Concurrent calls coalesce single-flight
    const [capA, capB] = await Promise.all([
      probeRuntimeCapabilities({
        now: () => nowMs,
        resolveCli: async () => '/bin/orca',
        execFile: runner,
        hostApiVersion: '1.10',
        hostHas: (k) => k === 'chat.launch',
      }),
      probeRuntimeCapabilities({
        now: () => nowMs,
        resolveCli: async () => '/bin/orca',
        execFile: runner,
        hostApiVersion: '1.10',
        hostHas: (k) => k === 'chat.launch',
      }),
    ])
    assert.equal(calls.length, 1)
    assert.equal(capA.probeSucceeded, true)
    assert.equal(capB.orcaVersion, '1.4.315')
    assert.equal(capA.hostApiVersion, '1.10')
    assert.equal(capA.features.orchestrationContractV1, true)
    assert.equal(capA.features.dshModelV1, true)
    assert.equal(capA.features.opencode2ResumeV1, true)
    assert.equal(capA.features.hostChatLaunchApi, true)
    assert.equal(capA.features.hostOrchestrationApi, false)
    assert.equal(isOrcaVersionSupported('1.4.315'), true)
    assert.equal(isOrcaVersionSupported('1.4.314'), true)
    assert.equal(isOrcaVersionSupported('1.4.313'), false)

    // Still cached before 10 min TTL
    nowMs += ORCA_CAPABILITIES_CACHE_TTL_MS - 1
    await probeRuntimeCapabilities({ now: () => nowMs, resolveCli: async () => '/bin/orca', execFile: runner })
    assert.equal(calls.length, 1)

    // Transient failure -> fail-open to >=1.4.314 baseline + emit warning
    nowMs += 2
    const warnings: string[] = []
    const failExec = makeFakeExec(() => {
      throw Object.assign(new Error('timeout'), { killed: true, code: 'ETIMEDOUT' })
    })
    const failOpen = await probeRuntimeCapabilities({
      now: () => nowMs,
      resolveCli: async () => '/bin/orca',
      execFile: failExec.runner,
      onWarning: (msg) => warnings.push(msg),
    })
    assert.equal(failOpen.probeSucceeded, false)
    assert.equal(failOpen.orcaVersion, null)
    assert.equal(failOpen.features.orchestrationContractV1, true)
    assert.equal(failOpen.features.agentLaunchSurfaceV1, true)
    assert.equal(warnings.length, 1)
  })
})

// ---------------------------------------------------------------------------
// 2. catalog-and-concurrency.ts
// ---------------------------------------------------------------------------

describe('orca-compat/catalog-and-concurrency', () => {
  test('caches agent catalog for 5 min single-flight, retries host-wide when --worktree is refused, and filters claude-agent-teams', async () => {
    let nowMs = 2_000_000
    const { calls, runner } = makeFakeExec((_file, args) => {
      if (args[0] === 'agent' && args[1] === 'installed') {
        if (args.includes('--worktree')) {
          return {
            stdout: JSON.stringify({ ok: false, error: { code: 'selector_not_found', message: 'not found' } }),
            stderr: '',
          }
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              agents: [
                { id: 'claude', name: 'Claude', default: true },
                { id: 'claude-agent-teams', name: 'Teams Meta', default: false },
                { id: 'zcode', name: 'ZCode', default: false },
              ],
            },
          }),
          stderr: '',
        }
      }
      if (args[0] === 'agent' && args[1] === 'models') {
        const agentIdx = args.indexOf('--agent')
        const agentId = args[agentIdx + 1]
        if (args.includes('--worktree')) {
          return {
            stdout: JSON.stringify({ ok: false, error: { code: 'selector_not_found', message: 'not found' } }),
            stderr: '',
          }
        }
        if (agentId === 'zcode') {
          return {
            stdout: JSON.stringify({ ok: false, error: { code: 'capability_unsupported', message: 'no models' } }),
            stderr: '',
          }
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              models: [
                {
                  id: 'claude-opus-4-6',
                  label: 'Opus 4.6',
                  isDefault: true,
                  efforts: [{ value: 'high', label: 'High' }],
                  chatEfforts: [{ value: 'ultracode', label: 'UltraCode' }],
                },
              ],
            },
          }),
          stderr: '',
        }
      }
      throw new Error(`Unexpected CLI args: ${args.join(' ')}`)
    })

    const [cat1, cat2] = await Promise.all([
      getAgentCatalog({ workspacePath: '/tmp/ws' }, { now: () => nowMs, resolveCli: async () => '/bin/orca', execFile: runner }),
      getAgentCatalog({ workspacePath: '/tmp/ws' }, { now: () => nowMs, resolveCli: async () => '/bin/orca', execFile: runner }),
    ])
    assert.equal(cat1.source, 'orca-cli')
    assert.equal(cat2.agents.length, 2)
    assert.ok(!cat1.agents.some((a) => a.id === 'claude-agent-teams'), 'must filter claude-agent-teams')
    const zcode = cat1.agents.find((a) => a.id === 'zcode')
    assert.equal(zcode?.available, true)
    assert.equal(zcode?.supportsModel, false)

    const countAfterFirst = calls.length
    nowMs += AGENT_CATALOG_TTL_MS - 1
    await getAgentCatalog({ workspacePath: '/tmp/ws' }, { now: () => nowMs, resolveCli: async () => '/bin/orca', execFile: runner })
    assert.equal(calls.length, countAfterFirst, 'must serve from 5-min cache')

    // Zero WSL wakeup: relayed-wsl / wsl / ssh never spawn CLI
    const remoteExec = makeFakeExec(() => {
      throw new Error('must not spawn CLI for remote host')
    })
    for (const remoteHost of ['relayed-wsl:Ubuntu', 'wsl:Ubuntu', 'ssh:devbox']) {
      const remoteCat = await getAgentCatalog(
        { hostId: remoteHost, workspacePath: '/home/dev/repo' },
        { resolveCli: async () => '/bin/orca', execFile: remoteExec.runner },
      )
      assert.equal(remoteCat.agents.length, 0)
      assert.equal(remoteExec.calls.length, 0)
    }
  })

  test('collects <=2s single-flight concurrency snapshot merging agent list + paginated worker-list with exact dedup & omittedHostIds', async () => {
    let nowMs = 3_000_000
    const { calls, runner } = makeFakeExec((_file, args) => {
      if (args[0] === 'agent' && args[1] === 'list') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              hostScope: { omittedHostIds: ['wsl:Ubuntu-24.04', 'relayed-wsl:Debian'] },
              agents: [
                {
                  orcaSessionId: 'sess-chat-1',
                  kind: 'chat',
                  agent: 'claude',
                  state: 'working',
                  hostId: 'local',
                  paneKey: 'structured-agent-session-sess-chat-1:pane-1',
                },
                {
                  orcaSessionId: 'sess-term-1',
                  kind: 'terminal',
                  agent: 'codex',
                  state: 'working',
                  hostId: 'local',
                  paneKey: 'term-pane-1',
                },
                {
                  orcaSessionId: 'sess-wait-1',
                  kind: 'chat',
                  agent: 'claude',
                  state: 'waiting',
                  hostId: 'local',
                  paneKey: 'structured-agent-session-sess-wait-1:pane-2',
                },
                {
                  orcaSessionId: 'sess-done-1',
                  kind: 'chat',
                  agent: 'claude',
                  state: 'done',
                  hostId: 'local',
                  paneKey: 'structured-agent-session-sess-done-1:pane-3',
                },
                {
                  orcaSessionId: 'sess-remote-1',
                  kind: 'chat',
                  agent: 'claude',
                  state: 'working',
                  hostId: 'paired:studio',
                  paneKey: 'remote-pane',
                },
              ],
            },
          }),
          stderr: '',
        }
      }
      if (args[0] === 'orchestration' && args[1] === 'worker-list') {
        const cursorIdx = args.indexOf('--cursor')
        const cursor = cursorIdx >= 0 ? args[cursorIdx + 1] : null
        if (!cursor) {
          return {
            stdout: JSON.stringify({
              ok: true,
              result: {
                page: { nextCursor: 'page-2' },
                workers: [
                  // Duplicate of sess-chat-1 via structured:<id> -> MUST be deduplicated
                  {
                    dispatchId: 'ctx_dup_chat',
                    workerState: 'starting',
                    hostId: 'local',
                    startOptions: { agent: 'claude' },
                    resource: { endpointIncarnation: 'structured:sess-chat-1' },
                  },
                  // Duplicate of sess-term-1 via paneKey -> MUST be deduplicated
                  {
                    dispatchId: 'ctx_dup_term',
                    workerState: 'starting',
                    hostId: 'local',
                    startOptions: { agent: 'codex' },
                    resource: { paneKey: 'term-pane-1' },
                  },
                  // Unmapped starting worker -> MUST be counted in starting
                  {
                    dispatchId: 'ctx_new_start_1',
                    workerState: 'starting',
                    hostId: 'local',
                    startOptions: { agent: 'claude' },
                    resource: { endpointIncarnation: 'structured:sess-starting-fresh' },
                  },
                ],
              },
            }),
            stderr: '',
          }
        }
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              page: { nextCursor: null },
              workers: [
                {
                  dispatchId: 'ctx_new_start_2',
                  workerState: 'starting',
                  hostId: 'local',
                  startOptions: { agent: 'antigravity' },
                },
              ],
            },
          }),
          stderr: '',
        }
      }
      throw new Error(`Unexpected CLI call: ${args.join(' ')}`)
    })

    const config = {
      routing: {
        concurrency: { countWaitingAsActive: false },
        agentPolicies: { claude: { maxConcurrent: 3 } },
      },
    }

    const [rep1, rep2] = await Promise.all([
      getConcurrencySnapshot({ config }, { now: () => nowMs, resolveCli: async () => '/bin/orca', execFile: runner }),
      getConcurrencySnapshot({ config }, { now: () => nowMs, resolveCli: async () => '/bin/orca', execFile: runner }),
    ])
    assert.equal(calls.length, 3, '1 agent list + 2 paginated worker-list calls')
    assert.deepEqual(rep1.omittedHostIds, ['wsl:Ubuntu-24.04', 'relayed-wsl:Debian'])
    assert.deepEqual(rep1.byAgent.claude, {
      working: 1,
      starting: 1,
      waiting: 1,
      active: 2,
      cap: 3,
      remaining: 1,
    })
    assert.deepEqual(rep1.byAgent.codex, {
      working: 1,
      starting: 0,
      waiting: 0,
      active: 1,
      cap: null,
      remaining: null,
    })
    assert.equal(rep1.byAgent.antigravity?.starting, 1)
    assert.equal(rep2.byAgent.claude?.active, 2)

    // Within <= 2s TTL -> cache hit, 0 extra calls
    nowMs += CONCURRENCY_SNAPSHOT_TTL_MS - 1
    await getConcurrencySnapshot({ config }, { now: () => nowMs, resolveCli: async () => '/bin/orca', execFile: runner })
    assert.equal(calls.length, 3)

    // Invalidate -> forces refresh
    invalidateConcurrencySnapshot()
    await getConcurrencySnapshot({ config }, { now: () => nowMs, resolveCli: async () => '/bin/orca', execFile: runner })
    assert.equal(calls.length, 6)
  })
})

// ---------------------------------------------------------------------------
// 3. session-actions.ts & Dual Error Classifiers
// ---------------------------------------------------------------------------

describe('orca-compat/session-actions & failover classifiers', () => {
  test('classifyOrcaDispatchFailure & classifyPathBPreLaunchFailure enforce uncertain hard halt vs workspace abort vs agent prelaunch advance', () => {
    // 1. Uncertain cases -> halt_uncertain, 0 cooldown
    const uncertainInputs = [
      { parsed: { ok: false, error: { code: 'agent_session_operation_unknown', message: 'unknown' } } },
      { parsed: { ok: false, error: { code: 'outcome_unknown', message: 'unknown' } } },
      { parsed: { ok: false, result: { replayed: true, state: 'failed' }, error: { code: 'not_installed', message: 'x' } } },
      { parsed: { ok: false, result: { worktreeCreateOutcome: 'unknown' }, error: { code: 'invalid_argument', message: 'x' } } },
      { parsed: { ok: false, result: { terminalId: 'term-leftover' }, error: { code: 'invalid_argument', message: 'x' } } },
      { parsed: { ok: false, error: { code: 'invalid_argument', data: { residualResources: ['wt-1'] } } } },
      { err: Object.assign(new Error('timed out'), { killed: true, code: 'ETIMEDOUT' }), parsed: null },
    ]
    for (const sample of uncertainInputs) {
      const cls = classifyOrcaDispatchFailure(sample)
      assert.equal(cls.uncertain, true, `expected uncertain for ${JSON.stringify(sample)}`)
      const dec = classifyPathBPreLaunchFailure(cls)
      assert.equal(dec.action, 'halt_uncertain')
      assert.equal(dec.shouldAdvance, false)
      assert.equal(dec.writeCooldown, false)
    }

    // 2. Workspace abort -> abort_workspace, 0 cooldown
    const wsCls = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'NOT_A_GIT_REPO', message: 'Not a git repo' } },
    })
    assert.equal(wsCls.errorClass, 'pre-launch')
    assert.equal(wsCls.uncertain, false)
    const wsDec = classifyPathBPreLaunchFailure(wsCls)
    assert.equal(wsDec.action, 'abort_workspace')
    assert.equal(wsDec.shouldAdvance, false)
    assert.equal(wsDec.writeCooldown, false)

    // 3. Agent cli_missing / auth -> advance_next_hop + writeCooldown: true
    const cliCls = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'not_installed', message: 'CLI not installed' } },
    })
    const cliDec = classifyPathBPreLaunchFailure(cliCls)
    assert.equal(cliDec.action, 'advance_next_hop')
    assert.equal(cliDec.shouldAdvance, true)
    assert.equal(cliDec.writeCooldown, true)

    const authCls = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'authentication_required', message: 'sign in' } },
    })
    const authDec = classifyPathBPreLaunchFailure(authCls)
    assert.equal(authDec.action, 'advance_next_hop')
    assert.equal(authDec.writeCooldown, true)

    // 4. Agent capability_unsupported -> advance_next_hop + writeCooldown: false
    const capCls = classifyOrcaDispatchFailure({
      parsed: { ok: false, error: { code: 'capability_unsupported', message: 'unsupported' } },
    })
    const capDec = classifyPathBPreLaunchFailure(capCls)
    assert.equal(capDec.action, 'advance_next_hop')
    assert.equal(capDec.shouldAdvance, true)
    assert.equal(capDec.writeCooldown, false)
  })

  test('launchAgent refuses non-local hosts, forces --surface chat for dsh, halts on replayed:true, and uses 30s timeout', async () => {
    const remoteRes = await launchAgent({
      agent: 'claude',
      worktreeSelector: 'path:/repo',
      hostId: 'relayed-wsl:Ubuntu',
    })
    assert.equal(remoteRes.ok, false)
    if (!remoteRes.ok) {
      assert.equal(remoteRes.reason, 'remote_host')
      assert.equal(remoteRes.environmentCapability?.hostKind, 'relayed-wsl')
    }

    const { calls, runner } = makeFakeExec(() => ({
      stdout: JSON.stringify({
        ok: true,
        result: {
          launch: {
            outcome: { kind: 'structured', handle: 'structured-agent-session-abc-123:pane-9' },
          },
        },
      }),
      stderr: '',
    }))
    const dshRes = await launchAgent(
      {
        agent: 'dsh',
        worktreeSelector: 'path:/tmp/repo',
        model: 'deepseek-reasoner',
        effort: 'high',
        prompt: 'Solve #114',
      },
      { resolveCli: async () => '/bin/orca', execFile: runner },
    )
    assert.equal(dshRes.ok, true)
    assert.equal(calls[0]!.options.timeout, ORCA_CLI_TIMEOUT_LAUNCH_MS)
    const surfaceIdx = calls[0]!.args.indexOf('--surface')
    assert.equal(calls[0]!.args[surfaceIdx + 1], 'chat')
    if (dshRes.ok) {
      assert.equal(dshRes.launch.kind, 'chat')
      assert.equal(dshRes.launch.orcaSessionId, 'abc-123')
    }

    // replayed: true must fail closed as uncertain
    const replayExec = makeFakeExec(() => ({
      stdout: JSON.stringify({
        ok: true,
        result: {
          replayed: true,
          launch: { outcome: { kind: 'structured', handle: 'orca_session_id:dup-1' } },
        },
      }),
      stderr: '',
    }))
    const replayRes = await launchAgent(
      { agent: 'claude', worktreeSelector: 'path:/tmp/repo' },
      { resolveCli: async () => '/bin/orca', execFile: replayExec.runner },
    )
    assert.equal(replayRes.ok, false)
    if (!replayRes.ok) {
      assert.equal(replayRes.classification.uncertain, true)
      assert.equal(replayRes.pathBDecision.action, 'halt_uncertain')
    }
  })

  test('createWorktree uses 120s timeout, rejects non-Git dir, attaches references, and supports renameChatTab/sendChat/sendTerminal/references/worktreePs/vmEnvDoctor', async () => {
    const nonGitDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flowdeck-nongit-'))
    try {
      const nonGitRes = await createWorktree({
        name: 'ticket-114',
        parentWorktreePath: nonGitDir,
      })
      assert.equal(nonGitRes.ok, false)
      if (!nonGitRes.ok) {
        assert.equal(nonGitRes.errorCode, 'NOT_A_GIT_REPO')
        assert.equal(nonGitRes.pathBDecision.action, 'abort_workspace')
      }
    } finally {
      await fs.rm(nonGitDir, { recursive: true, force: true })
    }

    const { calls, runner } = makeFakeExec((_file, args) => {
      if (args[0] === 'worktree' && args[1] === 'create') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: { worktree: { id: 'wt-1', path: '/repo-wt', branch: 'ticket-114' } },
          }),
          stderr: '',
        }
      }
      if (args[0] === 'chat' && args[1] === 'rename') {
        return { stdout: JSON.stringify({ ok: true, result: { renamed: true } }), stderr: '' }
      }
      if (args[0] === 'agent' && args[1] === 'send') {
        return { stdout: JSON.stringify({ ok: true, result: { requestId: 'req-1' } }), stderr: '' }
      }
      if (args[0] === 'terminal' && args[1] === 'send') {
        return { stdout: JSON.stringify({ ok: true, result: { sent: true } }), stderr: '' }
      }
      if (args[0] === 'reference' && args[1] === 'add') {
        return { stdout: JSON.stringify({ ok: true, result: { added: true } }), stderr: '' }
      }
      if (args[0] === 'reference' && args[1] === 'list') {
        return { stdout: JSON.stringify({ ok: true, result: { references: [{ url: 'https://github.com/a/b/issues/1' }] } }), stderr: '' }
      }
      if (args[0] === 'worktree' && args[1] === 'ps') {
        return { stdout: JSON.stringify({ ok: true, result: { worktrees: [{ worktreeId: 'wt-1', path: '/repo', hostId: 'local', branch: 'main', displayName: 'main' }] } }), stderr: '' }
      }
      if (args[0] === 'vm' && args[1] === 'env' && args[2] === 'doctor') {
        throw Object.assign(new Error('exit 1'), {
          code: 1,
          stdout: JSON.stringify({
            ok: false,
            checks: [
              { id: 'tool.git', status: 'pass', message: 'git ok' },
              { id: 'disk', status: 'fail', message: 'low space' },
            ],
          }),
        })
      }
      throw new Error(`Unexpected args: ${args.join(' ')}`)
    })

    const wtRes = await createWorktree(
      {
        name: 'ticket-114',
        skipGitCheck: true,
        references: ['https://github.com/mm-zcx/Orca-plugin/issues/114'],
      },
      { resolveCli: async () => '/bin/orca', execFile: runner },
    )
    assert.equal(wtRes.ok, true)
    assert.equal(calls[0]!.options.timeout, ORCA_CLI_TIMEOUT_WORKTREE_MS)
    assert.ok(calls[0]!.args.includes('--reference'))

    assert.equal(stripOrcaSessionPrefix('orca_session_id:uuid-1'), 'uuid-1')
    assert.equal(stripOrcaSessionPrefix('structured-agent-session-uuid-2:pane-3'), 'uuid-2')
    assert.equal(normalizeOrcaSessionArg('uuid-1'), 'orca_session_id:uuid-1')

    const longTitle = 'A'.repeat(60)
    const renameRes = await renameChatTab(
      { orcaSessionId: 'orca_session_id:uuid-1', title: longTitle },
      { resolveCli: async () => '/bin/orca', execFile: runner },
    )
    assert.equal(renameRes.ok, true)
    assert.equal(renameRes.title?.length, 48)
    const renameCall = calls.find((c) => c.args[0] === 'chat' && c.args[1] === 'rename')!
    assert.equal(renameCall.args[renameCall.args.indexOf('--session') + 1], 'uuid-1')

    const chatRes = await sendChatMessage(
      { orcaSessionId: 'uuid-1', text: 'continue', now: true },
      { resolveCli: async () => '/bin/orca', execFile: runner },
    )
    assert.equal(chatRes.ok, true)

    const termRes = await sendTerminalPrompt(
      { terminalId: 'term-1', text: 'echo hi' },
      { resolveCli: async () => '/bin/orca', execFile: runner },
    )
    assert.equal(termRes.ok, true)

    const refAdd = await attachReference(
      { worktreeSelector: 'path:/repo', url: 'https://github.com/mm-zcx/Orca-plugin/issues/114' },
      { resolveCli: async () => '/bin/orca', execFile: runner },
    )
    assert.equal(refAdd.ok, true)

    const refList = await listReferences(
      { worktreeSelector: 'path:/repo' },
      { resolveCli: async () => '/bin/orca', execFile: runner },
    )
    assert.equal(refList.ok, true)
    if (refList.ok) assert.equal(refList.references.length, 1)

    const psRes = await listWorktreePs({ limit: 10 }, { resolveCli: async () => '/bin/orca', execFile: runner })
    assert.equal(psRes.ok, true)
    if (psRes.ok) assert.equal(psRes.worktrees.length, 1)

    const doctorRes = await runVmEnvDoctor({ cwd: '/repo' }, { resolveCli: async () => '/bin/orca', execFile: runner })
    assert.equal(doctorRes.ok, true)
    if (doctorRes.ok) {
      assert.equal(doctorRes.status, 'issues')
      assert.equal(doctorRes.healthy, false)
      assert.equal(doctorRes.checks.length, 2)
    }
  })
})

// ---------------------------------------------------------------------------
// 4. orchestration-observer.ts (Zero --from spoofing)
// ---------------------------------------------------------------------------

describe('orca-compat/orchestration-observer', () => {
  test('all read-only queries and stopWorker/releaseWorker never emit --from and use tiered timeouts', async () => {
    const { calls, runner } = makeFakeExec((_file, args) => {
      assert.ok(!args.includes('--from'), `MUST NEVER pass --from: ${args.join(' ')}`)
      if (args[0] === 'orchestration' && args[1] === 'run-list') {
        return { stdout: JSON.stringify({ ok: true, result: { runs: [{ id: 'run_1' }] } }), stderr: '' }
      }
      if (args[0] === 'orchestration' && args[1] === 'run-show') {
        return { stdout: JSON.stringify({ ok: true, result: { id: 'run_1', objective: 'test' } }), stderr: '' }
      }
      if (args[0] === 'orchestration' && args[1] === 'task-list') {
        return { stdout: JSON.stringify({ ok: true, result: { tasks: [{ id: 'task_1' }] } }), stderr: '' }
      }
      if (args[0] === 'orchestration' && args[1] === 'worker-list') {
        return { stdout: JSON.stringify({ ok: true, result: { workers: [{ dispatchId: 'ctx_1' }], page: { nextCursor: 'cur_2' } } }), stderr: '' }
      }
      if (args[0] === 'orchestration' && args[1] === 'gate-list') {
        return { stdout: JSON.stringify({ ok: true, result: { gates: [{ id: 'gate_1' }] } }), stderr: '' }
      }
      if (args[0] === 'orchestration' && args[1] === 'worker-read') {
        return { stdout: JSON.stringify({ ok: true, result: { entries: [{ role: 'system', text: 'hi' }], nextCursor: null } }), stderr: '' }
      }
      if (args[0] === 'agent' && args[1] === 'read') {
        return { stdout: JSON.stringify({ ok: true, result: { messages: [{ role: 'system', blocks: [] }] } }), stderr: '' }
      }
      if (args[0] === 'orchestration' && args[1] === 'brief') {
        return { stdout: '# Brief Content\nDo work', stderr: '' }
      }
      if (args[0] === 'orchestration' && (args[1] === 'worker-stop' || args[1] === 'worker-release')) {
        return { stdout: JSON.stringify({ ok: true, result: { status: 'ok' } }), stderr: '' }
      }
      throw new Error(`Unexpected args: ${args.join(' ')}`)
    })

    const deps = { resolveCli: async () => '/bin/orca', execFile: runner }
    const runs = await listRuns({}, deps)
    assert.equal(runs.ok, true)
    assert.equal(runs.runs.length, 1)

    assert.equal((await showRun('run_1', deps)).ok, true)
    assert.equal((await listTasks('run_1', deps)).tasks.length, 1)

    const workers = await listWorkers({ runId: 'run_1', full: true }, deps)
    assert.equal(workers.ok, true)
    assert.equal(workers.nextCursor, 'cur_2')

    assert.equal((await listGates('run_1', deps)).gates.length, 1)

    const workerRead = await readWorker({ dispatchId: 'ctx_1', limit: 5 }, deps)
    assert.equal(workerRead.ok, true)
    const workerReadCall = calls.find((c) => c.args[1] === 'worker-read')!
    assert.equal(workerReadCall.options.timeout, ORCA_CLI_TIMEOUT_READ_MS)

    const chatRead = await readStructuredAgentSession({ sessionId: 'orca_session_id:sess-9', limit: 5 }, deps)
    assert.equal(chatRead.ok, true)
    assert.equal(chatRead.sessionId, 'sess-9')

    // Remote structured read refused (zero WSL wakeup)
    const remoteRead = await readStructuredAgentSession({ sessionId: 'sess-9', hostId: 'relayed-wsl:Ubuntu' }, deps)
    assert.equal(remoteRead.ok, false)

    const brief = await getBrief({ dispatchId: 'ctx_1' }, deps)
    assert.equal(brief.ok, true)
    assert.ok(brief.brief.includes('# Brief Content'))

    assert.equal((await stopWorker('ctx_1', deps)).ok, true)
    assert.equal((await releaseWorker('ctx_1', deps)).ok, true)
  })
})

// ---------------------------------------------------------------------------
// 5. orchestration-templates.ts (Cross-hop Surface Fidelity + Pure CLI Compilers)
// ---------------------------------------------------------------------------

describe('orca-compat/orchestration-templates', () => {
  test('evaluateRouteFidelity handles full cross-hop matrix (dsh, opencode/opencode2, claude, antigravity, pi, omp, zcode)', () => {
    const catalog = makeSampleCatalog()

    // dsh: Path A strips --model & --effort; Path B preserves & sets --surface chat
    const dshPathA = evaluateRouteFidelity({
      agent: 'dsh',
      model: 'deepseek-reasoner',
      effort: 'high',
      executionPath: 'worker-start',
      agentCatalog: catalog,
      hopIndex: 1,
    })
    assert.equal(dshPathA.effectiveCliModel, null)
    assert.equal(dshPathA.effectiveCliEffort, null)
    assert.equal(dshPathA.fidelityAdjustments.length, 2)
    assert.equal(dshPathA.fidelityAdjustments[0]!.hopIndex, 1)

    const dshPathB = evaluateRouteFidelity({
      agent: 'dsh',
      model: 'deepseek-reasoner',
      effort: 'high',
      executionPath: 'quick-dispatch',
      agentCatalog: catalog,
    })
    assert.equal(dshPathB.effectiveCliModel, 'deepseek-reasoner')
    assert.equal(dshPathB.effectiveCliEffort, 'high')
    assert.equal(dshPathB.recommendedSurface, 'chat')

    // opencode / opencode2: createsWorktree:true strips; --retry-of reuse (createsWorktree:false) preserves; #variant strips effort
    const ocNewChild = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'anthropic/claude-sonnet-4-5',
      effort: 'high',
      workspaceIsolation: 'new-child',
      createsWorktree: true,
      executionPath: 'worker-start',
      agentCatalog: catalog,
    })
    assert.equal(ocNewChild.effectiveCliModel, null)
    assert.equal(ocNewChild.effectiveCliEffort, null)

    const ocRetryReuse = evaluateRouteFidelity({
      agent: 'opencode2',
      model: 'openai/gpt-5',
      effort: 'high',
      workspaceIsolation: 'new-child',
      createsWorktree: false,
      executionPath: 'worker-start',
      agentCatalog: catalog,
    })
    assert.equal(ocRetryReuse.effectiveCliModel, 'openai/gpt-5')
    assert.equal(ocRetryReuse.effectiveCliEffort, 'high')
    assert.ok(ocRetryReuse.worktreeReuseHint?.includes('createsWorktree=false'))

    const ocVariant = evaluateRouteFidelity({
      agent: 'opencode',
      model: 'anthropic/claude-sonnet-4-5#thinking',
      effort: 'high',
      createsWorktree: false,
      executionPath: 'worker-start',
      agentCatalog: catalog,
    })
    assert.equal(ocVariant.effectiveCliModel, 'anthropic/claude-sonnet-4-5#thinking')
    assert.equal(ocVariant.effectiveCliEffort, null)

    // claude chatEfforts (ultracode): Path A steps down to max; Path B preserves + --surface chat
    const claudePathA = evaluateRouteFidelity({
      agent: 'claude',
      model: 'claude-opus-4-6',
      effort: 'ultracode',
      executionPath: 'worker-start',
      agentCatalog: catalog,
    })
    assert.equal(claudePathA.effectiveCliModel, 'claude-opus-4-6')
    assert.equal(claudePathA.effectiveCliEffort, 'max')
    assert.equal(claudePathA.effortAdjusted, true)

    const claudePathB = evaluateRouteFidelity({
      agent: 'claude',
      model: 'claude-opus-4-6',
      effort: 'ultracode',
      executionPath: 'quick-dispatch',
      agentCatalog: catalog,
    })
    assert.equal(claudePathB.effectiveCliEffort, 'ultracode')
    assert.equal(claudePathB.recommendedSurface, 'chat')

    // antigravity: preserves supported effort; strips effort when effortsKnown === false
    const agyKnown = evaluateRouteFidelity({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'high',
      executionPath: 'worker-start',
      agentCatalog: catalog,
    })
    assert.equal(agyKnown.effectiveCliModel, 'gemini-4-neon')
    assert.equal(agyKnown.effectiveCliEffort, 'high')

    const agyUnknown = evaluateRouteFidelity({
      agent: 'antigravity',
      model: 'gemini-unknown-effort',
      effort: 'high',
      executionPath: 'worker-start',
      agentCatalog: catalog,
    })
    assert.equal(agyUnknown.effectiveCliModel, 'gemini-unknown-effort')
    assert.equal(agyUnknown.effectiveCliEffort, null)
    assert.equal(agyUnknown.fidelityAdjustments[0]!.reason, 'model_efforts_unknown')

    // pi & omp: invalid model stripped along with effort
    const piInvalid = evaluateRouteFidelity({
      agent: 'pi',
      model: 'not-provider-slash-id',
      effort: 'high',
      agentCatalog: catalog,
    })
    assert.equal(piInvalid.effectiveCliModel, null)
    assert.equal(piInvalid.effectiveCliEffort, null)

    const ompInvalid = evaluateRouteFidelity({
      agent: 'omp',
      model: 'nonexistent-model',
      effort: 'medium',
      agentCatalog: catalog,
    })
    assert.equal(ompInvalid.effectiveCliModel, null)
    assert.equal(ompInvalid.effectiveCliEffort, null)

    // zcode: supportsModel === false strips --model & --effort
    const zcodeRes = evaluateRouteFidelity({
      agent: 'zcode',
      model: 'anything',
      effort: 'high',
      agentCatalog: catalog,
    })
    assert.equal(zcodeRes.effectiveCliModel, null)
    assert.equal(zcodeRes.effectiveCliEffort, null)
  })

  test('pure CLI command compilers emit valid run-create, task-create, worker-start, retry, and retry-recreate commands', () => {
    const runCmd = buildRunCreateCommand({ objective: 'FlowDeck Wave 2' })
    assert.deepEqual(runCmd.args, ['orchestration', 'run-create', '--environment', 'local', '--objective', 'FlowDeck Wave 2', '--json'])

    const taskCmd = buildTaskCreateCommand({
      runId: 'run_1',
      taskTitle: '[#114] S2 orca-compat',
      specFile: '/data/plans/p1/specs/114.md',
      dependsOn: ['task_113'],
    })
    assert.ok(taskCmd.args.includes('--task-title'))
    assert.ok(taskCmd.args.includes('--spec-file'))
    assert.ok(taskCmd.args.includes('--deps'))

    // Paired-server worker-start forbids --worktree current -> escalates to new-child --repo
    const remoteStart = buildWorkerStartCommand({
      agent: 'claude',
      taskId: 'task_114',
      workspaceIsolation: 'current',
      targetServer: 'studio-mac',
      repoId: 'repo_42',
    })
    assert.ok(remoteStart.args.includes('--on'))
    assert.equal(remoteStart.args[remoteStart.args.indexOf('--worktree') + 1], 'new-child')
    assert.equal(remoteStart.args[remoteStart.args.indexOf('--repo') + 1], 'id:repo_42')

    // Local retry omits --worktree / --spec-file / --name / --repo so Orca reuses worktree
    const localRetry = buildRetryCommand({
      agent: 'antigravity',
      model: 'gemini-4-neon',
      effort: 'high',
      taskId: 'task_114',
      retryOf: 'ctx_failed',
    })
    assert.ok(localRetry.args.includes('--retry-of'))
    assert.ok(!localRetry.args.includes('--worktree'))
    assert.ok(!localRetry.args.includes('--spec-file'))
    assert.ok(localRetry.args.includes('--model'))

    // Remote paired-server retry strips --model/--effort
    const remoteRetry = buildRetryCommand({
      agent: 'claude',
      model: 'claude-opus-4-6',
      effort: 'high',
      taskId: 'task_114',
      retryOf: 'ctx_failed',
      targetServer: 'studio-mac',
    })
    assert.ok(remoteRetry.args.includes('--on'))
    assert.ok(!remoteRetry.args.includes('--model'))
    assert.ok(!remoteRetry.args.includes('--effort'))

    // Recreate worktree retry for opencode strips --model/--effort
    const ocRecreate = buildRetryRecreateWorktreeCommand({
      agent: 'opencode',
      model: 'anthropic/claude-sonnet-4-5',
      effort: 'high',
      taskId: 'task_114',
      retryOf: 'ctx_failed',
    })
    assert.equal(ocRecreate.args[ocRecreate.args.indexOf('--worktree') + 1], 'new-child')
    assert.ok(!ocRecreate.args.includes('--model'))
    assert.ok(!ocRecreate.args.includes('--effort'))
  })
})

// ---------------------------------------------------------------------------
// 6. Static Sole `node:child_process` Boundary Audit
// ---------------------------------------------------------------------------

describe('orca-compat: sole node:child_process boundary audit', () => {
  test('only plugins/flowdeck/src/orca-compat/cli-transport.ts imports node:child_process across plugins/flowdeck/src/', async () => {
    const testsDir = path.dirname(fileURLToPath(import.meta.url))
    const srcRoot = path.resolve(testsDir, '..')
    const offenders: string[] = []

    const walk = async (dir: string): Promise<void> => {
      const entries = await fs.readdir(dir, { withFileTypes: true })
      for (const entry of entries) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === '__tests__') continue
          await walk(full)
        } else if (entry.isFile() && /\.(ts|mts|js|mjs)$/.test(entry.name)) {
          const content = await fs.readFile(full, 'utf8')
          if (/from\s+['"](?:node:)?child_process['"]|require\(\s*['"](?:node:)?child_process['"]\s*\)/.test(content)) {
            const rel = path.relative(srcRoot, full).replace(/\\/g, '/')
            if (rel !== 'orca-compat/cli-transport.ts') {
              offenders.push(rel)
            }
          }
        }
      }
    }

    await walk(srcRoot)
    assert.deepEqual(offenders, [], `Unexpected child_process imports outside orca-compat/cli-transport.ts: ${offenders.join(', ')}`)
  })
})
