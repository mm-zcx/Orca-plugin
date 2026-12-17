/**
 * src/shared/ticket-worktree.ts —— Ticket Worktree 确定性命名、识别、基线分支校验与并发软提醒（Spec §4.10）
 *
 * 零 Node 依赖，面板与引擎均可直接导入，与 Worker 侧 `plugins/mattpocock-deck/src/worktree.ts` 保持 1:1 语义一致。
 *
 * 规则冻结（Spec §4.10 / AUD-10 / M6）：
 *   - 唯一识别正则：`^ticket-([a-z0-9]{1,12})-`（同时检查同 `projectId` 工作区的 `name` 与 `branch`）；
 *   - `<number>`：严格 `[a-z0-9]{1,12}`（严禁连字符）：
 *       - 纯数字正整数去前导零（如 `#0042` → `42`）；
 *       - 非纯数字本地 Markdown key 去除所有非 `[a-z0-9]` 字符后小写截断 ≤12 字（`md-04` → `md04` → `ticket-md04-auth-flow`）；
 *   - `<slug>`：NFD 去音标 → 小写 → 非 `[a-z0-9]` 合并为单 `-` → 去首尾 `-` → 禁止以 `-c\d+` 结尾 → 截断 ≤24 字；
 *       - 剩余 ASCII 字母数字 <3 个时，取标题 UTF-8 SHA-256 前 6 位小写十六进制（如 `ticket-6-a3f91c`）；
 *   - 总长度严格 ≤40 字符（含副本后缀 `-c<k>`，`k = 2, 3, ...`，跳过已存在名/分支）；
 *   - `baseBranch` 留空省略（走项目默认分支）；非空时拒绝前导 `-`、空白与控制字符；
 *   - 并发软提醒（永不硬阻断）：`N >= 4` 提示在办数，`N >= 8` 建议清理已完成分支。
 */

export const TICKET_WORKTREE_RE = /^ticket-([a-z0-9]{1,12})-/
export const TICKET_WORKTREE_MAX_LENGTH = 40
export const TICKET_WORKTREE_MAX_NUMBER_LENGTH = 12
export const TICKET_WORKTREE_MAX_SLUG_LENGTH = 24
export const TICKET_WORKTREE_WARN_THRESHOLD = 4
export const TICKET_WORKTREE_HIGH_THRESHOLD = 8

const TRAILING_COPY_SUFFIX_RE = /-c\d+$/
const BRANCH_WHITESPACE_RE = /\s/
const BRANCH_CONTROL_RE = /[\x00-\x1f\x7f]/

export type WorktreeConcurrencyLevel = 'none' | 'warn' | 'high'

export interface TicketWorktreeWorkspaceLike {
  readonly id: string
  readonly name: string
  readonly branch?: string | null
  readonly path?: string
  readonly kind?: 'worktree' | 'folder' | string
  readonly projectId?: string | null
}

export interface TicketWorktreeInfo {
  readonly workspaceId: string
  readonly name: string
  readonly branch: string
  readonly path: string
}

export interface ProjectWorktreeInspection {
  readonly isGitProject: boolean
  readonly projectId: string | null
  readonly concurrentWorktrees: number
  readonly concurrencyLevel: WorktreeConcurrencyLevel
  readonly worktreesByTicket: Record<string, TicketWorktreeInfo>
  readonly existingNames: string[]
}

/**
 * 纯 JS UTF-8 SHA-256（RFC 6234），返回 64 位小写十六进制，保证浏览器面板与 Node Worker 结果逐字节一致。
 */
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
])

function utf8Bytes(input: string): Uint8Array {
  if (typeof TextEncoder !== 'undefined') return new TextEncoder().encode(input)
  const out: number[] = []
  for (let i = 0; i < input.length; i += 1) {
    let code = input.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < input.length) {
      const next = input.charCodeAt(i + 1)
      if (next >= 0xdc00 && next <= 0xdfff) {
        code = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000
        i += 1
      }
    }
    if (code < 0x80) {
      out.push(code)
    } else if (code < 0x800) {
      out.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f))
    } else if (code < 0x10000) {
      out.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f))
    } else {
      out.push(
        0xf0 | (code >> 18),
        0x80 | ((code >> 12) & 0x3f),
        0x80 | ((code >> 6) & 0x3f),
        0x80 | (code & 0x3f),
      )
    }
  }
  return new Uint8Array(out)
}

