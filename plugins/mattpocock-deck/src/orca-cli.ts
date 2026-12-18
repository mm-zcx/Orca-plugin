/**
 * orca-cli.ts —— 唯一受控本地 Orca CLI 边界（v0.2 T3b + v0.3 Chat / Orchestration / Reference）
 *
 * 严格边界：
 *   - 零跨插件导入（独立实现 CLI 路径解析、10 分钟缓存与 Windows `.cmd` 护栏，遵循 ADR-0001）；
 *   - 全插件唯一允许引入 `node:child_process` 的文件；
 *   - 仅限本机宿主（`hostId == null || hostId === 'local'`），远端一律 fail-closed 返回 `remote_host`；
 *   - 强制 UTF-8 字节阈值（POSIX `≤ 65,536 B`，Windows `≤ 16,384 B` + `CMD_UNSAFE_RE`），超限拒绝原始 argv；
 *   - `shell: false`，校验退出码 `0` 与有效 JSON 回执，任何异常 fail-closed 返回 `code: 'relay_failed'`；
 *   - 严禁伪造 `--from`（绝不提供 `orchestration run-create/task-create/worker-start/send/gate-resolve` 写封装）。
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
  | 'invalid_receipt'
  | 'surface_mismatch';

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
    add('/Applications/Orca.app/Contents/Resources/bin/orca');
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

function parseRawJsonObject(rawStdout: unknown): Record<string, unknown> | null {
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
  return parsed as Record<string, unknown>;
}

function parseJsonReceipt(rawStdout: unknown): Record<string, unknown> | null {
  const record = parseRawJsonObject(rawStdout);
  if (!record) return null;
  if (record.ok === false || record.success === false || record.sent === false) return null;
  if (typeof record.error === 'string' && record.error.trim() !== '') return null;
  if (record.error && typeof record.error === 'object') return null;
  return record;
}

/**
 * 清洗 CLI 报错文案（Fix-1 C1/O3）：剥离 `Command failed: <bin> <完整 argv>`、`--prompt` 正文与会话句柄，
 * 避免向用户吐出整条命令行、提示词或敏感 `orca_session_id:*`。
 */
