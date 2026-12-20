/**
 * plugins/flowdeck/src/onboarding.ts — Progressive 4-Stage Onboarding & Post-Migration Summary.
 *
 * Uses unified `flowdeck:onboarding:proj:<h>` / `flowdeck:onboarding:ws:<h>` pref keys
 * (with transparent read fallback to legacy `matt-deck:onboarding:*` keys) and
 * `flowdeck:onboarding:migration-confirmed` for the 1-step post-migration confirmation card.
 *
 * Strictly zero `node:child_process` imports (CLI availability uses PATH `fs.access` + engine checks).
 */
import crypto from 'node:crypto'
import fsSync from 'node:fs'
import fs from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import path from 'node:path'
import type { PluginEvents } from 'orca/worker'
import type { DeckCoreModule, DeckCoreRuntime } from './core-facade.ts'
import type { ChecksData, SkillListEntry, WorkspaceDetectData } from './flowdeck-contract.d.ts'
import {
  canonicalSkillRootFor,
  inspectHermesExternalDirsConfig,
  listSkillStatuses,
  readFlowDeckSkillsManifest,
  resolveAgentSyncProfile,
  resolveEffectiveSkillLang,
} from './migration/skill-projection.ts'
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
} from './orca-types.ts'
import type { WorkspaceSyncController } from './workspace-sync.ts'

export interface OnboardingStepSpec {
  readonly id: OnboardingStageId
  readonly order: 1 | 2 | 3 | 4
  readonly scope: 'machine' | 'project'
  readonly blocksStages: readonly OnboardingStageId[]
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
])

export const ONBOARDING_PROJECT_PREFIX = 'flowdeck:onboarding:proj:'
export const ONBOARDING_WORKSPACE_PREFIX = 'flowdeck:onboarding:ws:'
export const LEGACY_ONBOARDING_PROJECT_PREFIX = 'matt-deck:onboarding:proj:'
export const LEGACY_ONBOARDING_WORKSPACE_PREFIX = 'matt-deck:onboarding:ws:'
export const MIGRATION_CONFIRMED_PREF_KEY = 'flowdeck:onboarding:migration-confirmed'

export const ONBOARDING_WATCHER_DEBOUNCE_MS = 250
export const ONBOARDING_TOOL_PROBE_THROTTLE_MS = 1_500
export const ONBOARDING_WATCHER_MAX_DURATION_MS = 10 * 60 * 1000

const KNOWN_BACKENDS = ['github', 'gitlab', 'gitea', 'markdown'] as const
const REMOTE_BACKENDS = ['github', 'gitlab', 'gitea'] as const
type KnownBackendId = (typeof KNOWN_BACKENDS)[number]
type RemoteBackendId = (typeof REMOTE_BACKENDS)[number]

const BACKEND_CORE_CHECKS: Readonly<Record<KnownBackendId, readonly string[]>> = Object.freeze({
  github: Object.freeze(['gh:installed', 'gh:authed', 'gh:remote']),
  gitlab: Object.freeze(['glab:installed', 'glab:authed', 'glab:repoAccess']),
  gitea: Object.freeze(['tea:installed', 'tea:authed', 'tea:repoAccess']),
  markdown: Object.freeze(['md:scratchWritable']),
})

const BLOCKING_REMOTE_CHECKS = new Set<string>(['gh:remote', 'glab:repoAccess', 'tea:repoAccess'])
const EXPLICIT_CHECK_FAIL_STATUSES = new Set<string>(['fail', 'failed', 'error', 'current'])
const PREF_KEY_HASH_LENGTH = 16
const CLI_PROBE_CACHE_TTL_MS = 60_000
const HERMES_MANUAL_CONFIG_ACCEPT_TOKEN = '__hermes_manual_config__'

