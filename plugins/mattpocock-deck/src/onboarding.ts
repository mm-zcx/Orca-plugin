import crypto from 'node:crypto';
import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import type { PluginEvents } from 'orca/worker';
import type { ChecksData, SkillListEntry, WorkspaceDetectData } from './deck-contract.d.ts';
import type { DeckCoreModule, DeckCoreRuntime } from './core-facade.ts';
import type {
  HermesConfigState,
  OnboardingBackendCliStatus,
  OnboardingCoreCheckItem,
  OnboardingDismissRecord,
  OnboardingDismissRequest,
  OnboardingDismissResult,
  OnboardingStageId,
  OnboardingStageInfo,
  OnboardingStageStatus,
  OnboardingStateData,
  OnboardingStateRequest,
  SkillLang,
} from './orca-types.ts';
import {
  canonicalSkillRootFor,
  classifyAgentSkillReadinessStatus,
  ensureAgentSkillProjection,
  inspectHermesExternalDirsConfig,
  listSkillStatuses,
  readManagedManifest,
  resolveAgentSyncProfile,
  resolveEffectiveSkillLang,
} from './skill-installer.ts';
import type { WorkspaceSyncController } from './workspace-sync.ts';

/**
 * Mirrors `ONBOARDING_STEPS` in `packages/mattpocock-deck/src/shared/tracker/guide-steps.ts` (FS-16).
 * Order 3 (`checks:coreReady`) precedes and blocks Order 4 (`tracker:initialized`).
 */
export interface OnboardingStepSpec {
  readonly id: OnboardingStageId;
  readonly order: 1 | 2 | 3 | 4;
  readonly scope: 'machine' | 'project';
  readonly blocksStages: readonly OnboardingStageId[];
}

export const ONBOARDING_STEPS: ReadonlyArray<OnboardingStepSpec> = Object.freeze([
  Object.freeze({
    id: 'skills:installed' as const,
    order: 1 as const,
    scope: 'machine' as const,
    blocksStages: Object.freeze(['tracker:initialized' as const]),
  }),
  Object.freeze({
    id: 'selection:backendSelected' as const,
    order: 2 as const,
    scope: 'project' as const,
    blocksStages: Object.freeze(['checks:coreReady' as const, 'tracker:initialized' as const]),
  }),
  Object.freeze({
    id: 'checks:coreReady' as const,
    order: 3 as const,
    scope: 'project' as const,
    blocksStages: Object.freeze(['tracker:initialized' as const]),
  }),
  Object.freeze({
    id: 'tracker:initialized' as const,
    order: 4 as const,
    scope: 'project' as const,
    blocksStages: Object.freeze([] as const),
  }),
]);

const KNOWN_BACKENDS = ['github', 'gitlab', 'gitea', 'markdown'] as const;
const REMOTE_BACKENDS = ['github', 'gitlab', 'gitea'] as const;
type KnownBackendId = (typeof KNOWN_BACKENDS)[number];
type RemoteBackendId = (typeof REMOTE_BACKENDS)[number];

const BACKEND_CORE_CHECKS: Readonly<Record<KnownBackendId, readonly string[]>> = Object.freeze({
  github: Object.freeze(['gh:installed', 'gh:authed', 'gh:remote']),
  gitlab: Object.freeze(['glab:installed', 'glab:authed', 'glab:repoAccess']),
  gitea: Object.freeze(['tea:installed', 'tea:authed', 'tea:repoAccess']),
  markdown: Object.freeze(['md:scratchWritable']),
});

const BLOCKING_REMOTE_CHECKS = new Set<string>(['gh:remote', 'glab:repoAccess', 'tea:repoAccess']);
const EXPLICIT_CHECK_FAIL_STATUSES = new Set<string>(['fail', 'failed', 'error', 'current']);
const ONBOARDING_PROJECT_PREFIX = 'matt-deck:onboarding:proj:';
const ONBOARDING_WORKSPACE_PREFIX = 'matt-deck:onboarding:ws:';
const PREF_KEY_HASH_LENGTH = 16;
const CLI_PROBE_CACHE_TTL_MS = 60_000;
const HERMES_MANUAL_CONFIG_ACCEPT_TOKEN = '__hermes_manual_config__';

export const ONBOARDING_WATCHER_DEBOUNCE_MS = 250;
export const ONBOARDING_TOOL_PROBE_THROTTLE_MS = 1_500;
export const ONBOARDING_WATCHER_MAX_DURATION_MS = 10 * 60 * 1000;

export interface OnboardingDeps {
  readonly core?: Pick<DeckCoreModule, 'onboardingPrefKey'>;
  readonly runtime: Pick<DeckCoreRuntime, 'services' | 'assembly' | 'ipcServer'>;
  readonly workspaceSync: Pick<WorkspaceSyncController, 'getSnapshot'>;
  readonly realHomeDir: string;
  readonly pluginRoot: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly now?: () => number;
  readonly isIpcReady?: () => boolean;
  readonly isSqliteAvailable?: () => boolean;
  readonly listSkills?: (opts: {
    cwd: string | null;
    realHomeDir: string;
    pluginRoot: string;
    agent?: string;
    lang?: SkillLang;
    env?: NodeJS.ProcessEnv;
  }) => Promise<{ lang: SkillLang; skills: SkillListEntry[] }>;
  /** Resolves the effective Agent for Stage 1 skill readiness evaluation (AS-07). Defaults to `'claude'`. */
  readonly resolveEffectiveAgent?: (cwd: string | null) => Promise<string>;
  /** Set to false to disable silent auto-projection during Stage 1 evaluation (defaults to true). */
  readonly enableAutoProjection?: boolean;
  readonly probeBackendCli?: (backendId: 'github' | 'gitlab' | 'gitea') => Promise<OnboardingBackendCliStatus>;
}

/** Matches `packages/mattpocock-deck/src/shared/workspaceKey.ts` (`keyOf`) for byte-identical pref key hashes. */
function canonicalWorkspaceKey(raw: unknown, platform: string = process.platform): string {
  if (raw == null) return '';
  let s = String(raw).trim();
  if (!s) return '';
  const isWin = platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(s) || s.includes('\\');
  if (isWin) {
    s = s.replace(/\\/g, '/');
    if (s.startsWith('//')) {
      s = '//' + s.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/');
    } else {
      s = s.replace(/\/+/g, '/');
    }
    s = s.toLowerCase();
    const keep = /^[a-z]:\/$/.test(s) || s === '/';
    if (!keep) {
      while (s.length > 1 && s.endsWith('/')) {
        if (s === '//') break;
        s = s.slice(0, -1);
      }
    }
    return s;
  }
  s = s.replace(/\/+/g, '/');
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  if (s.startsWith('//')) {
    s = '/' + s.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/');
    if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1);
  }
  return s;
}