export function sanitizeCliErrorText(raw: string): string {
  const cleanedLines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '' && !/^Command failed:/i.test(line));
  let text = cleanedLines.join(' ').trim();
  if (!text) return 'Orca CLI 执行失败';
  text = text
    .replace(/\s+--prompt\b[\s\S]*$/i, '')
    .replace(/orca_session_id:[^\s"'`,)]+/gi, 'orca_session_id:<redacted>')
    .replace(/structured-agent-session-[^\s"'`,)]+/gi, '<session>')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return 'Orca CLI 执行失败';
  return text.length > 240 ? `${text.slice(0, 237)}...` : text;
}

function describeCliError(err: unknown): string {
  if (err && typeof err === 'object') {
    const rec = err as { stderr?: unknown; message?: unknown; code?: unknown };
    const stderr = typeof rec.stderr === 'string' ? rec.stderr.trim() : '';
    if (stderr) return sanitizeCliErrorText(stderr);
    if (typeof rec.message === 'string' && rec.message.trim() !== '') {
      return sanitizeCliErrorText(rec.message.trim());
    }
  }
  return sanitizeCliErrorText(String(err));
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

// ---------------------------------------------------------------------------
// v0.3 通用受控 JSON CLI 执行器与扩展原语（仅本机、零 --from 伪造）
// ---------------------------------------------------------------------------

export interface RunOrcaCliJsonParams {
  readonly args: readonly string[];
  readonly hostId?: string | null;
  readonly guardedTexts?: readonly string[];
  readonly timeoutMs?: number;
  readonly maxBufferBytes?: number;
  /** 允许非 0 退出码且 stdout 为合法 JSON 对象的诊断命令保留结构化输出（如 `orca vm env doctor --json`）。 */
  readonly allowNonZeroJson?: boolean;
}

export type RunOrcaCliJsonResult =
  | {
      readonly ok: true;
      readonly cliPath: string;
      readonly receipt: Record<string, unknown>;
      readonly result: Record<string, unknown>;
    }
  | {
      readonly ok: false;
      readonly code: 'relay_failed';
      readonly reason: RelayFailureReason;
      readonly message: string;
      readonly errorCode?: string;
      readonly exitCode?: number | string | null;
    };

function extractStructuredCliError(rawStdout: unknown): { code?: string; message?: string } | null {
  if (typeof rawStdout !== 'string') return null;
  const trimmed = rawStdout.trim();
  if (!trimmed) return null;
  try {
    const parsed = JSON.parse(trimmed) as { ok?: unknown; error?: unknown };
    if (parsed && typeof parsed === 'object' && parsed.ok === false && parsed.error && typeof parsed.error === 'object') {
      const errObj = parsed.error as { code?: unknown; message?: unknown };
      return {
        code: typeof errObj.code === 'string' ? errObj.code : undefined,
        message: typeof errObj.message === 'string' ? errObj.message : undefined,
      };
    }
  } catch {
    // 非 JSON stderr/stdout 忽略
  }
  return null;
}

export async function runOrcaCliJson(
  params: RunOrcaCliJsonParams,
  deps: SendTerminalPromptDeps = {},
): Promise<RunOrcaCliJsonResult> {
  if (!isLocalHostId(params.hostId)) {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'remote_host',
      message: `远端宿主（${String(params.hostId)}）不支持本地 Orca CLI 调用`,
    };
  }

  const env = deps.env ?? process.env;
  const platform = deps.platform ?? process.platform;
  const resolveCli = deps.resolveCli ?? resolveOrcaCliPath;
  const invalidate = deps.invalidateCache ?? invalidateOrcaCliCache;
  const execFileRunner = deps.execFile ?? defaultExecFileRunner;
  const timeout =
    typeof params.timeoutMs === 'number' && params.timeoutMs > 0
      ? params.timeoutMs
      : typeof deps.timeoutMs === 'number' && deps.timeoutMs > 0
        ? deps.timeoutMs
        : ORCA_CLI_TIMEOUT_MS;
  const maxBuffer = params.maxBufferBytes ?? MAX_BUFFER_BYTES * 4;

  const cliPath = await resolveCli(deps);
  if (!cliPath || cliPath.trim() === '') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'cli_not_found',
      message: '未找到可用的 Orca CLI',
    };
  }

  if (Array.isArray(params.guardedTexts)) {
    for (const text of params.guardedTexts) {
      const guard = checkCliTextGuard(text, { platform, cliPath });
      if (!guard.ok) {
        return {
          ok: false,
          code: 'relay_failed',
          reason: guard.reason,
          message: guard.message,
        };
      }
    }
  }

  let file = cliPath;
  let args: readonly string[] = params.args;
  let options: ExecFileOptionsLike = {
    shell: false,
    timeout,
    maxBuffer,
  };

  if (platform === 'win32' && WINDOWS_BATCH_RE.test(cliPath)) {
    try {
      const invocation = buildWindowsBatchInvocation(cliPath, params.args, env);
      file = invocation.file;
      args = invocation.args;
      options = {
        shell: false,
        timeout,
        maxBuffer,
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
      stdout?: unknown;
    };
    if (errRec.code === 'ENOENT') {
      invalidate();
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'enoent',
        exitCode: 'ENOENT',
        message: `未找到 Orca CLI：${describeCliError(err)}`,
      };
    }
    if (errRec.killed === true || errRec.code === 'ETIMEDOUT' || errRec.signal === 'SIGTERM') {
      return {
        ok: false,
        code: 'relay_failed',
        reason: 'timeout',
        exitCode: typeof errRec.code === 'number' || typeof errRec.code === 'string' ? errRec.code : null,
        message: `Orca CLI 调用超时（>${timeout} ms）`,
      };
    }
    if (params.allowNonZeroJson === true) {
      const diagObj = parseRawJsonObject(errRec.stdout);
      if (diagObj) {
        const inner =
          diagObj.result && typeof diagObj.result === 'object' && !Array.isArray(diagObj.result)
            ? (diagObj.result as Record<string, unknown>)
            : diagObj;
        return {
          ok: true,
          cliPath,
          receipt: diagObj,
          result: inner,
        };
      }
    }
    const structured = extractStructuredCliError(errRec.stdout);
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'non_zero_exit',
      errorCode: structured?.code,
      exitCode: typeof errRec.code === 'number' || typeof errRec.code === 'string' ? errRec.code : null,
      message: structured?.message ? sanitizeCliErrorText(structured.message) : describeCliError(err),
    };
  }

  const receipt = params.allowNonZeroJson === true ? parseRawJsonObject(output?.stdout) : parseJsonReceipt(output?.stdout);
  if (!receipt) {
    const structured = extractStructuredCliError(output?.stdout);
    return {
      ok: false,
      code: 'relay_failed',
      reason: structured ? 'non_zero_exit' : 'invalid_receipt',
      errorCode: structured?.code,
      message: structured?.message ? sanitizeCliErrorText(structured.message) : 'Orca CLI 未返回有效的 JSON 成功回执',
    };
  }

  const inner =
    receipt.result && typeof receipt.result === 'object' && !Array.isArray(receipt.result)
      ? (receipt.result as Record<string, unknown>)
      : receipt;

  return {
    ok: true,
    cliPath,
    receipt,
    result: inner,
  };
}

export interface CliInstalledAgent {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
}

export interface CliAgentModel {
  readonly id: string;
  readonly label: string;
  readonly description?: string;
  readonly isDefault: boolean;
  readonly efforts: Array<{ value: string; label: string }>;
  readonly chatEfforts?: Array<{ value: string; label: string }>;
  readonly defaultEffort?: string;
}