export interface OnboardingDeps {
  readonly core?: Pick<DeckCoreModule, 'onboardingPrefKey'>
  readonly runtime: Pick<DeckCoreRuntime, 'services' | 'assembly' | 'ipcServer'>
  readonly workspaceSync: Pick<WorkspaceSyncController, 'getSnapshot'>
  readonly realHomeDir: string
  readonly pluginRoot: string
  readonly env?: NodeJS.ProcessEnv
  readonly now?: () => number
  readonly isIpcReady?: () => boolean
  readonly isSqliteAvailable?: () => boolean
  readonly resolveEffectiveAgent?: (cwd: string | null) => Promise<string>
  readonly probeBackendCli?: (backendId: 'github' | 'gitlab' | 'gitea') => Promise<OnboardingBackendCliStatus>
}

function canonicalWorkspaceKey(raw: unknown, platform: string = process.platform): string {
  if (raw == null) return ''
  let s = String(raw).trim()
  if (!s) return ''
  const isWin = platform === 'win32' || /^[a-zA-Z]:[\\/]/.test(s) || s.includes('\\')
  if (isWin) {
    s = s.replace(/\\/g, '/')
    if (s.startsWith('//')) {
      s = '//' + s.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/')
    } else {
      s = s.replace(/\/+/g, '/')
    }
    s = s.toLowerCase()
    const keep = /^[a-z]:\/$/.test(s) || s === '/'
    if (!keep) {
      while (s.length > 1 && s.endsWith('/')) {
        if (s === '//') break
        s = s.slice(0, -1)
      }
    }
    return s
  }
  s = s.replace(/\/+/g, '/')
  while (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  if (s.startsWith('//')) {
    s = '/' + s.slice(2).replace(/^\/+/, '').replace(/\/+/g, '/')
    if (s.length > 1 && s.endsWith('/')) s = s.slice(0, -1)
  }
  return s
}

function hash16(text: string): string {
  const trimmed = text.trim()
  if (!trimmed) return ''
  return crypto.createHash('sha256').update(trimmed, 'utf8').digest('hex').slice(0, PREF_KEY_HASH_LENGTH)
}

export function resolveOnboardingPrefKey(
  projectId: string | null | undefined,
  cwd: string | null | undefined,
  core?: Pick<DeckCoreModule, 'onboardingPrefKey'>,
): string | null {
  if (typeof core?.onboardingPrefKey === 'function') {
    const key = core.onboardingPrefKey(projectId, cwd)
    if (key) {
      return key
        .replace(/^matt-deck:onboarding:proj:/, ONBOARDING_PROJECT_PREFIX)
        .replace(/^matt-deck:onboarding:ws:/, ONBOARDING_WORKSPACE_PREFIX)
    }
  }
  const proj = typeof projectId === 'string' ? projectId.trim() : ''
  if (proj) {
    const h = hash16(proj)
    return h ? `${ONBOARDING_PROJECT_PREFIX}${h}` : null
  }
  const canon = canonicalWorkspaceKey(cwd)
  if (!canon) return null
  const h = hash16(canon)
  return h ? `${ONBOARDING_WORKSPACE_PREFIX}${h}` : null
}

function legacyPrefKeyFor(prefKey: string | null): string | null {
  if (!prefKey) return null
  if (prefKey.startsWith(ONBOARDING_PROJECT_PREFIX)) {
    return `${LEGACY_ONBOARDING_PROJECT_PREFIX}${prefKey.slice(ONBOARDING_PROJECT_PREFIX.length)}`
  }
  if (prefKey.startsWith(ONBOARDING_WORKSPACE_PREFIX)) {
    return `${LEGACY_ONBOARDING_WORKSPACE_PREFIX}${prefKey.slice(ONBOARDING_WORKSPACE_PREFIX.length)}`
  }
  return null
}

export function parseOnboardingDismissRecord(raw: unknown): OnboardingDismissRecord | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    if (typeof parsed.dismissedAt !== 'number' || !Number.isFinite(parsed.dismissedAt)) return null
    if (typeof parsed.dismissedStageHash !== 'string') return null
    return {
      dismissedAt: parsed.dismissedAt,
      dismissedStageHash: parsed.dismissedStageHash,
    }
  } catch {
    return null
  }
}

