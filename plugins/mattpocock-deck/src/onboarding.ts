import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import path from 'node:path';
import type { ChecksData, SkillListEntry } from './deck-contract.d.ts';
import type { DeckCoreModule, DeckCoreRuntime } from './core-facade.ts';
import type {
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
import { listSkillStatuses, resolveAgentSyncProfile } from './skill-installer.ts';
import type { WorkspaceSyncController } from './workspace-sync.ts';

/**
 * Mirrors `ONBOARDING_STEPS` in `packages/mattpocock-deck/src/shared/tracker/guide-steps.ts` (spec §5.1 / §5.2).
 * Kept in fixed order 1..4 so worker evaluation and panel readers always agree.
 */
export interface OnboardingStepSpec {
  readonly id: OnboardingStageId;
  readonly order: 1 | 2 | 3 | 4;
  readonly scope: 'machine' | 'project';
  readonly blocksStages: readonly OnboardingStageId[];
}

export const ONBOARDING_STEPS: ReadonlyArray<OnboardingStepSpec> = Object.freeze([
  Object.freeze({ id: 'skills:installed' as const, order: 1 as const, scope: 'machine' as const, blocksStages: Object.freeze(['tracker:initialized' as const]) }),
  Object.freeze({ id: 'selection:backendSelected' as const, order: 2 as const, scope: 'project' as const, blocksStages: Object.freeze(['tracker:initialized' as const]) }),
  Object.freeze({ id: 'tracker:initialized' as const, order: 3 as const, scope: 'project' as const, blocksStages: Object.freeze([] as const) }),
  Object.freeze({ id: 'checks:coreReady' as const, order: 4 as const, scope: 'project' as const, blocksStages: Object.freeze([] as const) }),
]);

const KNOWN_BACKENDS = ['github', 'gitlab', 'gitea', 'markdown'] as const;
type KnownBackendId = (typeof KNOWN_BACKENDS)[number];

const BACKEND_CORE_CHECKS: Readonly<Record<KnownBackendId, readonly string[]>> = Object.freeze({
  github: Object.freeze(['gh:installed', 'gh:authed', 'gh:remote']),
  gitlab: Object.freeze(['glab:installed', 'glab:authed', 'glab:repoAccess']),
  gitea: Object.freeze(['tea:installed', 'tea:authed', 'tea:repoAccess']),
  markdown: Object.freeze(['md:scratchWritable']),
});

const BLOCKING_REMOTE_CHECKS = new Set<string>(['gh:remote', 'glab:repoAccess', 'tea:repoAccess']);
const ONBOARDING_PROJECT_PREFIX = 'matt-deck:onboarding:proj:';
const ONBOARDING_WORKSPACE_PREFIX = 'matt-deck:onboarding:ws:';
const PREF_KEY_HASH_LENGTH = 16;
const CLI_PROBE_CACHE_TTL_MS = 60_000;

export interface OnboardingDeps {
  readonly core?: Pick<DeckCoreModule, 'onboardingPrefKey'>;
  readonly runtime: Pick<DeckCoreRuntime, 'services' | 'assembly' | 'ipcServer'>;
  readonly workspaceSync: Pick<WorkspaceSyncController, 'getSnapshot'>;
  readonly realHomeDir: string;
  readonly pluginRoot: string;
  readonly now?: () => number;
  readonly isIpcReady?: () => boolean;
  readonly isSqliteAvailable?: () => boolean;
  readonly listSkills?: (opts: { cwd: string | null; realHomeDir: string; pluginRoot: string; agent?: string }) => Promise<{ lang: SkillLang; skills: SkillListEntry[] }>;
  /** Resolves the effective Agent for Stage 1 skill readiness evaluation (AS-07). Defaults to `'claude'`. */
  readonly resolveEffectiveAgent?: (cwd: string | null) => Promise<string>;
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

const cliProbeCache = new Map<string, { at: number; value: OnboardingBackendCliStatus }>();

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

async function defaultProbeBackendCli(backendId: 'github' | 'gitlab' | 'gitea'): Promise<OnboardingBackendCliStatus> {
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
    ? { id: backendId, available: true, cliStatus: 'needs-login' }
    : { id: backendId, available: false, cliStatus: 'not-installed' };
  cliProbeCache.set(backendId, { at: now, value });
  return value;
}

function isCheckPass(status: string): boolean {
  const norm = status.trim().toLowerCase();
  return norm === 'done' || norm === 'pass' || norm === 'ok';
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

function deriveCliStatusFromChecks(
  backendId: 'github' | 'gitlab' | 'gitea',
  checksData: ChecksData | null,
): OnboardingBackendCliStatus | null {
  if (!checksData || checksData.backendId !== backendId || !Array.isArray(checksData.items)) return null;
  const prefix = backendId === 'github' ? 'gh' : backendId === 'gitlab' ? 'glab' : 'tea';
  const installed = checksData.items.find((it) => String(it?.id ?? '') === `${prefix}:installed`);
  const authed = checksData.items.find((it) => String(it?.id ?? '') === `${prefix}:authed`);
  if (!installed && !authed) return null;
  if (installed && !isCheckPass(String(installed.status ?? ''))) {
    return { id: backendId, available: false, cliStatus: 'not-installed' };
  }
  if (authed && !isCheckPass(String(authed.status ?? ''))) {
    return { id: backendId, available: false, cliStatus: 'needs-login' };
  }
  if (installed && authed && isCheckPass(String(installed.status ?? '')) && isCheckPass(String(authed.status ?? ''))) {
    return { id: backendId, available: true, cliStatus: 'ready' };
  }
  return null;
}

export async function evaluateOnboardingState(
  deps: OnboardingDeps,
  req: OnboardingStateRequest = {},
): Promise<OnboardingStateData> {
  const lang = req.lang === 'en' ? 'en' : 'zh';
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

  // ---- Stage 1: skills:installed (AS-07: evaluated against effective Agent's readable skill locations) ----
  let probeError: string | undefined;
  let skillEntries: SkillListEntry[] = [];
  let installedLang: SkillLang = 'en';
  const effectiveAgent = deps.resolveEffectiveAgent
    ? ((await deps.resolveEffectiveAgent(cwd).catch(() => 'claude'))?.trim() || 'claude')
    : 'claude';
  const agentProfile = resolveAgentSyncProfile(effectiveAgent, deps.realHomeDir);
  try {
    const listFn = deps.listSkills ?? ((opts) => listSkillStatuses(opts));
    const listed = await listFn({
      cwd,
      realHomeDir: deps.realHomeDir,
      pluginRoot: deps.pluginRoot,
      agent: effectiveAgent,
    });
    skillEntries = Array.isArray(listed.skills) ? listed.skills : [];
    installedLang = listed.lang === 'zh' ? 'zh' : 'en';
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

  const stage1Passed = !probeError
    && skillEntries.length > 0
    && missingCount === 0
    && outdatedCount === 0
    && conflictCount === 0
    && symlinkBlockedCount === 0;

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

  // ---- Stage 3: tracker:initialized (FILE_EXISTS <cwd>/docs/agents/issue-tracker.md; blocked by ①②; partial does not block ④) ----
  const stage3BlockedBy: OnboardingStageId[] = [];
  if (!stage1Passed) stage3BlockedBy.push('skills:installed');
  if (!stage2Passed) stage3BlockedBy.push('selection:backendSelected');

  const trackerPartial = !issueTrackerExists && (triageLabelsExists || domainDocExists);
  let stage3Status: OnboardingStageStatus;
  if (issueTrackerExists) {
    stage3Status = 'passed';
  } else if (stage3BlockedBy.length > 0) {
    stage3Status = 'blocked';
  } else if (trackerPartial) {
    stage3Status = 'partial';
  } else {
    stage3Status = 'pending';
  }

  // ---- Stage 4: checks:coreReady (selected backend core subset + ipcReady + sqliteAvailable + healthOk) ----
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

  // Stage 4 is NEVER blocked by Stage 3 (`partial` or `pending` does not block Stage 4).
  const stage4Passed = !probeError
    && selectedBackendId !== null
    && ipcReady
    && sqliteAvailable
    && healthOk
    && checksData !== null
    && failingCoreItems.length === 0;

  // ---- Stage 2 candidate CLI badges ----
  const probeCli = deps.probeBackendCli ?? defaultProbeBackendCli;
  const shouldProbeAllClis = selectedBackendId === null;
  const candidates: OnboardingBackendCliStatus[] = await Promise.all(
    KNOWN_BACKENDS.map(async (id): Promise<OnboardingBackendCliStatus> => {
      if (id === 'markdown') {
        return { id: 'markdown', available: true, cliStatus: 'local' };
      }
      const fromChecks = deriveCliStatusFromChecks(id, checksData);
      if (fromChecks) return fromChecks;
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
    'tracker:initialized': stage3Status,
    'checks:coreReady': probeError && selectedBackendId !== null && checksData === null ? 'error' : (stage4Passed ? 'passed' : 'pending'),
  };

  const stages: OnboardingStageInfo[] = ONBOARDING_STEPS.map((step) => ({
    id: step.id,
    order: step.order,
    scope: step.scope,
    status: stageStatusMap[step.id],
    blocksStages: [...step.blocksStages],
    ...(step.id === 'tracker:initialized' && stage3BlockedBy.length > 0 ? { blockedBy: [...stage3BlockedBy] } : {}),
  }));

  const passedCount = stages.filter((s) => s.status === 'passed').length;
  const firstFailing = stages.find((s) => s.status !== 'passed') ?? null;
  const allPassed = !probeError && firstFailing === null;
  const failingStageHash = computeFailingStageHash(stages);

  // ---- Dismiss persistence, auto-graduation, and regression detection (§5.3 / §8.1) ----
  let dismissRecord: OnboardingDismissRecord | null = null;
  if (prefKey) {
    try {
      const prefsRes = await deps.runtime.services.settingsLogs.getPrefs();
      if (prefsRes.ok) {
        dismissRecord = parseOnboardingDismissRecord(prefsRes.data.prefs[prefKey]);
      }
    } catch {
      dismissRecord = null;
    }
  }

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
    },
    backend: {
      selectedBackendId,
      selectionSource,
      candidates,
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