function hash16(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return '';
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest('hex').slice(0, PREF_KEY_HASH_LENGTH);
}

/** Resolves `matt-deck:onboarding:proj:<projHash16>` (Git project) or `matt-deck:onboarding:ws:<wsHash16>` (non-Git). */
export function resolveOnboardingPrefKey(
  projectId: string | null | undefined,
  cwd: string | null | undefined,
  core?: Pick<DeckCoreModule, 'onboardingPrefKey'>,
): string | null {
  if (typeof core?.onboardingPrefKey === 'function') {
    const key = core.onboardingPrefKey(projectId, cwd);
    return key || null;
  }
  const proj = typeof projectId === 'string' ? projectId.trim() : '';
  if (proj) {
    const h = hash16(proj);
    return h ? `${ONBOARDING_PROJECT_PREFIX}${h}` : null;
  }
  const canon = canonicalWorkspaceKey(cwd);
  if (!canon) return null;
  const h = hash16(canon);
  return h ? `${ONBOARDING_WORKSPACE_PREFIX}${h}` : null;
}

export function parseOnboardingDismissRecord(raw: unknown): OnboardingDismissRecord | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    if (typeof parsed.dismissedAt !== 'number' || !Number.isFinite(parsed.dismissedAt)) return null;
    if (typeof parsed.dismissedStageHash !== 'string') return null;
    return {
      dismissedAt: parsed.dismissedAt,
      dismissedStageHash: parsed.dismissedStageHash,
    };
  } catch {
    return null;
  }
}

export function computeFailingStageHash(stages: ReadonlyArray<Pick<OnboardingStageInfo, 'id' | 'status'>>): string {
  return stages
    .filter((stage) => stage.status !== 'passed')
    .map((stage) => stage.id)
    .join('|');
}

