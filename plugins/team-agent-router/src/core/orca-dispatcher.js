import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { execOrcaCliCommand, resolveOrcaCliCommand } from './orca-catalog.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_DISPATCH_TIMEOUT_MS = 120_000;

const DELIVERED_PROMPT_OUTCOMES = new Set(['journaled', 'handed-to-terminal', 'delivered']);
const CHAT_OUTCOME_KINDS = new Set(['structured', 'chat']);
const CHAT_HANDLE_PREFIXES = ['orca_session_id:', 'structworker_'];
// The runtime refused the request before any worker, terminal or workspace was created
const PRE_LAUNCH_ERROR_CODES = new Set([
  'invalid_argument',
  'unknown_command',
  'unknown_flag',
  'capability_unsupported',
  'unsupported_capability',
  'no_active_sender_terminal',
  'incompatible_runtime',
  'runtime_unsupported',
  'unsupported_platform',
  'runtime_unavailable',
  'runtime_access_denied',
  'unauthorized',
  'authentication_required',
  'authentication_unconfigured',
  'selector_not_found',
  'selector_ambiguous',
  'not_found',
  'invalid_environment',
  'update_required',
]);
const PRE_LAUNCH_MESSAGE_RE = /Unknown command|Unknown (?:flag|option)|invalid_argument|capability_unsupported|unsupported_capability|no_active_sender_terminal|incompatible_runtime|runtime_unavailable/i;
const SPAWN_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EISDIR', 'ENOEXEC', 'EINVAL']);

function safeJsonParse(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

function nonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : '';
}

function isChatHandle(handle, outcomeKind) {
  if (CHAT_OUTCOME_KINDS.has(outcomeKind)) return true;
  return typeof handle === 'string' && CHAT_HANDLE_PREFIXES.some((prefix) => handle.startsWith(prefix));
}

export function buildOrcaDispatchCommand({
  agent,
  model = null,
  effort = null,
  worktreeMode = 'current',
  workspacePath = '',
  branchName = '',
  prompt = '',
  supervised = false,
  specFile = '',
  environment = 'local',
  fromHandle = '',
  taskTitle = '',
  dependsOn = [],
  effortSurface = null,
  cliCommand = null,
} = {}) {
  const command = nonEmptyString(cliCommand) || resolveOrcaCliCommand();
  const effectiveModel = nonEmptyString(model) && model.trim() !== 'auto' ? model : null;
  // Orca rule: --effort requires --model
  const effectiveEffort = effectiveModel && nonEmptyString(effort) && effort.trim() !== 'auto' ? effort : null;
  const warnings = [];
  // Chat-only efforts: dsh honours --effort in Chat mode alone, and chatEfforts apply to a chat session alone
  const chatOnlyEffort = Boolean(effectiveEffort) && (agent === 'dsh' || effortSurface === 'chat');

  if (supervised) {
    const args = ['orchestration', 'worker-start'];
    if (nonEmptyString(environment)) args.push('--environment', environment.trim());
    args.push('--agent', agent);
    if (effectiveModel) args.push('--model', effectiveModel);
    if (effectiveEffort) args.push('--effort', effectiveEffort);
    if (worktreeMode === 'new-child') {
      args.push('--worktree', 'new-child');
      if (branchName) args.push('--name', branchName);
    } else if (workspacePath) {
      args.push('--worktree', `path:${workspacePath}`);
    } else {
      args.push('--worktree', 'current');
    }
    if (nonEmptyString(fromHandle)) args.push('--from', fromHandle.trim());
    if (nonEmptyString(taskTitle)) args.push('--task-title', taskTitle.trim());
    if (Array.isArray(dependsOn) && dependsOn.length > 0) {
      args.push('--deps', JSON.stringify(dependsOn.map((d) => (typeof d === 'string' ? d.trim() : d))));
    }
    if (specFile) {
      args.push('--spec-file', specFile);
    } else if (prompt) {
      args.push('--spec', prompt);
    }
    args.push('--json');
    // worker-start takes no --surface: it follows the user's Chat | CLI setting for the agent
    if (chatOnlyEffort) {
      warnings.push('worker-start 不支持 --surface；该 effort 仅在 Chat 模式生效，若 Agent 的 Chat|CLI 偏好不是 Chat，effort 可能被忽略或导致回落。');
    }
    return { command, args, mode: 'supervised', warnings };
  }

  if (worktreeMode === 'new-child') {
    const args = ['worktree', 'create', '--environment', 'local', '--name', branchName || `tar-${Date.now()}`];
    if (workspacePath) {
      args.push('--parent-worktree', `path:${workspacePath}`);
    }
    args.push('--agent', agent);
    if (effectiveModel) args.push('--model', effectiveModel);
    if (effectiveEffort) {
      args.push('--effort', effectiveEffort);
      if (chatOnlyEffort) args.push('--surface', 'chat');
    }
    if (prompt) args.push('--prompt', prompt);
    args.push('--json');
    return { command, args, mode: 'worktree', warnings };
  }

  const args = ['agent', 'launch', '--environment', 'local'];
  if (workspacePath) {
    args.push('--worktree', `path:${workspacePath}`);
  }
  args.push('--agent', agent);
  if (effectiveModel) args.push('--model', effectiveModel);
  if (effectiveEffort) {
    args.push('--effort', effectiveEffort);
    if (chatOnlyEffort) args.push('--surface', 'chat');
  }
  if (prompt) args.push('--prompt', prompt);
  args.push('--json');
  return { command, args, mode: 'launch', warnings };
}

