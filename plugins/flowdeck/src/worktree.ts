/**
 * plugins/flowdeck/src/worktree.ts — Deterministic Ticket Worktree naming, identification,
 * T2 creation (via `orca-compat/session-actions.ts` or Host API), `--reference` attachment,
 * setup-decision / orphan-worktree recovery, and concurrency soft warnings.
 *
 * Strictly zero `node:child_process` imports.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { DeliveryHost, DeliveryOptions } from './delivery.ts'
import {
  PROMPT_HOST_CAP,
  focusTerminal,
  readWorkspaceDispatchPreset,
  writeOverflowPrompt,
} from './delivery.ts'
import { checkCliTextGuard, classifyHostKind } from './orca-compat/cli-transport.ts'
import {
  attachReference,
  createWorktree,
  renameChatTab,
  stripOrcaSessionPrefix,
} from './orca-compat/session-actions.ts'
import type {
  FocusOutcome,
  LaunchSurface,
  LocalOrcaWorkspace,
  TicketWorktreeEntry,
  WorktreeConcurrencyLevel,
  WorktreeCreateRequest,
  WorktreeCreateResult,
  WorktreeOpenRequest,
  WorktreeOpenResult,
} from './orca-types.ts'
import type { RemoteOrcaWorkspaceMeta } from './workspace-sync.ts'

export const TICKET_WORKTREE_RE = /^ticket-([a-z0-9]{1,12})-/
export const TICKET_WORKTREE_MAX_LENGTH = 40
export const TICKET_WORKTREE_MAX_NUMBER_LENGTH = 12
export const TICKET_WORKTREE_MAX_SLUG_LENGTH = 24
export const TICKET_WORKTREE_WARN_THRESHOLD = 4
export const TICKET_WORKTREE_HIGH_THRESHOLD = 8

const TRAILING_COPY_SUFFIX_RE = /-c\d+$/
const BRANCH_WHITESPACE_RE = /\s/
const BRANCH_CONTROL_RE = /[\x00-\x1f\x7f]/
const SETUP_DECISION_RE = /setup script needs a decision|setup_decision_required/i

export interface ProjectWorktreeSummary {
  readonly isGitProject: boolean
  readonly projectId: string | null
  readonly concurrentWorktrees: number
  readonly concurrencyLevel: WorktreeConcurrencyLevel
  readonly worktreesByTicket: Record<string, TicketWorktreeEntry>
  readonly existingNames: string[]
}

export interface BaseBranchValidation {
  readonly ok: boolean
  readonly value?: string
  readonly reason?: string
}

export interface WorktreeExecutionOptions extends DeliveryOptions {
  refreshWorkspaces?: () => Promise<readonly LocalOrcaWorkspace[] | void>
  readonly remoteWorkspaces?: readonly RemoteOrcaWorkspaceMeta[]
  /** Optional raw failure callback for Path B failover integration. */
  readonly onCliCreateResult?: (res: Awaited<ReturnType<typeof createWorktree>>) => void
}

function hasCapability(orca: DeliveryHost, cap: string): boolean {
  return !Array.isArray(orca.grantedCapabilities) || orca.grantedCapabilities.includes(cap)
}

function isLocalWorkspace(workspace: LocalOrcaWorkspace): boolean {
  return classifyHostKind(workspace.hostId) === 'local'
}

function hostErrorCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof (err as { code?: unknown }).code === 'string'
    ? (err as { code: string }).code
    : undefined
}

function errorMessage(err: unknown): string {
  if (err instanceof Error && err.message.trim()) return err.message.trim()
  if (typeof err === 'object' && err !== null && 'message' in err && typeof (err as { message?: unknown }).message === 'string') {
    const msg = (err as { message: string }).message.trim()
    if (msg) return msg
  }
  return String(err)
}

async function realpathOrNull(target: string): Promise<string | null> {
  try {
    return await fs.realpath(target)
  } catch {
    return null
  }
}

function findRemoteWorkspaceMeta(
  cwd: string | null | undefined,
  workspaceId: string | null | undefined,
  remoteWorkspaces: readonly RemoteOrcaWorkspaceMeta[] | undefined,
): RemoteOrcaWorkspaceMeta | null {
  if (!Array.isArray(remoteWorkspaces) || remoteWorkspaces.length === 0) return null
  const id = typeof workspaceId === 'string' && workspaceId.trim() !== '' ? workspaceId.trim() : null
  if (id) {
    const byId = remoteWorkspaces.find((ws) => ws.id === id)
    if (byId) return byId
  }
  if (!cwd || cwd.trim() === '') return null
  const clean = cwd.trim()
  const resolved = path.resolve(clean)
  const posixNorm = path.posix.normalize(clean)
  return remoteWorkspaces.find(
    (ws) =>
      ws.path !== ''
      && (ws.path === clean || path.resolve(ws.path) === resolved || path.posix.normalize(ws.path) === posixNorm),
  ) ?? null
}