export function computeFailingStageHash(stages: ReadonlyArray<Pick<OnboardingStageInfo, 'id' | 'status'>>): string {
  return stages
    .filter((stage) => stage.status !== 'passed')
    .map((stage) => stage.id)
    .join('|')
}

async function isRegularFile(target: string): Promise<boolean> {
  try {
    return (await fs.stat(target)).isFile()
  } catch {
    return false
  }
}

async function readTextOrNull(target: string): Promise<string | null> {
  try {
    return await fs.readFile(target, 'utf8')
  } catch {
    return null
  }
}

function normalizeKnownBackend(raw: unknown): KnownBackendId | null {
  if (typeof raw !== 'string') return null
  const v = raw.trim().replace(/^['"]|['"]$/g, '').toLowerCase()
  if (v === 'github' || v === 'gitlab' || v === 'gitea' || v === 'markdown') return v
  if (v === 'local') return 'markdown'
  return null
}

function isRemoteBackend(id: string | null | undefined): id is RemoteBackendId {
  return id === 'github' || id === 'gitlab' || id === 'gitea'
}

async function readExplicitWorkspaceYamlBackend(cwd: string): Promise<KnownBackendId | null> {
  const yamlText = await readTextOrNull(path.join(cwd, 'docs', 'agents', 'workspace.yaml'))
  if (yamlText !== null) {
    for (const rawLine of yamlText.split(/\r?\n/)) {
      const line = rawLine.replace(/#.*$/, '').trim()
      const match = line.match(/^backendId\s*:\s*(.+)$/)
      if (match) {
        const parsed = normalizeKnownBackend(match[1])
        if (parsed) return parsed
      }
    }
  }
  const jsonText = await readTextOrNull(path.join(cwd, 'docs', 'agents', 'workspace.json'))
  if (jsonText !== null) {
    try {
      const parsed = JSON.parse(jsonText) as Record<string, unknown>
      const id = normalizeKnownBackend(parsed?.backendId)
      if (id) return id
    } catch {
      // ignore
    }
  }
  return null
}

function parseIssueTrackerBackend(raw: string): KnownBackendId | null {
  const text = raw.replace(/^\uFEFF/, '').trim()
  if (!text) return null
  if (/^#\s*issue\s*tracker\s*:\s*gitlab/im.test(text)) return 'gitlab'
  if (/^#\s*issue\s*tracker\s*:\s*gitea/im.test(text)) return 'gitea'
  if (/^#\s*issue\s*tracker\s*:\s*(markdown|local)/im.test(text)) return 'markdown'
  if (/^#\s*issue\s*tracker\s*:\s*github/im.test(text)) return 'github'
  if (/gitlab/i.test(text)) return 'gitlab'
  if (/gitea/i.test(text)) return 'gitea'
  if (/github/i.test(text) && /gh\s+(issue|api|auth)|github\s*issues/i.test(text)) return 'github'
  return null
}

async function readGitRemoteHostHint(cwd: string): Promise<string | null> {
  const configText = await readTextOrNull(path.join(cwd, '.git', 'config'))
  if (!configText) return null
  const urlMatch = /^\s*url\s*=\s*(.+)$/m.exec(configText)
  if (!urlMatch?.[1]) return null
  const rawUrl = urlMatch[1].trim()
  const httpsMatch = /^https?:\/\/([^/:?#]+)/i.exec(rawUrl)
  if (httpsMatch?.[1]) return httpsMatch[1]
  const sshMatch = /^[^@\s]+@([^:/\s]+):/.exec(rawUrl)
  if (sshMatch?.[1]) return sshMatch[1]
  return null
}

const cliProbeCache = new Map<string, { at: number; value: OnboardingBackendCliStatus }>()

export function clearOnboardingCliProbeCache(): void {
  cliProbeCache.clear()
}

async function isCommandOnPath(command: string, env: NodeJS.ProcessEnv = process.env): Promise<boolean> {
  const pathEnv = env.PATH || ''
  const dirs = pathEnv.split(path.delimiter).filter(Boolean)
  const exts = process.platform === 'win32'
    ? (env.PATHEXT || '.EXE;.CMD;.BAT').split(';').filter(Boolean)
    : ['']
  for (const dir of dirs) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${command}${ext}`)
      try {
        await fs.access(candidate, fsConstants.X_OK)
        return true
      } catch {
        // continue
      }
    }
  }
  return false
}

async function probeBackendCliPathOnly(
  backendId: RemoteBackendId,
  now: number,
  env: NodeJS.ProcessEnv = process.env,
): Promise<OnboardingBackendCliStatus> {
  const cached = cliProbeCache.get(backendId)
  if (cached && now - cached.at < CLI_PROBE_CACHE_TTL_MS) return cached.value
  const cmd = backendId === 'github' ? 'gh' : backendId === 'gitlab' ? 'glab' : 'tea'
  const installed = await isCommandOnPath(cmd, env)
  const value: OnboardingBackendCliStatus = {
    id: backendId,
    available: installed,
    cliStatus: installed ? 'installed' : 'not-installed',
    detail: installed ? `${cmd} CLI detected on PATH` : `${cmd} CLI not found on PATH`,
  }
  cliProbeCache.set(backendId, { at: now, value })
  return value
}

function classifyFixKind(checkId: string): OnboardingCoreCheckItem['fixKind'] {
  if (checkId.endsWith(':installed')) return 'cli-install'
  if (checkId.endsWith(':authed')) return 'cli-login'
  if (BLOCKING_REMOTE_CHECKS.has(checkId)) return 'remote-fix'
  return 'recheck'
}

export async function evaluateOnboardingState(
  deps: OnboardingDeps,
  req: OnboardingStateRequest = {},
): Promise<OnboardingStateData> {
  const now = deps.now ? deps.now() : Date.now()
  const snap = deps.workspaceSync.getSnapshot()
  const cwd = (typeof req.cwd === 'string' && req.cwd.trim() !== '' ? path.resolve(req.cwd.trim()) : null)
    ?? snap.focusedCwd
  const matchedWs = cwd
    ? snap.workspaces.find((w) => path.resolve(w.path) === path.resolve(cwd)) ?? null
    : null
  const projectId = req.projectId !== undefined ? req.projectId : (matchedWs?.projectId ?? null)
  const prefKey = resolveOnboardingPrefKey(projectId, cwd, deps.core)

  const prefsRes = await deps.runtime.services.settingsLogs.getPrefs().catch(() => null)
  const prefs = prefsRes?.ok ? prefsRes.data.prefs : {}
  const dismissRaw = (prefKey ? prefs[prefKey] : undefined)
    ?? (legacyPrefKeyFor(prefKey) ? prefs[legacyPrefKeyFor(prefKey)!] : undefined)
  const dismissRecord = parseOnboardingDismissRecord(dismissRaw)

  // ---- Stage 1: Skills Installed ----
  const effectiveAgent = deps.resolveEffectiveAgent
    ? await deps.resolveEffectiveAgent(cwd).catch(() => 'claude')
    : 'claude'
  const canonicalRoot = canonicalSkillRootFor(deps.realHomeDir)
  const manifest = await readFlowDeckSkillsManifest(canonicalRoot).catch(() => null)
  const langRes = resolveEffectiveSkillLang({
    explicitLang: req.lang,
    prefs,
    manifestLang: manifest?.lang,
  })
  const skillStatuses = await listSkillStatuses({
    pluginRoot: deps.pluginRoot,
    realHomeDir: deps.realHomeDir,
    cwd,
    lang: langRes.effectiveLang,
  }).catch(() => ({ lang: langRes.effectiveLang, skills: [] as SkillListEntry[] }))

  const skillsList = skillStatuses.skills ?? []
  const missingNames: string[] = []
  const outdatedNames: string[] = []
  const conflictItems: Array<{ name: string; diffFiles: string[]; diffCount: number }> = []
  const symlinkBlockedNames: string[] = []
  let readyCount = 0

  for (const item of skillsList) {
    if (item.status === 'installed') readyCount += 1
    else if (item.status === 'missing') missingNames.push(item.name)
    else if (item.status === 'outdated') outdatedNames.push(item.name)
    else if (item.status === 'conflict') {
      conflictItems.push({
        name: item.name,
        diffFiles: Array.isArray(item.diffFiles) ? item.diffFiles : [],
        diffCount: Array.isArray(item.diffFiles) ? item.diffFiles.length : 1,
      })
    } else if (item.status === 'symlink-blocked') {
      symlinkBlockedNames.push(item.name)
    }
  }

  const profile = resolveAgentSyncProfile(effectiveAgent, deps.realHomeDir)
  let hermesConfigState: HermesConfigState | undefined
  if (profile.strategy === 'manual-config') {
    const hermesRes = await inspectHermesExternalDirsConfig(deps.realHomeDir).catch(() => null)
    hermesConfigState = hermesRes?.state
  }
  const acceptedConflicts = new Set(Array.isArray(req.acceptedConflicts) ? req.acceptedConflicts : [])
  const unacceptedConflicts = conflictItems.filter((c) => !acceptedConflicts.has(c.name))
  const hermesAccepted =
    profile.strategy !== 'manual-config'
    || hermesConfigState === 'configured'
    || acceptedConflicts.has(HERMES_MANUAL_CONFIG_ACCEPT_TOKEN)

  const stage1Passed =
    skillsList.length > 0
    && missingNames.length === 0
    && outdatedNames.length === 0
    && unacceptedConflicts.length === 0
    && symlinkBlockedNames.length === 0
    && hermesAccepted
  const stage1Status: OnboardingStageStatus = stage1Passed
    ? 'passed'
    : readyCount > 0
      ? 'partial'
      : 'pending'

  // ---- Stage 2: Backend Selected ----
  let selectedBackendId: KnownBackendId | null = null
  let selectionSource: 'workspace-yaml' | 'issue-tracker' | 'none' = 'none'
  let recommendedBackendId: KnownBackendId | null = null
  let recommendReason: 'single-remote' | 'no-remote' | 'ambiguous-remotes' | 'selected' = 'no-remote'
  let remoteHostHint: string | null = null
  let issueTrackerExists = false
  let triageLabelsExists = false
  let domainDocExists = false

  if (cwd) {
    const [yamlBackend, issueTrackerText, triageOk, domainOk, hostHint, detectRes] = await Promise.all([
      readExplicitWorkspaceYamlBackend(cwd),
      readTextOrNull(path.join(cwd, 'docs', 'agents', 'issue-tracker.md')),
      isRegularFile(path.join(cwd, 'docs', 'agents', 'triage-labels.md')),
      isRegularFile(path.join(cwd, 'docs', 'agents', 'domain.md')),
      readGitRemoteHostHint(cwd),
      deps.runtime.services.workspace.detect({ cwd }).catch(() => null),
    ])
    issueTrackerExists = issueTrackerText !== null
    triageLabelsExists = triageOk
    domainDocExists = domainOk
    remoteHostHint = hostHint

    if (yamlBackend) {
      selectedBackendId = yamlBackend
      selectionSource = 'workspace-yaml'
    } else if (issueTrackerText) {
      const fromDoc = parseIssueTrackerBackend(issueTrackerText)
      if (fromDoc) {
        selectedBackendId = fromDoc
        selectionSource = 'issue-tracker'
      }
    }

    if (!selectedBackendId && detectRes?.ok) {
      const detectData = detectRes.data as WorkspaceDetectData
      const detected = normalizeKnownBackend((detectData as { backendId?: unknown; recommendedBackendId?: unknown }).backendId)
      if (detected) {
        recommendedBackendId = detected
        recommendReason = detected === 'markdown' ? 'no-remote' : 'single-remote'
      }
    } else if (selectedBackendId) {
      recommendedBackendId = selectedBackendId
      recommendReason = 'selected'
    }
  }

  const cliCandidates = await Promise.all([
    ...REMOTE_BACKENDS.map((id) =>
      deps.probeBackendCli
        ? deps.probeBackendCli(id)
        : probeBackendCliPathOnly(id, now, deps.env ?? process.env),
    ),
    Promise.resolve<OnboardingBackendCliStatus>({
      id: 'markdown',
      available: true,
      cliStatus: 'local',
      detail: 'Local Markdown tracker (.scratch/)',
    }),
  ])

  const stage2Passed = selectedBackendId !== null
  const stage2Status: OnboardingStageStatus = !cwd ? 'pending' : stage2Passed ? 'passed' : 'pending'

  // ---- Stage 3: Checks Core Ready ----
  const ipcReady = deps.isIpcReady ? deps.isIpcReady() : deps.runtime.ipcServer !== null
  const sqliteAvailable = deps.isSqliteAvailable
    ? deps.isSqliteAvailable()
    : deps.runtime.assembly.runtime?.sqlite?.available !== false
  const healthRes = await deps.runtime.services.health.getHealth().catch(() => null)
  const healthOk = Boolean(healthRes?.ok)

  const failingItems: OnboardingCoreCheckItem[] = []
  let checksPassedCount = 0
  let checksTotalCount = 0

  if (cwd && selectedBackendId) {
    const checksRes = await (req.force
      ? deps.runtime.services.checksSkills.runChecks({ cwd, force: true, lang: req.lang })
      : deps.runtime.services.checksSkills.listChecks({ cwd, lang: req.lang })
    ).catch(() => null)
    const checksData: ChecksData | null = checksRes?.ok ? checksRes.data : null
    const coreCheckIds = new Set(BACKEND_CORE_CHECKS[selectedBackendId] ?? [])
    const items = Array.isArray(checksData?.items) ? checksData.items : []
    for (const item of items) {
      const id = String(item.id ?? '')
      if (!coreCheckIds.has(id)) continue
      checksTotalCount += 1
      const st = String(item.status ?? '').toLowerCase()
      if (st === 'ok' || st === 'pass' || st === 'passed') {
        checksPassedCount += 1
      } else if (EXPLICIT_CHECK_FAIL_STATUSES.has(st) || st === 'warn' || st === 'missing') {
        failingItems.push({
          id,
          title: String(item.title ?? id),
          status: st,
          blocking: true,
          ...(typeof item.detail === 'string' ? { detail: item.detail } : {}),
          ...(typeof item.hint === 'string' ? { hint: item.hint } : {}),
          fixKind: classifyFixKind(id),
        })
      }
    }
  }

  let stage3Status: OnboardingStageStatus
  if (!stage2Passed) {
    stage3Status = 'blocked'
  } else if (failingItems.length === 0 && healthOk) {
    stage3Status = 'passed'
  } else {
    stage3Status = 'pending'
  }

  // ---- Stage 4: Tracker Initialized ----
  const trackerComplete = issueTrackerExists && triageLabelsExists && domainDocExists
  const trackerPartial = !trackerComplete && (issueTrackerExists || triageLabelsExists || domainDocExists)
  let stage4Status: OnboardingStageStatus
  if (!stage1Passed || !stage2Passed || stage3Status !== 'passed') {
    stage4Status = trackerComplete ? 'passed' : 'blocked'
  } else if (trackerComplete) {
    stage4Status = 'passed'
  } else if (trackerPartial) {
    stage4Status = 'partial'
  } else {
    stage4Status = 'pending'
  }

  const stageStatuses: Record<OnboardingStageId, OnboardingStageStatus> = {
    'skills:installed': stage1Status,
    'selection:backendSelected': stage2Status,
    'checks:coreReady': stage3Status,
    'tracker:initialized': stage4Status,
  }

  const stages: OnboardingStageInfo[] = ONBOARDING_STEPS.map((step) => {
    const blockedBy: OnboardingStageId[] = []
    if (step.id === 'checks:coreReady' && stage2Status !== 'passed') {
      blockedBy.push('selection:backendSelected')
    } else if (step.id === 'tracker:initialized') {
      if (stage1Status !== 'passed') blockedBy.push('skills:installed')
      if (stage2Status !== 'passed') blockedBy.push('selection:backendSelected')
      if (stage3Status !== 'passed') blockedBy.push('checks:coreReady')
    }
    return {
      id: step.id,
      order: step.order,
      scope: step.scope,
      status: stageStatuses[step.id],
      blocksStages: [...step.blocksStages],
      ...(blockedBy.length > 0 ? { blockedBy } : {}),
    }
  })

  const passedCount = stages.filter((s) => s.status === 'passed').length
  const allPassed = passedCount === stages.length
  const currentStageObj = stages.find((s) => s.status !== 'passed') ?? null
  const failingStageHash = computeFailingStageHash(stages)
  const regressed = Boolean(
    dismissRecord && !allPassed && dismissRecord.dismissedStageHash !== failingStageHash,
  )
  const dismissed = Boolean(dismissRecord && !regressed)

  return {
    cwd,
    projectId,
    prefKey,
    probing: false,
    stages,
    currentStage: currentStageObj?.id ?? null,
    currentStepOrder: currentStageObj?.order ?? 4,
    passedCount,
    allPassed,
    dismissed,
    dismissRecord,
    failingStageHash,
    regressed,
    skills: {
      total: skillsList.length,
      readyCount,
      missingCount: missingNames.length,
      outdatedCount: outdatedNames.length,
      conflictCount: conflictItems.length,
      symlinkBlockedCount: symlinkBlockedNames.length,
      installedLang: langRes.effectiveLang,
      bundledVersion: manifest?.skillsVersion ?? '1.0.0',
      conflictItems,
      symlinkBlockedNames,
      missingNames,
      outdatedNames,
      effectiveAgent,
      strategy: profile.strategy,
      targetDir: profile.targetDir,
      ...(hermesConfigState ? { hermesConfigState } : {}),
    },
    backend: {
      selectedBackendId,
      selectionSource,
      candidates: cliCandidates,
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
      failingItems,
      passedCount: checksPassedCount,
      totalCount: checksTotalCount,
    },
  }
}

export async function setOnboardingDismissed(
  deps: Pick<OnboardingDeps, 'core' | 'runtime' | 'workspaceSync' | 'now'>,
  req: OnboardingDismissRequest,
): Promise<OnboardingDismissResult> {
  const snap = deps.workspaceSync.getSnapshot()
  const cwd = (typeof req.cwd === 'string' && req.cwd.trim() !== '' ? path.resolve(req.cwd.trim()) : null)
    ?? snap.focusedCwd
  const matchedWs = cwd
    ? snap.workspaces.find((w) => path.resolve(w.path) === path.resolve(cwd)) ?? null
    : null
  const projectId = req.projectId !== undefined ? req.projectId : (matchedWs?.projectId ?? null)
  const prefKey = resolveOnboardingPrefKey(projectId, cwd, deps.core)
  if (!prefKey) {
    return { ok: false, prefKey: null, dismissed: false, dismissRecord: null }
  }

  if (!req.dismiss) {
    await deps.runtime.services.settingsLogs.removePrefs({ key: prefKey }).catch(() => {})
    return { ok: true, prefKey, dismissed: false, dismissRecord: null }
  }

  const record: OnboardingDismissRecord = {
    dismissedAt: deps.now ? deps.now() : Date.now(),
    dismissedStageHash: typeof req.stageHash === 'string' ? req.stageHash : '',
  }
  await deps.runtime.services.settingsLogs.setPrefs({ key: prefKey, value: JSON.stringify(record) })
  return { ok: true, prefKey, dismissed: true, dismissRecord: record }
}

export async function isPostMigrationConfirmed(
  runtime: Pick<DeckCoreRuntime, 'services'>,
): Promise<boolean> {
  const res = await runtime.services.settingsLogs.getPrefs().catch(() => null)
  if (!res?.ok) return false
  return res.data.prefs[MIGRATION_CONFIRMED_PREF_KEY] === '1'
}

export async function markPostMigrationConfirmed(
  runtime: Pick<DeckCoreRuntime, 'services'>,
): Promise<void> {
  await runtime.services.settingsLogs.setPrefs({ key: MIGRATION_CONFIRMED_PREF_KEY, value: '1' }).catch(() => {})
}

export interface OnboardingFileWatcher {
  switchWorkspace(cwd: string | null): void
  markToolAfterDirty(): void
  handleAgentStatusChanged(payload: PluginEvents['agent.status.changed']): void
  dispose(): void
}

export function createOnboardingFileWatcher(options: {
  readonly onArtifactChanged: (cwd: string) => void
  readonly debounceMs?: number
  readonly throttleMs?: number
}): OnboardingFileWatcher {
  const debounceMs = options.debounceMs ?? ONBOARDING_WATCHER_DEBOUNCE_MS
  const throttleMs = options.throttleMs ?? ONBOARDING_TOOL_PROBE_THROTTLE_MS
  let currentCwd: string | null = null
  let watcher: fsSync.FSWatcher | null = null
  let debounceTimer: NodeJS.Timeout | undefined
  let toolDirty = false
  let lastToolProbeAt = 0
  let disposed = false

  const closeWatcher = (): void => {
    if (watcher) {
      try {
        watcher.close()
      } catch {
        // ignore
      }
      watcher = null
    }
    if (debounceTimer !== undefined) {
      clearTimeout(debounceTimer)
      debounceTimer = undefined
    }
  }

  const triggerDebounced = (cwd: string): void => {
    if (disposed) return
    if (debounceTimer !== undefined) clearTimeout(debounceTimer)
    debounceTimer = setTimeout(() => {
      debounceTimer = undefined
      if (!disposed && currentCwd === cwd) {
        options.onArtifactChanged(cwd)
      }
    }, debounceMs)
    debounceTimer.unref?.()
  }

  const switchWorkspace = (cwd: string | null): void => {
    const norm = cwd && cwd.trim() ? path.resolve(cwd.trim()) : null
    if (norm === currentCwd) return
    closeWatcher()
    currentCwd = norm
    if (!norm || disposed) return
    const docsAgentsDir = path.join(norm, 'docs', 'agents')
    try {
      if (fsSync.existsSync(docsAgentsDir)) {
        watcher = fsSync.watch(docsAgentsDir, () => {
          triggerDebounced(norm)
        })
        watcher.on('error', () => {
          closeWatcher()
        })
      }
    } catch {
      closeWatcher()
    }
  }

  return {
    switchWorkspace,
    /** M7-pure O(1) dirty flag setter (zero I/O, zero timers). */
    markToolAfterDirty(): void {
      toolDirty = true
    },
    handleAgentStatusChanged(_payload: PluginEvents['agent.status.changed']): void {
      if (disposed || !toolDirty || !currentCwd) return
      const now = Date.now()
      if (now - lastToolProbeAt < throttleMs) return
      toolDirty = false
      lastToolProbeAt = now
      triggerDebounced(currentCwd)
    },
    dispose(): void {
      disposed = true
      toolDirty = false
      closeWatcher()
    },
  }
}

export { isRemoteBackend }
