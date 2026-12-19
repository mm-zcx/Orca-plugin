import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const DEFAULT_CATALOG_TTL_MS = 5 * 60 * 1000;
export const DEFAULT_PROBE_TIMEOUT_MS = 8000;

const WINDOWS_BATCH_RE = /\.(cmd|bat)$/i;
// cmd.exe expands %VAR% even inside quotes, and a shim may enable delayed expansion for !
const CMD_UNSAFE_RE = /[%!\r\n\0]/;

export function resolveOrcaCliCommand({ env = process.env, platform = process.platform } = {}) {
  const configured = typeof env?.ORCA_CLI_COMMAND === 'string' ? env.ORCA_CLI_COMMAND.trim() : '';
  if (configured) return configured;
  if (env?.ORCA_DEV_REPO_ROOT) return 'orca-dev';
  if (platform === 'linux') return 'orca-ide';
  if (platform === 'win32') return 'orca.cmd';
  return 'orca';
}

function quoteCmdArg(arg) {
  const doubled = arg
    .replace(/(\\*)"/g, (_, backslashes) => `${backslashes}${backslashes}""`)
    .replace(/(\\+)$/, '$1$1');
  return `"${doubled}"`;
}

export function buildWindowsBatchInvocation(command, args = []) {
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
    file: process.env.ComSpec || 'cmd.exe',
    // /d skips AutoRun; /s strips only the outer quotes of the wrapped line
    args: ['/d', '/s', '/c', `"${line}"`],
  };
}

export async function execOrcaCliCommand(
  args,
  { command = resolveOrcaCliCommand(), execFileImpl = execFileAsync, ...execOptions } = {},
) {
  if (process.platform === 'win32' && WINDOWS_BATCH_RE.test(command)) {
    const invocation = buildWindowsBatchInvocation(command, args);
    return execFileImpl(invocation.file, invocation.args, {
      ...execOptions,
      windowsVerbatimArguments: true,
    });
  }
  return execFileImpl(command, args, execOptions);
}

const SKIP_META_AGENTS = new Set(['claude-agent-teams']);

const PREFERRED_AGENT_ORDER = [
  'claude',
  'codex',
  'gemini',
  'antigravity',
  'dsh',
  'opencode',
  'pi',
  'cursor',
  'copilot',
  'kimi',
  'zcode',
];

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

async function runOrcaJson(args, { execFileImpl = execFileAsync, timeoutMs = DEFAULT_PROBE_TIMEOUT_MS } = {}) {
  try {
    const { stdout } = await execOrcaCliCommand(args, {
      execFileImpl,
      timeout: timeoutMs,
      maxBuffer: 8 * 1024 * 1024,
    });
    return { ok: true, data: safeJsonParse(stdout), raw: stdout };
  } catch (err) {
    const combined = `${err?.stdout || ''}\n${err?.stderr || ''}`.trim();
    const parsed = safeJsonParse(combined);
    return {
      ok: false,
      data: parsed,
      error: parsed?.error?.message || err?.message || String(err),
    };
  }
}

function normalizeEffortList(raw) {
  return Array.isArray(raw)
    ? raw
        .filter((e) => e && typeof e.value === 'string' && e.value.trim())
        .map((e) => ({
          value: e.value.trim(),
          label: typeof e.label === 'string' && e.label.trim() ? e.label.trim() : e.value.trim(),
        }))
    : [];
}

function normalizeModelEntry(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string' || !raw.id.trim()) {
    return null;
  }
  const efforts = normalizeEffortList(raw.efforts);
  const chatEfforts = normalizeEffortList(raw.chatEfforts);
  const effortsKnown = typeof raw.effortsKnown === 'boolean' ? raw.effortsKnown : true;
  return {
    id: raw.id.trim(),
    resolvedModel: typeof raw.resolvedModel === 'string' ? raw.resolvedModel.trim() : raw.id.trim(),
    label: typeof raw.label === 'string' && raw.label.trim() ? raw.label.trim() : raw.id.trim(),
    description: typeof raw.description === 'string' ? raw.description.trim() : '',
    isDefault: Boolean(raw.isDefault),
    defaultEffort: typeof raw.defaultEffort === 'string' && raw.defaultEffort.trim() ? raw.defaultEffort.trim() : null,
    efforts,
    chatEfforts,
    effortsKnown,
  };
}

function dedupeModels(models) {
  // Keep explicit model IDs first, avoid redundant alias duplicates that resolve to the exact same model unless no concrete id exists
  const out = [];
  const seenIds = new Set();
  for (const m of models) {
    if (!m || seenIds.has(m.id)) continue;
    seenIds.add(m.id);
    out.push(m);
  }
  return out;
}