export const buildOrcaLaunchArgs = buildOrcaDispatchCommand;

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Flatten an Orca CLI JSON body (agent launch / worktree create / worker-start receipt, with or without ok) into
 * the fields callers route on.
 */
export function parseOrcaDispatchResult(parsed) {
  const envelope = parsed && typeof parsed === 'object' ? parsed : {};
  const result = envelope.result && typeof envelope.result === 'object' ? envelope.result : null;
  const errorData = envelope.error?.data && typeof envelope.error.data === 'object' ? envelope.error.data : null;
  // A failed command reports what it created under result, under error.data, or both
  const receipt = { ...(errorData || {}), ...(result || {}) };
  const launch = receipt.launch && typeof receipt.launch === 'object' ? receipt.launch : {};
  const outcomeSrc = launch.outcome ?? receipt.outcome;
  const outcome = outcomeSrc && typeof outcomeSrc === 'object' ? outcomeSrc : {};
  const receiptMode = receipt.mode && typeof receipt.mode === 'object' ? receipt.mode.mode : receipt.mode;

  const outcomeKind = firstNonEmpty(outcome.kind, receiptMode) || null;
  const handle = firstNonEmpty(
    outcome.handle,
    receipt.outcome?.handle,
    receipt.terminal,
    receipt.terminalId,
    receipt.agentTerminalHandle,
    receipt.terminalHandle,
  );
  const chatHandle = Boolean(handle) && isChatHandle(handle, outcomeKind);
  const dispatchId = firstNonEmpty(receipt.dispatchId, receipt.dispatch?.id) || null;
  const worktreeId = firstNonEmpty(receipt.worktreeId, launch.worktreeId, receipt.worktree?.id, receipt.workspace, receipt.workspaceId) || null;
  const surfaceKind = chatHandle ? 'chat' : (handle ? 'terminal' : (CHAT_OUTCOME_KINDS.has(outcomeKind) ? 'chat' : null));

  const promptOutcome = firstNonEmpty(launch.prompt?.outcome, receipt.prompt?.outcome) || null;
  const promptDelivered = promptOutcome === null ? null : DELIVERED_PROMPT_OUTCOMES.has(promptOutcome);
  const promptWarning = promptOutcome !== null && !promptDelivered
    ? `Prompt delivery not confirmed (outcome: ${promptOutcome}); the worker may still be live, do not start it again.`
    : null;

  const terminalId = chatHandle || !handle ? null : handle;
  // Orchestration verbs address a worker by its dispatch when it has no terminal
  const sessionHandle = chatHandle ? handle : (!terminalId && dispatchId ? dispatchId : null);

  return {
    ok: parsed?.ok === true,
    state: firstNonEmpty(receipt.state) || null,
    outcomeKind,
    surfaceKind,
    handle: handle || null,
    terminalId,
    sessionHandle,
    promptOutcome,
    promptDelivered,
    promptWarning,
    dispatchId,
    taskId: firstNonEmpty(receipt.taskId, receipt.task?.id) || null,
    runId: firstNonEmpty(receipt.runId, receipt.run?.id) || null,
    worktreeId,
    workspaceId: firstNonEmpty(receipt.worktree?.id, receipt.workspaceId, receipt.workspace) || worktreeId,
    workspacePath: firstNonEmpty(receipt.worktreePath, receipt.workspacePath, receipt.worktree?.path, receipt.workspace?.path, launch.worktreePath) || null,
    warning: firstNonEmpty(receipt.warning, receipt.lastError) || null,
    nextCommands: Array.isArray(receipt.nextCommands) ? receipt.nextCommands : [],
    recovery: firstNonEmpty(receipt.recovery) || null,
    hasResidualResources: Array.isArray(receipt.residualResources) && receipt.residualResources.length > 0,
    // Anything that names a created worker, terminal or workspace means something may have been left behind
    hasLaunchHandle: Boolean(handle || dispatchId || worktreeId || firstNonEmpty(receipt.taskId, receipt.task?.id) || firstNonEmpty(receipt.runId, receipt.run?.id)),
  };
}