export interface CliLiveAgent {
  readonly orcaSessionId: string;
  readonly kind: 'chat' | 'terminal';
  readonly agent: string | null;
  readonly state: 'working' | 'blocked' | 'waiting' | 'done';
  readonly worktreeId: string;
  readonly workspace: string;
  readonly repo?: string;
  readonly hostId: string;
  readonly paneKey?: string;
  readonly title: string;
  readonly updatedAt: number;
}

export interface CliLaunchAgentParams {
  readonly agent: string;
  readonly worktreeSelector: string;
  readonly prompt?: string;
  readonly surface?: 'auto' | 'chat' | 'terminal';
  readonly model?: string;
  readonly effort?: string;
  readonly focus?: boolean;
  readonly hostId?: string | null;
}

export interface CliLaunchOutcome {
  readonly kind: 'chat' | 'terminal';
  readonly handle: string;
  readonly orcaSessionId?: string;
  readonly terminalId?: string;
  readonly detail?: string;
  readonly raw: Record<string, unknown>;
}

export interface CliCreateWorktreeParams {
  readonly name: string;
  readonly repoSelector?: string;
  readonly agent?: string;
  readonly prompt?: string;
  readonly surface?: 'auto' | 'chat' | 'terminal';
  readonly model?: string;
  readonly effort?: string;
  readonly baseBranch?: string;
  readonly setup?: 'run' | 'skip' | 'inherit';
  readonly activate?: boolean;
  readonly references?: readonly string[];
  readonly hostId?: string | null;
}

export interface CliCreateWorktreeOutcome {
  readonly worktreeId: string;
  readonly path?: string;
  readonly branch?: string;
  readonly name?: string;
  readonly launch?: CliLaunchOutcome;
  readonly raw: Record<string, unknown>;
}

export interface CliSendChatParams {
  readonly orcaSessionId: string;
  readonly text: string;
  readonly now?: boolean;
  readonly retryRequestId?: string;
  readonly hostId?: string | null;
}

export interface CliWorktreePsEntry {
  readonly worktreeId: string;
  readonly repoId?: string;
  readonly hostId: string;
  readonly path: string;
  readonly branch: string | null;
  readonly displayName: string;
  readonly status?: string;
  readonly linkedIssue?: Record<string, unknown> | number | string | null;
  readonly linkedPR?: Record<string, unknown> | number | string | null;
  readonly linkedGitLabMR?: Record<string, unknown> | number | string | null;
  readonly linkedGitLabIssue?: Record<string, unknown> | number | string | null;
  readonly linkedItems?: ReadonlyArray<Record<string, unknown>>;
}

/**
 * 规范化 Orca Chat 会话 ID（Fix-1 A1/A2/O1/O2）：
 *   - 剥离 `orca_session_id:` 前缀；
 *   - 剥离 launch 回执里多余的 `structured-agent-session-` 前缀；
 *   - 剥离 paneKey 尾部的 `:<paneUuid>` 后缀；
 * 返回 Orca 1.4.312 `agent send` / `chat rename` 唯一认可的纯会话 ID（UUID）。
 */
export function stripOrcaSessionPrefix(handle: string): string {
  let clean = handle.trim();
  if (!clean) return '';
  if (clean.startsWith('orca_session_id:')) {
    clean = clean.slice('orca_session_id:'.length).trim();
  }
  if (clean.startsWith('structured-agent-session-')) {
    clean = clean.slice('structured-agent-session-'.length).trim();
  }
  const colonIdx = clean.indexOf(':');
  if (colonIdx > 0) {
    clean = clean.slice(0, colonIdx).trim();
  }
  return clean;
}

export function normalizeOrcaSessionArg(id: string): string {
  const clean = stripOrcaSessionPrefix(id);
  return clean ? `orca_session_id:${clean}` : '';
}

function parseLaunchOutcome(container: Record<string, unknown>): CliLaunchOutcome | null {
  const launchObj =
    container.launch && typeof container.launch === 'object' && !Array.isArray(container.launch)
      ? (container.launch as Record<string, unknown>)
      : container;
  const outcomeObj =
    launchObj.outcome && typeof launchObj.outcome === 'object' && !Array.isArray(launchObj.outcome)
      ? (launchObj.outcome as Record<string, unknown>)
      : null;
  const receiptObj =
    launchObj.receipt && typeof launchObj.receipt === 'object' && !Array.isArray(launchObj.receipt)
      ? (launchObj.receipt as Record<string, unknown>)
      : null;

  const rawKind = typeof outcomeObj?.kind === 'string'
    ? outcomeObj.kind
    : typeof launchObj.kind === 'string'
      ? launchObj.kind
      : '';
  const handle = typeof outcomeObj?.handle === 'string'
    ? outcomeObj.handle.trim()
    : typeof launchObj.handle === 'string'
      ? launchObj.handle.trim()
      : typeof container.agentTerminalHandle === 'string'
        ? container.agentTerminalHandle.trim()
        : typeof container.terminalId === 'string'
          ? container.terminalId.trim()
          : '';
  const detail = typeof receiptObj?.detail === 'string' ? receiptObj.detail : undefined;

  const isChat =
    rawKind === 'structured'
    || rawKind === 'chat'
    || handle.startsWith('orca_session_id:')
    || handle.startsWith('structured-agent-session-');
  if (!handle && !rawKind) return null;
  const cleanSessionId = isChat && handle ? stripOrcaSessionPrefix(handle) : '';
  return {
    kind: isChat ? 'chat' : 'terminal',
    handle,
    ...(cleanSessionId ? { orcaSessionId: cleanSessionId } : {}),
    ...(!isChat && handle ? { terminalId: handle } : {}),
    ...(detail ? { detail } : {}),
    raw: launchObj,
  };
}