async function isRegularFile(target: string): Promise<boolean> {
  try {
    const stat = await fs.stat(target);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function readTextOrNull(target: string): Promise<string | null> {
  try {
    return await fs.readFile(target, 'utf8');
  } catch {
    return null;
  }
}

function normalizeKnownBackend(raw: unknown): KnownBackendId | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().replace(/^['"]|['"]$/g, '').toLowerCase();
  if (v === 'github' || v === 'gitlab' || v === 'gitea' || v === 'markdown') return v;
  if (v === 'local') return 'markdown';
  return null;
}

function isRemoteBackend(id: string | null | undefined): id is RemoteBackendId {
  return id === 'github' || id === 'gitlab' || id === 'gitea';
}

/** Read-only parse of `docs/agents/workspace.yaml` (or legacy `workspace.json`) without mutating anything. */
async function readExplicitWorkspaceYamlBackend(cwd: string): Promise<KnownBackendId | null> {
  const yamlText = await readTextOrNull(path.join(cwd, 'docs', 'agents', 'workspace.yaml'));
  if (yamlText !== null) {
    for (const rawLine of yamlText.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim();
      const match = line.match(/^backendId\s*:\s*(.+)$/);
      if (match) {
        const parsed = normalizeKnownBackend(match[1]);
        if (parsed) return parsed;
      }
    }
  }
  const jsonText = await readTextOrNull(path.join(cwd, 'docs', 'agents', 'workspace.json'));
  if (jsonText !== null) {
    try {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>;
      const id = normalizeKnownBackend(parsed?.backendId);
      if (id) return id;
    } catch {
      // ignore invalid legacy JSON
    }
  }
  return null;
}

/** Read-only parse of `docs/agents/issue-tracker.md` matching `parseIssueTracker` in engine kernel. */
function parseIssueTrackerBackend(raw: string): KnownBackendId | null {
  const text = raw.replace(/^\uFEFF/, '').trim();
  if (!text) return null;
  if (/^#\s*issue\s*tracker\s*:\s*gitlab/im.test(text)) return 'gitlab';
  if (/^#\s*issue\s*tracker\s*:\s*gitea/im.test(text)) return 'gitea';
  if (/^#\s*issue\s*tracker\s*:\s*(markdown|local)/im.test(text)) return 'markdown';
  if (/^#\s*issue\s*tracker\s*:\s*github/im.test(text)) return 'github';
  if (/gitlab/i.test(text)) return 'gitlab';
  if (/gitea/i.test(text)) return 'gitea';
  if (/github/i.test(text) && /gh\s+(issue|api|auth)|github\s*issues/i.test(text)) return 'github';
  return null;
}

/** Read-only extraction of first remote hostname from `.git/config` for Stage 2 UI hint. */
async function readGitRemoteHostHint(cwd: string): Promise<string | null> {
  const configText = await readTextOrNull(path.join(cwd, '.git', 'config'));
  if (!configText) return null;
  const urlMatch = /^\s*url\s*=\s*(.+)$/m.exec(configText);
  if (!urlMatch?.[1]) return null;
  const rawUrl = urlMatch[1].trim();
  const httpsMatch = /^https?:\/\/([^/:?#]+)/i.exec(rawUrl);
  if (httpsMatch?.[1]) return httpsMatch[1];
  const sshMatch = /^[^@\s]+@([^:/\s]+):/.exec(rawUrl);
  if (sshMatch?.[1]) return sshMatch[1];
  return null;
}

const cliProbeCache = new Map<string, { at: number; value: OnboardingBackendCliStatus }>();

export function clearOnboardingCliProbeCache(): void {
  cliProbeCache.clear();
}

async function isCommandOnPath(command: string): Promise<boolean> {
  const pathEnv = process.env.PATH || '';
  const dirs = pathEnv.split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32'
    ? (process.env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : [''];
  for (const dir of dirs) {
    for (const ext of exts) {
      const full = path.join(dir, `${command}${ext}`);
      try {
        await fs.access(full, process.platform === 'win32' ? fsConstants.F_OK : fsConstants.X_OK);
        return true;
      } catch {
        // continue
      }
    }
  }
  return false;
}

/**
 * FS-15：未选后端时仅探测 PATH 是否安装二进制，存在即返回中性态 `'installed'`（彻底消除 `needs-login` 假告警）。
 */
export async function defaultProbeBackendCli(backendId: 'github' | 'gitlab' | 'gitea'): Promise<OnboardingBackendCliStatus> {
  const now = Date.now();
  const cached = cliProbeCache.get(backendId);
  if (cached && now - cached.at < CLI_PROBE_CACHE_TTL_MS) {
    return cached.value;
  }
  const bin = backendId === 'github' ? 'gh' : backendId === 'gitlab' ? 'glab' : 'tea';
  // Read-only PATH probe (zero child_process in plugins/mattpocock-deck/src outside orca-cli.ts);
  // full CLI auth status is derived from the engine's check catalog via `deriveCliStatusFromChecks`.
  const exists = await isCommandOnPath(bin);
  const value: OnboardingBackendCliStatus = exists
    ? { id: backendId, available: true, cliStatus: 'installed' }
    : { id: backendId, available: false, cliStatus: 'not-installed' };
  cliProbeCache.set(backendId, { at: now, value });
  return value;
}

function isCheckPass(status: string): boolean {
  const norm = status.trim().toLowerCase();
  return norm === 'done' || norm === 'pass' || norm === 'ok';
}

function isCheckExplicitFail(status: string): boolean {
  return EXPLICIT_CHECK_FAIL_STATUSES.has(status.trim().toLowerCase());
}

function fixKindForCheck(id: string): OnboardingCoreCheckItem['fixKind'] {
  if (id.endsWith(':authed')) return 'cli-login';
  if (id.endsWith(':installed')) return 'cli-install';
  if (BLOCKING_REMOTE_CHECKS.has(id)) return 'remote-fix';
  return 'recheck';
}

function resolveProjectIdFromSync(
  deps: OnboardingDeps,
  cwd: string | null,
  explicitProjectId: string | null | undefined,
): string | null {
  if (typeof explicitProjectId === 'string' && explicitProjectId.trim()) {
    return explicitProjectId.trim();
  }
  if (explicitProjectId === null) {
    return null;
  }
  if (!cwd) return null;
  const targetKey = canonicalWorkspaceKey(cwd);
  const workspaces = deps.workspaceSync.getSnapshot().workspaces;
  for (const ws of workspaces) {
    if (canonicalWorkspaceKey(ws.path) === targetKey) {
      return typeof ws.projectId === 'string' && ws.projectId.trim() ? ws.projectId.trim() : null;
    }
  }
  return null;
}

function isWorkspaceRemote(deps: OnboardingDeps, cwd: string | null): boolean {
  if (!cwd) return false;
  const targetKey = canonicalWorkspaceKey(cwd);
  const workspaces = deps.workspaceSync.getSnapshot().workspaces;
  for (const ws of workspaces) {
    if (canonicalWorkspaceKey(ws.path) === targetKey) {
      return typeof ws.hostId === 'string' && ws.hostId.trim() !== '' && ws.hostId.trim() !== 'local';
    }
  }
  return false;
}

/**
 * FS-15：仅当 `authed.status` 属于明确失败集（`'fail' | 'failed' | 'error' | 'current'`）才判 `'needs-login'`；
 * 网络超时等 `'pending'` 态诚实返回中性态 `'installed'`。
 */
export function deriveCliStatusFromChecks(
  backendId: 'github' | 'gitlab' | 'gitea',
  checksData: ChecksData | null,
): OnboardingBackendCliStatus | null {
  if (!checksData || checksData.backendId !== backendId || !Array.isArray(checksData.items)) return null;
  const prefix = backendId === 'github' ? 'gh' : backendId === 'gitlab' ? 'glab' : 'tea';
  const installed = checksData.items.find((it) => String(it?.id ?? '') === `${prefix}:installed`);
  const authed = checksData.items.find((it) => String(it?.id ?? '') === `${prefix}:authed`);
  if (!installed && !authed) return null;
  if (installed && !isCheckPass(String(installed.status ?? ''))) {
    if (isCheckExplicitFail(String(installed.status ?? ''))) {
      return { id: backendId, available: false, cliStatus: 'not-installed' };
    }
    return null;
  }
  if (authed && !isCheckPass(String(authed.status ?? ''))) {
    if (isCheckExplicitFail(String(authed.status ?? ''))) {
      return { id: backendId, available: false, cliStatus: 'needs-login' };
    }
    return { id: backendId, available: true, cliStatus: 'installed' };
  }
  if (installed && authed && isCheckPass(String(installed.status ?? '')) && isCheckPass(String(authed.status ?? ''))) {
    return { id: backendId, available: true, cliStatus: 'ready' };
  }
  return null;
}

function deriveBackendRecommendation(
  detectData: WorkspaceDetectData | null,
  gitRemoteHostHint: string | null,
): {
  recommendedBackendId: KnownBackendId | null;
  recommendReason: 'single-remote' | 'no-remote' | 'ambiguous-remotes';
  remoteHostHint: string | null;
} {
  if (!detectData) {
    return {
      recommendedBackendId: 'markdown',
      recommendReason: 'no-remote',
      remoteHostHint: gitRemoteHostHint,
    };
  }
  const matchedRemotes: Array<{ id: RemoteBackendId; reason?: string }> = [];
  const seen = new Set<RemoteBackendId>();
  const candidates = Array.isArray(detectData.candidates) ? detectData.candidates : [];
  for (const c of candidates) {
    if (!c || c.available !== true || !isRemoteBackend(c.id)) continue;
    if (seen.has(c.id)) continue;
    seen.add(c.id);
    matchedRemotes.push({ id: c.id, ...(typeof c.reason === 'string' && c.reason.trim() ? { reason: c.reason.trim() } : {}) });
  }
  if (isRemoteBackend(detectData.backendId) && !seen.has(detectData.backendId)) {
    seen.add(detectData.backendId);
    matchedRemotes.push({ id: detectData.backendId });
  }

  if (matchedRemotes.length === 1) {
    const only = matchedRemotes[0]!;
    return {
      recommendedBackendId: only.id,
      recommendReason: 'single-remote',
      remoteHostHint: only.reason ?? gitRemoteHostHint,
    };
  }
  if (matchedRemotes.length > 1) {
    return {
      recommendedBackendId: null,
      recommendReason: 'ambiguous-remotes',
      remoteHostHint: gitRemoteHostHint,
    };
  }
  return {
    recommendedBackendId: 'markdown',
    recommendReason: 'no-remote',
    remoteHostHint: gitRemoteHostHint,
  };
}

export async function evaluateOnboardingState(
  deps: OnboardingDeps,
  req: OnboardingStateRequest = {},
): Promise<OnboardingStateData> {
  const lang = req.lang === 'en' ? 'en' : 'zh';
  const env = deps.env ?? process.env;
  const rawCwd = typeof req.cwd === 'string' && req.cwd.trim() ? req.cwd.trim() : deps.workspaceSync.getSnapshot().focusedCwd;
  const cwd = rawCwd
    ? await deps.runtime.assembly.canonicalKey(path.resolve(rawCwd)).catch(() => path.resolve(rawCwd))
    : null;
  const projectId = resolveProjectIdFromSync(deps, cwd, req.projectId);
  const prefKey = resolveOnboardingPrefKey(projectId, cwd, deps.core);
  const acceptedSet = new Set<string>(
    Array.isArray(req.acceptedConflicts)
      ? req.acceptedConflicts.filter((s): s is string => typeof s === 'string' && s.trim().length > 0)
      : [],
  );

  // Read ui-prefs once for both unified SkillLang resolution (FS-18) and dismiss record.
  let prefsMap: Record<string, string> = {};
  try {
    const prefsRes = await deps.runtime.services.settingsLogs.getPrefs();
    if (prefsRes.ok && prefsRes.data?.prefs) {
      prefsMap = prefsRes.data.prefs;
    }
  } catch {
    prefsMap = {};
  }

  // ---- Stage 1: skills:installed (FS-18: unified SkillLang + Hermes truth + auto-projection) ----
  let probeError: string | undefined;
  let skillEntries: SkillListEntry[] = [];
  const effectiveAgent = deps.resolveEffectiveAgent
    ? ((await deps.resolveEffectiveAgent(cwd).catch(() => 'claude'))?.trim() || 'claude')
    : 'claude';
  const agentProfile = resolveAgentSyncProfile(effectiveAgent, deps.realHomeDir, env);
  const canonicalRoot = canonicalSkillRootFor(deps.realHomeDir);
  const canonicalManifest = await readManagedManifest(canonicalRoot).catch(() => null);
  const skillLangResolution = resolveEffectiveSkillLang({
    prefs: prefsMap,
    manifestLang: canonicalManifest?.lang,
  });
  let installedLang: SkillLang = skillLangResolution.effectiveLang;

  // FS-18 Trigger ③: fail-open silent projection when canonical root has skills and symlink agent misses links.
  if (deps.enableAutoProjection !== false && agentProfile.strategy === 'symlink' && !isWorkspaceRemote(deps, cwd)) {
    await ensureAgentSkillProjection({
      agent: effectiveAgent,
      cwd,
      realHomeDir: deps.realHomeDir,
      pluginRoot: deps.pluginRoot,
      env,
      isRemoteWorkspace: false,
    }).catch(() => {});
  }

  let hermesConfigState: HermesConfigState | undefined;
  if (agentProfile.strategy === 'manual-config') {
    const hermesInspection = await inspectHermesExternalDirsConfig(deps.realHomeDir, env);
    hermesConfigState = hermesInspection.state;
  }

  try {
    const listFn = deps.listSkills ?? ((opts) => listSkillStatuses(opts));
    const listed = await listFn({
      cwd,
      realHomeDir: deps.realHomeDir,
      pluginRoot: deps.pluginRoot,
      agent: effectiveAgent,
      ...(skillLangResolution.evaluationLang ? { lang: skillLangResolution.evaluationLang } : {}),
      env,
    });
    skillEntries = Array.isArray(listed.skills) ? listed.skills : [];
    if (listed.lang === 'zh' || listed.lang === 'en') {
      installedLang = listed.lang;
    }
  } catch (err) {
    probeError = err instanceof Error ? err.message : String(err);
  }

  let readyCount = 0;
  let missingCount = 0;
  let outdatedCount = 0;
  let conflictCount = 0;
  let symlinkBlockedCount = 0;
  const conflictItems: Array<{ name: string; diffFiles: string[]; diffCount: number }> = [];
  const symlinkBlockedNames: string[] = [];
  const missingNames: string[] = [];
  const outdatedNames: string[] = [];
  let bundledVersion = 'v1.3.2';

  for (const entry of skillEntries) {
    if (entry.bundledVersion) bundledVersion = entry.bundledVersion;
    const st = entry.status ?? (entry.installed ? 'ready' : 'missing');
    if (st === 'ready') {
      readyCount += 1;
    } else if (st === 'missing') {
      missingCount += 1;
      missingNames.push(entry.name);
    } else if (st === 'outdated') {
      outdatedCount += 1;
      outdatedNames.push(entry.name);
    } else if (st === 'conflict') {
      if (acceptedSet.has(entry.name)) {
        readyCount += 1;
      } else {
        conflictCount += 1;
        conflictItems.push({
          name: entry.name,
          diffFiles: Array.isArray(entry.diffFiles) ? entry.diffFiles.slice(0, 5) : [],
          diffCount: typeof entry.diffCount === 'number' ? entry.diffCount : (Array.isArray(entry.diffFiles) ? entry.diffFiles.length : 0),
        });
      }
    } else if (st === 'symlink-blocked') {
      symlinkBlockedCount += 1;
      symlinkBlockedNames.push(entry.name);
    }
  }

  const targetDirExists = await fs.stat(agentProfile.targetDir).then((s) => s.isDirectory(), () => false);
  const hermesLocalReadyCount = agentProfile.strategy === 'manual-config' && hermesConfigState !== 'configured'
    ? readyCount
    : undefined;
  const readinessStatus = classifyAgentSkillReadinessStatus({
    strategy: agentProfile.strategy,
    dirExists: targetDirExists,
    totalCount: skillEntries.length,
    readyCount,
    missingCount,
    outdatedCount,
    conflictCount,
    symlinkBlockedCount,
    shadowedCount: 0,
    ...(hermesConfigState ? { hermesConfigState } : {}),
    ...(hermesLocalReadyCount !== undefined ? { hermesLocalReadyCount } : {}),
  });

  const hermesManualBypassed =
    agentProfile.strategy === 'manual-config'
    && readinessStatus === 'manual-config'
    && acceptedSet.has(HERMES_MANUAL_CONFIG_ACCEPT_TOKEN);

  const stage1Passed = !probeError
    && skillEntries.length > 0
    && (readinessStatus === 'ready' || hermesManualBypassed)
    && (hermesManualBypassed
      ? (conflictCount === 0 && symlinkBlockedCount === 0)
      : (missingCount === 0 && outdatedCount === 0 && conflictCount === 0 && symlinkBlockedCount === 0));

  // ---- Stage 2: selection:backendSelected (read-only docs/agents/workspace.yaml or issue-tracker.md) ----
  let selectedBackendId: KnownBackendId | null = null;
  let selectionSource: 'workspace-yaml' | 'issue-tracker' | 'none' = 'none';
  let issueTrackerExists = false;
  let triageLabelsExists = false;
  let domainDocExists = false;

  if (cwd) {
    const [yamlBackend, issueTrackerText, hasTriage, hasDomain] = await Promise.all([
      readExplicitWorkspaceYamlBackend(cwd),
      readTextOrNull(path.join(cwd, 'docs', 'agents', 'issue-tracker.md')),
      isRegularFile(path.join(cwd, 'docs', 'agents', 'triage-labels.md')),
      isRegularFile(path.join(cwd, 'docs', 'agents', 'domain.md')),
    ]);
    issueTrackerExists = issueTrackerText !== null;
    triageLabelsExists = hasTriage;
    domainDocExists = hasDomain;

    if (yamlBackend) {
      selectedBackendId = yamlBackend;
      selectionSource = 'workspace-yaml';
    } else if (issueTrackerText !== null) {
      const parsedFromDoc = parseIssueTrackerBackend(issueTrackerText);
      if (parsedFromDoc) {
        selectedBackendId = parsedFromDoc;
        selectionSource = 'issue-tracker';
      }
    }
  }

  const stage2Passed = selectedBackendId !== null;

  // Unselected backend recommendation (FS-15 / FS-16): pure read-only workspace.detect, zero disk writes.
  let recommendedBackendId: KnownBackendId | null = selectedBackendId;
  let recommendReason: 'single-remote' | 'no-remote' | 'ambiguous-remotes' | 'selected' = 'selected';
  let remoteHostHint: string | null = null;
  if (!stage2Passed) {
    let detectData: WorkspaceDetectData | null = null;
    if (cwd && typeof deps.runtime.services.workspace?.detect === 'function') {
      try {
        const detectRes = await deps.runtime.services.workspace.detect({ cwd });
        if (detectRes?.ok) {
          detectData = detectRes.data;
        }
      } catch {
        detectData = null;
      }
    }
    const gitHostHint = cwd ? await readGitRemoteHostHint(cwd) : null;
    const rec = deriveBackendRecommendation(detectData, gitHostHint);
    recommendedBackendId = rec.recommendedBackendId;
    recommendReason = rec.recommendReason;
    remoteHostHint = rec.remoteHostHint;
  }

  // ---- Stage 3 (Order 3): checks:coreReady (blocked only by Stage 2; precedes and blocks Stage 4) ----
  const ipcReady = deps.isIpcReady ? deps.isIpcReady() : deps.runtime.ipcServer !== null;
  const sqliteAvailable = deps.isSqliteAvailable
    ? deps.isSqliteAvailable()
    : deps.runtime.assembly.runtime.sqliteAvailable === true;

  let healthOk = false;
  try {
    const healthRes = await deps.runtime.services.health.getHealth();
    healthOk = healthRes.ok === true;
  } catch (err) {
    healthOk = false;
    if (!probeError) probeError = err instanceof Error ? err.message : String(err);
  }

  let checksData: ChecksData | null = null;
  const failingCoreItems: OnboardingCoreCheckItem[] = [];
  let corePassedCount = 0;
  let coreTotalCount = 0;

  if (cwd && selectedBackendId) {
    try {
      const checksRes = req.force === true
        ? await deps.runtime.services.checksSkills.runChecks({ cwd, force: true, lang })
        : await deps.runtime.services.checksSkills.listChecks({ cwd, lang });
      if (!checksRes.ok) {
        if (!probeError) probeError = checksRes.error.message;
      } else {
        checksData = checksRes.data;
        const coreIds = BACKEND_CORE_CHECKS[selectedBackendId];
        const byId = new Map<string, Record<string, unknown>>();
        for (const item of Array.isArray(checksData.items) ? checksData.items : []) {
          if (item && typeof item === 'object' && typeof item.id === 'string') {
            byId.set(item.id, item);
          }
        }
        for (const checkId of coreIds) {
          coreTotalCount += 1;
          const item = byId.get(checkId);
          const status = item ? String(item.status ?? 'pending') : 'pending';
          if (item && isCheckPass(status)) {
            corePassedCount += 1;
          } else {
            failingCoreItems.push({
              id: checkId,
              title: (item && typeof item.title === 'string' && item.title.trim()) ? item.title.trim() : checkId,
              status,
              blocking: true,
              ...(item && typeof item.detail === 'string' && item.detail ? { detail: item.detail } : {}),
              ...(item && typeof item.hint === 'string' && item.hint ? { hint: item.hint } : {}),
              fixKind: fixKindForCheck(checkId),
            });
          }
        }
      }
    } catch (err) {
      if (!probeError) probeError = err instanceof Error ? err.message : String(err);
    }
  }

  // Runtime health checks (ipcReady + sqliteAvailable + deck.health)
  coreTotalCount += 2;
  if (ipcReady) {
    corePassedCount += 1;
  } else {
    failingCoreItems.push({
      id: 'runtime:ipc',
      title: lang === 'en' ? 'Deck internal IPC server ready' : 'Deck 内部 IPC 服务就绪',
      status: 'fail',
      blocking: true,
      fixKind: 'recheck',
    });
  }
  if (sqliteAvailable) {
    corePassedCount += 1;
  } else {
    failingCoreItems.push({
      id: 'runtime:sqlite',
      title: lang === 'en' ? 'Local snapshot store (SQLite) ready' : '本地快照库 (SQLite) 可用',
      status: 'fail',
      blocking: true,
      fixKind: 'recheck',
    });
  }
  if (!healthOk) {
    coreTotalCount += 1;
    failingCoreItems.push({
      id: 'runtime:health',
      title: lang === 'en' ? 'Deck health check reachable' : 'Deck 健康检查可达',
      status: 'fail',
      blocking: true,
      fixKind: 'recheck',
    });
  }

  const stage3ChecksBlockedBy: OnboardingStageId[] = !stage2Passed ? ['selection:backendSelected'] : [];
  const stage3ChecksPassed = !probeError
    && stage2Passed
    && ipcReady
    && sqliteAvailable
    && healthOk
    && checksData !== null
    && failingCoreItems.length === 0;

  let stage3ChecksStatus: OnboardingStageStatus;
  if (!stage2Passed) {
    stage3ChecksStatus = 'blocked';
  } else if (probeError && checksData === null) {
    stage3ChecksStatus = 'error';
  } else if (stage3ChecksPassed) {
    stage3ChecksStatus = 'passed';
  } else {
    stage3ChecksStatus = 'pending';
  }

  // ---- Stage 4 (Order 4): tracker:initialized (blocked by Stages 1+2+3; existing issue-tracker.md STILL reports 'passed') ----
  const stage4TrackerBlockedBy: OnboardingStageId[] = [];
  if (!stage1Passed) stage4TrackerBlockedBy.push('skills:installed');
  if (!stage2Passed) stage4TrackerBlockedBy.push('selection:backendSelected');
  if (!stage3ChecksPassed) stage4TrackerBlockedBy.push('checks:coreReady');

  const trackerPartial = !issueTrackerExists && (triageLabelsExists || domainDocExists);
  let stage4TrackerStatus: OnboardingStageStatus;
  if (issueTrackerExists) {
    stage4TrackerStatus = 'passed';
  } else if (stage4TrackerBlockedBy.length > 0) {
    stage4TrackerStatus = 'blocked';
  } else if (trackerPartial) {
    stage4TrackerStatus = 'partial';
  } else {
    stage4TrackerStatus = 'pending';
  }

  // ---- Stage 2 candidate CLI badges (FS-15: neutral 'installed' + single-remote engine real check) ----
  const probeCli = deps.probeBackendCli ?? defaultProbeBackendCli;
  const shouldProbeAllClis = selectedBackendId === null;

  let singleRemoteChecksData: ChecksData | null = null;
  let singleRemoteProbeCache: OnboardingBackendCliStatus | null = null;
  if (
    !stage2Passed
    && cwd
    && recommendReason === 'single-remote'
    && isRemoteBackend(recommendedBackendId)
  ) {
    singleRemoteProbeCache = await probeCli(recommendedBackendId).catch(
      (): OnboardingBackendCliStatus => ({ id: recommendedBackendId, available: false, cliStatus: 'not-installed' }),
    );
    if (singleRemoteProbeCache.cliStatus !== 'not-installed') {
      try {
        const res = await deps.runtime.services.checksSkills.listChecks({ cwd, lang });
        if (res.ok) {
          singleRemoteChecksData = res.data;
        }
      } catch {
        singleRemoteChecksData = null;
      }
    }
  }

  const candidates: OnboardingBackendCliStatus[] = await Promise.all(
    KNOWN_BACKENDS.map(async (id): Promise<OnboardingBackendCliStatus> => {
      if (id === 'markdown') {
        return { id: 'markdown', available: true, cliStatus: 'local' };
      }
      const fromSelectedChecks = deriveCliStatusFromChecks(id, checksData);
      if (fromSelectedChecks) return fromSelectedChecks;
      const fromRecommendedChecks = deriveCliStatusFromChecks(id, singleRemoteChecksData);
      if (fromRecommendedChecks) return fromRecommendedChecks;
      if (singleRemoteProbeCache && singleRemoteProbeCache.id === id) {
        return singleRemoteProbeCache;
      }
      if (shouldProbeAllClis || selectedBackendId === id) {
        return probeCli(id).catch(() => ({ id, available: false, cliStatus: 'not-installed' as const }));
      }
      return { id, available: false, cliStatus: 'not-installed' };
    }),
  );

  // ---- Assemble stages in fixed ONBOARDING_STEPS order 1..4 ----
  const stageStatusMap: Record<OnboardingStageId, OnboardingStageStatus> = {
    'skills:installed': probeError && skillEntries.length === 0 ? 'error' : (stage1Passed ? 'passed' : 'pending'),
    'selection:backendSelected': stage2Passed ? 'passed' : 'pending',
    'checks:coreReady': stage3ChecksStatus,
    'tracker:initialized': stage4TrackerStatus,
  };

  const stages: OnboardingStageInfo[] = ONBOARDING_STEPS.map((step) => ({
    id: step.id,
    order: step.order,
    scope: step.scope,
    status: stageStatusMap[step.id],
    blocksStages: [...step.blocksStages],
    ...(step.id === 'checks:coreReady' && stage3ChecksBlockedBy.length > 0 ? { blockedBy: [...stage3ChecksBlockedBy] } : {}),
    ...(step.id === 'tracker:initialized' && !issueTrackerExists && stage4TrackerBlockedBy.length > 0
      ? { blockedBy: [...stage4TrackerBlockedBy] }
      : {}),
  }));

  const passedCount = stages.filter((s) => s.status === 'passed').length;
  const firstFailing = stages.find((s) => s.status !== 'passed') ?? null;
  const allPassed = !probeError && firstFailing === null;
  const failingStageHash = computeFailingStageHash(stages);

  // ---- Dismiss persistence, auto-graduation, and regression detection (§5.3 / §8.1) ----
  let dismissRecord: OnboardingDismissRecord | null = prefKey
    ? parseOnboardingDismissRecord(prefsMap[prefKey])
    : null;

  let dismissed = false;
  let regressed = false;
  if (allPassed) {
    // Auto-graduation: clear any stored dismiss record automatically.
    if (dismissRecord && prefKey) {
      await deps.runtime.services.settingsLogs.removePrefs({ key: prefKey }).catch(() => {});
    }
    dismissRecord = null;
    dismissed = false;
    regressed = false;
  } else if (dismissRecord) {
    dismissed = true;
    regressed = !probeError && failingStageHash !== dismissRecord.dismissedStageHash;
  }

  return {
    cwd,
    projectId,
    prefKey,
    probing: false,
    ...(probeError ? { probeError } : {}),
    stages,
    currentStage: firstFailing ? firstFailing.id : null,
    currentStepOrder: firstFailing ? firstFailing.order : 4,
    passedCount,
    allPassed,
    dismissed,
    dismissRecord,
    failingStageHash,
    regressed,
    skills: {
      total: skillEntries.length,
      readyCount,
      missingCount,
      outdatedCount,
      conflictCount,
      symlinkBlockedCount,
      installedLang,
      bundledVersion,
      conflictItems,
      symlinkBlockedNames,
      missingNames,
      outdatedNames,
      effectiveAgent,
      strategy: agentProfile.strategy,
      targetDir: agentProfile.targetDir,
      ...(hermesConfigState ? { hermesConfigState } : {}),
    },
    backend: {
      selectedBackendId,
      selectionSource,
      candidates,
      recommendedBackendId,
      recommendReason,
      remoteHostHint,
    },
    tracker: {
      issueTrackerExists,
      triageLabelsExists,
      domainDocExists,
      partial: trackerPartial,
    },
    checks: {
      ipcReady,
      sqliteAvailable,
      healthOk,
      failingItems: failingCoreItems,
      passedCount: corePassedCount,
      totalCount: coreTotalCount,
    },
  };
}

export async function setOnboardingDismissed(
  deps: OnboardingDeps,
  req: OnboardingDismissRequest,
): Promise<OnboardingDismissResult> {
  const rawCwd = typeof req.cwd === 'string' && req.cwd.trim() ? req.cwd.trim() : deps.workspaceSync.getSnapshot().focusedCwd;
  const cwd = rawCwd
    ? await deps.runtime.assembly.canonicalKey(path.resolve(rawCwd)).catch(() => path.resolve(rawCwd))
    : null;
  const projectId = resolveProjectIdFromSync(deps, cwd, req.projectId);
  const prefKey = resolveOnboardingPrefKey(projectId, cwd, deps.core);
  if (!prefKey) {
    return { ok: false, prefKey: null, dismissed: false, dismissRecord: null };
  }

  if (req.dismiss === true) {
    let stageHash = typeof req.stageHash === 'string' ? req.stageHash : undefined;
    if (stageHash === undefined) {
      const current = await evaluateOnboardingState(deps, { cwd: cwd ?? undefined, projectId });
      stageHash = current.failingStageHash;
    }
    const dismissRecord: OnboardingDismissRecord = {
      dismissedAt: (deps.now ?? Date.now)(),
      dismissedStageHash: stageHash,
    };
    const res = await deps.runtime.services.settingsLogs.setPrefs({
      key: prefKey,
      value: JSON.stringify(dismissRecord),
    });
    return {
      ok: res.ok,
      prefKey,
      dismissed: res.ok,
      dismissRecord: res.ok ? dismissRecord : null,
    };
  }

  const res = await deps.runtime.services.settingsLogs.removePrefs({ key: prefKey });
  return {
    ok: res.ok,
    prefKey,
    dismissed: false,
    dismissRecord: null,
  };
}

// ---------------------------------------------------------------------------
// FS-17: Bounded 3-layer OnboardingFileWatcher (FD <= 1, non-recursive, M7-pure)
// ---------------------------------------------------------------------------

export interface OnboardingFileWatcherDeps {
  /** Called whenever a watched artifact changes on disk (e.g. issue-tracker.md created). */
  readonly onArtifactChanged: (cwd: string) => void | Promise<void>;
  /** Optional custom `fs.watch` seam for unit tests (including ENOSPC/EMFILE/EPERM fallback tests). */
  readonly watchFs?: (
    dir: string,
    listener: (eventType: string, filename: string | Buffer | null) => void,
  ) => fsSync.FSWatcher;
  readonly debounceMs?: number;
  readonly toolProbeThrottleMs?: number;
  readonly maxDurationMs?: number;
}

export interface OnboardingFileWatcher {
  /** Starts/retains watching when state is non-graduated, non-dismissed, and in Stage 3/4; stops immediately otherwise. */
  syncWithOnboardingState(state: Pick<OnboardingStateData, 'cwd' | 'allPassed' | 'dismissed' | 'currentStage'>, opts?: { isRemote?: boolean }): Promise<void>;
  /** Immediately stops watching when the focused workspace changes. */
  switchWorkspace(nextCwd: string | null): void;
  /** Immediately stops watching when the user dismisses Onboarding for the active workspace. */
  handleDismissed(cwd?: string | null): void;
  /** Layer 2 (M7-pure O(1) synchronous dirty flag): call inside `agent.tool.after` hook without doing I/O. */
  markToolAfterDirty(): void;
  /** Layer 2: wakes a single `fs.stat` probe when an agent transitions from `working` to `waiting`/`done`. */
  handleAgentStatusChanged(payload: PluginEvents['agent.status.changed']): void;
  /** True while the watcher session is active (even if Layer 1 degraded to Layer 2). */
  isActive(): boolean;
  /** True when a Layer 1 `fs.watch` handle is currently open (always <= 1 FD). */
  hasFsWatcher(): boolean;
  /** Currently watched directory (or null when inactive / degraded). */
  watchedDir(): string | null;
  /** Permanently disposes all handles and timers. */
  dispose(): void;
}

async function statArtifactSignature(cwd: string): Promise<string> {
  const targets = [
    path.join(cwd, 'docs', 'agents', 'issue-tracker.md'),
    path.join(cwd, 'docs', 'agents', 'workspace.yaml'),
    path.join(cwd, 'docs', 'agents', 'triage-labels.md'),
    path.join(cwd, 'docs', 'agents', 'domain.md'),
  ];
  const parts = await Promise.all(
    targets.map(async (target) => {
      try {
        const s = await fs.stat(target);
        return s.isFile() ? `1:${Math.floor(s.mtimeMs)}:${s.size}` : '0';
      } catch {
        return '0';
      }
    }),
  );
  return parts.join('|');
}

async function deepestExistingOnboardingDir(cwd: string): Promise<string | null> {
  const candidates = [
    path.join(cwd, 'docs', 'agents'),
    path.join(cwd, 'docs'),
    cwd,
  ];
  for (const dir of candidates) {
    try {
      const s = await fs.stat(dir);
      if (s.isDirectory()) return dir;
    } catch {
      // try parent
    }
  }
  return null;
}

export function createOnboardingFileWatcher(deps: OnboardingFileWatcherDeps): OnboardingFileWatcher {
  const debounceMs = deps.debounceMs ?? ONBOARDING_WATCHER_DEBOUNCE_MS;
  const toolProbeThrottleMs = deps.toolProbeThrottleMs ?? ONBOARDING_TOOL_PROBE_THROTTLE_MS;
  const maxDurationMs = deps.maxDurationMs ?? ONBOARDING_WATCHER_MAX_DURATION_MS;
  const watchFs = deps.watchFs ?? ((dir, listener) => fsSync.watch(dir, { persistent: false }, listener));

  let disposed = false;
  let activeCwd: string | null = null;
  let fsWatcher: fsSync.FSWatcher | null = null;
  let currentWatchedDir: string | null = null;
  let lastSignature: string | null = null;
  let debounceTimer: NodeJS.Timeout | undefined;
  let toolThrottleTimer: NodeJS.Timeout | undefined;
  let maxDurationTimer: NodeJS.Timeout | undefined;
  let pendingInitProbeDirty = false;
  let toolMicrotaskScheduled = false;
  let probeInFlight = false;
  let generation = 0;

  // Track last known agent state per terminal/pane so we only wake on working -> waiting|done.
  const agentStateByKey = new Map<string, string>();

  function closeFsWatcher(): void {
    const w = fsWatcher;
    fsWatcher = null;
    currentWatchedDir = null;
    if (w) {
      try {
        w.close();
      } catch {
        // ignore close error
      }
    }
  }

  function clearTimers(): void {
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
      debounceTimer = undefined;
    }
    if (toolThrottleTimer !== undefined) {
      clearTimeout(toolThrottleTimer);
      toolThrottleTimer = undefined;
    }
    if (maxDurationTimer !== undefined) {
      clearTimeout(maxDurationTimer);
      maxDurationTimer = undefined;
    }
  }

  function stop(): void {
    generation += 1;
    activeCwd = null;
    lastSignature = null;
    pendingInitProbeDirty = false;
    closeFsWatcher();
    clearTimers();
  }

  async function attachDeepestFsWatcher(cwd: string, gen: number): Promise<void> {
    if (disposed || activeCwd !== cwd || gen !== generation) return;
    const targetDir = await deepestExistingOnboardingDir(cwd);
    if (disposed || activeCwd !== cwd || gen !== generation) return;
    if (!targetDir) {
      closeFsWatcher();
      return;
    }
    if (fsWatcher && currentWatchedDir === targetDir) return;

    // Strictly close any existing handle BEFORE opening a new one (FD <= 1 guarantee).
    closeFsWatcher();
    try {
      const watcher = watchFs(targetDir, () => {
        if (disposed || activeCwd !== cwd || gen !== generation) return;
        scheduleDebouncedProbe(gen);
      });
      watcher.on?.('error', () => {
        // ENOSPC / EMFILE / EPERM: silently degrade to Layer 2 (host events) without leaking FDs.
        if (fsWatcher === watcher) {
          closeFsWatcher();
        } else {
          try {
            watcher.close();
          } catch {
            // ignore
          }
        }
      });
      if (disposed || activeCwd !== cwd || gen !== generation) {
        try {
          watcher.close();
        } catch {
          // ignore
        }
        return;
      }
      fsWatcher = watcher;
      currentWatchedDir = targetDir;
    } catch {
      // ENOSPC / EMFILE / EPERM on open: remain active in Layer 2 mode with 0 open FDs.
      closeFsWatcher();
    }
  }

  async function runSingleProbe(gen: number): Promise<void> {
    const cwd = activeCwd;
    if (disposed || !cwd || gen !== generation || probeInFlight) return;
    probeInFlight = true;
    try {
      // Drill down watcher target if `docs/` or `docs/agents/` just appeared.
      await attachDeepestFsWatcher(cwd, gen);
      if (disposed || activeCwd !== cwd || gen !== generation) return;

      const nextSig = await statArtifactSignature(cwd);
      if (disposed || activeCwd !== cwd || gen !== generation) return;

      if (lastSignature !== null && nextSig !== lastSignature) {
        lastSignature = nextSig;
        await Promise.resolve(deps.onArtifactChanged(cwd)).catch(() => {});
      } else if (lastSignature === null) {
        lastSignature = nextSig;
      }
    } finally {
      probeInFlight = false;
    }
  }

  function scheduleDebouncedProbe(gen: number): void {
    if (disposed || !activeCwd || gen !== generation) return;
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer);
    }
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined;
      void runSingleProbe(gen);
    }, Math.max(0, debounceMs));
    debounceTimer.unref?.();
  }

  function scheduleToolAfterProbe(): void {
    toolMicrotaskScheduled = false;
    if (disposed || !activeCwd || !pendingInitProbeDirty) {
      pendingInitProbeDirty = false;
      return;
    }
    if (toolThrottleTimer !== undefined) return;
    const gen = generation;
    toolThrottleTimer = setTimeout(() => {
      toolThrottleTimer = undefined;
      if (disposed || !activeCwd || gen !== generation || !pendingInitProbeDirty) {
        pendingInitProbeDirty = false;
        return;
      }
      pendingInitProbeDirty = false;
      void runSingleProbe(gen);
    }, Math.max(0, toolProbeThrottleMs));
    toolThrottleTimer.unref?.();
  }

  async function startForWorkspace(cwd: string): Promise<void> {
    if (disposed) return;
    const normalized = path.resolve(cwd);
    if (activeCwd === normalized) {
      await attachDeepestFsWatcher(normalized, generation);
      return;
    }
    stop();
    const gen = generation;
    activeCwd = normalized;
    lastSignature = await statArtifactSignature(normalized);
    if (disposed || activeCwd !== normalized || gen !== generation) return;

    maxDurationTimer = setTimeout(() => {
      if (gen === generation) {
        stop();
      }
    }, Math.max(1, maxDurationMs));
    maxDurationTimer.unref?.();

    await attachDeepestFsWatcher(normalized, gen);
  }

  return {
    async syncWithOnboardingState(state, opts): Promise<void> {
      if (disposed) return;
      const shouldWatch =
        opts?.isRemote !== true
        && typeof state.cwd === 'string'
        && state.cwd.trim() !== ''
        && state.allPassed !== true
        && state.dismissed !== true
        && (state.currentStage === 'checks:coreReady' || state.currentStage === 'tracker:initialized');

      if (!shouldWatch) {
        stop();
        return;
      }
      await startForWorkspace(state.cwd as string);
    },

    switchWorkspace(nextCwd: string | null): void {
      if (disposed) return;
      if (!activeCwd) return;
      const nextNorm = typeof nextCwd === 'string' && nextCwd.trim() !== '' ? path.resolve(nextCwd) : null;
      if (nextNorm !== activeCwd) {
        stop();
      }
    },

    handleDismissed(cwd?: string | null): void {
      if (disposed || !activeCwd) return;
      if (!cwd || path.resolve(cwd) === activeCwd) {
        stop();
      }
    },

    markToolAfterDirty(): void {
      // M7-pure O(1) synchronous stack: flip boolean + schedule microtask only (ZERO fs/timer/RPC/log).
      if (disposed || !activeCwd) return;
      pendingInitProbeDirty = true;
      if (!toolMicrotaskScheduled) {
        toolMicrotaskScheduled = true;
        queueMicrotask(scheduleToolAfterProbe);
      }
    },

    handleAgentStatusChanged(payload: PluginEvents['agent.status.changed']): void {
      if (disposed || !payload) return;
      const key =
        (typeof payload.terminalId === 'string' && payload.terminalId)
        || (typeof payload.paneKey === 'string' && payload.paneKey)
        || (typeof payload.sessionId === 'string' && payload.sessionId)
        || '';
      const nextState = typeof payload.state === 'string' ? payload.state : '';
      const prevState = key ? agentStateByKey.get(key) : undefined;
      if (key && nextState) {
        agentStateByKey.set(key, nextState);
        if (agentStateByKey.size > 256) {
          const oldest = agentStateByKey.keys().next().value;
          if (oldest !== undefined) agentStateByKey.delete(oldest);
        }
      }
      if (!activeCwd) return;
      if (prevState === 'working' && (nextState === 'waiting' || nextState === 'done')) {
        void runSingleProbe(generation);
      }
    },

    isActive: () => !disposed && activeCwd !== null,
    hasFsWatcher: () => !disposed && fsWatcher !== null,
    watchedDir: () => (!disposed ? currentWatchedDir : null),

    dispose(): void {
      disposed = true;
      agentStateByKey.clear();
      stop();
    },
  };
}