export function sha256HexUtf8(input: string): string {
  const bytes = utf8Bytes(input)
  const bitLen = bytes.length * 8
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64
  const buf = new Uint8Array(paddedLen)
  buf.set(bytes)
  buf[bytes.length] = 0x80
  const view = new DataView(buf.buffer)
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false)
  view.setUint32(paddedLen - 4, bitLen >>> 0, false)

  let h0 = 0x6a09e667
  let h1 = 0xbb67ae85
  let h2 = 0x3c6ef372
  let h3 = 0xa54ff53a
  let h4 = 0x510e527f
  let h5 = 0x9b05688c
  let h6 = 0x1f83d9ab
  let h7 = 0x5be0cd19

  const w = new Uint32Array(64)
  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(offset + i * 4, false)
    for (let i = 16; i < 64; i += 1) {
      const w15 = w[i - 15]!
      const w2 = w[i - 2]!
      const s0 = ((w15 >>> 7) | (w15 << 25)) ^ ((w15 >>> 18) | (w15 << 14)) ^ (w15 >>> 3)
      const s1 = ((w2 >>> 17) | (w2 << 15)) ^ ((w2 >>> 19) | (w2 << 13)) ^ (w2 >>> 10)
      w[i] = (w[i - 16]! + s0 + w[i - 7]! + s1) >>> 0
    }
    let a = h0
    let b = h1
    let c = h2
    let d = h3
    let e = h4
    let f = h5
    let g = h6
    let h = h7
    for (let i = 0; i < 64; i += 1) {
      const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))
      const ch = (e & f) ^ (~e & g)
      const t1 = (h + S1 + ch + SHA256_K[i]! + w[i]!) >>> 0
      const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))
      const maj = (a & b) ^ (a & c) ^ (b & c)
      const t2 = (S0 + maj) >>> 0
      h = g
      g = f
      f = e
      e = (d + t1) >>> 0
      d = c
      c = b
      b = a
      a = (t1 + t2) >>> 0
    }
    h0 = (h0 + a) >>> 0
    h1 = (h1 + b) >>> 0
    h2 = (h2 + c) >>> 0
    h3 = (h3 + d) >>> 0
    h4 = (h4 + e) >>> 0
    h5 = (h5 + f) >>> 0
    h6 = (h6 + g) >>> 0
    h7 = (h7 + h) >>> 0
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((n) => n.toString(16).padStart(8, '0'))
    .join('')
}

/**
 * 归一工单编号段 `<number>`（严格 `[a-z0-9]{1,12}`，不含连字符）：
 *   - 远程正整数（含前导 `#` / 零）：去前导零 → 截断 ≤12 字（如 `#0042` → `42`）；
 *   - 本地 Markdown 非纯数字 key：剥离所有非 `[a-z0-9]` 字符后小写截断 ≤12 字（`md-04` → `md04`）。
 */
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
  const alnum = trimmed.toLowerCase().replace(/[^a-z0-9]/g, '')
  return alnum.slice(0, TICKET_WORKTREE_MAX_NUMBER_LENGTH)
}

function stripTrailingCopySuffix(rawSlug: string): string {
  let out = rawSlug.replace(/^-+|-+$/g, '')
  while (TRAILING_COPY_SUFFIX_RE.test(out)) {
    out = out.replace(TRAILING_COPY_SUFFIX_RE, '').replace(/-+$/g, '')
  }
  return out
}

function titleHash6(title: string): string {
  return sha256HexUtf8(title).slice(0, 6)
}

/**
 * 生成确定性 `<slug>`（Spec §4.10）：
 *   NFD 去音标 → 小写 → 非 `[a-z0-9]` 合为单 `-` → 去首尾 `-` → 禁以 `-c\d+` 结尾 → 截断 `<= maxLen`（≤24）；
 *   剩余 ASCII 字母数字 <3 个时取标题 UTF-8 SHA-256 前 6 位十六进制。
 */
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

/**
 * 计算确定性 Ticket Worktree 名（总长 ≤40 字符，支持 `-c2`/`-c3` 副本后缀跳过已有名称/分支）。
 */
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

/** 从工作区 `name` 与 `branch` 用唯一识别正则 `^ticket-([a-z0-9]{1,12})-` 抽取归一票号（AUD-10 / M6）。 */
export function extractTicketKeyFromWorktree(
  name: string | null | undefined,
  branch: string | null | undefined,
): string {
  for (const candidate of [name, branch]) {
    if (typeof candidate !== 'string') continue
    const match = TICKET_WORKTREE_RE.exec(candidate.trim())
    if (match) {
      const normalized = normalizeTicketWorktreeNumber(match[1])
      if (normalized) return normalized
    }
  }
  return ''
}