/**
 * Decide whether a failed CLI dispatch may be retried through another path. Anything that may already have
 * started a worker is `uncertain` and never allows a blind fallback.
 */
export function classifyOrcaDispatchFailure({ err = null, parsed = null } = {}) {
  const errorCode = nonEmptyString(parsed?.error?.code);
  const message = nonEmptyString(parsed?.error?.message)
    || (err && typeof err.message === 'string' ? err.message.trim() : '')
    || String(err ?? '');
  const errorData = parsed?.error?.data && typeof parsed.error.data === 'object' ? parsed.error.data : {};
  const receipt = parseOrcaDispatchResult(parsed);
  const dispatchId = receipt.dispatchId || firstNonEmpty(errorData.dispatchId) || null;

  const timedOut = Boolean(err?.killed)
    || err?.signal === 'SIGTERM'
    || err?.signal === 'SIGKILL'
    || err?.code === 'ETIMEDOUT'
    || errorCode === 'runtime_timeout'
    || /runtime_timeout|ETIMEDOUT|\btimed? ?out\b/i.test(message);
  const spawnError = typeof err?.code === 'string' && SPAWN_ERROR_CODES.has(err.code);

  let errorClass;
  if (timedOut) {
    errorClass = 'timeout';
  } else if (receipt.state === 'starting' || receipt.state === 'outcome_unknown') {
    errorClass = 'uncertain';
  } else if (receipt.state === 'failed') {
    // The runtime reports a failed start; retry only when it left no terminal or workspace behind
    errorClass = receipt.hasResidualResources || receipt.hasLaunchHandle || Boolean(dispatchId) ? 'uncertain' : 'pre-launch';
  } else if (receipt.hasLaunchHandle || dispatchId) {
    errorClass = 'uncertain';
  } else if (spawnError
    || PRE_LAUNCH_ERROR_CODES.has(errorCode)
    || PRE_LAUNCH_MESSAGE_RE.test(message)) {
    errorClass = 'pre-launch';
  } else {
    errorClass = 'uncertain';
  }

  return {
    ...receipt,
    errorClass,
    errorCode: errorCode || (spawnError ? err.code : null),
    uncertain: errorClass !== 'pre-launch',
    fallbackAllowed: errorClass === 'pre-launch',
    dispatchId,
  };
}

