import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, assert, beforeEach, describe, test } from 'orca/testing';
import {
  CMD_UNSAFE_RE,
  ORCA_CLI_CACHE_TTL_MS,
  ORCA_CLI_TIMEOUT_MS,
  POSIX_ARGV_TEXT_LIMIT_BYTES,
  WINDOWS_ARGV_TEXT_LIMIT_BYTES,
  checkCliTextGuard,
  invalidateOrcaCliCache,
  launchAgentViaCli,
  listOrcaCliCandidates,
  normalizeOrcaSessionArg,
  renameChatTabViaCli,
  resolveOrcaCliPath,
  runVmEnvDoctorViaCli,
  sanitizeCliErrorText,
  sendChatMessageViaCli,
  sendTerminalPromptViaCli,
  stripOrcaSessionPrefix,
  summarizeVmEnvDoctor,
  type ExecFileOptionsLike,
  type ExecFileRunner,
} from '../orca-cli.ts';

interface RecordedExec {
  readonly file: string;
  readonly args: readonly string[];
  readonly options: ExecFileOptionsLike;
}

function makeFakeExec(
  impl: (file: string, args: readonly string[], options: ExecFileOptionsLike) => Promise<{ stdout: string; stderr: string }> | { stdout: string; stderr: string },
): { readonly calls: RecordedExec[]; readonly runner: ExecFileRunner } {
  const calls: RecordedExec[] = [];
  const runner: ExecFileRunner = async (file, args, options) => {
    calls.push({ file, args: [...args], options: { ...options } });
    return impl(file, args, options);
  };
  return { calls, runner };
}

beforeEach(() => {
  invalidateOrcaCliCache();
});

afterEach(() => {
  invalidateOrcaCliCache();
});