async function findWorkspace(
  cwd: string | null | undefined,
  workspaceId: string | null | undefined,
  workspaces: readonly LocalOrcaWorkspace[],
): Promise<LocalOrcaWorkspace | null> {
  const id = typeof workspaceId === 'string' && workspaceId.trim() !== '' ? workspaceId.trim() : null
  if (id) {
    return workspaces.find((ws) => ws.id === id) ?? null
  }
  if (!cwd || cwd.trim() === '') return null
  const target = path.resolve(cwd)
  const exact = workspaces.find((ws) => path.resolve(ws.path) === target)
  if (exact) return exact
  const targetReal = await realpathOrNull(target)
  if (!targetReal) return null
  for (const ws of workspaces) {
    if ((await realpathOrNull(path.resolve(ws.path))) === targetReal) return ws
  }
  return null
}

export function normalizeTicketWorktreeNumber(raw: unknown): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const n = Math.trunc(raw)
    if (n <= 0) return ''
    return String(n).slice(0, TICKET_WORKTREE_MAX_NUMBER_LENGTH)
  }
  if (typeof raw !== 'string') return ''
  const trimmed = raw.trim().replace(/^#/, '')
  if (!trimmed) return ''
  if (/^\d+$/.test(trimmed)) {
    const stripped = trimmed.replace(/^0+/, '') || '0'
    return stripped.slice(0, TICKET_WORKTREE_MAX_NUMBER_LENGTH)
  }
  return trimmed.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, TICKET_WORKTREE_MAX_NUMBER_LENGTH)
}

function stripTrailingCopySuffix(rawSlug: string): string {
  let out = rawSlug.replace(/^-+|-+$/g, '')
  while (TRAILING_COPY_SUFFIX_RE.test(out)) {
    out = out.replace(TRAILING_COPY_SUFFIX_RE, '').replace(/-+$/g, '')
  }
  return out
}

function titleHash6(title: string): string {
  return crypto.createHash('sha256').update(title, 'utf8').digest('hex').slice(0, 6)
}

export function buildTicketWorktreeSlug(title: string | null | undefined, maxLen: number = TICKET_WORKTREE_MAX_SLUG_LENGTH): string {
  const rawTitle = typeof title === 'string' ? title : ''
  const limit = Math.max(6, Math.min(TICKET_WORKTREE_MAX_SLUG_LENGTH, Math.floor(maxLen)))
  const nfd = rawTitle.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  let slug = nfd
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  slug = stripTrailingCopySuffix(slug)
  if (slug.length > limit) {
    slug = slug.slice(0, limit).replace(/-+$/g, '')
    slug = stripTrailingCopySuffix(slug)
  }
  const asciiCount = slug.replace(/[^a-z0-9]/g, '').length
  if (asciiCount < 3) {
    return titleHash6(rawTitle)
  }
  return slug
}

export interface BuildTicketWorktreeNameInput {
  readonly ticketKey: string | number
  readonly title?: string | null
  readonly createCopy?: boolean
  readonly existingNames?: Iterable<string>
}

export function buildTicketWorktreeName(input: BuildTicketWorktreeNameInput): string {
  const number = normalizeTicketWorktreeNumber(input.ticketKey)
  if (!number) {
    throw new Error('ticketKey must contain at least one ASCII letter or digit')
  }
  const prefix = `ticket-${number}-`
  const maxBaseSlugLen = Math.min(TICKET_WORKTREE_MAX_SLUG_LENGTH, TICKET_WORKTREE_MAX_LENGTH - prefix.length)
  const baseSlug = buildTicketWorktreeSlug(input.title, maxBaseSlugLen)

  if (!input.createCopy) {
    return `${prefix}${baseSlug}`
  }

  const taken = new Set<string>()
  if (input.existingNames) {
    for (const item of input.existingNames) {
      if (typeof item === 'string' && item.trim() !== '') {
        taken.add(item.trim().toLowerCase())
      }
    }
  }

  for (let k = 2; k < 10_000; k += 1) {
    const suffix = `-c${k}`
    const maxCopySlugLen = Math.min(
      TICKET_WORKTREE_MAX_SLUG_LENGTH,
      TICKET_WORKTREE_MAX_LENGTH - prefix.length - suffix.length,
    )
    const copySlug = buildTicketWorktreeSlug(input.title, maxCopySlugLen)
    const candidate = `${prefix}${copySlug}${suffix}`
    if (!taken.has(candidate.toLowerCase())) {
      return candidate
    }
  }
  return `${prefix}${titleHash6(`${input.title ?? ''}:${Date.now()}`)}-c2`
}

export function extractTicketKeyFromWorktree(
  name: string | null | undefined,
  branch: string | null | undefined,
): string {
  for (const candidate of [name, branch]) {
    if (typeof candidate !== 'string') continue
    const match = TICKET_WORKTREE_RE.exec(candidate.trim())
    if (match) {
      const key = normalizeTicketWorktreeNumber(match[1])
      if (key) return key
    }
  }
  return ''
}

