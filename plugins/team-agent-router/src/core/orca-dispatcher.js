import fs from 'node:fs/promises';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { execOrcaCliCommand, resolveOrcaCliCommand } from './orca-catalog.js';

const execFileAsync = promisify(execFile);

export const DEFAULT_DISPATCH_TIMEOUT_MS = 120_000;
export const DEFAULT_ORCHESTRATION_QUERY_TIMEOUT_MS = 15_000;

const DELIVERED_PROMPT_OUTCOMES = new Set(['journaled', 'handed-to-terminal', 'delivered']);
const CHAT_OUTCOME_KINDS = new Set(['structured', 'chat']);
const CHAT_HANDLE_PREFIXES = ['orca_session_id:', 'structworker_'];
const WSL_PATH_RE = /^(?:\\\\|\/\/)wsl(?:\$|\.localhost)(?:\\|\/)/i;
const PAIRED_SERVER_PREFIX_RE = /^(?:paired|server|env|environment|orca-server):/i;
const WSL_HOST_PREFIX_RE = /^wsl(?::|$)/i;
const SSH_HOST_PREFIX_RE = /^ssh(?::|$)/i;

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
  'notsignedin',
  'antigravityauthunreachable',
  'worker_agent_unavailable',
  'not_installed',
  'cli_missing',
  'enoent',
  'selector_not_found',
  'selector_ambiguous',
  'not_found',
  'invalid_environment',
  'update_required',
  'not_a_git_repo',
  'lineage_parent_ambiguous',
  'setup_decision_required',
  'remote_host_dispatch_unsupported',
  'supervised_dispatch_forbidden_in_plugin',
]);
const PRE_LAUNCH_MESSAGE_RE = /Unknown command|Unknown (?:flag|option)|invalid_argument|capability_unsupported|unsupported_capability|no_active_sender_terminal|incompatible_runtime|runtime_unavailable|worker_agent_unavailable|not_installed|authentication_required|authentication_unconfigured|Setup decision required|LINEAGE_PARENT_AMBIGUOUS|NOT_A_GIT_REPO/i;
const SPAWN_ERROR_CODES = new Set(['ENOENT', 'EACCES', 'EPERM', 'ENOTDIR', 'EISDIR', 'ENOEXEC', 'EINVAL']);

const UNCERTAIN_DISPATCH_ERROR_CODES = new Set([
  'agent_session_operation_unknown',
  'agent_session_operation_expired',
  'worktree_create_outcome_unknown',
  'runtime_timeout',
  'etimedout',
  'outcome_unknown',
  'start_unknown',
  'uncertain',
]);

const WORKSPACE_ABORT_ERROR_CODES = new Set([
  'not_a_git_repo',
  'remote_host_dispatch_unsupported',
  'supervised_dispatch_forbidden_in_plugin',
  'lineage_parent_ambiguous',
  'setup_decision_required',
  'selector_not_found',
  'selector_ambiguous',
  'not_found',
  'invalid_environment',
  'no_active_sender_terminal',
  'unknown_command',
  'unknown_flag',
  'update_required',
  'cli_dispatch_unavailable',
  'host_dispatch_unavailable',
  'role_not_found',
]);
const WORKSPACE_ABORT_MESSAGE_RE = /Setup decision required|LINEAGE_PARENT_AMBIGUOUS|NOT_A_GIT_REPO|not a git repository|selector_not_found|selector_ambiguous/i;

const AGENT_PRELAUNCH_CLI_MISSING_CODES = new Set([
  'worker_agent_unavailable',
  'not_installed',
  'cli_missing',
  'enoent',
]);
const AGENT_PRELAUNCH_AUTH_CODES = new Set([
  'authentication_required',
  'authentication_unconfigured',
  'unauthorized',
  'notsignedin',
  'antigravityauthunreachable',
]);
const AGENT_PRELAUNCH_PARAM_OR_CAP_CODES = new Set([
  'capability_unsupported',
  'unsupported_capability',
  'incompatible_runtime',
  'runtime_unsupported',
  'unsupported_platform',
  'invalid_argument',
  'runtime_unavailable',
  'runtime_access_denied',
]);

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

function parseCliOutput(stdout, stderr) {
  for (const stream of [stdout, stderr]) {
    const direct = safeJsonParse(stream);
    if (direct) return direct;
  }
  return safeJsonParse(`${stdout || ''}\n${stderr || ''}`);
}

/**
 * Check whether a local directory (or one of its ancestors) contains a `.git` directory or worktree `.git` file.
 */