describe('orca-cli: CLI path resolution & 10-minute cache (§4.3)', () => {
  test('honors ORCA_CLI_COMMAND, ORCA_DEV_REPO_ROOT, PATH, and bundled platform candidates on macOS/Linux/Windows', async () => {
    assert.equal(
      await resolveOrcaCliPath({
        env: { ORCA_CLI_COMMAND: ' /custom/bin/orca ' },
        platform: 'darwin',
        bypassCache: true,
      }),
      '/custom/bin/orca',
    );

    const devFound = await resolveOrcaCliPath({
      env: { ORCA_DEV_REPO_ROOT: '/repo', PATH: '/opt/dev/bin:/usr/bin' },
      platform: 'darwin',
      checkExecutable: async (p) => p === '/opt/dev/bin/orca-dev',
      bypassCache: true,
    });
    assert.equal(devFound, '/opt/dev/bin/orca-dev');

    // macOS bundled candidate when not in PATH
    const macBundled = await resolveOrcaCliPath({
      env: { PATH: '/usr/bin' },
      platform: 'darwin',
      homedir: '/Users/tester',
      checkExecutable: async (p) => p === '/Applications/Orca.app/Contents/Resources/cli/orca',
      bypassCache: true,
    });
    assert.equal(macBundled, '/Applications/Orca.app/Contents/Resources/cli/orca');

    // Linux bundled candidate
    const linuxBundled = await resolveOrcaCliPath({
      env: { PATH: '/bin' },
      platform: 'linux',
      homedir: '/home/tester',
      checkExecutable: async (p) => p === '/home/tester/.local/bin/orca-ide',
      bypassCache: true,
    });
    assert.equal(linuxBundled, '/home/tester/.local/bin/orca-ide');

    // Windows bundled candidate
    const winCandidates = listOrcaCliCandidates({
      env: {
        PATH: 'C:\\Windows\\System32',
        LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
        PROGRAMFILES: 'C:\\Program Files',
      },
      platform: 'win32',
      homedir: 'C:\\Users\\tester',
    });
    assert.ok(winCandidates.includes('C:\\Users\\tester\\AppData\\Local\\Programs\\Orca\\resources\\cli\\orca.cmd'));
    assert.ok(winCandidates.includes('C:\\Program Files\\Orca\\resources\\cli\\orca.cmd'));

    // Fallback bare command when no executable matches
    assert.equal(
      await resolveOrcaCliPath({ env: { PATH: '' }, platform: 'darwin', checkExecutable: async () => false, bypassCache: true }),
      'orca',
    );
    assert.equal(
      await resolveOrcaCliPath({ env: { PATH: '' }, platform: 'linux', checkExecutable: async () => false, bypassCache: true }),
      'orca-ide',
    );
    assert.equal(
      await resolveOrcaCliPath({ env: { PATH: '' }, platform: 'win32', checkExecutable: async () => false, bypassCache: true }),
      'orca.cmd',
    );
  });

  test('caches resolved CLI path for 10 minutes (600,000 ms) and invalidates cache on ENOENT so next call retries', async () => {
    let clock = 1_000_000;
    let probeCount = 0;
    let availablePath = '/opt/first/orca';

    const checkExecutable = async (candidate: string): Promise<boolean> => {
      probeCount += 1;
      return candidate === availablePath;
    };
    const env = { PATH: '/opt/first:/opt/second' };

    const first = await resolveOrcaCliPath({ env, platform: 'darwin', now: () => clock, checkExecutable });
    assert.equal(first, '/opt/first/orca');
    const probesAfterFirst = probeCount;

    // Within 10 min TTL: returns cached path with zero new filesystem probes
    clock += ORCA_CLI_CACHE_TTL_MS - 1;
    const second = await resolveOrcaCliPath({ env, platform: 'darwin', now: () => clock, checkExecutable });
    assert.equal(second, '/opt/first/orca');
    assert.equal(probeCount, probesAfterFirst);

    // ENOENT during sendTerminalPromptViaCli invalidates cache immediately so next call re-probes and succeeds
    availablePath = '/opt/second/orca';
    const { calls, runner } = makeFakeExec((file) => {
      if (file === '/opt/first/orca') {
        throw Object.assign(new Error('spawn /opt/first/orca ENOENT'), { code: 'ENOENT' });
      }
      return { stdout: JSON.stringify({ ok: true, terminalId: 'term-1' }), stderr: '' };
    });

    const failed = await sendTerminalPromptViaCli(
      { terminalId: 'term-1', text: 'line 1\nline 2', hostId: 'local' },
      { env, platform: 'darwin', now: () => clock, checkExecutable, execFile: runner },
    );
    assert.equal(failed.ok, false);
    if (!failed.ok) {
      assert.equal(failed.code, 'relay_failed');
      assert.equal(failed.reason, 'enoent');
    }

    const retried = await sendTerminalPromptViaCli(
      { terminalId: 'term-1', text: 'line 1\nline 2', hostId: 'local' },
      { env, platform: 'darwin', now: () => clock, checkExecutable, execFile: runner },
    );
    assert.equal(retried.ok, true);
    if (retried.ok) {
      assert.equal(retried.cliPath, '/opt/second/orca');
    }
    assert.equal(calls.length, 2);
    assert.equal(calls[0]?.file, '/opt/first/orca');
    assert.equal(calls[1]?.file, '/opt/second/orca');

    // Past 10 min TTL: cache expires naturally
    const probesBeforeExpiry = probeCount;
    clock += ORCA_CLI_CACHE_TTL_MS + 1;
    await resolveOrcaCliPath({ env, platform: 'darwin', now: () => clock, checkExecutable });
    assert.ok(probeCount > probesBeforeExpiry, 'cache must expire after 600,000 ms');
  });
});