export function isGitWorktreeWorkspace(workspace: LocalOrcaWorkspace | null | undefined): boolean {
  return Boolean(
    workspace
    && workspace.kind === 'worktree'
    && typeof workspace.projectId === 'string'
    && workspace.projectId.trim() !== '',
  )
}

export function worktreeConcurrencyLevel(count: number): WorktreeConcurrencyLevel {
  if (count >= TICKET_WORKTREE_HIGH_THRESHOLD) return 'high'
  if (count >= TICKET_WORKTREE_WARN_THRESHOLD) return 'warn'
  return 'none'
}

export function formatConcurrencyWarning(count: number): string | undefined {
  if (count >= TICKET_WORKTREE_HIGH_THRESHOLD) {
    return `并行工作树较多（${count} 个），建议先清理已完成分支`
  }
  if (count >= TICKET_WORKTREE_WARN_THRESHOLD) {
    return `当前已有 ${count} 个 Ticket Worktree 在办`
  }
  return undefined
}

export function inspectProjectWorktrees(
  workspaces: readonly LocalOrcaWorkspace[],
  activeWorkspace: LocalOrcaWorkspace | null | undefined,
): ProjectWorktreeSummary {
  if (!isGitWorktreeWorkspace(activeWorkspace)) {
    return {
      isGitProject: false,
      projectId: null,
      concurrentWorktrees: 0,
      concurrencyLevel: 'none',
      worktreesByTicket: {},
      existingNames: [],
    }
  }
  const projectId = activeWorkspace!.projectId!.trim()
  const worktreesByTicket: Record<string, TicketWorktreeEntry> = {}
  const existingNames: string[] = []
  let concurrentWorktrees = 0

  for (const ws of workspaces) {
    if (!ws || ws.projectId !== projectId) continue
    if (typeof ws.name === 'string' && ws.name.trim() !== '') existingNames.push(ws.name.trim())
    if (typeof ws.branch === 'string' && ws.branch.trim() !== '') existingNames.push(ws.branch.trim())
    const key = extractTicketKeyFromWorktree(ws.name, ws.branch)
    if (!key) continue
    concurrentWorktrees += 1
    const entry: TicketWorktreeEntry = {
      workspaceId: ws.id,
      name: ws.name,
      branch: (typeof ws.branch === 'string' && ws.branch.trim() !== '' ? ws.branch.trim() : ws.name),
      path: ws.path,
    }
    const existing = worktreesByTicket[key]
    if (!existing) {
      worktreesByTicket[key] = entry
    } else if (TRAILING_COPY_SUFFIX_RE.test(existing.name) && !TRAILING_COPY_SUFFIX_RE.test(entry.name)) {
      worktreesByTicket[key] = entry
    }
  }

  return {
    isGitProject: true,
    projectId,
    concurrentWorktrees,
    concurrencyLevel: worktreeConcurrencyLevel(concurrentWorktrees),
    worktreesByTicket,
    existingNames,
  }
}

export function validateBaseBranch(raw: unknown): BaseBranchValidation {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (typeof raw !== 'string') return { ok: false, reason: 'baseBranch must be a string' }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: undefined }
  if (trimmed.startsWith('-')) return { ok: false, reason: '基线分支名不能以 "-" 开头' }
  if (BRANCH_WHITESPACE_RE.test(trimmed)) return { ok: false, reason: '基线分支名不能包含空白字符' }
  if (BRANCH_CONTROL_RE.test(trimmed)) return { ok: false, reason: '基线分支名包含非法控制字符' }
  if (trimmed.length > 255) return { ok: false, reason: '基线分支名过长（最多 255 字符）' }
  return { ok: true, value: trimmed }
}