export async function listInstalledAgentsViaCli(
  params: { readonly worktreePath?: string | null; readonly hostId?: string | null } = {},
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly agents: CliInstalledAgent[] }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const args = ['agent', 'installed'];
  if (params.worktreePath && params.worktreePath.trim() !== '') {
    args.push('--worktree', `path:${params.worktreePath.trim()}`);
  }
  args.push('--json');
  const res = await runOrcaCliJson({ args, hostId: params.hostId, timeoutMs: 10_000 }, deps);
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  const rawAgents = Array.isArray(res.result.agents) ? res.result.agents : [];
  const agents: CliInstalledAgent[] = [];
  for (const item of rawAgents) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id) continue;
    agents.push({
      id,
      name: typeof rec.name === 'string' && rec.name.trim() !== '' ? rec.name.trim() : id,
      isDefault: rec.default === true,
    });
  }
  return { ok: true, agents };
}

export async function listAgentModelsViaCli(
  params: { readonly agent: string; readonly worktreePath?: string | null; readonly hostId?: string | null },
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly models: CliAgentModel[]; readonly origin?: string }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const agent = params.agent.trim();
  if (!agent) return { ok: false, reason: 'invalid_params', message: 'agent is required' };
  const args = ['agent', 'models', '--agent', agent];
  if (params.worktreePath && params.worktreePath.trim() !== '') {
    args.push('--worktree', `path:${params.worktreePath.trim()}`);
  }
  args.push('--json');
  const res = await runOrcaCliJson({ args, hostId: params.hostId, timeoutMs: 15_000 }, deps);
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  const rawModels = Array.isArray(res.result.models) ? res.result.models : [];
  const parseEfforts = (raw: unknown): Array<{ value: string; label: string }> => {
    if (!Array.isArray(raw)) return [];
    const out: Array<{ value: string; label: string }> = [];
    for (const e of raw) {
      if (!e || typeof e !== 'object') continue;
      const rec = e as Record<string, unknown>;
      const value = typeof rec.value === 'string' ? rec.value.trim() : '';
      if (!value) continue;
      out.push({ value, label: typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : value });
    }
    return out;
  };
  const models: CliAgentModel[] = [];
  for (const item of rawModels) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
    if (!id) continue;
    const chatEfforts = parseEfforts(rec.chatEfforts);
    models.push({
      id,
      label: typeof rec.label === 'string' && rec.label.trim() ? rec.label.trim() : id,
      ...(typeof rec.description === 'string' && rec.description.trim() ? { description: rec.description.trim() } : {}),
      isDefault: rec.isDefault === true,
      efforts: parseEfforts(rec.efforts),
      ...(chatEfforts.length > 0 ? { chatEfforts } : {}),
      ...(typeof rec.defaultEffort === 'string' && rec.defaultEffort.trim() ? { defaultEffort: rec.defaultEffort.trim() } : {}),
    });
  }
  return {
    ok: true,
    models,
    ...(typeof res.result.origin === 'string' ? { origin: res.result.origin } : {}),
  };
}