describe('orca-cli: sendTerminalPromptViaCli guardrails (M3 / M4 / M5 / Windows)', () => {
  test('invokes exact argv with shell: false and timeout: 20_000 and validates JSON receipt', async () => {
    const { calls, runner } = makeFakeExec(() => ({
      stdout: JSON.stringify({ ok: true, terminalId: 'term-42', sent: true }),
      stderr: '',
    }));

    const res = await sendTerminalPromptViaCli(
      { terminalId: 'term-42', text: 'Line 1\nLine 2\n中文', hostId: 'local' },
      { platform: 'darwin', resolveCli: async () => '/usr/local/bin/orca', execFile: runner },
    );
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.cliPath, '/usr/local/bin/orca');
      assert.equal(res.receipt.ok, true);
    }
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.file, '/usr/local/bin/orca');
    assert.deepEqual(calls[0]?.args, [
      'terminal',
      'send',
      '--terminal',
      'term-42',
      '--text',
      'Line 1\nLine 2\n中文',
      '--enter',
      '--json',
    ]);
    assert.equal(calls[0]?.options.shell, false);
    assert.equal(calls[0]?.options.timeout, ORCA_CLI_TIMEOUT_MS);
  });

  test('kills M5: skips remote host (ssh-1 / wsl:ubuntu) immediately with zero execFile calls', async () => {
    const { calls, runner } = makeFakeExec(() => ({ stdout: '{"ok":true}', stderr: '' }));

    for (const hostId of ['ssh-1', 'ssh:prod', 'wsl:ubuntu', 'docker:dev']) {
      const res = await sendTerminalPromptViaCli(
        { terminalId: 'term-1', text: 'Line 1\nLine 2', hostId },
        { platform: 'darwin', resolveCli: async () => '/usr/local/bin/orca', execFile: runner },
      );
      assert.equal(res.ok, false);
      if (!res.ok) {
        assert.equal(res.code, 'relay_failed');
        assert.equal(res.reason, 'remote_host');
      }
    }
    assert.equal(calls.length, 0, 'M5: remote host must never invoke execFile');
  });

  test('kills M3: rejects 70 KiB UTF-8 payload (and >64 KiB POSIX) before execFile with zero execFile calls', async () => {
    const { calls, runner } = makeFakeExec(() => ({ stdout: '{"ok":true}', stderr: '' }));
    const payload70KiB = 'x'.repeat(70 * 1024);

    assert.equal(checkCliTextGuard('a'.repeat(POSIX_ARGV_TEXT_LIMIT_BYTES), { platform: 'darwin' }).ok, true);
    assert.equal(checkCliTextGuard('a'.repeat(POSIX_ARGV_TEXT_LIMIT_BYTES + 1), { platform: 'darwin' }).ok, false);
    // Multi-byte UTF-8 check: 22,000 CJK chars = 66,000 bytes > 65,536 bytes even though string.length < 65,536
    assert.equal(checkCliTextGuard('中'.repeat(22_000), { platform: 'darwin' }).ok, false);

    const res = await sendTerminalPromptViaCli(
      { terminalId: 'term-1', text: payload70KiB, hostId: null },
      { platform: 'darwin', resolveCli: async () => '/usr/local/bin/orca', execFile: runner },
    );
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.code, 'relay_failed');
      assert.equal(res.reason, 'argv_too_large');
    }
    assert.equal(calls.length, 0, 'M3: >64 KiB payload must make zero execFile calls');
  });

  test('enforces Windows 16 KiB limit and CMD_UNSAFE_RE for .cmd wrapper, with safe cmd.exe quoting for valid prompts', async () => {
    const { calls, runner } = makeFakeExec(() => ({ stdout: '{"ok":true}', stderr: '' }));

    // 16 KiB boundary
    assert.equal(checkCliTextGuard('a'.repeat(WINDOWS_ARGV_TEXT_LIMIT_BYTES), { platform: 'win32', cliPath: 'orca.cmd' }).ok, true);
    assert.equal(checkCliTextGuard('a'.repeat(WINDOWS_ARGV_TEXT_LIMIT_BYTES + 1), { platform: 'win32', cliPath: 'orca.cmd' }).ok, false);

    // CMD_UNSAFE_RE rejects %, !, \r, \n, \0 for .cmd with ZERO execFile calls
    for (const unsafe of ['echo %PATH%', 'hello !WORLD!', 'line 1\nline 2', 'line 1\rline 2', 'null\0byte']) {
      assert.equal(CMD_UNSAFE_RE.test(unsafe), true);
      const blocked = await sendTerminalPromptViaCli(
        { terminalId: 'term-1', text: unsafe, hostId: 'local' },
        { platform: 'win32', resolveCli: async () => 'C:\\Orca\\orca.cmd', execFile: runner },
      );
      assert.equal(blocked.ok, false);
      if (!blocked.ok) {
        assert.equal(blocked.code, 'relay_failed');
        assert.equal(blocked.reason, 'cmd_unsafe');
      }
    }
    assert.equal(calls.length, 0, 'unsafe cmd.exe args must make zero execFile calls');

    // Safe short guidance on Windows .cmd uses cmd.exe /d /s /c with shell: false & windowsVerbatimArguments: true
    const okWin = await sendTerminalPromptViaCli(
      { terminalId: 'term-1', text: 'Please read C:\\data\\prompts\\1.md and follow it.', hostId: 'local' },
      {
        platform: 'win32',
        env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' },
        resolveCli: async () => 'C:\\Orca\\orca.cmd',
        execFile: runner,
      },
    );
    assert.equal(okWin.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0]?.file, 'C:\\Windows\\System32\\cmd.exe');
    assert.equal(calls[0]?.args[0], '/d');
    assert.equal(calls[0]?.args[1], '/s');
    assert.equal(calls[0]?.args[2], '/c');
    assert.equal(calls[0]?.options.shell, false);
    assert.equal(calls[0]?.options.windowsVerbatimArguments, true);
    assert.equal(calls[0]?.options.timeout, ORCA_CLI_TIMEOUT_MS);
  });

  test('kills M4: non-zero exit, timeout, malformed JSON, empty stdout, or ok:false receipt all fail-closed as relay_failed', async () => {
    const cases: ReadonlyArray<{
      readonly label: string;
      readonly expectedReason: string;
      readonly impl: () => { stdout: string; stderr: string };
    }> = [
      {
        label: 'non-zero exit',
        expectedReason: 'non_zero_exit',
        impl: () => {
          throw Object.assign(new Error('exit 1'), { code: 1, stderr: 'terminal not found' });
        },
      },
      {
        label: 'timeout',
        expectedReason: 'timeout',
        impl: () => {
          throw Object.assign(new Error('timed out'), { killed: true, signal: 'SIGTERM' });
        },
      },
      {
        label: 'malformed JSON stdout',
        expectedReason: 'invalid_receipt',
        impl: () => ({ stdout: 'sent ok (not json)', stderr: '' }),
      },
      {
        label: 'empty stdout',
        expectedReason: 'invalid_receipt',
        impl: () => ({ stdout: '   ', stderr: '' }),
      },
      {
        label: 'JSON array receipt',
        expectedReason: 'invalid_receipt',
        impl: () => ({ stdout: '[1,2,3]', stderr: '' }),
      },
      {
        label: 'JSON receipt ok:false',
        expectedReason: 'invalid_receipt',
        impl: () => ({ stdout: JSON.stringify({ ok: false, error: 'busy' }), stderr: '' }),
      },
    ];

    for (const item of cases) {
      const { runner } = makeFakeExec(item.impl);
      const res = await sendTerminalPromptViaCli(
        { terminalId: 'term-1', text: 'Line 1\nLine 2', hostId: 'local' },
        { platform: 'darwin', resolveCli: async () => '/usr/local/bin/orca', execFile: runner },
      );
      assert.equal(res.ok, false, item.label);
      if (!res.ok) {
        assert.equal(res.code, 'relay_failed', item.label);
        assert.equal(res.reason, item.expectedReason, item.label);
      }
    }
  });
});

