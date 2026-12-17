/**
 * orca-cli.ts —— 受控本地 T3b 中继（Spec §3.3 / §4.2 / §4.3 / AUD-02）
 *
 * 严格边界：
 *   - 零跨插件导入（独立实现 CLI 路径解析、10 分钟缓存与 Windows `.cmd` 护栏，遵循 ADR-0001）；
 *   - 仅限本机宿主（`hostId == null || hostId === 'local'`），远端一律 fail-closed 返回 `remote_host`；
 *   - 强制 UTF-8 字节阈值（POSIX `≤ 65,536 B`，Windows `≤ 16,384 B` + `CMD_UNSAFE_RE`），超限拒绝原始 argv；
 *   - 仅调用 `orca terminal send --terminal <id> --text <prompt> --enter --json`（`shell: false`，`timeout: 20_000`）；
 *   - 必须校验退出码 `0` 与有效 JSON 回执，任何异常 fail-closed 返回 `code: 'relay_failed'`，绝不回退 `terminal.sendText`。
 */
import { execFile as nodeExecFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

export const ORCA_CLI_CACHE_TTL_MS = 10 * 60 * 1000;
export const ORCA_CLI_TIMEOUT_MS = 20_000;
export const POSIX_ARGV_TEXT_LIMIT_BYTES = 65_536;
export const WINDOWS_ARGV_TEXT_LIMIT_BYTES = 16_384;
export const WINDOWS_BATCH_RE = /\.(cmd|bat)$/i;
// cmd.exe expands %VAR% even inside quotes, and a shim may enable delayed expansion for !
export const CMD_UNSAFE_RE = /[%!\r\n\0]/;

const MAX_BUFFER_BYTES = 1024 * 1024;

export interface ExecFileOptionsLike {
  readonly shell: false;
  readonly timeout: number;
  readonly maxBuffer?: number;
  readonly windowsVerbatimArguments?: boolean;
}

export interface ExecFileOutput {
  readonly stdout: string;
  readonly stderr: string;
}

export type ExecFileRunner = (
  file: string,
  args: readonly string[],
  options: ExecFileOptionsLike,
) => Promise<ExecFileOutput>;

export type CliTextGuardResult =
  | { readonly ok: true; readonly bytes: number; readonly limit: number }
  | {
      readonly ok: false;
      readonly reason: 'argv_too_large' | 'cmd_unsafe';
      readonly bytes: number;
      readonly limit: number;
      readonly message: string;
    };

export type RelayFailureReason =
  | 'remote_host'
  | 'invalid_params'
  | 'cli_not_found'
  | 'argv_too_large'
  | 'cmd_unsafe'
  | 'enoent'
  | 'timeout'
  | 'non_zero_exit'
  | 'invalid_receipt';

export type SendTerminalPromptResult =
  | {
      readonly ok: true;
      readonly cliPath: string;
      readonly receipt: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      readonly code: 'relay_failed';
      readonly reason: RelayFailureReason;
      readonly message: string;
      readonly exitCode?: number | string | null;
    };

export interface ResolveOrcaCliDeps {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform | string;
  readonly homedir?: string;
  readonly now?: () => number;
  readonly checkExecutable?: (candidatePath: string) => Promise<boolean>;
  readonly bypassCache?: boolean;
}

export interface SendTerminalPromptDeps extends ResolveOrcaCliDeps {
  readonly execFile?: ExecFileRunner;
  readonly resolveCli?: (deps?: ResolveOrcaCliDeps) => Promise<string | null>;
  readonly invalidateCache?: () => void;
  readonly timeoutMs?: number;
}

export interface SendTerminalPromptParams {
  readonly terminalId: string;
  readonly text: string;
  readonly hostId?: string | null;
}

interface CliPathCacheEntry {
  readonly cliPath: string;
  readonly expiresAt: number;
  readonly key: string;
}

let cachedCli: CliPathCacheEntry | null = null;

/** 清空 CLI 路径 10 分钟缓存（遇 ENOENT 时自动触发，便于下次调用重新探测）。 */
export function invalidateOrcaCliCache(): void {
  cachedCli = null;
}

export function isLocalHostId(hostId: string | null | undefined): boolean {
  return hostId === undefined || hostId === null || hostId === 'local';
}

export function argvTextLimitBytes(platform: NodeJS.Platform | string = process.platform): number {
  return platform === 'win32' ? WINDOWS_ARGV_TEXT_LIMIT_BYTES : POSIX_ARGV_TEXT_LIMIT_BYTES;
}

/**
 * 校验 `--text` 载荷的 UTF-8 字节长度（POSIX ≤ 64 KiB，Windows ≤ 16 KiB）及 Windows `.cmd` 元字符护栏。
 * 超出时调用方应原子落盘 `<dataDir>/prompts/<ts>-<rand8>.md` 并改发短指引，绝不传超大原始 argv。
 */
export function checkCliTextGuard(
  text: string,
  opts?: { readonly platform?: NodeJS.Platform | string; readonly cliPath?: string | null },
): CliTextGuardResult {
  const platform = opts?.platform ?? process.platform;
  const bytes = Buffer.byteLength(text, 'utf8');
  const limit = argvTextLimitBytes(platform);
  if (bytes > limit) {
    return {
      ok: false,
      reason: 'argv_too_large',
      bytes,
      limit,
      message: `提示词 UTF-8 长度（${bytes} B）超过 CLI 安全阈值（${limit} B）`,
    };
  }
  const effectiveCli = opts?.cliPath ?? (platform === 'win32' ? 'orca.cmd' : 'orca');
  if (platform === 'win32' && WINDOWS_BATCH_RE.test(effectiveCli) && CMD_UNSAFE_RE.test(text)) {
    return {
      ok: false,
      reason: 'cmd_unsafe',
      bytes,
      limit,
      message: `提示词包含 Windows cmd.exe 不安全字符（% / ! / 换行 / NUL），禁止经 ${effectiveCli} 直接传参`,
    };
  }
  return { ok: true, bytes, limit };
}

function defaultCommandName(platform: NodeJS.Platform | string, env: NodeJS.ProcessEnv): string {
  if (typeof env.ORCA_DEV_REPO_ROOT === 'string' && env.ORCA_DEV_REPO_ROOT.trim() !== '') {
    return 'orca-dev';
  }
  if (platform === 'linux') return 'orca-ide';
  if (platform === 'win32') return 'orca.cmd';
  return 'orca';
}

function pathDirsFromEnv(env: NodeJS.ProcessEnv, platform: NodeJS.Platform | string): string[] {
  const raw = platform === 'win32' ? (env.PATH ?? env.Path ?? '') : (env.PATH ?? '');
  if (!raw) return [];
  const sep = platform === 'win32' ? ';' : ':';
  return raw
    .split(sep)
    .map((entry) => entry.trim().replace(/^"(.*)"$/, '$1'))
    .filter((entry) => entry.length > 0);
}

/** 列出按优先级排列的 Orca CLI 候选绝对路径（PATH + macOS / Linux / Windows 内置路径）。 */
export function listOrcaCliCandidates(opts?: {
  readonly env?: NodeJS.ProcessEnv;
  readonly platform?: NodeJS.Platform | string;
  readonly homedir?: string;
}): string[] {
  const env = opts?.env ?? process.env;
  const platform = opts?.platform ?? process.platform;
  const home = opts?.homedir ?? os.homedir();
  const join = platform === 'win32' ? path.win32.join : path.posix.join;

  const seen = new Set<string>();
  const out: string[] = [];
  const add = (candidate: string): void => {
    const clean = candidate.trim();
    if (!clean || seen.has(clean)) return;
    seen.add(clean);
    out.push(clean);
  };

  const hasDevRoot = typeof env.ORCA_DEV_REPO_ROOT === 'string' && env.ORCA_DEV_REPO_ROOT.trim() !== '';
  const pathNames = hasDevRoot
    ? (platform === 'win32' ? ['orca-dev.cmd', 'orca-dev.exe', 'orca-dev'] : ['orca-dev'])
    : platform === 'win32'
      ? ['orca.cmd', 'orca.exe', 'orca']
      : platform === 'linux'
        ? ['orca-ide', 'orca']
        : ['orca'];

  for (const dir of pathDirsFromEnv(env, platform)) {
    for (const name of pathNames) {
      add(join(dir, name));
    }
  }

  if (hasDevRoot) return out;

  if (platform === 'darwin') {
    add('/Applications/Orca.app/Contents/Resources/cli/orca');
    add('/Applications/Orca.app/Contents/MacOS/orca');
    add('/opt/homebrew/bin/orca');
    add('/usr/local/bin/orca');
    if (home) {
      add(join(home, '.orca', 'bin', 'orca'));
      add(join(home, '.local', 'bin', 'orca'));
    }
  } else if (platform === 'linux') {
    add('/usr/local/bin/orca-ide');
    add('/usr/local/bin/orca');
    add('/usr/bin/orca-ide');
    add('/usr/bin/orca');
    if (home) {
      add(join(home, '.orca', 'bin', 'orca-ide'));
      add(join(home, '.orca', 'bin', 'orca'));
      add(join(home, '.local', 'bin', 'orca-ide'));
      add(join(home, '.local', 'bin', 'orca'));
    }
  } else if (platform === 'win32') {
    const localAppData = typeof env.LOCALAPPDATA === 'string' ? env.LOCALAPPDATA.trim() : '';
    const programFiles = typeof env.PROGRAMFILES === 'string' ? env.PROGRAMFILES.trim() : '';
    if (localAppData) {
      add(join(localAppData, 'Programs', 'Orca', 'resources', 'cli', 'orca.cmd'));
      add(join(localAppData, 'Programs', 'Orca', 'orca.cmd'));
      add(join(localAppData, 'Orca', 'orca.cmd'));
    }
    if (programFiles) {
      add(join(programFiles, 'Orca', 'resources', 'cli', 'orca.cmd'));
      add(join(programFiles, 'Orca', 'orca.cmd'));
    }
    if (home) {
      add(join(home, '.orca', 'bin', 'orca.cmd'));
    }
  }

  return out;
}

async function defaultCheckExecutable(candidatePath: string, platform: NodeJS.Platform | string): Promise<boolean> {
  try {
    const stat = await fs.stat(candidatePath);
    if (!stat.isFile()) return false;
    await fs.access(candidatePath, platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function cacheKeyFor(platform: NodeJS.Platform | string, env: NodeJS.ProcessEnv, homedir: string): string {
  const pathVal = platform === 'win32' ? (env.PATH ?? env.Path ?? '') : (env.PATH ?? '');
  return JSON.stringify([
    platform,
    env.ORCA_CLI_COMMAND ?? '',
    env.ORCA_DEV_REPO_ROOT ?? '',
    pathVal,
    homedir,
  ]);
}

/**
 * 解析本机 `orca` CLI 路径（`ORCA_CLI_COMMAND` → `ORCA_DEV_REPO_ROOT` → PATH → 平台内置路径 → 默认命令名），
 * 缓存 10 分钟（600,000 ms）；遇 `ENOENT` 时自动失效以便下次重试（Spec §4.3）。
 */
export async function resolveOrcaCliPath(deps: ResolveOrcaCliDeps = {}): Promise<string> {
  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const homedir = deps.homedir ?? os.homedir();
  const now = deps.now ?? Date.now;
  const key = cacheKeyFor(platform, env, homedir);
  const currentMs = now();

  if (!deps.bypassCache && cachedCli && cachedCli.key === key && currentMs < cachedCli.expiresAt) {
    return cachedCli.cliPath;
  }

  const configured = typeof env.ORCA_CLI_COMMAND === 'string' ? env.ORCA_CLI_COMMAND.trim() : '';
  let resolved: string;
  if (configured) {
    resolved = configured;
  } else {
    const checkExec = deps.checkExecutable ?? ((p: string) => defaultCheckExecutable(p, platform));
    const candidates = listOrcaCliCandidates({ env, platform, homedir });
    let found: string | null = null;
    for (const candidate of candidates) {
      if (await checkExec(candidate)) {
        found = candidate;
        break;
      }
    }
    resolved = found ?? defaultCommandName(platform, env);
  }

  if (!deps.bypassCache) {
    cachedCli = {
      cliPath: resolved,
      expiresAt: currentMs + ORCA_CLI_CACHE_TTL_MS,
      key,
    };
  }
  return resolved;
}

function quoteCmdArg(arg: string): string {
  const doubled = arg
    .replace(/(\\*)"/g, (_, backslashes: string) => `${backslashes}${backslashes}""`)
    .replace(/(\\+)$/, '$1$1');
  return `"${doubled}"`;
}

export function buildWindowsBatchInvocation(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { readonly file: string; readonly args: readonly string[] } {
  const argv = [command, ...args];
  for (const part of argv) {
    if (CMD_UNSAFE_RE.test(part)) {
      throw Object.assign(
        new Error(`Unsafe character in Orca CLI argument; cannot run ${command} through cmd.exe safely`),
        { code: 'EINVAL' },
      );
    }
  }
  const line = argv.map(quoteCmdArg).join(' ');
  return {
    file: env.ComSpec || 'cmd.exe',
    // /d skips AutoRun; /s strips only the outer quotes of the wrapped line
    args: ['/d', '/s', '/c', `"${line}"`],
  };
}

function defaultExecFileRunner(
  file: string,
  args: readonly string[],
  options: ExecFileOptionsLike,
): Promise<ExecFileOutput> {
  return new Promise<ExecFileOutput>((resolve, reject) => {
    nodeExecFile(
      file,
      [...args],
      {
        shell: false,
        timeout: options.timeout,
        maxBuffer: options.maxBuffer ?? MAX_BUFFER_BYTES,
        encoding: 'utf8',
        ...(options.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
      },
      (err, stdout, stderr) => {
        if (err) {
          reject(err);
          return;
        }
        resolve({
          stdout: typeof stdout === 'string' ? stdout : String(stdout ?? ''),
          stderr: typeof stderr === 'string' ? stderr : String(stderr ?? ''),
        });
      },
    );
  });
}

function parseJsonReceipt(rawStdout: unknown): Record<string, unknown> | null {
  if (typeof rawStdout !== 'string') return null;
  const trimmed = rawStdout.trim();
  if (!trimmed) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record.ok === false || record.success === false || record.sent === false) return null;
  if (typeof record.error === 'string' && record.error.trim() !== '') return null;
  if (record.error && typeof record.error === 'object') return null;
  return record;
}

function describeCliError(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as { stderr?: unknown; message?: unknown; code?: unknown };
    const stderr = typeof rec.stderr === 'string' ? rec.stderr.trim() : '';
    if (stderr) return stderr;
    if (typeof rec.message === 'string' && rec.message.trim() !== '') return rec.message.trim();
  }
  return String(err);
}

/**
 * T3b 受控本地中继：经 `orca terminal send --terminal <id> --text <prompt> --enter --json` 向已有空闲终端发送多行/跨工作区提示词。
 * 任何失败均 fail-closed 返回 `{ ok: false, code: 'relay_failed', reason, message }`，绝不回退裸 `terminal.sendText`。
 */
export async function sendTerminalPromptViaCli(
  params: SendTerminalPromptParams,
  deps: SendTerminalPromptDeps = {},
): Promise<SendTerminalPromptResult> {
  // 1. 仅允许本机宿主（杀 M5）
  if (!isLocalHostId(params.hostId)) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'remote_host',
      message: `远端宿主（${String(params.hostId)}）不支持本地 Orca CLI 多行中继`,
    };
  }

  const terminalId = typeof params.terminalId === 'string' ? params.terminalId.trim() : '';
  const text = typeof params.text === 'string' ? params.text : '';
  if (!terminalId) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_params',
      message: 'terminalId must be a non-empty string',
    };
  }
  if (text.trim() === '') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_params',
      message: 'text must be a non-empty string',
    };
  }

  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const resolveCli = deps.resolveCli ?? resolveOrcaCliPath;
  const invalidate = deps.invalidateCache ?? invalidateOrcaCliCache;
  const execFileRunner = deps.execFile ?? defaultExecFileRunner;
  const timeout = typeof deps.timeoutMs === 'number' && deps.timeoutMs > 0 ? deps.timeoutMs : ORCA_CLI_TIMEOUT_MS;

  const cliPath = await resolveCli(deps);
  if (!cliPath || cliPath.trim() === '') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'cli_not_found',
      message: '未找到可用的 Orca CLI',
    };
  }

  // 2. argv UTF-8 字节安全阈 + Windows .cmd 元字符护栏（杀 M3；超限前零 execFile 调用）
  const guard = checkCliTextGuard(text, { platform, cliPath });
  if (!guard.ok) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: guard.reason,
      message: guard.message,
    };
  }

  const rawArgs = ['terminal', 'send', '--terminal', terminalId, '--text', text, '--enter', '--json'] as const;
  let file = cliPath;
  let args: readonly string[] = rawArgs;
  let options: ExecFileOptionsLike = {
    shell: false,
    timeout,
    maxBuffer: MAX_BUFFER_BYTES,
  };

  if (platform === 'win32' && WINDOWS_BATCH_RE.test(cliPath)) {
    try {
      const invocation = buildWindowsBatchInvocation(cliPath, rawArgs, env);
      file = invocation.file;
      args = invocation.args;
      options = {
        shell: false,
        timeout,
        maxBuffer: MAX_BUFFER_BYTES,
        windowsVerbatimArguments: true,
      };
    } catch (err) {
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'cmd_unsafe',
        message: describeCliError(err),
      };
    }
  }

  let output: ExecFileOutput;
  try {
    output = await execFileRunner(file, args, options);
  } catch (err) {
    const errRec = (err && typeof err === 'object' ? err : {}) as {
      code?: unknown;
      killed?: unknown;
      signal?: unknown;
    };
    if (errRec.code === 'ENOENT') {
      // Spec §4.3：遇 ENOENT 立即失效缓存，下次调用重新探测 CLI 路径。
      invalidate();
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'enoent',
        exitCode: 'ENOENT',
        message: `未找到 Orca CLI（${cliPath}）：${describeCliError(err)}`,
      };
    }
    if (errRec.killed === true || errRec.code === 'ETIMEDOUT' || errRec.signal === 'SIGTERM') {
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'timeout',
        exitCode: typeof errRec.code === 'number' || typeof errRec.code === 'string' ? errRec.code : null,
        message: `Orca CLI 中继超时（>${timeout} ms）：${describeCliError(err)}`,
      };
    }
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'non_zero_exit',
      exitCode: typeof errRec.code === 'number' || typeof errRec.code === 'string' ? errRec.code : null,
      message: `Orca CLI 中继返回非零退出码：${describeCliError(err)}`,
    };
  }

  const receipt = parseJsonReceipt(output?.stdout);
  if (!receipt) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'invalid_receipt',
      message: 'Orca CLI 未返回有效的 JSON 成功回执',
    };
  }

  return {
    ok: true,
    cliPath,
    receipt,
  };
}