export async function isGitRepository(workspacePath) {
  const clean = nonEmptyString(workspacePath);
  if (!clean) return false;
  let current = path.resolve(clean);
  // Walk up boundedly to support sub-paths inside a git repo without infinite loops
  for (let depth = 0; depth < 32; depth += 1) {
    try {
      const st = await fs.lstat(path.join(current, '.git'));
      if (st.isDirectory() || st.isFile()) return true;
    } catch {
      // keep walking
    }
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return false;
}

/**
 * Classify target workspace into the 4-tier ADR-0004 §4.1 `environmentCapability` contract:
 * `local` | `paired-server` | `ssh` | `wsl`.
 */
export async function classifyEnvironmentCapability({
  hostId = null,
  kind = null,
  workspacePath = '',
  targetServer = '',
  isGitRepo = null,
  wslFsAccessible = null,
} = {}) {
  const cleanTargetServer = nonEmptyString(targetServer);
  const cleanHostId = nonEmptyString(hostId);
  const cleanKind = nonEmptyString(kind).toLowerCase();
  const cleanPath = nonEmptyString(workspacePath);

  let hostKind = 'local';
  let resolvedHostId = 'local';

  if (cleanTargetServer) {
    hostKind = 'paired-server';
    resolvedHostId = cleanTargetServer;
  } else if (WSL_HOST_PREFIX_RE.test(cleanHostId) || WSL_PATH_RE.test(cleanPath)) {
    hostKind = 'wsl';
    resolvedHostId = cleanHostId || 'wsl';
  } else if (cleanKind === 'environment' || PAIRED_SERVER_PREFIX_RE.test(cleanHostId)) {
    hostKind = 'paired-server';
    resolvedHostId = cleanHostId || 'paired-server';
  } else if (cleanHostId && cleanHostId.toLowerCase() !== 'local') {
    hostKind = SSH_HOST_PREFIX_RE.test(cleanHostId) ? 'ssh' : 'ssh';
    resolvedHostId = cleanHostId;
  }

  let resolvedIsGitRepo = false;
  let resolvedWslFsAccessible = false;

  if (hostKind === 'local') {
    if (typeof isGitRepo === 'boolean') {
      resolvedIsGitRepo = isGitRepo;
    } else if (cleanPath) {
      resolvedIsGitRepo = await isGitRepository(cleanPath);
    }
  } else if (hostKind === 'wsl') {
    if (typeof wslFsAccessible === 'boolean') {
      resolvedWslFsAccessible = wslFsAccessible;
    } else if (cleanPath) {
      try {
        const st = await fs.lstat(cleanPath);
        resolvedWslFsAccessible = st.isDirectory();
      } catch {
        resolvedWslFsAccessible = false;
      }
    }
    if (typeof isGitRepo === 'boolean') {
      resolvedIsGitRepo = isGitRepo;
    } else if (resolvedWslFsAccessible && cleanPath) {
      resolvedIsGitRepo = await isGitRepository(cleanPath);
    }
  }

  const degradedCapabilities = [];
  const prohibitedClaims = [];

  if (hostKind === 'local') {
    if (cleanPath && !resolvedIsGitRepo) {
      degradedCapabilities.push('new_child_worktree_requires_git');
    }
  } else if (hostKind === 'paired-server') {
    degradedCapabilities.push(
      'readonly_workspace_manifest',
      'local_l3_prompt_scan',
      'worktree_current_forbidden_with_on',
      'remote_model_probe_unverified',
      'panel_quick_dispatch_disabled',
    );
    prohibitedClaims.push(
      'local_filesystem_visible_to_remote_worker',
    );
  } else if (hostKind === 'ssh') {
    degradedCapabilities.push(
      'readonly_workspace_manifest',
      'local_l3_prompt_scan',
      'ssh_new_worktree_forbidden',
      'remote_model_probe_unverified',
      'panel_quick_dispatch_disabled',
    );
    prohibitedClaims.push(
      'ssh_supports_new_child_worktree',
      'local_cli_routing_on_ssh',
    );
  } else if (hostKind === 'wsl') {
    degradedCapabilities.push(
      'panel_quick_dispatch_disabled',
    );
    if (!resolvedWslFsAccessible) {
      degradedCapabilities.push('readonly_workspace_manifest', 'local_l3_prompt_scan');
    }
    prohibitedClaims.push('wsl_panel_quick_dispatch_supported');
  }

  const serverName = hostKind === 'paired-server'
    ? resolvedHostId.replace(PAIRED_SERVER_PREFIX_RE, '') || resolvedHostId
    : null;

  return {
    hostKind,
    hostId: resolvedHostId,
    serverName,
    workspacePath: cleanPath || null,
    isGitRepo: resolvedIsGitRepo,
    quickDispatchAllowed: hostKind === 'local',
    canScanLocalManifest: hostKind === 'local' || (hostKind === 'wsl' && resolvedWslFsAccessible),
    canScanLocalL3Prompts: hostKind === 'local',
    manifestUnavailableReason: hostKind === 'local'
      ? null
      : (hostKind === 'wsl'
          ? (resolvedWslFsAccessible ? null : 'wsl_fs_unavailable')
          : 'remote_environment_unavailable'),
    degradedCapabilities,
    prohibitedClaims,
  };
}

/**
 * Build local desktop Panel Quick/Confirm Dispatch CLI command (Path B, ADR-0004 §3.3).
 * - `current`: `orca agent launch --environment local [--worktree path:<ws>] --agent <id> [--model] [--effort] [--surface] [--prompt] --focus --json`
 * - `new-child`: `orca worktree create --environment local --name <branch> [--parent-worktree path:<ws>] --agent <id> [--model] [--effort] [--surface] [--prompt] --json`
 * - Preserves full fidelity for `dsh` and Claude `chatEfforts` by automatically appending `--surface chat`.
 */
export function buildOrcaQuickDispatchCommand({
  agent,
  model = null,
  effort = null,
  workspaceIsolation = null,
  worktreeMode = 'current',
  workspacePath = '',
  branchName = '',
  prompt = '',
  surface = null,
  effortSurface = null,
  focus = true,
  cliCommand = null,
} = {}) {
  const command = nonEmptyString(cliCommand) || resolveOrcaCliCommand();
  const normalizedIsolation = (workspaceIsolation || worktreeMode) === 'new-child' ? 'new-child' : 'current';
  const effectiveModel = nonEmptyString(model) && model.trim() !== 'auto' ? model.trim() : null;
  // Orca rule: --effort strictly requires --model
  const effectiveEffort = effectiveModel && nonEmptyString(effort) && effort.trim() !== 'auto'
    ? effort.trim()
    : null;
  const warnings = [];

  // Full fidelity on Panel Quick Dispatch (Q3=B):
  // dsh model/effort and chatEfforts (e.g. Claude ultracode) auto-append --surface chat
  const explicitSurface = surface === 'chat' || surface === 'terminal' ? surface : null;
  const requiresChatSurface = (agent === 'dsh' && Boolean(effectiveModel || effectiveEffort))
    || (Boolean(effectiveEffort) && effortSurface === 'chat');
  const resolvedSurface = requiresChatSurface ? 'chat' : explicitSurface;

  if (normalizedIsolation === 'new-child') {
    const args = ['worktree', 'create', '--environment', 'local', '--name', nonEmptyString(branchName) || `tar-${Date.now()}`];
    if (nonEmptyString(workspacePath)) {
      args.push('--parent-worktree', `path:${workspacePath.trim()}`);
    }
    args.push('--agent', agent);
    if (effectiveModel) args.push('--model', effectiveModel);
    if (effectiveEffort) args.push('--effort', effectiveEffort);
    if (resolvedSurface) args.push('--surface', resolvedSurface);
    if (prompt) args.push('--prompt', prompt);
    args.push('--json');
    return { command, args, mode: 'worktree', surface: resolvedSurface, warnings };
  }

  const args = ['agent', 'launch', '--environment', 'local'];
  if (nonEmptyString(workspacePath)) {
    args.push('--worktree', `path:${workspacePath.trim()}`);
  }
  args.push('--agent', agent);
  if (effectiveModel) args.push('--model', effectiveModel);
  if (effectiveEffort) args.push('--effort', effectiveEffort);
  if (resolvedSurface) args.push('--surface', resolvedSurface);
  if (prompt) args.push('--prompt', prompt);
  if (focus !== false) args.push('--focus');
  args.push('--json');
  return { command, args, mode: 'launch', surface: resolvedSurface, warnings };
}

/**
 * Pure command-template builder for Coordinator-executed `orca orchestration worker-start` (Path A).
 * NEVER executed by the plugin process itself (ADR-0004 §1.1 / `session_caller_chat_not_declarable`).
 */
export function buildOrchestrationWorkerStartCommand({
  agent,
  model = null,
  effort = null,
  workspaceIsolation = 'current',
  workspacePath = '',
  branchName = '',
  specFile = '',
  taskId = '',
  runId = '',
  taskTitle = '',
  dependsOn = [],
  environment = 'local',
  targetServer = '',
  repoId = '',
  cliCommand = null,
} = {}) {
  const command = nonEmptyString(cliCommand) || resolveOrcaCliCommand();
  const effectiveModel = nonEmptyString(model) && model.trim() !== 'auto' ? model.trim() : null;
  const effectiveEffort = effectiveModel && nonEmptyString(effort) && effort.trim() !== 'auto'
    ? effort.trim()
    : null;
  const cleanServer = nonEmptyString(targetServer);
  const args = ['orchestration', 'worker-start'];

  if (cleanServer) {
    args.push('--on', cleanServer);
  } else if (nonEmptyString(environment)) {
    args.push('--environment', environment.trim());
  }

  if (nonEmptyString(runId)) args.push('--run', runId.trim());
  if (nonEmptyString(taskId)) args.push('--task', taskId.trim());

  args.push('--agent', agent);
  if (effectiveModel) args.push('--model', effectiveModel);
  if (effectiveEffort) args.push('--effort', effectiveEffort);

  // Paired-server forbids `--worktree current`
  const effectiveIsolation = cleanServer && workspaceIsolation === 'current'
    ? 'new-child'
    : (workspaceIsolation === 'new-child' ? 'new-child' : 'current');

  if (effectiveIsolation === 'new-child') {
    args.push('--worktree', 'new-child');
    if (cleanServer) {
      args.push('--repo', nonEmptyString(repoId) ? `id:${repoId.trim()}` : 'id:<repoId>');
    }
    if (nonEmptyString(branchName)) args.push('--name', branchName.trim());
  } else if (nonEmptyString(workspacePath)) {
    args.push('--worktree', `path:${workspacePath.trim()}`);
  } else {
    args.push('--worktree', 'current');
  }

  if (!nonEmptyString(taskId)) {
    if (nonEmptyString(taskTitle)) args.push('--task-title', taskTitle.trim());
    if (Array.isArray(dependsOn) && dependsOn.length > 0) {
      args.push('--deps', JSON.stringify(dependsOn.map((d) => (typeof d === 'string' ? d.trim() : d))));
    }
    if (nonEmptyString(specFile)) args.push('--spec-file', specFile.trim());
  }

  args.push('--json');
  return { command, args, mode: 'orchestration-template', warnings: [] };
}

/**
 * Pure command-template builder for Coordinator-executed `orca orchestration worker-start --retry-of` (ADR-0007 §1.2).
 * - Same-host reuse (`recreateWorktree: false`): omits `--worktree`, `--terminal`, `--spec*`, `--name`, `--repo`,
 *   `--base-branch`, `--setup` so Orca auto-inherits `id:<worktree_id>` (`createsWorktree === false`).
 * - Paired server: retains `--on <server>` and omits `--worktree` on reuse.
 * - Pre-worktree escape hatch (`recreateWorktree: true`, strictly for `worker_workspace_gone` on non-SSH `new-child`):
 *   re-passes `--worktree new-child` (plus `--repo id:<repoId>` on paired server).
 */
export function buildOrchestrationRetryCommand({
  agent,
  model = null,
  effort = null,
  taskId = '',
  retryOf = '<failed_dispatch_id>',
  runId = '',
  environment = 'local',
  targetServer = '',
  repoId = '',
  recreateWorktree = false,
  cliCommand = null,
} = {}) {
  const command = nonEmptyString(cliCommand) || resolveOrcaCliCommand();
  const effectiveModel = nonEmptyString(model) && model.trim() !== 'auto' ? model.trim() : null;
  // Orca rule: --effort strictly requires --model
  const effectiveEffort = effectiveModel && nonEmptyString(effort) && effort.trim() !== 'auto'
    ? effort.trim()
    : null;
  const cleanServer = nonEmptyString(targetServer);
  const args = ['orchestration', 'worker-start'];

  if (cleanServer) {
    args.push('--on', cleanServer);
  } else if (nonEmptyString(environment)) {
    args.push('--environment', environment.trim());
  }

  if (nonEmptyString(runId)) args.push('--run', runId.trim());
  if (nonEmptyString(taskId)) args.push('--task', taskId.trim());
  args.push('--retry-of', nonEmptyString(retryOf) || '<failed_dispatch_id>');

  args.push('--agent', agent);
  if (effectiveModel) args.push('--model', effectiveModel);
  if (effectiveEffort) args.push('--effort', effectiveEffort);

  if (recreateWorktree === true) {
    args.push('--worktree', 'new-child');
    if (cleanServer) {
      args.push('--repo', nonEmptyString(repoId) ? `id:${repoId.trim()}` : 'id:<repoId>');
    }
  }

  args.push('--json');
  return {
    command,
    args,
    mode: recreateWorktree === true ? 'orchestration-retry-recreate' : 'orchestration-retry-template',
    warnings: [],
  };
}

/**
 * Pure command-template builder for Coordinator-executed `orca orchestration task-create`.
 */
export function buildOrchestrationTaskCreateCommand({
  taskTitle = '',
  specFile = '',
  runId = '',
  dependsOn = [],
  environment = 'local',
  targetServer = '',
  cliCommand = null,
} = {}) {
  const command = nonEmptyString(cliCommand) || resolveOrcaCliCommand();
  const args = ['orchestration', 'task-create'];
  if (!nonEmptyString(targetServer) && nonEmptyString(environment)) {
    args.push('--environment', environment.trim());
  }
  if (nonEmptyString(runId)) args.push('--run', runId.trim());
  if (nonEmptyString(taskTitle)) args.push('--task-title', taskTitle.trim());
  if (Array.isArray(dependsOn) && dependsOn.length > 0) {
    args.push('--deps', JSON.stringify(dependsOn.map((d) => (typeof d === 'string' ? d.trim() : d))));
  }
  if (nonEmptyString(specFile)) args.push('--spec-file', specFile.trim());
  args.push('--json');
  return { command, args };
}

/**
 * Pure command-template builder for Coordinator-executed `orca orchestration run-create`.
 */
export function buildOrchestrationRunCreateCommand({
  objective = '',
  environment = 'local',
  cliCommand = null,
} = {}) {
  const command = nonEmptyString(cliCommand) || resolveOrcaCliCommand();
  const args = ['orchestration', 'run-create'];
  if (nonEmptyString(environment)) args.push('--environment', environment.trim());
  if (nonEmptyString(objective)) args.push('--objective', objective.trim());
  args.push('--json');
  return { command, args };
}

/**
 * Compatibility wrapper: builds Panel Quick Dispatch CLI args (or pure orchestration template when `supervised: true`).
 * Note: `dispatchViaOrcaCli` strictly refuses `supervised: true` execution.
 */
export function buildOrcaDispatchCommand(options = {}) {
  if (options?.supervised) {
    return buildOrchestrationWorkerStartCommand({
      ...options,
      workspaceIsolation: options.workspaceIsolation || options.worktreeMode || 'current',
    });
  }
  return buildOrcaQuickDispatchCommand(options);
}

export const buildOrcaLaunchArgs = buildOrcaQuickDispatchCommand;

function firstNonEmpty(...values) {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

/**
 * Flatten an Orca CLI JSON body (agent launch / worktree create receipt, with or without ok) into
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
    ? `Prompt delivery not confirmed (outcome: ${promptOutcome}); the session may still be live, do not start it again.`
    : null;

  const terminalId = chatHandle || !handle ? null : handle;
  const sessionHandle = chatHandle ? handle : (!terminalId && dispatchId ? dispatchId : null);
  const replayed = Boolean(receipt.replayed === true || envelope.replayed === true);
  const worktreeCreateOutcome = firstNonEmpty(
    receipt.worktreeCreateOutcome,
    launch.worktreeCreateOutcome,
    errorData?.worktreeCreateOutcome,
  ) || null;
  const effectsApplied = typeof receipt.effectsApplied === 'boolean'
    ? receipt.effectsApplied
    : (typeof errorData?.effectsApplied === 'boolean' ? errorData.effectsApplied : null);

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
    replayed,
    worktreeCreateOutcome,
    effectsApplied,
    hasResidualResources: Array.isArray(receipt.residualResources) && receipt.residualResources.length > 0,
    // Anything that names a created worker, terminal or workspace means something may have been left behind
    hasLaunchHandle: Boolean(handle || dispatchId || worktreeId || firstNonEmpty(receipt.taskId, receipt.task?.id) || firstNonEmpty(receipt.runId, receipt.run?.id)),
  };
}

/**
 * Decide whether a failed CLI dispatch is pre-launch or uncertain. Anything that may already have
 * started a session is `uncertain` and never allows an automatic retry or fallback.
 */
export function classifyOrcaDispatchFailure({ err = null, parsed = null } = {}) {
  const errorCode = nonEmptyString(parsed?.error?.code);
  const errorCodeLower = errorCode.toLowerCase();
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
    || errorCodeLower === 'runtime_timeout'
    || /runtime_timeout|ETIMEDOUT|\btimed? ?out\b/i.test(message);
  const spawnError = typeof err?.code === 'string' && SPAWN_ERROR_CODES.has(err.code);
  const uncertainCode = UNCERTAIN_DISPATCH_ERROR_CODES.has(errorCodeLower);
  const stateLower = nonEmptyString(receipt.state).toLowerCase();

  let errorClass;
  if (timedOut) {
    errorClass = 'timeout';
  } else if (
    uncertainCode
    || receipt.replayed === true
    || receipt.worktreeCreateOutcome === 'unknown'
    || receipt.effectsApplied === true
    || stateLower === 'starting'
    || stateLower === 'start_unknown'
    || stateLower === 'outcome_unknown'
  ) {
    errorClass = 'uncertain';
  } else if (stateLower === 'failed') {
    // The runtime reports a failed start; only pre-launch when it left no terminal or workspace behind
    errorClass = receipt.hasResidualResources || receipt.hasLaunchHandle || Boolean(dispatchId) ? 'uncertain' : 'pre-launch';
  } else if (receipt.hasResidualResources || receipt.hasLaunchHandle || dispatchId) {
    errorClass = 'uncertain';
  } else if (spawnError
    || PRE_LAUNCH_ERROR_CODES.has(errorCodeLower)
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
    // v0.4 permanently removed Host API degraded fallback
    fallbackAllowed: false,
    dispatchId,
  };
}

/**
 * Fine-grained Path B failure splitter (ADR-0007 §4.2):
 * - `halt_uncertain`: ANY uncertain/timeout/replayed/worktreeCreateOutcome=unknown/hasLaunchHandle -> HALT immediately, zero cooldown
 * - `abort_workspace`: workspace/Git/selector/invocation errors -> ABORT immediately (switching Agents cannot fix), zero cooldown
 * - `advance_next_hop`: deterministic Agent-level pre-launch refusals (`effectsApplied !== true`) -> auto-advance to next eligible hop;
 *   writes `auto_prelaunch` cooldown ONLY for `cli_missing` / `auth_or_billing` (NOT for `invalid_argument` / `capability_unsupported`).
 */
export function classifyPathBPreLaunchFailure(failure = {}) {
  const src = failure && typeof failure === 'object' ? failure : {};
  const rawCode = nonEmptyString(src.errorCode ?? src.code);
  const codeLower = rawCode.toLowerCase();
  const message = nonEmptyString(src.error ?? src.message);
  const errorClass = nonEmptyString(src.errorClass).toLowerCase();
  const stateLower = nonEmptyString(src.state).toLowerCase();

  // 1. Hard halt on ANY uncertain / timeout / partial side-effect signal
  const isUncertain = src.uncertain === true
    || errorClass === 'uncertain'
    || errorClass === 'timeout'
    || src.replayed === true
    || src.worktreeCreateOutcome === 'unknown'
    || src.effectsApplied === true
    || src.hasLaunchHandle === true
    || src.hasResidualResources === true
    || Boolean(src.terminalId || src.dispatchId || src.sessionHandle)
    || stateLower === 'starting'
    || stateLower === 'start_unknown'
    || stateLower === 'outcome_unknown'
    || UNCERTAIN_DISPATCH_ERROR_CODES.has(codeLower);

  if (isUncertain) {
    return {
      category: 'uncertain',
      action: 'halt_uncertain',
      shouldAdvance: false,
      writeCooldown: false,
      cooldownFailureKind: null,
      reasonCode: rawCode || (errorClass === 'timeout' ? 'runtime_timeout' : 'uncertain'),
    };
  }

  // 2. Abort immediately on workspace / Git / invocation errors
  if (WORKSPACE_ABORT_ERROR_CODES.has(codeLower) || WORKSPACE_ABORT_MESSAGE_RE.test(message)) {
    return {
      category: 'workspace',
      action: 'abort_workspace',
      shouldAdvance: false,
      writeCooldown: false,
      cooldownFailureKind: null,
      reasonCode: rawCode || 'workspace_error',
    };
  }

  // 3. Deterministic Agent-level pre-launch refusal -> advance to next eligible hop
  if (AGENT_PRELAUNCH_CLI_MISSING_CODES.has(codeLower)) {
    return {
      category: 'agent_prelaunch',
      action: 'advance_next_hop',
      shouldAdvance: true,
      writeCooldown: true,
      cooldownFailureKind: codeLower === 'cli_missing' ? 'cliMissing' : (rawCode || 'not_installed'),
      reasonCode: rawCode || 'not_installed',
    };
  }

  if (AGENT_PRELAUNCH_AUTH_CODES.has(codeLower)) {
    return {
      category: 'agent_prelaunch',
      action: 'advance_next_hop',
      shouldAdvance: true,
      writeCooldown: true,
      cooldownFailureKind: rawCode || 'authentication_required',
      reasonCode: rawCode || 'authentication_required',
    };
  }

  if (AGENT_PRELAUNCH_PARAM_OR_CAP_CODES.has(codeLower)) {
    return {
      category: 'agent_prelaunch',
      action: 'advance_next_hop',
      shouldAdvance: true,
      writeCooldown: false,
      cooldownFailureKind: null,
      reasonCode: rawCode || 'prelaunch_refused',
    };
  }

  // Fail-closed: unrecognized failure does NOT blindly advance
  return {
    category: 'uncertain',
    action: 'halt_uncertain',
    shouldAdvance: false,
    writeCooldown: false,
    cooldownFailureKind: null,
    reasonCode: rawCode || 'uncertain',
  };
}

/**
 * Panel-only local desktop Quick/Confirm Dispatch executor (ADR-0004 §3.3 & Q4=B).
 * - Hard-refuses supervised orchestration execution (plugins must never call `worker-start`).
 * - Hard-refuses non-local workspaces (`paired-server` / `ssh` / `wsl`).
 * - Verifies target is a Git repository before running `orca worktree create` for `new-child`.
 * - For `new-child`, focuses the created session via `focusTerminal` (Terminal) or `openWorkspace` (Chat).
 * - Never falls back to Host API `agent.launch` / `workspace.create`, and preserves uncertain-failure protection.
 */
export async function dispatchViaOrcaCli({
  agent,
  model = null,
  effort = null,
  workspaceIsolation = null,
  worktreeMode = 'current',
  workspacePath = '',
  hostId = null,
  workspaceKind = null,
  branchName = '',
  prompt = '',
  supervised = false,
  surface = null,
  effortSurface = null,
  focus = true,
  skipGitCheck = false,
  focusTerminal = null,
  openWorkspace = null,
  cliCommand = resolveOrcaCliCommand(),
  execFileImpl = execFileAsync,
  timeoutMs = DEFAULT_DISPATCH_TIMEOUT_MS,
} = {}) {
  if (supervised) {
    return {
      via: 'orca-cli',
      mode: 'supervised',
      ok: false,
      errorClass: 'pre-launch',
      errorCode: 'SUPERVISED_DISPATCH_FORBIDDEN_IN_PLUGIN',
      uncertain: false,
      fallbackAllowed: false,
      dispatchId: null,
      terminalId: null,
      workspaceId: null,
      surfaceKind: null,
      sessionHandle: null,
      warnings: [],
      error: '受监管 Orchestration Run（worker-start）禁止由插件进程代调（session_caller_chat_not_declarable）；请使用 tar_plan_team 生成规格文件后在 Coordinator Chat / Terminal 中亲自执行 orca orchestration 命令。',
      raw: null,
    };
  }

  const envCap = await classifyEnvironmentCapability({
    hostId,
    kind: workspaceKind,
    workspacePath,
  });

  if (envCap.hostKind !== 'local') {
    return {
      via: 'orca-cli',
      mode: 'refused',
      ok: false,
      errorClass: 'pre-launch',
      errorCode: 'REMOTE_HOST_DISPATCH_UNSUPPORTED',
      uncertain: false,
      fallbackAllowed: false,
      dispatchId: null,
      terminalId: null,
      workspaceId: null,
      surfaceKind: null,
      sessionHandle: null,
      warnings: [],
      environmentCapability: envCap,
      error: `非本机工作区（${envCap.hostKind}: ${envCap.hostId}）硬禁面板 Quick Dispatch（Q4=B）；请在本机 Coordinator 使用 tar_plan_team 配合 orca orchestration${envCap.hostKind === 'paired-server' ? ` --on ${envCap.serverName || envCap.hostId}` : ''} 编排。`,
      raw: null,
    };
  }

  const normalizedIsolation = (workspaceIsolation || worktreeMode) === 'new-child' ? 'new-child' : 'current';
  if (normalizedIsolation === 'new-child' && nonEmptyString(workspacePath) && !skipGitCheck && !envCap.isGitRepo) {
    return {
      via: 'orca-cli',
      mode: 'worktree',
      ok: false,
      errorClass: 'pre-launch',
      errorCode: 'NOT_A_GIT_REPO',
      uncertain: false,
      fallbackAllowed: false,
      dispatchId: null,
      terminalId: null,
      workspaceId: null,
      surfaceKind: null,
      sessionHandle: null,
      warnings: [],
      environmentCapability: envCap,
      error: `目录 "${workspacePath}" 不是 Git 仓库，无法创建 new-child 子工作树；请改用 current 工作区启动。`,
      raw: null,
    };
  }

  const built = buildOrcaQuickDispatchCommand({
    agent,
    model,
    effort,
    workspaceIsolation: normalizedIsolation,
    workspacePath,
    branchName,
    prompt,
    surface,
    effortSurface,
    focus,
    cliCommand,
  });

  try {
    const { stdout, stderr } = await execOrcaCliCommand(built.args, {
      command: built.command,
      execFileImpl,
      cwd: nonEmptyString(workspacePath) || undefined,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    const parsed = parseCliOutput(stdout, stderr);
    const fields = parseOrcaDispatchResult(parsed);
    // Exit 0 alone is not a success: the receipt must say ok:true, not report a failed/unknown start,
    // not report worktreeCreateOutcome:"unknown" or replayed:true, and name at least one created handle.
    if (
      !fields.ok
      || fields.state === 'failed'
      || fields.state === 'outcome_unknown'
      || fields.state === 'start_unknown'
      || fields.worktreeCreateOutcome === 'unknown'
      || fields.replayed === true
      || !fields.hasLaunchHandle
    ) {
      throw Object.assign(
        new Error(
          fields.warning
          || parsed?.error?.message
          || (fields.worktreeCreateOutcome === 'unknown'
            ? 'Orca CLI returned worktreeCreateOutcome=unknown'
            : (fields.replayed === true
                ? 'Orca CLI returned replayed=true (uncertain outcome)'
                : (parsed ? 'Orca CLI returned no launch handle' : 'Orca CLI returned no JSON result'))),
        ),
        { stdout, stderr },
      );
    }

    let focusHint = null;
    if (normalizedIsolation === 'new-child' && focus !== false) {
      if (fields.terminalId && typeof focusTerminal === 'function') {
        await Promise.resolve(focusTerminal({ terminalId: fields.terminalId })).catch(() => {});
      } else if (fields.workspaceId && typeof openWorkspace === 'function') {
        await Promise.resolve(openWorkspace({ workspaceId: fields.workspaceId })).catch(() => {});
        if (!fields.terminalId) {
          focusHint = '已切换到新子工作区；Orca Host API 1.10 暂不支持直接聚焦纯 Chat 窗格。';
        }
      }
    }

    return {
      via: 'orca-cli',
      mode: built.mode,
      command: built.command,
      surface: built.surface,
      warnings: built.warnings,
      focusHint,
      ...fields,
      ok: true,
      fallbackAllowed: false,
      uncertain: false,
      raw: parsed?.result || parsed || null,
    };
  } catch (err) {
    const parsed = parseCliOutput(err?.stdout, err?.stderr);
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
    const printed = nonEmptyString(err?.stderr) || nonEmptyString(err?.stdout);
    const error = printed && !printed.includes(message)
      ? `${message}: ${printed.slice(0, 500)}`
      : message;
    return {
      via: 'orca-cli',
      mode: built.mode,
      command: built.command,
      surface: built.surface,
      warnings: built.warnings,
      ...classification,
      ok: false,
      error,
      raw: parsed || null,
    };
  }
}

// ---------------------------------------------------------------------------
// Read-only `orca orchestration` query helpers (shared by tar_status & concurrency tracking)
// Strictly read-only: NEVER calls run-create, task-create, worker-start, send, ask, reply, or check.
// ---------------------------------------------------------------------------

async function runReadOnlyOrchestrationCli(
  args,
  {
    cliCommand = resolveOrcaCliCommand(),
    execFileImpl = execFileAsync,
    timeoutMs = DEFAULT_ORCHESTRATION_QUERY_TIMEOUT_MS,
    workspacePath = '',
    expectJson = true,
  } = {},
) {
  try {
    const { stdout, stderr } = await execOrcaCliCommand(args, {
      command: cliCommand,
      execFileImpl,
      cwd: nonEmptyString(workspacePath) || undefined,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    if (!expectJson) {
      return { ok: true, text: String(stdout || ''), raw: stdout };
    }
    const parsed = parseCliOutput(stdout, stderr);
    if (!parsed || parsed.ok === false) {
      return {
        ok: false,
        code: nonEmptyString(parsed?.error?.code) || 'ORCHESTRATION_QUERY_FAILED',
        error: nonEmptyString(parsed?.error?.message) || 'Orca orchestration query returned ok:false',
        data: parsed,
      };
    }
    return { ok: true, data: parsed.result ?? parsed, raw: parsed };
  } catch (err) {
    const parsed = parseCliOutput(err?.stdout, err?.stderr);
    return {
      ok: false,
      code: nonEmptyString(parsed?.error?.code) || (typeof err?.code === 'string' ? err.code : 'ORCHESTRATION_QUERY_ERROR'),
      error: nonEmptyString(parsed?.error?.message) || (err instanceof Error ? err.message : String(err)),
      data: parsed,
    };
  }
}

/**
 * Read-only query: `orca orchestration run-list --json`.
 */
export async function listRuns({
  environment = '',
  workspacePath = '',
  limit = null,
  cliCommand = resolveOrcaCliCommand(),
  execFileImpl = execFileAsync,
  timeoutMs = DEFAULT_ORCHESTRATION_QUERY_TIMEOUT_MS,
} = {}) {
  const args = ['orchestration', 'run-list'];
  if (nonEmptyString(environment)) args.push('--environment', environment.trim());
  if (Number.isInteger(limit) && limit > 0) args.push('--limit', String(limit));
  args.push('--json');
  const res = await runReadOnlyOrchestrationCli(args, { cliCommand, execFileImpl, timeoutMs, workspacePath });
  if (!res.ok) return { ok: false, runs: [], code: res.code, error: res.error };
  const runs = Array.isArray(res.data?.runs)
    ? res.data.runs
    : (Array.isArray(res.data) ? res.data : []);
  return { ok: true, runs, raw: res.data };
}

/**
 * Read-only query: `orca orchestration worker-list --json`.
 */
export async function listWorkers({
  runId = '',
  environment = '',
  workspacePath = '',
  terminalState = '',
  full = false,
  limit = null,
  cliCommand = resolveOrcaCliCommand(),
  execFileImpl = execFileAsync,
  timeoutMs = DEFAULT_ORCHESTRATION_QUERY_TIMEOUT_MS,
} = {}) {
  const args = ['orchestration', 'worker-list'];
  if (nonEmptyString(runId)) args.push('--run', runId.trim());
  if (nonEmptyString(environment)) args.push('--environment', environment.trim());
  if (nonEmptyString(terminalState)) args.push('--terminal-state', terminalState.trim());
  if (Number.isInteger(limit) && limit > 0) args.push('--limit', String(limit));
  args.push('--json');
  if (full === true) args.push('--full');
  const res = await runReadOnlyOrchestrationCli(args, { cliCommand, execFileImpl, timeoutMs, workspacePath });
  if (!res.ok) return { ok: false, workers: [], code: res.code, error: res.error };
  const workers = Array.isArray(res.data?.workers)
    ? res.data.workers
    : (Array.isArray(res.data?.dispatches)
        ? res.data.dispatches
        : (Array.isArray(res.data) ? res.data : []));
  return { ok: true, workers, raw: res.data };
}

/**
 * Read-only query: `orca orchestration worker-read --dispatch <id> [--cursor <c>] [--limit <n>] --json`.
 */
export async function readWorker({
  dispatchId = '',
  cursor = '',
  limit = null,
  environment = '',
  workspacePath = '',
  cliCommand = resolveOrcaCliCommand(),
  execFileImpl = execFileAsync,
  timeoutMs = DEFAULT_ORCHESTRATION_QUERY_TIMEOUT_MS,
} = {}) {
  const cleanDispatch = nonEmptyString(dispatchId);
  if (!cleanDispatch) {
    return { ok: false, code: 'INVALID_ARGUMENT', error: 'dispatchId is required', entries: [], nextCursor: null };
  }
  const args = ['orchestration', 'worker-read', '--dispatch', cleanDispatch];
  if (nonEmptyString(cursor)) args.push('--cursor', cursor.trim());
  if (Number.isInteger(limit) && limit > 0) args.push('--limit', String(limit));
  if (nonEmptyString(environment)) args.push('--environment', environment.trim());
  args.push('--json');
  const res = await runReadOnlyOrchestrationCli(args, { cliCommand, execFileImpl, timeoutMs, workspacePath });
  if (!res.ok) {
    return { ok: false, code: res.code, error: res.error, entries: [], nextCursor: null };
  }
  const entries = Array.isArray(res.data?.entries)
    ? res.data.entries
    : (Array.isArray(res.data?.messages)
        ? res.data.messages
        : (Array.isArray(res.data?.events) ? res.data.events : []));
  const nextCursor = firstNonEmpty(
    res.data?.nextCursor,
    res.data?.cursor,
    typeof res.data?.next_cursor === 'string' ? res.data.next_cursor : null,
  );
  return { ok: true, entries, nextCursor, data: res.data };
}

/**
 * Read-only query: `orca orchestration brief --dispatch <id>` (or `--task <id>`).
 */
export async function getBrief({
  dispatchId = '',
  taskId = '',
  environment = '',
  workspacePath = '',
  cliCommand = resolveOrcaCliCommand(),
  execFileImpl = execFileAsync,
  timeoutMs = DEFAULT_ORCHESTRATION_QUERY_TIMEOUT_MS,
} = {}) {
  const cleanDispatch = nonEmptyString(dispatchId);
  const cleanTask = nonEmptyString(taskId);
  if (!cleanDispatch && !cleanTask) {
    return { ok: false, code: 'INVALID_ARGUMENT', error: 'dispatchId or taskId is required', brief: '' };
  }
  const args = ['orchestration', 'brief'];
  if (cleanDispatch) args.push('--dispatch', cleanDispatch);
  else args.push('--task', cleanTask);
  if (nonEmptyString(environment)) args.push('--environment', environment.trim());

  const res = await runReadOnlyOrchestrationCli(args, {
    cliCommand,
    execFileImpl,
    timeoutMs,
    workspacePath,
    expectJson: false,
  });
  if (!res.ok) return { ok: false, code: res.code, error: res.error, brief: '' };
  const parsed = safeJsonParse(res.text);
  const briefText = typeof parsed?.result?.brief === 'string'
    ? parsed.result.brief
    : (typeof parsed?.result?.spec === 'string'
        ? parsed.result.spec
        : (typeof parsed?.brief === 'string' ? parsed.brief : res.text));
  return { ok: true, brief: briefText, raw: parsed || res.text };
}

/**
 * Read-only query: `orca agent list --json` (ADR-0006 §3.1, #94 §3).
 * Reads Orca's in-memory local active agent snapshot across all local workspaces/hidden repos;
 * NEVER touches host session-history APIs and NEVER wakes stopped WSL distros.
 */
export async function listLocalActiveAgents({
  workspacePath = '',
  cliCommand = resolveOrcaCliCommand(),
  execFileImpl = execFileAsync,
  timeoutMs = DEFAULT_ORCHESTRATION_QUERY_TIMEOUT_MS,
} = {}) {
  const args = ['agent', 'list', '--json'];
  const res = await runReadOnlyOrchestrationCli(args, { cliCommand, execFileImpl, timeoutMs, workspacePath });
  if (!res.ok) {
    return { ok: false, agents: [], omittedHostIds: [], code: res.code, error: res.error };
  }
  const rawAgents = Array.isArray(res.data?.agents)
    ? res.data.agents
    : (Array.isArray(res.data?.items)
        ? res.data.items
        : (Array.isArray(res.data) ? res.data : []));
  const agents = rawAgents.filter((row) => {
    if (!row || typeof row !== 'object') return false;
    const hostId = nonEmptyString(row.hostId);
    return !hostId || hostId.toLowerCase() === 'local';
  });
  const rawOmitted = res.data?.hostScope?.omittedHostIds
    ?? res.raw?.hostScope?.omittedHostIds
    ?? [];
  const omittedHostIds = Array.isArray(rawOmitted)
    ? [...new Set(rawOmitted.filter((x) => nonEmptyString(x)).map((x) => x.trim()))]
    : [];
  return { ok: true, agents, omittedHostIds, raw: res.data };
}

/**
 * Read-only query: `orca agent read <id> --json --limit 5` (ADR-0007 §2.3).
 * Reads structured Chat messages for a local Structured Chat session without waking stopped WSL
 * distros or touching host session-history APIs.
 */
export async function readStructuredAgentSession({
  sessionId = '',
  limit = 5,
  workspacePath = '',
  cliCommand = resolveOrcaCliCommand(),
  execFileImpl = execFileAsync,
  timeoutMs = DEFAULT_ORCHESTRATION_QUERY_TIMEOUT_MS,
} = {}) {
  const cleanSessionId = nonEmptyString(sessionId);
  if (!cleanSessionId) {
    return {
      ok: false,
      code: 'INVALID_ARGUMENT',
      error: 'sessionId is required',
      sessionId: '',
      messages: [],
      entries: [],
    };
  }
  const effectiveLimit = Number.isInteger(limit) && limit > 0 ? limit : 5;
  const args = ['agent', 'read', cleanSessionId, '--json', '--limit', String(effectiveLimit)];
  const res = await runReadOnlyOrchestrationCli(args, { cliCommand, execFileImpl, timeoutMs, workspacePath });
  if (!res.ok) {
    return {
      ok: false,
      code: res.code,
      error: res.error,
      sessionId: cleanSessionId,
      messages: [],
      entries: [],
    };
  }
  const messages = Array.isArray(res.data?.messages)
    ? res.data.messages
    : (Array.isArray(res.data?.entries)
        ? res.data.entries
        : (Array.isArray(res.data?.items)
            ? res.data.items
            : (Array.isArray(res.data) ? res.data : [])));
  return {
    ok: true,
    sessionId: cleanSessionId,
    messages,
    entries: messages,
    data: res.data,
    raw: res.raw,
  };
}

export const listOrchestrationRuns = listRuns;
export const listOrchestrationWorkers = listWorkers;
export const readOrchestrationWorker = readWorker;
export const getOrchestrationBrief = getBrief;