describe('static CLI boundary gate (§3.3 / §4.3 / §10 L1)', () => {
  test('orca-cli.ts is the ONLY file under plugins/mattpocock-deck/src importing child_process; zero commands.run, zero orca plugin open, zero team-agent-router imports', async () => {
    const srcRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
    const entries = await fs.readdir(srcRoot, { withFileTypes: true });
    const sourceFiles = entries
      .filter((entry) => entry.isFile() && /\.(ts|tsx|js|mjs|cjs)$/.test(entry.name))
      .map((entry) => entry.name)
      .sort();

    assert.ok(sourceFiles.includes('orca-cli.ts'), 'orca-cli.ts must exist under plugins/mattpocock-deck/src/');

    const stripComments = (src: string): string =>
      src
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/(^|[^:\\])\/\/.*$/gm, '$1');

    const childProcessImporters: string[] = [];
    const forbiddenHits: string[] = [];

    for (const fileName of sourceFiles) {
      const raw = await fs.readFile(path.join(srcRoot, fileName), 'utf8');
      const code = stripComments(raw);

      if (/from\s+['"](?:node:)?child_process['"]|require\(\s*['"](?:node:)?child_process['"]\s*\)/.test(code)) {
        childProcessImporters.push(fileName);
      }
      if (/team-agent-router/.test(code)) {
        forbiddenHits.push(`${fileName}: cross-plugin reference to team-agent-router`);
      }
      if (/['"`]commands\.run['"`]|\bcommands\.run\s*\(/.test(code) && fileName !== 'desktop-actions.ts') {
        forbiddenHits.push(`${fileName}: forbidden commands.run invocation outside desktop-actions.ts`);
      }
      if (fileName === 'orca-cli.ts' && /['"`]--from['"`]/.test(code)) {
        forbiddenHits.push(`${fileName}: forbidden --from forgery in CLI wrapper`);
      }
      if (/orca\s+plugin\s+open/.test(code) || /['"`]plugin['"`]\s*,\s*['"`]open['"`]/.test(code)) {
        forbiddenHits.push(`${fileName}: forbidden orca plugin open invocation`);
      }
      if (/project\.setHidden|sidebar\.right\.toggle/.test(code)) {
        forbiddenHits.push(`${fileName}: forbidden host command`);
      }
      if (fileName !== 'orca-cli.ts' && /\b(execFile|execFileSync|spawn|spawnSync)\s*\(/.test(code)) {
        forbiddenHits.push(`${fileName}: direct subprocess spawn outside orca-cli.ts`);
      }
    }

    assert.deepEqual(childProcessImporters, ['orca-cli.ts'], 'only orca-cli.ts may import child_process');
    assert.deepEqual(forbiddenHits, [], `static CLI boundary violations:\n${forbiddenHits.join('\n')}`);
  });
});

describe('Fix-1 (#35): Chat handle UUID normalization, rename flags, surface guard, error scrubbing & vmDoctor', () => {
  test('A1/A2/O1/O2: strips structured-agent-session- and paneKey suffix to pure UUID for agent send & chat rename', async () => {
    const pureUuid = '11111111-2222-3333-4444-555555555555';
    assert.equal(stripOrcaSessionPrefix(`orca_session_id:structured-agent-session-${pureUuid}`), pureUuid);
    assert.equal(stripOrcaSessionPrefix(`structured-agent-session-${pureUuid}:aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee`), pureUuid);
    assert.equal(normalizeOrcaSessionArg(`structured-agent-session-${pureUuid}`), `orca_session_id:${pureUuid}`);

    const { calls, runner } = makeFakeExec((_file, args) => {
      if (args[0] === 'agent' && args[1] === 'launch') {
        return {
          stdout: JSON.stringify({
            ok: true,
            result: {
              launch: {
                outcome: {
                  kind: 'structured',
                  handle: `orca_session_id:structured-agent-session-${pureUuid}`,
                },
              },
            },
          }),
          stderr: '',
        };
      }
      return { stdout: JSON.stringify({ ok: true, result: { requestId: 'req-1' } }), stderr: '' };
    });
    const cliDeps = { platform: 'darwin' as const, resolveCli: async () => '/usr/local/bin/orca', execFile: runner };

    const launched = await launchAgentViaCli(
      { agent: 'claude', worktreeSelector: 'path:/tmp/repo', prompt: 'hi', surface: 'chat', focus: true },
      cliDeps,
    );
    assert.equal(launched.ok, true);
    if (launched.ok) {
      assert.equal(launched.launch.kind, 'chat');
      assert.equal(launched.launch.orcaSessionId, pureUuid);
    }

    const renamed = await renameChatTabViaCli(
      { orcaSessionId: `structured-agent-session-${pureUuid}`, title: '#42 Fix handles' },
      cliDeps,
    );
    assert.equal(renamed.ok, true);
    assert.deepEqual(calls[1]?.args, [
      'chat',
      'rename',
      '--session',
      pureUuid,
      '--name',
      '#42 Fix handles',
      '--json',
    ]);

    const sent = await sendChatMessageViaCli(
      { orcaSessionId: `structured-agent-session-${pureUuid}`, text: 'follow up' },
      cliDeps,
    );
    assert.equal(sent.ok, true);
    assert.deepEqual(calls[2]?.args, ['agent', 'send', `orca_session_id:${pureUuid}`, 'follow up', '--json']);
  });

  test('B1: explicit surface:"chat" rejects silent terminal fallback with surface_mismatch', async () => {
    const { runner } = makeFakeExec(() => ({
      stdout: JSON.stringify({
        ok: true,
        result: {
          launch: {
            outcome: { kind: 'terminal', handle: 'term_fallback_1' },
          },
        },
      }),
      stderr: '',
    }));
    const res = await launchAgentViaCli(
      { agent: 'codex', worktreeSelector: 'path:/tmp/repo', prompt: 'hello', surface: 'chat' },
      { platform: 'darwin', resolveCli: async () => '/usr/local/bin/orca', execFile: runner },
    );
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.reason, 'surface_mismatch');
    }
  });

  test('C1/O3: sanitizes CLI errors so raw argv, --prompt text, and session handles never leak', async () => {
    const secretPrompt = 'TOP_SECRET_PROMPT_BODY';
    const rawHandle = 'orca_session_id:structured-agent-session-11111111-2222-3333-4444-555555555555';
    const cleaned = sanitizeCliErrorText(
      `Command failed: /Applications/Orca.app/bin/orca agent launch --prompt ${secretPrompt}\nAgent failed for ${rawHandle}`,
    );
    assert.equal(cleaned.includes('Command failed:'), false);
    assert.equal(cleaned.includes(secretPrompt), false);
    assert.equal(cleaned.includes('11111111-2222'), false);
    assert.ok(cleaned.includes('orca_session_id:<redacted>'));

    const { runner } = makeFakeExec(() => {
      throw Object.assign(
        new Error(`Command failed: /usr/local/bin/orca agent launch --agent claude --prompt ${secretPrompt}`),
        { code: 1, stderr: '' },
      );
    });
    const res = await launchAgentViaCli(
      { agent: 'claude', worktreeSelector: 'path:/tmp/repo', prompt: secretPrompt, surface: 'chat' },
      { platform: 'darwin', resolveCli: async () => '/usr/local/bin/orca', execFile: runner },
    );
    assert.equal(res.ok, false);
    if (!res.ok) {
      assert.equal(res.message.includes('Command failed:'), false);
      assert.equal(res.message.includes(secretPrompt), false);
    }
  });

  test('F3: runVmEnvDoctorViaCli passes --path <cwd>, preserves checks[] on exit code 1, and summarizes warn/fail', async () => {
    const { calls, runner } = makeFakeExec(() => {
      const payload = JSON.stringify({
        worktreePath: '/tmp/repo-x',
        ok: false,
        checks: [
          { id: 'tool.git', status: 'pass', message: 'git is installed.' },
          { id: 'setup.script', status: 'warn', message: 'orca.yaml has no setup script.', remediation: 'Add scripts.setup' },
          { id: 'git.push', status: 'fail', message: 'Push denied.', remediation: 'Run gh auth login' },
        ],
      });
      throw Object.assign(new Error('Command failed: orca vm env doctor --json'), { code: 1, stdout: payload, stderr: '' });
    });

    const res = await runVmEnvDoctorViaCli(
      { cwd: '/tmp/repo-x', hostId: 'local' },
      { platform: 'darwin', resolveCli: async () => '/usr/local/bin/orca', execFile: runner },
    );
    assert.equal(res.ok, true);
    assert.deepEqual(calls[0]?.args, ['vm', 'env', 'doctor', '--path', '/tmp/repo-x', '--json']);
    if (res.ok) {
      const summary = summarizeVmEnvDoctor(res.result);
      assert.equal(summary.healthy, false);
      assert.equal(summary.status, 'issues');
      assert.equal(summary.checks.length, 3);
      assert.ok(summary.summary.includes('1 项异常'));
      assert.ok(summary.summary.includes('1 项提醒'));
    }
  });
});