export async function dispatchViaOrcaCli({
  dataDir,
  agent,
  model = null,
  effort = null,
  worktreeMode = 'current',
  workspacePath = '',
  branchName = '',
  prompt = '',
  supervised = false,
  environment = 'local',
  fromHandle = '',
  taskTitle = '',
  dependsOn = [],
  effortSurface = null,
  cliCommand = resolveOrcaCliCommand(),
  execFileImpl = execFileAsync,
  timeoutMs = DEFAULT_DISPATCH_TIMEOUT_MS,
} = {}) {
  let specFile = '';
  if (supervised && dataDir) {
    const tmpDir = path.join(dataDir, 'tmp');
    await fs.mkdir(tmpDir, { recursive: true });
    specFile = path.join(tmpDir, `spec-${Date.now()}-${crypto.randomBytes(4).toString('hex')}.md`);
    await fs.writeFile(specFile, prompt || '', 'utf8');
  }

  const built = buildOrcaDispatchCommand({
    agent,
    model,
    effort,
    worktreeMode,
    workspacePath,
    branchName,
    prompt,
    supervised,
    specFile,
    environment,
    fromHandle,
    taskTitle,
    dependsOn,
    effortSurface,
    cliCommand,
  });

  const parseOutput = (stdout, stderr) => {
    const streams = [stdout, stderr];
    for (const stream of streams) {
      const direct = safeJsonParse(stream);
      if (direct) return direct;
    }
    return safeJsonParse(`${stdout || ''}\n${stderr || ''}`);
  };

  try {
    const { stdout, stderr } = await execOrcaCliCommand(built.args, {
      command: built.command,
      execFileImpl,
      cwd: workspacePath || undefined,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    const parsed = parseOutput(stdout, stderr);
    const fields = parseOrcaDispatchResult(parsed);
    // Exit 0 alone is not a success: the receipt must say ok:true, not report a failed start, and name
    // at least one thing it created. Anything else is a failure, and whether a worker started stays unknown.
    if (!fields.ok || fields.state === 'failed' || !fields.hasLaunchHandle) {
      throw Object.assign(
        new Error(
          fields.warning
          || parsed?.error?.message
          || (parsed ? 'Orca CLI returned no launch handle' : 'Orca CLI returned no JSON result'),
        ),
        { stdout, stderr },
      );
    }
    return {
      via: 'orca-cli',
      mode: built.mode,
      command: built.command,
      warnings: built.warnings,
      ...fields,
      ok: true,
      fallbackAllowed: false,
      uncertain: false,
      raw: parsed?.result || parsed || null,
    };
  } catch (err) {
    const parsed = parseOutput(err?.stdout, err?.stderr);
    let classification;
    try {
      classification = classifyOrcaDispatchFailure({ err, parsed });
    } catch {
      // A thrown error here would read upstream as a plain failure and invite a blind relaunch
      classification = { errorClass: 'uncertain', uncertain: true, fallbackAllowed: false, dispatchId: null };
    }
    const message = nonEmptyString(parsed?.error?.message)
      || classification.warning
      || (typeof err?.message === 'string' && err.message.trim())
      || String(err);
    // Without a JSON error the only account of the failure is what the CLI printed
    const printed = nonEmptyString(err?.stderr) || nonEmptyString(err?.stdout);
    const error = printed && !printed.includes(message)
      ? `${message}: ${printed.slice(0, 500)}`
      : message;
    return {
      via: 'orca-cli',
      mode: built.mode,
      command: built.command,
      warnings: built.warnings,
      ...classification,
      ok: false,
      error,
      raw: parsed || null,
    };
  } finally {
    if (specFile) {
      await fs.rm(specFile, { force: true }).catch(() => {});
    }
  }
}