// Errors that mean the --worktree flag or selector itself was refused, so a host-wide retry is worth one more call.
// An agent without model support (capability_unsupported) answers the same either way and is not retried.
const WORKTREE_FLAG_ERROR_CODES = new Set([
  'selector_not_found',
  'selector_ambiguous',
  'invalid_argument',
  'invalid_environment',
  'incompatible_runtime',
  'runtime_unsupported',
  'unsupported_platform',
  'worktree_execution_host_unresolved',
  'not_found',
]);

function refusedWorktreeFlag(res) {
  // ok:false can arrive on a zero exit too, so read the body and not only the spawn result
  if (res?.ok === true && res?.data?.ok !== false) return false;
  const code = res?.data?.error?.code || '';
  return WORKTREE_FLAG_ERROR_CODES.has(code) || /unknown flag/i.test(res?.error || '');
}

async function runOrcaJsonForWorkspace(args, { execFileImpl, timeoutMs, workspacePath }) {
  if (!workspacePath) {
    return runOrcaJson(args, { execFileImpl, timeoutMs });
  }
  const scoped = await runOrcaJson([...args, '--worktree', `path:${workspacePath}`], {
    execFileImpl,
    timeoutMs,
  });
  if (!refusedWorktreeFlag(scoped)) return scoped;
  return runOrcaJson(args, { execFileImpl, timeoutMs });
}

export async function probeOrcaAgentCatalog({
  execFileImpl = execFileAsync,
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  workspacePath = '',
} = {}) {
  const scope = {
    execFileImpl,
    timeoutMs,
    workspacePath: typeof workspacePath === 'string' && workspacePath.trim() ? workspacePath.trim() : '',
  };
  const installedRes = await runOrcaJsonForWorkspace(['agent', 'installed', '--json'], scope);
  const rawInstalled = Array.isArray(installedRes.data?.result?.agents)
    ? installedRes.data.result.agents
    : [];

  if (rawInstalled.length === 0) {
    return {
      probedAt: Date.now(),
      source: 'fallback',
      workspacePath: scope.workspacePath || null,
      modelsDifferByWorkspace: false,
      agents: [
        {
          id: 'claude',
          name: 'Claude',
          isDefault: true,
          available: true,
          unavailableReason: null,
          supportsModel: true,
          models: [],
        },
        {
          id: 'codex',
          name: 'Codex',
          isDefault: false,
          available: true,
          unavailableReason: null,
          supportsModel: true,
          models: [],
        },
      ],
    };
  }

  const filtered = rawInstalled.filter((a) => a && typeof a.id === 'string' && !SKIP_META_AGENTS.has(a.id));

  let modelsDifferByWorkspace = false;
  const probedAgents = await Promise.all(
    filtered.map(async (item) => {
      const id = item.id.trim();
      const name = typeof item.name === 'string' && item.name.trim() ? item.name.trim() : id;
      const modelRes = await runOrcaJsonForWorkspace(['agent', 'models', '--agent', id, '--json'], scope);
      if (modelRes.data?.result?.modelsDifferByWorkspace === true) modelsDifferByWorkspace = true;

      if (modelRes.ok && modelRes.data?.ok && Array.isArray(modelRes.data?.result?.models)) {
        const models = dedupeModels(modelRes.data.result.models.map(normalizeModelEntry).filter(Boolean));
        return {
          id,
          name,
          isDefault: Boolean(item.default),
          available: true,
          unavailableReason: null,
          supportsModel: models.length > 0,
          models,
        };
      }

      const errCode = modelRes.data?.error?.code || '';
      const errData = modelRes.data?.error?.data || {};
      const reason = errData?.unavailable?.reason || errCode || modelRes.error || 'unavailable';
      const fallbackModels = Array.isArray(errData?.models)
        ? dedupeModels(errData.models.map(normalizeModelEntry).filter(Boolean))
        : [];

      const capabilityUnsupported = errCode === 'capability_unsupported';
      return {
        id,
        name,
        isDefault: Boolean(item.default),
        available: capabilityUnsupported,
        unavailableReason: capabilityUnsupported ? 'model_flag_unsupported' : String(reason),
        supportsModel: !capabilityUnsupported && fallbackModels.length > 0,
        models: fallbackModels,
      };
    }),
  );

  probedAgents.sort((a, b) => {
    if (a.available !== b.available) return a.available ? -1 : 1;
    const ia = PREFERRED_AGENT_ORDER.indexOf(a.id);
    const ib = PREFERRED_AGENT_ORDER.indexOf(b.id);
    const ra = ia === -1 ? 999 : ia;
    const rb = ib === -1 ? 999 : ib;
    if (ra !== rb) return ra - rb;
    return a.id.localeCompare(b.id);
  });

  return {
    probedAt: Date.now(),
    source: 'orca-cli',
    workspacePath: scope.workspacePath || null,
    modelsDifferByWorkspace,
    agents: probedAgents,
  };
}