export function isGitWorktreeWorkspace(workspace: TicketWorktreeWorkspaceLike | null | undefined): boolean {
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

export function formatConcurrencyWarning(count: number, locale: 'zh' | 'en' = 'zh'): string | null {
  if (count >= TICKET_WORKTREE_HIGH_THRESHOLD) {
    return locale === 'en'
      ? `Many parallel worktrees (${count}) — consider cleaning up finished branches`
      : `并行工作树较多（${count} 个），建议先清理已完成分支`
  }
  if (count >= TICKET_WORKTREE_WARN_THRESHOLD) {
    return locale === 'en'
      ? `${count} Ticket Worktrees currently active`
      : `当前已有 ${count} 个 Ticket Worktree 在办`
  }
  return null
}

/** 汇总同 `projectId` 下的全部 Ticket Worktree 映射、并发数与已占用名称集合。 */
export function inspectProjectWorktrees(
  workspaces: readonly TicketWorktreeWorkspaceLike[],
  activeWorkspace: TicketWorktreeWorkspaceLike | null | undefined,
): ProjectWorktreeInspection {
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
  const worktreesByTicket: Record<string, TicketWorktreeInfo> = {}
  const existingNames: string[] = []
  let concurrentWorktrees = 0

  for (const ws of workspaces) {
    if (!ws || ws.projectId !== projectId) continue
    if (typeof ws.name === 'string' && ws.name.trim() !== '') existingNames.push(ws.name.trim())
    if (typeof ws.branch === 'string' && ws.branch.trim() !== '') existingNames.push(ws.branch.trim())
    const key = extractTicketKeyFromWorktree(ws.name, ws.branch)
    if (!key) continue
    concurrentWorktrees += 1
    const entry: TicketWorktreeInfo = {
      workspaceId: ws.id,
      name: ws.name,
      branch: (typeof ws.branch === 'string' && ws.branch.trim() !== '' ? ws.branch.trim() : ws.name),
      path: ws.path ?? '',
    }
    const existing = worktreesByTicket[key]
    if (!existing) {
      worktreesByTicket[key] = entry
    } else if (TRAILING_COPY_SUFFIX_RE.test(existing.name) && !TRAILING_COPY_SUFFIX_RE.test(entry.name)) {
      // 同票既有副本又有主 worktree 时，优先跳转主 worktree。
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

export interface BaseBranchValidation {
  readonly ok: boolean
  readonly value?: string
  readonly reason?: string
}

/** 基线分支校验（Spec §4.10）：留空返回 `value: undefined`（省略传参）；非空禁前导 `-`、空白与控制字符。 */
export function validateBaseBranch(raw: unknown): BaseBranchValidation {
  if (raw === undefined || raw === null) return { ok: true, value: undefined }
  if (typeof raw !== 'string') return { ok: false, reason: 'baseBranch 必须是字符串' }
  const trimmed = raw.trim()
  if (!trimmed) return { ok: true, value: undefined }
  if (trimmed.startsWith('-')) {
    return { ok: false, reason: '基线分支名不能以 "-" 开头' }
  }
  if (BRANCH_WHITESPACE_RE.test(trimmed)) {
    return { ok: false, reason: '基线分支名不能包含空白字符' }
  }
  if (BRANCH_CONTROL_RE.test(trimmed)) {
    return { ok: false, reason: '基线分支名包含非法控制字符' }
  }
  if (trimmed.length > 255) {
    return { ok: false, reason: '基线分支名过长（最多 255 字符）' }
  }
  return { ok: true, value: trimmed }
}

/** 计算同一工单下下一个可用副本后缀标签（如 `-c2`、`-c3`），供下拉折叠子项展示。 */
export function nextCopySuffixForTicket(
  ticketKey: string | number,
  existingNames: Iterable<string>,
): string {
  const number = normalizeTicketWorktreeNumber(ticketKey)
  if (!number) return '-c2'
  const prefix = `ticket-${number}-`
  const takenK = new Set<number>()
  for (const raw of existingNames) {
    const clean = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
    if (!clean.startsWith(prefix)) continue
    const m = /-c(\d+)$/.exec(clean)
    if (m) takenK.add(Number(m[1]))
  }
  let k = 2
  while (takenK.has(k)) k += 1
  return `-c${k}`
}