export function extractOrphanWorkspaceId(err: unknown): string | undefined {
  if (err && typeof err === 'object') {
    const rec = err as { workspaceId?: unknown; detail?: { workspaceId?: unknown } }
    if (typeof rec.workspaceId === 'string' && rec.workspaceId.trim() !== '') {
      return rec.workspaceId.trim()
    }
    if (typeof rec.detail?.workspaceId === 'string' && rec.detail.workspaceId.trim() !== '') {
      return rec.detail.workspaceId.trim()
    }
  }
  const msg = errorMessage(err)
  const identityMatch = /\b(identity:[^\s'",;)}\]]+)/.exec(msg)
  if (identityMatch?.[1]) return identityMatch[1]
  const labeledMatch = /\bworkspaceId\s*[:=]\s*['"]?([A-Za-z0-9_.:/-]+)['"]?/i.exec(msg)
  if (labeledMatch?.[1]) return labeledMatch[1]
  const createdWsMatch = /\bworkspace\s+(?:id\s+)?['"]([A-Za-z0-9_.:/-]+)['"]/i.exec(msg)
  if (createdWsMatch?.[1]) return createdWsMatch[1]
  const createdPlainMatch = /\bcreated\s+workspace\s+([A-Za-z0-9_.:/-]+)/i.exec(msg)
  if (createdPlainMatch?.[1]) return createdPlainMatch[1]
  return undefined
}

const AGENT_STATE_PRIORITY: Readonly<Record<string, number>> = {
  blocked: 4,
  waiting: 3,
  working: 2,
  done: 1,
}

export async function openTicketWorktree(
  orca: DeliveryHost,
  req: WorktreeOpenRequest,
  opts: WorktreeExecutionOptions,
): Promise<WorktreeOpenResult> {
  const workspaceId = typeof req?.workspaceId === 'string' ? req.workspaceId.trim() : ''
  if (!workspaceId) {
    return { ok: false, status: 'failed', workspaceId: '', message: 'workspaceId is required' }
  }
  if (!orca.host.has('workspace.open') || !hasCapability(orca, 'workspace:write')) {
    return {
      ok: false,
      status: 'unavailable',
      workspaceId,
      message: '当前宿主不支持打开工作区（workspace.open 不可用）',
    }
  }

  try {
    await orca.host.call('workspace.open', { workspaceId })
  } catch (err) {
    const code = hostErrorCode(err)
    return {
      ok: false,
      status: code === 'unavailable' ? 'unavailable' : 'failed',
      workspaceId,
      message: errorMessage(err),
    }
  }

  const autoFocus = req.autoFocus !== false
  const ticketKey = typeof req.ticketKey === 'string' && req.ticketKey.trim() !== '' ? req.ticketKey.trim() : undefined
  const prompt = typeof req.prompt === 'string' && req.prompt.trim() !== '' ? req.prompt.trim() : undefined
  const workspace = (opts.workspaces ?? []).find((ws) => ws.id === workspaceId) ?? null

  let chosenTerminalId: string | null = null
  if (ticketKey && opts.getTicketLiveBinding) {
    const bound = await opts.getTicketLiveBinding(workspaceId, ticketKey).catch(() => null)
    if (bound && bound.terminalId && (!bound.workspaceId || bound.workspaceId === workspaceId)) {
      chosenTerminalId = bound.terminalId
    }
  }

  let listedTerminals: Array<{ id: string; title?: string }> | null = null
  if (orca.host.has('terminal.list') && hasCapability(orca, 'workspace:read')) {
    try {
      const res = await orca.host.call('terminal.list', { workspaceId })
      listedTerminals = Array.isArray(res?.terminals) ? res.terminals : []
    } catch {
      listedTerminals = null
    }
  }

  if (!chosenTerminalId && orca.host.has('agents.list') && hasCapability(orca, 'agent:read')) {
    try {
      const res = await orca.host.call('agents.list', { workspaceId })
      const agents = Array.isArray(res?.agents) ? res.agents : []
      const withTerm = agents
        .filter((a) => a && typeof a.terminalId === 'string' && a.terminalId.trim() !== '')
        .sort((a, b) => (AGENT_STATE_PRIORITY[String(b.state)] ?? 0) - (AGENT_STATE_PRIORITY[String(a.state)] ?? 0))
      if (withTerm.length > 0) {
        chosenTerminalId = withTerm[0]!.terminalId!.trim()
      }
    } catch {
      // ignore
    }
  }

  if (!chosenTerminalId && !prompt && listedTerminals && listedTerminals.length > 0) {
    chosenTerminalId = listedTerminals[0]!.id
  }

  if (chosenTerminalId) {
    if (!autoFocus) {
      return { ok: true, status: 'opened', workspaceId, terminalId: chosenTerminalId, focused: false }
    }
    const focusRes = await focusTerminal(orca, chosenTerminalId, {
      workspaceId,
      onTerminalExited: opts.onTerminalExited,
    })
    if (focusRes.outcome !== 'terminal_exited') {
      return {
        ok: true,
        status: focusRes.focused ? 'focused' : 'opened',
        workspaceId,
        terminalId: chosenTerminalId,
        focused: focusRes.focused,
        focusOutcome: focusRes.outcome,
        ...(focusRes.detail ? { message: focusRes.detail } : {}),
      }
    }
  }

  if (prompt && req.launchIfNoTerminal !== false && orca.host.has('agent.launch') && hasCapability(orca, 'agent:launch')) {
    const override = opts.workspaceOverride !== undefined
      ? opts.workspaceOverride
      : readWorkspaceDispatchPreset(opts.prefs, workspace?.path)
    const agent = (typeof req.agent === 'string' && req.agent.trim() !== '' ? req.agent.trim() : '')
      || override?.agent
      || (typeof opts.defaultAgent === 'string' && opts.defaultAgent.trim() !== '' ? opts.defaultAgent.trim() : '')
      || 'claude'

    let finalPrompt = prompt
    if (finalPrompt.length > PROMPT_HOST_CAP) {
      if (workspace && !isLocalWorkspace(workspace)) {
        return {
          ok: false,
          status: 'failed',
          workspaceId,
          message: `远端工作区提示词长度（${finalPrompt.length}）超过 4,096 字符上限，请精简后再发送`,
        }
      }
      if (opts.dataDir) {
        const overflow = await writeOverflowPrompt(opts.dataDir, finalPrompt)
        finalPrompt = overflow.guidance
      }
    }

    try {
      const launched = await orca.host.call('agent.launch', { workspaceId, agent, prompt: finalPrompt })
      const terminalId = launched.terminalId
      let focused = false
      let focusOutcome: FocusOutcome | undefined
      if (autoFocus && terminalId) {
        const focusRes = await focusTerminal(orca, terminalId, {
          workspaceId,
          onTerminalExited: opts.onTerminalExited,
        })
        focused = focusRes.focused
        focusOutcome = focusRes.outcome
      }
      if (terminalId) {
        opts.tracker?.recordTerminal(workspaceId, terminalId)
        if (opts.recordDispatch) {
          await opts.recordDispatch({
            cwd: workspace?.path ?? '',
            workspaceId,
            terminalId,
            ...(ticketKey ? { ticketKey } : {}),
            agent,
            ...(req.title ? { title: req.title } : {}),
            transport: 'T1',
            action: 'dispatch',
          }).catch(() => {})
        }
      }
      return {
        ok: true,
        status: 'launched',
        workspaceId,
        terminalId,
        focused,
        ...(focusOutcome ? { focusOutcome } : {}),
      }
    } catch (err) {
      return { ok: false, status: 'failed', workspaceId, message: errorMessage(err) }
    }
  }

  return { ok: true, status: 'opened', workspaceId, focused: false }
}

export async function createTicketWorktree(
  orca: DeliveryHost,
  req: WorktreeCreateRequest,
  opts: WorktreeExecutionOptions,
): Promise<WorktreeCreateResult> {
  const normalizedKey = normalizeTicketWorktreeNumber(req?.ticketKey)
  if (!normalizedKey) {
    return {
      ok: false,
      status: 'failed',
      concurrentWorktrees: 0,
      concurrencyLevel: 'none',
      message: 'ticketKey 必须包含至少一个 ASCII 字母或数字',
    }
  }

  const workspaces = Array.isArray(opts.workspaces) ? opts.workspaces : []
  const workspace = await findWorkspace(req.cwd, req.workspaceId, workspaces)
  if (!workspace) {
    const remoteMatch = findRemoteWorkspaceMeta(req.cwd, req.workspaceId, opts.remoteWorkspaces)
    if (remoteMatch) {
      return {
        ok: false,
        status: 'failed',
        concurrentWorktrees: 0,
        concurrencyLevel: 'none',
        message: `远端工作区（${remoteMatch.hostId}）不支持在本机创建 Ticket Worktree`,
      }
    }
  }
  const summary = inspectProjectWorktrees(workspaces, workspace)

  if (!summary.isGitProject || !workspace || !summary.projectId) {
    return {
      ok: false,
      status: 'non_git',
      concurrentWorktrees: 0,
      concurrencyLevel: 'none',
      message: '仅 Git 仓库支持 Ticket Worktree',
    }
  }

  if (!isLocalWorkspace(workspace)) {
    return {
      ok: false,
      status: 'failed',
      concurrentWorktrees: summary.concurrentWorktrees,
      concurrencyLevel: summary.concurrencyLevel,
      message: `非本机工作区（${String(workspace.hostId)}）禁止创建本机 Ticket Worktree`,
    }
  }

  const override = opts.workspaceOverride !== undefined
    ? opts.workspaceOverride
    : readWorkspaceDispatchPreset(opts.prefs, workspace.path)

  const rawBaseBranch = req.baseBranch !== undefined ? req.baseBranch : override?.baseBranch
  const branchCheck = validateBaseBranch(rawBaseBranch)
  if (!branchCheck.ok) {
    return {
      ok: false,
      status: 'failed',
      concurrentWorktrees: summary.concurrentWorktrees,
      concurrencyLevel: summary.concurrencyLevel,
      ...(formatConcurrencyWarning(summary.concurrentWorktrees)
        ? { concurrencyWarning: formatConcurrencyWarning(summary.concurrentWorktrees) }
        : {}),
      message: branchCheck.reason ?? '无效的基线分支名',
    }
  }
  const validBaseBranch = branchCheck.value

  const autoFocus = typeof req.autoFocus === 'boolean'
    ? req.autoFocus
    : typeof override?.autoFocus === 'boolean'
      ? override.autoFocus
      : opts.dispatchAutoFocus !== false

  const agent = (typeof req.agent === 'string' && req.agent.trim() !== '' ? req.agent.trim() : '')
    || override?.agent
    || (typeof opts.defaultAgent === 'string' && opts.defaultAgent.trim() !== '' ? opts.defaultAgent.trim() : '')
    || 'claude'

  const existing = summary.worktreesByTicket[normalizedKey]
  if (existing && req.createCopy !== true) {
    const opened = await openTicketWorktree(
      orca,
      {
        workspaceId: existing.workspaceId,
        ticketKey: req.ticketKey,
        ...(req.prompt ? { prompt: req.prompt } : {}),
        agent,
        ...(req.title ? { title: req.title } : {}),
        autoFocus,
        launchIfNoTerminal: Boolean(req.prompt && req.prompt.trim() !== ''),
      },
      opts,
    )
    const warning = formatConcurrencyWarning(summary.concurrentWorktrees)
    return {
      ok: opened.ok,
      status: opened.ok ? 'jumped_existing' : 'failed',
      workspaceId: existing.workspaceId,
      ...(opened.terminalId ? { terminalId: opened.terminalId } : {}),
      name: existing.name,
      branch: existing.branch,
      ...(opened.focused !== undefined ? { focused: opened.focused } : {}),
      ...(opened.focusOutcome ? { focusOutcome: opened.focusOutcome } : {}),
      jumpedExisting: true,
      concurrentWorktrees: summary.concurrentWorktrees,
      concurrencyLevel: summary.concurrencyLevel,
      ...(warning ? { concurrencyWarning: warning } : {}),
      ...(opened.message ? { message: opened.message } : {}),
    }
  }

  const worktreeName = buildTicketWorktreeName({
    ticketKey: req.ticketKey,
    title: req.title,
    createCopy: req.createCopy === true,
    existingNames: summary.existingNames,
  })

  let finalPrompt = typeof req.prompt === 'string' && req.prompt.trim() !== '' ? req.prompt : undefined
  let promptFile: string | undefined
  if (finalPrompt !== undefined && finalPrompt.length > PROMPT_HOST_CAP) {
    if (!opts.dataDir) {
      const warning = formatConcurrencyWarning(summary.concurrentWorktrees)
      return {
        ok: false,
        status: 'failed',
        name: worktreeName,
        branch: worktreeName,
        concurrentWorktrees: summary.concurrentWorktrees,
        concurrencyLevel: summary.concurrencyLevel,
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: `提示词长度（${finalPrompt.length}）超过 4,096 字符上限且未配置落盘目录`,
      }
    }
    const overflow = await writeOverflowPrompt(opts.dataDir, finalPrompt)
    promptFile = overflow.filePath
    finalPrompt = overflow.guidance
  }

  const effectiveSurface: LaunchSurface =
    req.surface === 'auto' || req.surface === 'chat' || req.surface === 'terminal'
      ? req.surface
      : (override?.launchSurface ?? opts.launchSurface ?? 'auto')
  const effectiveModel =
    (typeof req.model === 'string' && req.model.trim() !== '' ? req.model.trim() : '')
    || override?.model
    || opts.defaultModel
    || undefined
  const effectiveEffort =
    (typeof req.effort === 'string' && req.effort.trim() !== '' ? req.effort.trim() : '')
    || override?.effort
    || opts.defaultEffort
    || undefined
  const issueUrl = typeof req.issueUrl === 'string' && /^https?:\/\//i.test(req.issueUrl.trim())
    ? req.issueUrl.trim()
    : undefined

  const tryCliWorktree = opts.enableCliLaunch === true || effectiveSurface === 'chat'
  if (tryCliWorktree) {
    let cliPrompt = finalPrompt
    if (cliPrompt !== undefined) {
      const platform = opts.cliDeps?.platform ?? process.platform
      const guard = checkCliTextGuard(cliPrompt, { platform })
      if (!guard.ok && opts.dataDir) {
        const overflow = await writeOverflowPrompt(opts.dataDir, cliPrompt)
        promptFile = overflow.filePath
        cliPrompt = overflow.guidance
      }
    }

    const cliRes = await createWorktree(
      {
        name: worktreeName,
        repoSelector: `path:${workspace.path}`,
        workspacePath: workspace.path,
        agent,
        ...(cliPrompt !== undefined ? { prompt: cliPrompt } : {}),
        surface: effectiveSurface,
        ...(effectiveModel ? { model: effectiveModel } : {}),
        ...(effectiveEffort ? { effort: effectiveEffort } : {}),
        ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
        ...(req.setup === 'skip' ? { setup: 'skip' as const } : {}),
        activate: autoFocus,
        ...(issueUrl ? { references: [issueUrl] } : {}),
        hostId: workspace.hostId,
        workspaceKind: workspace.kind,
        skipGitCheck: true,
        promptSpillDir: opts.dataDir ? path.join(opts.dataDir, 'prompts') : null,
      },
      opts.cliDeps,
    )
    opts.onCliCreateResult?.(cliRes)

    if (cliRes.ok) {
      const wt = cliRes.worktree
      const createdWorkspaceId = wt.worktreeId
      const launch = wt.launch
      const createdTerminalId = launch?.kind === 'terminal' ? launch.terminalId : undefined
      let chatRef: string | undefined
      let chatTitle: string | undefined
      let orcaSessionId: string | undefined
      if (launch?.kind === 'chat' && launch.orcaSessionId) {
        const cleanSid = stripOrcaSessionPrefix(launch.orcaSessionId)
        if (cleanSid) orcaSessionId = cleanSid
        const desiredTitle = req.title ? `#${normalizedKey} ${req.title}`.slice(0, 48) : `#${normalizedKey}`
        const renamed = await renameChatTab(
          { orcaSessionId: cleanSid, title: desiredTitle, hostId: workspace.hostId },
          opts.cliDeps,
        ).catch(() => ({ ok: false as const }))
        chatTitle = renamed.ok && renamed.title ? renamed.title : desiredTitle
        const reg = opts.chatRegistry?.registerChat({
          orcaSessionId: cleanSid,
          title: chatTitle,
          agent,
          state: 'working',
          workspaceId: createdWorkspaceId,
          workspaceName: wt.name ?? worktreeName,
          ticketKey: normalizedKey,
          updatedAt: (opts.now ?? Date.now)(),
        })
        chatRef = reg?.chatRef
      }

      let referenceAttached = Boolean(issueUrl)
      if (issueUrl && wt.path) {
        // Best-effort confirm reference if CLI didn't apply inline
        const refApplied = Boolean((wt.raw as Record<string, unknown>)?.referencesAttached)
        if (!refApplied) {
          const refRes = await attachReference(
            { worktreeSelector: `path:${wt.path}`, url: issueUrl, hostId: workspace.hostId },
            opts.cliDeps,
          ).catch(() => ({ ok: false as const }))
          if (refRes.ok) referenceAttached = true
        }
      }

      const nextCount = summary.concurrentWorktrees + 1
      const warning = formatConcurrencyWarning(nextCount)

      if (createdTerminalId) {
        opts.tracker?.recordTerminal(createdWorkspaceId, createdTerminalId)
      }
      if (opts.recordDispatch && (createdTerminalId || orcaSessionId)) {
        await opts.recordDispatch({
          cwd: wt.path || workspace.path,
          workspaceId: createdWorkspaceId,
          ...(createdTerminalId ? { terminalId: createdTerminalId } : {}),
          ...(orcaSessionId ? { orcaSessionId, sessionKey: `orca-session:${orcaSessionId}` } : {}),
          ticketKey: req.ticketKey,
          agent,
          ...(req.title ? { title: req.title } : {}),
          transport: 'T2',
          action: 'worktree',
        }).catch(() => {})
      }
      if (opts.refreshWorkspaces) {
        await opts.refreshWorkspaces().catch(() => {})
      }

      return {
        ok: true,
        status: 'created',
        workspaceId: createdWorkspaceId,
        ...(createdTerminalId ? { terminalId: createdTerminalId } : {}),
        name: wt.name ?? worktreeName,
        branch: wt.branch ?? worktreeName,
        ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
        focused: autoFocus,
        focusOutcome: autoFocus ? 'focused' : undefined,
        ...(promptFile || wt.promptFile ? { promptFile: promptFile ?? wt.promptFile } : {}),
        concurrentWorktrees: nextCount,
        concurrencyLevel: worktreeConcurrencyLevel(nextCount),
        ...(warning ? { concurrencyWarning: warning } : {}),
        ...(launch ? { launchKind: launch.kind } : {}),
        ...(chatRef ? { chatRef } : {}),
        ...(chatTitle ? { chatTitle } : {}),
        ...(issueUrl ? { referenceAttached } : {}),
      }
    }

    if (SETUP_DECISION_RE.test(cliRes.message) || cliRes.errorCode === 'SETUP_DECISION_REQUIRED') {
      const warning = formatConcurrencyWarning(summary.concurrentWorktrees)
      return {
        ok: false,
        status: 'setup_decision_needed',
        name: worktreeName,
        branch: worktreeName,
        setupDecisionNeeded: true,
        concurrentWorktrees: summary.concurrentWorktrees,
        concurrencyLevel: summary.concurrencyLevel,
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: cliRes.message,
      }
    }

    // If CLI launch failed with uncertain or explicit pre-launch error (and not simply unavailable), return directly so failover can classify it
    if (
      cliRes.classification.uncertain
      || cliRes.pathBDecision.category === 'agent_prelaunch'
      || cliRes.reason !== 'cli_not_found'
    ) {
      const orphanId = cliRes.classification.workspaceId ?? cliRes.classification.worktreeId ?? extractOrphanWorkspaceId(cliRes.message)
      const warning = formatConcurrencyWarning(summary.concurrentWorktrees)
      if (orphanId) {
        return {
          ok: false,
          status: 'orphan_worktree',
          orphanWorkspaceId: orphanId,
          workspaceId: orphanId,
          name: worktreeName,
          branch: worktreeName,
          concurrentWorktrees: summary.concurrentWorktrees + 1,
          concurrencyLevel: worktreeConcurrencyLevel(summary.concurrentWorktrees + 1),
          ...(warning ? { concurrencyWarning: warning } : {}),
          message: cliRes.message,
        }
      }
      return {
        ok: false,
        status: 'failed',
        name: worktreeName,
        branch: worktreeName,
        concurrentWorktrees: summary.concurrentWorktrees,
        concurrencyLevel: summary.concurrencyLevel,
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: cliRes.message,
      }
    }
  }

  // Fallback to Host API `workspace.create`
  if (!orca.host.has('workspace.create') || !hasCapability(orca, 'workspace:create')) {
    const warning = formatConcurrencyWarning(summary.concurrentWorktrees)
    return {
      ok: false,
      status: 'failed',
      concurrentWorktrees: summary.concurrentWorktrees,
      concurrencyLevel: summary.concurrencyLevel,
      ...(warning ? { concurrencyWarning: warning } : {}),
      message: '当前宿主不支持创建 Ticket Worktree（workspace.create 不可用）',
    }
  }

  try {
    const created = await orca.host.call('workspace.create', {
      projectId: summary.projectId,
      name: worktreeName,
      ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
      agent,
      ...(finalPrompt !== undefined ? { prompt: finalPrompt } : {}),
      ...(req.setup === 'skip' ? { setup: 'skip' as const } : {}),
      open: autoFocus,
    })
    const createdWorkspaceId = created.workspaceId
    const createdTerminalId = created.terminalId
    const nextCount = summary.concurrentWorktrees + 1
    const warning = formatConcurrencyWarning(nextCount)

    let referenceAttached = false
    if (issueUrl && opts.enableCliLaunch === true) {
      const refRes = await attachReference(
        { worktreeSelector: createdWorkspaceId, url: issueUrl, hostId: workspace.hostId },
        opts.cliDeps,
      ).catch(() => ({ ok: false as const }))
      referenceAttached = refRes.ok
    }

    if (createdTerminalId) {
      opts.tracker?.recordTerminal(createdWorkspaceId, createdTerminalId)
      if (opts.recordDispatch) {
        await opts.recordDispatch({
          cwd: workspace.path,
          workspaceId: createdWorkspaceId,
          terminalId: createdTerminalId,
          ticketKey: req.ticketKey,
          agent,
          ...(req.title ? { title: req.title } : {}),
          transport: 'T2',
          action: 'worktree',
        }).catch(() => {})
      }
    }
    if (opts.refreshWorkspaces) {
      await opts.refreshWorkspaces().catch(() => {})
    }

    return {
      ok: true,
      status: 'created',
      workspaceId: createdWorkspaceId,
      ...(createdTerminalId ? { terminalId: createdTerminalId } : {}),
      name: worktreeName,
      branch: worktreeName,
      ...(validBaseBranch ? { baseBranch: validBaseBranch } : {}),
      focused: autoFocus,
      focusOutcome: autoFocus ? 'focused' : undefined,
      ...(promptFile ? { promptFile } : {}),
      concurrentWorktrees: nextCount,
      concurrencyLevel: worktreeConcurrencyLevel(nextCount),
      ...(warning ? { concurrencyWarning: warning } : {}),
      launchKind: 'terminal',
      ...(issueUrl ? { referenceAttached } : {}),
    }
  } catch (err) {
    const msg = errorMessage(err)
    const warning = formatConcurrencyWarning(summary.concurrentWorktrees)
    if (SETUP_DECISION_RE.test(msg)) {
      return {
        ok: false,
        status: 'setup_decision_needed',
        name: worktreeName,
        branch: worktreeName,
        setupDecisionNeeded: true,
        concurrentWorktrees: summary.concurrentWorktrees,
        concurrencyLevel: summary.concurrencyLevel,
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: msg,
      }
    }

    let orphanWorkspaceId = extractOrphanWorkspaceId(err)
    if (!orphanWorkspaceId && opts.refreshWorkspaces) {
      const refreshed = await opts.refreshWorkspaces().catch(() => undefined)
      if (Array.isArray(refreshed)) {
        const hit = refreshed.find(
          (w) => w.projectId === summary.projectId && (w.name === worktreeName || w.branch === worktreeName),
        )
        if (hit) orphanWorkspaceId = hit.id
      }
    }
    if (orphanWorkspaceId) {
      return {
        ok: false,
        status: 'orphan_worktree',
        orphanWorkspaceId,
        workspaceId: orphanWorkspaceId,
        name: worktreeName,
        branch: worktreeName,
        concurrentWorktrees: summary.concurrentWorktrees + 1,
        concurrencyLevel: worktreeConcurrencyLevel(summary.concurrentWorktrees + 1),
        ...(warning ? { concurrencyWarning: warning } : {}),
        message: msg,
      }
    }

    return {
      ok: false,
      status: 'failed',
      name: worktreeName,
      branch: worktreeName,
      concurrentWorktrees: summary.concurrentWorktrees,
      concurrencyLevel: summary.concurrencyLevel,
      ...(warning ? { concurrencyWarning: warning } : {}),
      message: msg,
    }
  }
}