export async function listLiveAgentsViaCli(
  params: { readonly worktreeSelector?: string | null; readonly hostId?: string | null } = {},
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly agents: CliLiveAgent[] }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const args = ['agent', 'list'];
  if (params.worktreeSelector && params.worktreeSelector.trim() !== '') {
    args.push('--worktree', params.worktreeSelector.trim());
  }
  args.push('--json');
  const res = await runOrcaCliJson({ args, hostId: params.hostId, timeoutMs: 8_000 }, deps);
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  const raw = Array.isArray(res.result.agents) ? res.result.agents : [];
  const agents: CliLiveAgent[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const orcaSessionId = typeof rec.orcaSessionId === 'string' ? rec.orcaSessionId.trim() : '';
    const kind = rec.kind === 'chat' ? 'chat' : rec.kind === 'terminal' ? 'terminal' : null;
    const state =
      rec.state === 'working' || rec.state === 'blocked' || rec.state === 'waiting' || rec.state === 'done'
        ? rec.state
        : null;
    if (!orcaSessionId || !kind || !state) continue;
    agents.push({
      orcaSessionId,
      kind,
      agent: typeof rec.agent === 'string' && rec.agent.trim() ? rec.agent.trim() : null,
      state,
      worktreeId: typeof rec.worktreeId === 'string' ? rec.worktreeId : '',
      workspace: typeof rec.workspace === 'string' ? rec.workspace : '',
      ...(typeof rec.repo === 'string' ? { repo: rec.repo } : {}),
      hostId: typeof rec.hostId === 'string' ? rec.hostId : 'local',
      ...(typeof rec.paneKey === 'string' ? { paneKey: rec.paneKey } : {}),
      title: typeof rec.title === 'string' ? rec.title : '',
      updatedAt: typeof rec.updatedAt === 'number' && Number.isFinite(rec.updatedAt) ? rec.updatedAt : Date.now(),
    });
  }
  return { ok: true, agents };
}

export async function launchAgentViaCli(
  params: CliLaunchAgentParams,
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly launch: CliLaunchOutcome }
  | { readonly ok: false; readonly code: 'relay_failed'; readonly reason: RelayFailureReason; readonly errorCode?: string; readonly message: string }
> {
  const agent = params.agent.trim();
  const worktreeSelector = params.worktreeSelector.trim();
  if (!agent || !worktreeSelector) {
    return { ok: false, code: 'relay_failed', reason: 'invalid_params', message: 'agent and worktreeSelector are required' };
  }
  const args = ['agent', 'launch', '--agent', agent, '--worktree', worktreeSelector];
  const guardedTexts: string[] = [];
  if (typeof params.prompt === 'string' && params.prompt.trim() !== '') {
    args.push('--prompt', params.prompt);
    guardedTexts.push(params.prompt);
  }
  if (params.surface === 'chat' || params.surface === 'terminal') {
    args.push('--surface', params.surface);
  }
  if (typeof params.model === 'string' && params.model.trim() !== '') {
    args.push('--model', params.model.trim());
    if (typeof params.effort === 'string' && params.effort.trim() !== '') {
      args.push('--effort', params.effort.trim());
    }
  }
  if (params.focus) {
    args.push('--focus');
  }
  args.push('--json');

  const res = await runOrcaCliJson({ args, hostId: params.hostId, guardedTexts, timeoutMs: 25_000 }, deps);
  if (!res.ok) return res;
  const launch = parseLaunchOutcome(res.result);
  if (!launch) {
    return { ok: false, code: 'relay_failed', reason: 'invalid_receipt', message: 'orca agent launch 未返回有效的会话句柄' };
  }
  if (params.surface === 'chat' && launch.kind !== 'chat') {
    return {
      ok: false,
      code: 'relay_failed',
      reason: 'surface_mismatch',
      message: `${agent} 当前未以 Chat 形态启动（Orca 已回落为终端），请确认该 Agent 支持 Chat 或改选「终端」形态`,
    };
  }
  return { ok: true, launch };
}

export async function renameChatTabViaCli(
  params: { readonly orcaSessionId: string; readonly title: string; readonly hostId?: string | null },
  deps: SendTerminalPromptDeps = {},
): Promise<{ readonly ok: boolean; readonly title?: string; readonly message?: string }> {
  // 真机 Orca 1.4.312 实测：`orca chat rename --session` 只认纯 UUID（带 `orca_session_id:` 前缀会返回 Invalid agent session id）。
  const sessionId = stripOrcaSessionPrefix(params.orcaSessionId);
  const title = params.title.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48);
  if (!sessionId || !title) return { ok: false, message: 'invalid session or title' };
  const res = await runOrcaCliJson(
    {
      args: ['chat', 'rename', '--session', sessionId, '--name', title, '--json'],
      hostId: params.hostId,
      guardedTexts: [title],
      timeoutMs: 8_000,
    },
    deps,
  );
  if (!res.ok) return { ok: false, message: res.message };
  return { ok: true, title };
}

export async function createWorktreeViaCli(
  params: CliCreateWorktreeParams,
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly worktree: CliCreateWorktreeOutcome }
  | { readonly ok: false; readonly code: 'relay_failed'; readonly reason: RelayFailureReason; readonly errorCode?: string; readonly message: string }