function pickEffort(efforts, preferredValues) {
  if (!Array.isArray(efforts) || efforts.length === 0) return 'auto';
  const values = new Set(efforts.map((e) => e.value));
  for (const cand of preferredValues) {
    if (values.has(cand)) return cand;
  }
  return efforts[0].value;
}

function isFastModel(m) {
  const hay = `${m.id} ${m.label} ${m.description}`.toLowerCase();
  return /flash|haiku|luna|mini|fast|lite/.test(hay);
}

function isHeavyModel(m) {
  const hay = `${m.id} ${m.label} ${m.description}`.toLowerCase();
  return /opus|fable|astra|pro|carbon|max/.test(hay) && !isFastModel(m);
}

export function suggestDefaultTracksFromCatalog(catalog) {
  const agents = Array.isArray(catalog?.agents) ? catalog.agents : [];
  const ready = agents.filter((a) => a.available);
  const primary = ready.find((a) => a.supportsModel && a.models.length > 0) || ready[0] || agents[0];

  if (!primary) {
    return {
      deep: { agent: 'claude', model: 'auto', effort: 'auto', worktreeMode: 'current' },
      balanced: { agent: 'claude', model: 'auto', effort: 'auto', worktreeMode: 'current' },
      execution: { agent: 'claude', model: 'auto', effort: 'auto', worktreeMode: 'new-child' },
    };
  }

  const models = Array.isArray(primary.models) ? primary.models : [];
  const defaultModel = models.find((m) => m.isDefault) || models[0] || null;
  const nonFastDefault = defaultModel && !isFastModel(defaultModel)
    ? defaultModel
    : (models.find((m) => !isFastModel(m)) || defaultModel);

  const deepModel = models.find((m) => m.isDefault && !isFastModel(m))
    || models.find(isHeavyModel)
    || nonFastDefault;
  const balancedModel = nonFastDefault || defaultModel;
  const fastModelSameAgent = models.find(isFastModel) || null;

  // If the primary agent has a dedicated fast/flash/haiku model, prefer it for execution;
  // otherwise look for another ready agent with a fast model (e.g. dsh deepseek-v4-flash) or fall back to primary with low effort.
  let execAgent = primary;
  let execModel = fastModelSameAgent || balancedModel;
  if (!fastModelSameAgent) {
    const otherFast = ready.find((a) => a.id !== primary.id && a.models.some(isFastModel));
    if (otherFast) {
      execAgent = otherFast;
      execModel = otherFast.models.find(isFastModel) || otherFast.models[0];
    }
  }

  return {
    deep: {
      agent: primary.id,
      model: deepModel ? deepModel.id : 'auto',
      effort: deepModel ? pickEffort(deepModel.efforts, ['xhigh', 'high', 'max', 'medium']) : 'auto',
      worktreeMode: 'current',
    },
    balanced: {
      agent: primary.id,
      model: balancedModel ? balancedModel.id : 'auto',
      effort: balancedModel ? pickEffort(balancedModel.efforts, ['medium', 'high', 'low']) : 'auto',
      worktreeMode: 'current',
    },
    execution: {
      agent: execAgent.id,
      model: execModel ? execModel.id : 'auto',
      effort: execModel ? pickEffort(execModel.efforts, ['low', 'medium', 'off']) : 'auto',
      worktreeMode: 'new-child',
    },
  };
}

export function createOrcaCatalogCache({
  ttlMs = DEFAULT_CATALOG_TTL_MS,
  probeFn = probeOrcaAgentCatalog,
  now = Date.now,
} = {}) {
  const cacheByKey = new Map();
  const inFlightByKey = new Map();

  async function getCatalog({ forceRefresh = false, ...probeOptions } = {}) {
    const key = JSON.stringify(probeOptions, Object.keys(probeOptions).sort());
    const entry = cacheByKey.get(key);
    const currentNow = now();
    if (!forceRefresh && entry && (currentNow - entry.probedAt) < ttlMs) {
      return entry.value;
    }
    // A refresh already running for this key answers every caller that asks for the same catalog
    if (inFlightByKey.has(key)) {
      return inFlightByKey.get(key);
    }
    const pending = Promise.resolve()
      .then(() => probeFn(probeOptions))
      .then((res) => {
        cacheByKey.set(key, { value: res, probedAt: now() });
        return res;
      })
      .finally(() => {
        if (inFlightByKey.get(key) === pending) inFlightByKey.delete(key);
      });
    inFlightByKey.set(key, pending);
    return pending;
  }

  function peek() {
    let latest = null;
    for (const entry of cacheByKey.values()) {
      if (!latest || entry.probedAt > latest.probedAt) latest = entry;
    }
    return latest ? latest.value : null;
  }

  return { getCatalog, peek };
}