> {
  const name = params.name.trim();
  if (!name) {
    return { ok: false, code: 'relay_failed', reason: 'invalid_params', message: 'worktree name is required' };
  }
  const args = ['worktree', 'create', '--name', name];
  const guardedTexts: string[] = [name];
  if (params.repoSelector && params.repoSelector.trim() !== '') {
    args.push('--repo', params.repoSelector.trim());
  }
  if (params.baseBranch && params.baseBranch.trim() !== '') {
    args.push('--base-branch', params.baseBranch.trim());
  }
  if (params.agent && params.agent.trim() !== '') {
    args.push('--agent', params.agent.trim());
    if (typeof params.prompt === 'string' && params.prompt.trim() !== '') {
      args.push('--prompt', params.prompt);
      guardedTexts.push(params.prompt);
    }
    if (params.surface === 'chat' || params.surface === 'terminal') {
      args.push('--surface', params.surface);
    }
    if (params.model && params.model.trim() !== '') {
      args.push('--model', params.model.trim());
      if (params.effort && params.effort.trim() !== '') {
        args.push('--effort', params.effort.trim());
      }
    }
  }
  if (params.setup) {
    args.push('--setup', params.setup);
  }
  if (params.activate) {
    args.push('--activate');
  }
  if (Array.isArray(params.references)) {
    for (const ref of params.references) {
      const clean = ref.trim();
      if (clean && /^https?:\/\//i.test(clean)) {
        args.push('--reference', clean);
      }
    }
  }
  args.push('--json');

  const res = await runOrcaCliJson({ args, hostId: params.hostId, guardedTexts, timeoutMs: 30_000 }, deps);
  if (!res.ok) return res;
  const wtObj =
    res.result.worktree && typeof res.result.worktree === 'object' && !Array.isArray(res.result.worktree)
      ? (res.result.worktree as Record<string, unknown>)
      : res.result;
  const worktreeId =
    typeof wtObj.id === 'string'
      ? wtObj.id
      : typeof wtObj.worktreeId === 'string'
        ? wtObj.worktreeId
        : typeof res.result.worktreeId === 'string'
          ? res.result.worktreeId
          : '';
  if (!worktreeId) {
    return { ok: false, code: 'relay_failed', reason: 'invalid_receipt', message: 'orca worktree create 未返回 worktreeId' };
  }
  const launch = parseLaunchOutcome(res.result) ?? undefined;
  return {
    ok: true,
    worktree: {
      worktreeId,
      ...(typeof wtObj.path === 'string' ? { path: wtObj.path } : {}),
      ...(typeof wtObj.branch === 'string' ? { branch: wtObj.branch } : {}),
      ...(typeof wtObj.displayName === 'string' ? { name: wtObj.displayName } : typeof wtObj.name === 'string' ? { name: wtObj.name } : {}),
      ...(launch ? { launch } : {}),
      raw: res.result,
    },
  };
}

export async function sendChatMessageViaCli(
  params: CliSendChatParams,
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly requestId?: string; readonly receipt: Record<string, unknown> }
  | { readonly ok: false; readonly code: 'relay_failed'; readonly reason: RelayFailureReason; readonly errorCode?: string; readonly message: string }
> {
  const sessionArg = normalizeOrcaSessionArg(params.orcaSessionId);
  const text = typeof params.text === 'string' ? params.text : '';
  if (!sessionArg || text.trim() === '') {
    return { ok: false, code: 'relay_failed', reason: 'invalid_params', message: 'orcaSessionId and non-empty text are required' };
  }
  const args = ['agent', 'send', sessionArg, text];
  if (params.now) args.push('--now');
  if (params.retryRequestId && params.retryRequestId.trim() !== '') {
    args.push('--retry-request', params.retryRequestId.trim());
  }
  args.push('--json');
  const res = await runOrcaCliJson({ args, hostId: params.hostId, guardedTexts: [text], timeoutMs: 20_000 }, deps);
  if (!res.ok) return res;
  const requestId =
    typeof res.result.requestId === 'string'
      ? res.result.requestId
      : typeof res.receipt.id === 'string'
        ? res.receipt.id
        : undefined;
  return { ok: true, ...(requestId ? { requestId } : {}), receipt: res.result };
}

export async function listWorktreePsViaCli(
  params: { readonly limit?: number; readonly hostId?: string | null } = {},
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly worktrees: CliWorktreePsEntry[] }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const limit = typeof params.limit === 'number' && params.limit > 0 ? Math.min(100, Math.floor(params.limit)) : 50;
  const res = await runOrcaCliJson(
    { args: ['worktree', 'ps', '--limit', String(limit), '--json'], hostId: params.hostId, timeoutMs: 8_000 },
    deps,
  );
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  const raw = Array.isArray(res.result.worktrees) ? res.result.worktrees : [];
  const worktrees: CliWorktreePsEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const worktreeId = typeof rec.worktreeId === 'string' ? rec.worktreeId : '';
    const wtPath = typeof rec.path === 'string' ? rec.path : '';
    if (!worktreeId && !wtPath) continue;
    worktrees.push({
      worktreeId,
      ...(typeof rec.repoId === 'string' ? { repoId: rec.repoId } : {}),
      hostId: typeof rec.hostId === 'string' ? rec.hostId : 'local',
      path: wtPath,
      branch: typeof rec.branch === 'string' ? rec.branch : null,
      displayName: typeof rec.displayName === 'string' ? rec.displayName : '',
      ...(typeof rec.status === 'string' ? { status: rec.status } : {}),
      linkedIssue: (rec.linkedIssue as CliWorktreePsEntry['linkedIssue']) ?? null,
      linkedPR: (rec.linkedPR as CliWorktreePsEntry['linkedPR']) ?? null,
      linkedGitLabMR: (rec.linkedGitLabMR as CliWorktreePsEntry['linkedGitLabMR']) ?? null,
      linkedGitLabIssue: (rec.linkedGitLabIssue as CliWorktreePsEntry['linkedGitLabIssue']) ?? null,
      ...(Array.isArray(rec.linkedItems) ? { linkedItems: rec.linkedItems as Array<Record<string, unknown>> } : {}),
    });
  }
  return { ok: true, worktrees };
}

export async function attachReferenceViaCli(
  params: { readonly worktreeSelector: string; readonly url: string; readonly hostId?: string | null },
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly code: 'relay_failed'; readonly reason: RelayFailureReason; readonly message: string }
> {
  const selector = params.worktreeSelector.trim();
  const url = params.url.trim();
  if (!selector || !/^https?:\/\//i.test(url)) {
    return { ok: false, code: 'relay_failed', reason: 'invalid_params', message: 'worktreeSelector and http(s) url are required' };
  }
  const res = await runOrcaCliJson(
    {
      args: ['reference', 'add', url, '--worktree', selector, '--json'],
      hostId: params.hostId,
      guardedTexts: [url],
      timeoutMs: 12_000,
    },
    deps,
  );
  if (!res.ok) return res;
  return { ok: true, result: res.result };
}

export interface ParsedVmEnvDoctorCheck {
  readonly id: string;
  readonly category?: string;
  readonly status: 'pass' | 'warn' | 'fail' | string;
  readonly message: string;
  readonly remediation?: string;
}

export function parseVmEnvDoctorChecks(raw: Record<string, unknown>): ParsedVmEnvDoctorCheck[] {
  const list = Array.isArray(raw.checks) ? raw.checks : [];
  const out: ParsedVmEnvDoctorCheck[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `check_${out.length + 1}`;
    const status = typeof rec.status === 'string' && rec.status.trim() ? rec.status.trim().toLowerCase() : 'unknown';
    const message = typeof rec.message === 'string' ? rec.message.trim() : '';
    const category = typeof rec.category === 'string' && rec.category.trim() ? rec.category.trim() : undefined;
    const remediation = typeof rec.remediation === 'string' && rec.remediation.trim() ? rec.remediation.trim() : undefined;
    out.push({
      id,
      ...(category ? { category } : {}),
      status,
      message,
      ...(remediation ? { remediation } : {}),
    });
  }
  return out;
}

export function summarizeVmEnvDoctor(raw: Record<string, unknown>): {
  readonly healthy: boolean;
  readonly status: 'healthy' | 'issues';
  readonly summary: string;
  readonly checks: ParsedVmEnvDoctorCheck[];
} {
  const checks = parseVmEnvDoctorChecks(raw);
  const passCount = checks.filter((c) => c.status === 'pass' || c.status === 'ok').length;
  const warnCount = checks.filter((c) => c.status === 'warn' || c.status === 'warning').length;
  const failCount = checks.filter((c) => c.status === 'fail' || c.status === 'error').length;
  const healthy = raw.ok !== false && raw.healthy !== false && failCount === 0;
  const explicitSummary = typeof raw.summary === 'string' && raw.summary.trim() ? raw.summary.trim() : '';

  let summary = explicitSummary;
  if (!summary) {
    if (checks.length > 0) {
      if (failCount > 0) {
        summary = `Orca 运行环境存在 ${failCount} 项异常、${warnCount} 项提醒（${passCount}/${checks.length} 通过）`;
      } else if (warnCount > 0) {
        summary = `Orca 运行环境检查通过，含 ${warnCount} 项提醒（${passCount}/${checks.length} 通过）`;
      } else {
        summary = `Orca 运行环境检查全部通过（${passCount}/${checks.length}）`;
      }
    } else {
      summary = healthy ? 'Orca 运行环境检查通过' : 'Orca 运行环境存在待处理项';
    }
  }

  return {
    healthy,
    status: healthy ? 'healthy' : 'issues',
    summary,
    checks,
  };
}

export async function runVmEnvDoctorViaCli(
  params: { readonly cwd?: string | null; readonly hostId?: string | null } = {},
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const args = ['vm', 'env', 'doctor'];
  if (typeof params.cwd === 'string' && params.cwd.trim() !== '') {
    args.push('--path', params.cwd.trim());
  }
  args.push('--json');
  const res = await runOrcaCliJson(
    { args, hostId: params.hostId, timeoutMs: 25_000, allowNonZeroJson: true },
    deps,
  );
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  return { ok: true, result: res.result };
}

// --- Orchestration 只读观测 + 安全停机/释放（绝不传 --from） ---

export async function listOrchestrationRunsViaCli(
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly runs: Array<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const res = await runOrcaCliJson({ args: ['orchestration', 'run-list', '--json'], timeoutMs: 8_000 }, deps);
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  const runs = Array.isArray(res.result.runs) ? (res.result.runs as Array<Record<string, unknown>>) : [];
  return { ok: true, runs };
}

export async function showOrchestrationRunViaCli(
  runId: string,
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const id = runId.trim();
  if (!id) return { ok: false, reason: 'invalid_params', message: 'runId is required' };
  const res = await runOrcaCliJson({ args: ['orchestration', 'run-show', '--id', id, '--full', '--json'], timeoutMs: 8_000 }, deps);
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  return { ok: true, result: res.result };
}

export async function listOrchestrationTasksViaCli(
  runId: string,
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly tasks: Array<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const id = runId.trim();
  if (!id) return { ok: false, reason: 'invalid_params', message: 'runId is required' };
  const res = await runOrcaCliJson({ args: ['orchestration', 'task-list', '--run', id, '--json'], timeoutMs: 8_000 }, deps);
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  const tasks = Array.isArray(res.result.tasks) ? (res.result.tasks as Array<Record<string, unknown>>) : [];
  return { ok: true, tasks };
}

export async function listOrchestrationWorkersViaCli(
  params: { readonly runId?: string; readonly includeRemote?: boolean; readonly limit?: number } = {},
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly workers: Array<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const args = ['orchestration', 'worker-list'];
  if (params.runId && params.runId.trim() !== '') args.push('--run', params.runId.trim());
  if (params.includeRemote) args.push('--include-remote');
  if (typeof params.limit === 'number' && params.limit > 0) args.push('--limit', String(Math.min(100, Math.floor(params.limit))));
  args.push('--json');
  const res = await runOrcaCliJson({ args, timeoutMs: 8_000 }, deps);
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  const workers = Array.isArray(res.result.workers) ? (res.result.workers as Array<Record<string, unknown>>) : [];
  return { ok: true, workers };
}

export async function listOrchestrationGatesViaCli(
  runId: string,
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly gates: Array<Record<string, unknown>> }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const id = runId.trim();
  if (!id) return { ok: false, reason: 'invalid_params', message: 'runId is required' };
  const res = await runOrcaCliJson({ args: ['orchestration', 'gate-list', '--run', id, '--json'], timeoutMs: 8_000 }, deps);
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  const gates = Array.isArray(res.result.gates) ? (res.result.gates as Array<Record<string, unknown>>) : [];
  return { ok: true, gates };
}

export async function readOrchestrationWorkerViaCli(
  params: { readonly dispatchId: string; readonly limit?: number; readonly cursor?: string },
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly reason: RelayFailureReason; readonly message: string }
> {
  const id = params.dispatchId.trim();
  if (!id) return { ok: false, reason: 'invalid_params', message: 'dispatchId is required' };
  const args = ['orchestration', 'worker-read', '--dispatch', id, '--source', 'auto'];
  if (typeof params.limit === 'number' && params.limit > 0) args.push('--limit', String(Math.min(100, Math.floor(params.limit))));
  if (params.cursor && params.cursor.trim() !== '') args.push('--cursor', params.cursor.trim());
  args.push('--json');
  const res = await runOrcaCliJson({ args, timeoutMs: 12_000 }, deps);
  if (!res.ok) return { ok: false, reason: res.reason, message: res.message };
  return { ok: true, result: res.result };
}

export async function stopOrchestrationWorkerViaCli(
  dispatchId: string,
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly code: 'relay_failed'; readonly reason: RelayFailureReason; readonly errorCode?: string; readonly message: string }
> {
  const id = dispatchId.trim();
  if (!id) return { ok: false, code: 'relay_failed', reason: 'invalid_params', message: 'dispatchId is required' };
  const res = await runOrcaCliJson({ args: ['orchestration', 'worker-stop', '--dispatch', id, '--json'], timeoutMs: 20_000 }, deps);
  if (!res.ok) return res;
  return { ok: true, result: res.result };
}

export async function releaseOrchestrationWorkerViaCli(
  dispatchId: string,
  deps: SendTerminalPromptDeps = {},
): Promise<
  | { readonly ok: true; readonly result: Record<string, unknown> }
  | { readonly ok: false; readonly code: 'relay_failed'; readonly reason: RelayFailureReason; readonly errorCode?: string; readonly message: string }
> {
  const id = dispatchId.trim();
  if (!id) return { ok: false, code: 'relay_failed', reason: 'invalid_params', message: 'dispatchId is required' };
  const res = await runOrcaCliJson({ args: ['orchestration', 'worker-release', '--dispatch', id, '--json'], timeoutMs: 20_000 }, deps);
  if (!res.ok) return res;
  return { ok: true, result: res.result };
}
