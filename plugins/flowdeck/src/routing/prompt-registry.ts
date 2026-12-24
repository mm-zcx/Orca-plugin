/**
 * Layered Role Roster & External Prompt Pack Registry (snapshot / link / overrides).
 * Precedence: `workspace-override > global-override > user-pack > builtin`.
 *
 * Keeps metadata indexing separated from lazy persona markdown body reads so
 * listing/searching stays fast and zero-bloat.
 */
import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type {
  DepartmentDefinition,
  DepartmentIndex,
  DepartmentMemberEntry,
  DivisionSummary,
  FlowDeckConfigV1,
  MemberSkillSummary,
  MemberSummary,
  PromptSource,
  TrackId,
  WorkspaceIsolation,
} from '../orca-types.ts'
import { atomicWriteJson, atomicWriteText, readTextWithRetry } from './atomic-fs.ts'
import { classifyMemberTrack, type RoleMatchCandidate, type RosterLayerOrigin } from './classifier.ts'
import {
  isReservedSourceNamespace,
  normalizeFlowDeckConfigV1,
  type FlowDeckConfigStore,
} from './config-store.ts'
import {
  EMPTY_DEPARTMENT_INDEX,
  dissolveDepartmentInIndex,
  isTrackDefaultRoleKey,
  listMemberSkillsWithDepartment,
  moveMemberInDepartmentIndex,
  normalizeDepartmentIndex,
  renameDepartmentInIndex,
  setDepartmentScopeInIndex,
} from './department-assignment.ts'
import { normalizeTrack, normalizeWorktreeMode } from './fallback-router.ts'
import { buildRosterIndex, type RosterIndex } from './roster-index.ts'

export const DEFAULT_PLUGIN_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
)
export const DEFAULT_BUILTIN_PROMPTS_DIR = path.join(DEFAULT_PLUGIN_ROOT, 'prompts', 'default')

const NON_DIVISION_DIRS = new Set([
  'integrations',
  'scripts',
  'examples',
  'strategy',
  'assets',
  'evals',
  '.github',
  'node_modules',
  '.git',
])

const REPO_DOC_FILES = new Set([
  'readme.md',
  'changelog.md',
  'contributing.md',
  'license.md',
  'catalog.md',
  'agent-list.md',
  'upstream.md',
  'upstream-audit.md',
  'security.md',
])

export interface ParsedFrontmatter {
  data: Record<string, unknown>
  body: string
  bodyStartLine: number
}

function unquote(value: string): string {
  if (value.length >= 2) {
    const first = value[0]
    const last = value[value.length - 1]
    if ((first === '"' && last === '"') || (first === "'" && last === "'")) {
      return value.slice(1, -1)
    }
  }
  return value
}

export function parseFrontmatter(text: string): ParsedFrontmatter | null {
  const src = String(text ?? '')
  const clean = src.charCodeAt(0) === 0xfeff ? src.slice(1) : src
  const firstNl = clean.indexOf('\n')
  const firstLine = (firstNl >= 0 ? clean.slice(0, firstNl) : clean).replace(/\r$/, '').trim()
  if (firstLine !== '---' || firstNl < 0) return null

  const fmLines: string[] = []
  let lineStart = firstNl + 1
  let endBodyOffset = -1
  let bodyStartLine = 2

  while (lineStart <= clean.length) {
    const nl = clean.indexOf('\n', lineStart)
    const rawLine = nl >= 0 ? clean.slice(lineStart, nl) : clean.slice(lineStart)
    const trimmed = rawLine.replace(/\r$/, '').trim()
    bodyStartLine += 1
    if (trimmed === '---') {
      endBodyOffset = nl >= 0 ? nl + 1 : clean.length
      break
    }
    fmLines.push(rawLine)
    if (nl < 0) break
    lineStart = nl + 1
  }

  if (endBodyOffset < 0) return null

  const data: Record<string, unknown> = {}
  let currentKey: string | null = null

  for (const rawLine of fmLines) {
    const raw = rawLine.replace(/\r$/, '')
    const trimmed = raw.trim()
    if (!trimmed) continue

    const indented = /^\s/.test(raw)
    const top = indented ? null : /^([A-Za-z_][\w-]*):(?:\s+(.*))?$/.exec(trimmed)
    if (top) {
      currentKey = top[1]
      data[currentKey] = top[2] === undefined ? '' : unquote(top[2].trim())
      continue
    }

    if (currentKey === null) continue

    const item = /^-\s+(.*)$/.exec(trimmed)
    if (indented && item) {
      const existing = data[currentKey]
      const arr: unknown[] = Array.isArray(existing)
        ? existing
        : existing === ''
          ? []
          : [existing]
      data[currentKey] = arr
      const sub = /^([A-Za-z_][\w-]*):\s+(.*)$/.exec(item[1])
      if (sub) arr.push({ [sub[1]]: unquote(sub[2].trim()) })
      else arr.push(unquote(item[1].trim()))
      continue
    }

    if (indented && typeof data[currentKey] === 'string') {
      data[currentKey] = data[currentKey] ? `${data[currentKey]} ${trimmed}` : trimmed
    }
  }

  return {
    data,
    body: clean.slice(endBodyOffset),
    bodyStartLine,
  }
}

function parseOptionalBool(val: unknown): boolean | null {
  if (typeof val === 'boolean') return val
  if (typeof val === 'string') {
    const low = val.trim().toLowerCase()
    if (low === 'true') return true
    if (low === 'false') return false
  }
  return null
}

function slugifySegment(raw: string, fallbackPrefix: string, hashInput: string): string {
  const input = String(raw ?? '').trim()
  const ascii = input
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')

  if (/[^\x00-\x7f]/.test(input) || !ascii) {
    const shortHash = crypto.createHash('sha256').update(hashInput || input).digest('hex').slice(0, 6)
    return ascii ? `${ascii}-${shortHash}` : `${fallbackPrefix}-${shortHash}`
  }
  return ascii
}

function deriveMemberKey(params: {
  relPath: string
  defaultNamespace: string
  explicitNamespace?: string
  explicitSlug?: string
}): { namespace: string; slug: string; key: string } {
  const cleanRel = params.relPath.replace(/\\/g, '/').replace(/^\/+/, '')
  const parts = cleanRel.split('/').filter(Boolean)
  const stemFromRel = parts.length > 0 ? parts[parts.length - 1].replace(/\.md$/i, '') : ''

  let rawNs: string
  let rawSlug: string
  if (parts.length >= 2) {
    rawNs = params.explicitNamespace || parts[0]
    rawSlug = params.explicitSlug || parts.slice(1).join('-').replace(/\.md$/i, '')
  } else {
    rawNs = params.explicitNamespace || params.defaultNamespace || 'custom'
    rawSlug = params.explicitSlug || stemFromRel || 'agent'
  }

  const namespace = slugifySegment(rawNs, 'pack', `${rawNs}:${cleanRel}`)
  const slug = slugifySegment(rawSlug, 'role', `${rawSlug}:${cleanRel}`)
  return { namespace, slug, key: `${namespace}/${slug}` }
}

export interface RosterMemberRecord extends RoleMatchCandidate {
  key: string
  slug: string
  name: string
  division: string
  description: string
  whenToUse: string
  origin: RosterLayerOrigin
  layer: 'L0' | 'L1' | 'L2' | 'L3'
  sourceId: string
  track: TrackId | null
  recommendedTrack: TrackId
  writeTools: boolean
  implementation: boolean
  workspaceIsolation: WorkspaceIsolation
  personaPath: string
  personaBytes: number
}

const LAYER_CODES: Readonly<Record<RosterLayerOrigin, 'L0' | 'L1' | 'L2' | 'L3'>> = Object.freeze({
  builtin: 'L0',
  'user-pack': 'L1',
  'global-override': 'L2',
  'workspace-override': 'L3',
})

async function collectMarkdownFiles(rootDir: string, maxDepth = 4): Promise<string[]> {
  const out: string[] = []
  async function walk(dir: string, relBase: string, depth: number): Promise<void> {
    if (depth > maxDepth) return
    let entries
    try {
      entries = await fs.readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))
    for (const ent of entries) {
      if (ent.isSymbolicLink()) continue
      if (ent.name.startsWith('.')) continue
      const low = ent.name.toLowerCase()
      const rel = relBase ? `${relBase}/${ent.name}` : ent.name
      if (ent.isDirectory()) {
        if (NON_DIVISION_DIRS.has(low)) continue
        await walk(path.join(dir, ent.name), rel, depth + 1)
      } else if (ent.isFile() && low.endsWith('.md')) {
        if (REPO_DOC_FILES.has(low)) continue
        out.push(rel)
      }
    }
  }
  await walk(rootDir, '', 0)
  return out
}

async function loadMembersFromDir(params: {
  dir: string
  origin: RosterLayerOrigin
  sourceId: string
  defaultNamespace: string
  explicitNamespace?: string
}): Promise<RosterMemberRecord[]> {
  const relFiles = await collectMarkdownFiles(params.dir)
  const out: RosterMemberRecord[] = []

  for (const rel of relFiles) {
    const absPath = path.join(params.dir, rel)
    let raw: string
    try {
      raw = await readTextWithRetry(absPath)
    } catch {
      continue
    }

    const fm = parseFrontmatter(raw)
    const data = fm?.data ?? {}
    const derived = deriveMemberKey({
      relPath: rel,
      defaultNamespace: params.defaultNamespace,
      explicitNamespace:
        typeof data.namespace === 'string' && data.namespace.trim()
          ? data.namespace.trim()
          : params.explicitNamespace,
      explicitSlug: typeof data.slug === 'string' ? data.slug.trim() : undefined,
    })

    // Allow override files named `<ns>__<slug>.md` to override `<ns>/<slug>` cleanly
    let finalKey = derived.key
    let finalDivision = derived.namespace
    let finalSlug = derived.slug
    if (
      (params.origin === 'global-override' || params.origin === 'workspace-override') &&
      typeof data.roleKey === 'string' &&
      data.roleKey.includes('/')
    ) {
      const [ovNs, ...ovRest] = data.roleKey.trim().split('/')
      if (ovNs && ovRest.length > 0) {
        finalDivision = ovNs
        finalSlug = ovRest.join('-')
        finalKey = `${finalDivision}/${finalSlug}`
      }
    } else if (
      (params.origin === 'global-override' || params.origin === 'workspace-override') &&
      !rel.includes('/') &&
      rel.includes('__')
    ) {
      const stem = rel.replace(/\.md$/i, '')
      const [ovNs, ...ovRest] = stem.split('__')
      if (ovNs && ovRest.length > 0) {
        finalDivision = ovNs
        finalSlug = ovRest.join('-')
        finalKey = `${finalDivision}/${finalSlug}`
      }
    }

    const name =
      typeof data.name === 'string' && data.name.trim()
        ? data.name.trim()
        : finalSlug
            .split(/[-_]+/)
            .filter(Boolean)
            .map((w) => w[0].toUpperCase() + w.slice(1))
            .join(' ')
    const description = typeof data.description === 'string' ? data.description.trim() : ''
    const whenToUse = typeof data.whenToUse === 'string' ? data.whenToUse.trim() : ''
    const explicitTrack = normalizeTrack(data.track ?? data.routingTrack ?? data.responsibility)
    const implementation = parseOptionalBool(data.implementation) ?? false
    const writeTools = parseOptionalBool(data.writeTools) ?? implementation
    const workspaceIsolation =
      normalizeWorktreeMode(data.workspaceIsolation ?? data.workspace) ??
      (writeTools ? 'new-child' : 'current')

    const recommendedTrack =
      explicitTrack ??
      classifyMemberTrack({
        key: finalKey,
        slug: finalSlug,
        name,
        division: finalDivision,
        description,
        track: explicitTrack,
        implementation,
      })

    out.push({
      key: finalKey,
      slug: finalSlug,
      name,
      division: finalDivision,
      description,
      whenToUse,
      origin: params.origin,
      layer: LAYER_CODES[params.origin],
      sourceId: params.sourceId,
      track: explicitTrack,
      recommendedTrack,
      writeTools,
      implementation,
      workspaceIsolation,
      personaPath: absPath,
      personaBytes: Buffer.byteLength((fm ? fm.body : raw).trim(), 'utf8'),
    })
  }

  return out
}

export interface LoadedRoster {
  /** Strictly the 3 Track Default Roles (`builtin/architect`, `builtin/researcher`, `builtin/implementer`). No department roles or member skills. */
  members: RosterMemberRecord[]
  byKey: Map<string, RosterMemberRecord>
  index: RosterIndex<RosterMemberRecord>
  divisions: DivisionSummary[]
  sources: PromptSource[]
  /** Imported role files & non-default overrides kept as Member Skills (original file bodies unchanged; excluded from Role Roster matching). */
  memberSkills: RosterMemberRecord[]
  memberSkillsByKey: Map<string, RosterMemberRecord>
  /** Plugin-owned department index (`departments` + `other`). Never written back into role markdown files. */
  departmentIndex: DepartmentIndex
}

export interface PromptRegistry {
  readonly departmentsIndexPath: string
  loadRoster(options?: {
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
    allowWorkspaceOverrides?: boolean
    forceReload?: boolean
    departmentIndex?: DepartmentIndex | null
  }): Promise<LoadedRoster>
  readStoredDepartmentIndex(): Promise<DepartmentIndex | null>
  writeDepartmentIndex(index: DepartmentIndex): Promise<DepartmentIndex>
  renameDepartment(options: {
    departmentId: string
    name: string
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; departmentIndex?: DepartmentIndex; error?: string }>
  dissolveDepartment(options: {
    departmentId: string
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; departmentIndex?: DepartmentIndex; error?: string }>
  moveMemberSkill(options: {
    memberKey: string
    targetDepartmentId: string | null
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; departmentIndex?: DepartmentIndex; error?: string }>
  setDepartmentScope(options: {
    departmentId: string
    scopeTerms: readonly unknown[]
    scopeTermsEn: readonly unknown[]
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; departmentIndex?: DepartmentIndex; error?: string }>
  readPersonaMarkdown(member: Pick<RosterMemberRecord, 'personaPath' | 'name' | 'key'>): Promise<{
    markdown: string
    personaPath: string
  }>
  toMemberSummary(member: RosterMemberRecord, config?: FlowDeckConfigV1 | null): MemberSummary
  toMemberSkillSummaries(loaded: Pick<LoadedRoster, 'memberSkills' | 'departmentIndex'>): MemberSkillSummary[]
  importSource(options: {
    sourcePath: string
    mode: 'snapshot' | 'link'
    namespace?: string
    label?: string
    config?: FlowDeckConfigV1 | null
  }): Promise<{ ok: boolean; source?: PromptSource; sources?: PromptSource[]; importedFiles?: number; error?: string }>
  toggleSource(options: {
    sourceId: string
    enabled: boolean
    config?: FlowDeckConfigV1 | null
  }): Promise<{ ok: boolean; sources?: PromptSource[]; error?: string }>
  removeSource(options: {
    sourceId: string
    config?: FlowDeckConfigV1 | null
  }): Promise<{ ok: boolean; sources?: PromptSource[]; error?: string }>
  exportOverride(options: {
    roleKey: string
    content: string
    scope?: 'global' | 'workspace'
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; filePath?: string; error?: string }>
}

async function copyMarkdownTree(srcDir: string, destDir: string): Promise<number> {
  const relFiles = await collectMarkdownFiles(srcDir)
  await fs.mkdir(destDir, { recursive: true, mode: process.platform !== 'win32' ? 0o700 : undefined })
  for (const rel of relFiles) {
    const srcFile = path.join(srcDir, rel)
    const dstFile = path.join(destDir, rel)
    const content = await readTextWithRetry(srcFile)
    await atomicWriteText(dstFile, content, { mode: 0o600, dirMode: 0o700 })
  }
  return relFiles.length
}

function hydrateDepartmentIndex(
  baseIndex: DepartmentIndex,
  memberSkills: readonly RosterMemberRecord[],
): DepartmentIndex {
  const skillByKey = new Map<string, RosterMemberRecord>()
  for (const s of memberSkills) skillByKey.set(s.key, s)

  const seenKeys = new Set<string>()
  const departments: DepartmentDefinition[] = baseIndex.departments.map((dept) => {
    const members: DepartmentMemberEntry[] = dept.members.map((m) => {
      seenKeys.add(m.key)
      const live = skillByKey.get(m.key)
      return {
        key: m.key,
        name: live?.name || m.name,
        ...(m.scope || live?.description ? { scope: m.scope || live?.description } : {}),
        ...(live?.personaPath || m.path ? { path: live?.personaPath || m.path } : {}),
      }
    })
    return {
      ...dept,
      members,
    }
  })

  const other: DepartmentMemberEntry[] = []
  for (const m of baseIndex.other) {
    if (seenKeys.has(m.key)) continue
    seenKeys.add(m.key)
    const live = skillByKey.get(m.key)
    other.push({
      key: m.key,
      name: live?.name || m.name,
      ...(m.scope || live?.description ? { scope: m.scope || live?.description } : {}),
      ...(live?.personaPath || m.path ? { path: live?.personaPath || m.path } : {}),
    })
  }

  for (const s of memberSkills) {
    if (seenKeys.has(s.key)) continue
    seenKeys.add(s.key)
    other.push({
      key: s.key,
      name: s.name,
      ...(s.description ? { scope: s.description } : {}),
      ...(s.personaPath ? { path: s.personaPath } : {}),
    })
  }

  return {
    schemaVersion: 1,
    departments,
    other,
  }
}

/**
 * Spec §2.3: Departments come exclusively from `<dataDir>/prompts/departments.json`
 * written by Role Classification. The plugin ships ZERO built-in department member lists.
 * When `departments.json` does not exist, zero departments appear and all discovered
 * member skills sit in `other` (all tasks default to Track Default Roles).
 */
function deriveFallbackDepartmentIndex(memberSkills: readonly RosterMemberRecord[]): DepartmentIndex {
  if (memberSkills.length === 0) return EMPTY_DEPARTMENT_INDEX

  const other: DepartmentMemberEntry[] = memberSkills.map((s) => ({
    key: s.key,
    name: s.name || s.key,
    ...(s.description ? { scope: s.description } : {}),
    ...(s.personaPath ? { path: s.personaPath } : {}),
  }))

  return {
    schemaVersion: 1,
    departments: [],
    other,
  }
}

export function createPromptRegistry(options: {
  dataDir: string
  builtinDir?: string
  configStore?: FlowDeckConfigStore | null
  defaultDepartmentIndex?: DepartmentIndex | null
}): PromptRegistry {
  const dataDir = path.resolve(options.dataDir)
  const builtinDir = path.resolve(options.builtinDir ?? DEFAULT_BUILTIN_PROMPTS_DIR)
  const globalOverridesDir = path.join(dataDir, 'prompts', 'overrides')
  const packsDir = path.join(dataDir, 'prompts', 'packs')
  const departmentsIndexPath = path.join(dataDir, 'prompts', 'departments.json')

  async function resolveConfig(explicit?: FlowDeckConfigV1 | null): Promise<FlowDeckConfigV1> {
    if (explicit) return normalizeFlowDeckConfigV1(explicit)
    if (options.configStore) return options.configStore.load()
    return normalizeFlowDeckConfigV1(null)
  }

  async function readStoredDepartmentIndex(): Promise<DepartmentIndex | null> {
    try {
      const raw = await readTextWithRetry(departmentsIndexPath)
      return normalizeDepartmentIndex(JSON.parse(raw))
    } catch {
      return null
    }
  }

  async function writeDepartmentIndex(index: DepartmentIndex): Promise<DepartmentIndex> {
    const normalized = normalizeDepartmentIndex(index)
    await atomicWriteJson(departmentsIndexPath, normalized, { mode: 0o600, dirMode: 0o700 })
    return normalized
  }

  async function renameDepartment(opts: {
    departmentId: string
    name: string
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; departmentIndex?: DepartmentIndex; error?: string }> {
    const loaded = await loadRoster({
      config: opts.config,
      workspaceDir: opts.workspaceDir,
      forceReload: true,
    })
    const res = renameDepartmentInIndex(loaded.departmentIndex, opts.departmentId, opts.name)
    if (!res.ok) return { ok: false, error: res.error }
    const saved = await writeDepartmentIndex(res.index)
    return { ok: true, departmentIndex: saved }
  }

  async function dissolveDepartment(opts: {
    departmentId: string
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; departmentIndex?: DepartmentIndex; error?: string }> {
    const loaded = await loadRoster({
      config: opts.config,
      workspaceDir: opts.workspaceDir,
      forceReload: true,
    })
    const res = dissolveDepartmentInIndex(loaded.departmentIndex, opts.departmentId)
    if (!res.ok) return { ok: false, error: res.error }
    const saved = await writeDepartmentIndex(res.index)
    return { ok: true, departmentIndex: saved }
  }

  async function moveMemberSkill(opts: {
    memberKey: string
    targetDepartmentId: string | null
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; departmentIndex?: DepartmentIndex; error?: string }> {
    const loaded = await loadRoster({
      config: opts.config,
      workspaceDir: opts.workspaceDir,
      forceReload: true,
    })
    const discovered = loaded.memberSkillsByKey.get(opts.memberKey)
    const fallbackMember: DepartmentMemberEntry | null = discovered
      ? {
          key: discovered.key,
          name: discovered.name,
          ...(discovered.description ? { scope: discovered.description } : {}),
          ...(discovered.personaPath ? { path: discovered.personaPath } : {}),
        }
      : null
    const res = moveMemberInDepartmentIndex(
      loaded.departmentIndex,
      opts.memberKey,
      opts.targetDepartmentId,
      fallbackMember,
    )
    if (!res.ok) return { ok: false, error: res.error }
    const saved = await writeDepartmentIndex(res.index)
    return { ok: true, departmentIndex: saved }
  }

  async function setDepartmentScope(opts: {
    departmentId: string
    scopeTerms: readonly unknown[]
    scopeTermsEn: readonly unknown[]
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; departmentIndex?: DepartmentIndex; error?: string }> {
    const loaded = await loadRoster({
      config: opts.config,
      workspaceDir: opts.workspaceDir,
      forceReload: true,
    })
    const res = setDepartmentScopeInIndex(
      loaded.departmentIndex,
      opts.departmentId,
      opts.scopeTerms,
      opts.scopeTermsEn,
    )
    if (!res.ok) return { ok: false, error: res.error }
    const saved = await writeDepartmentIndex(res.index)
    return { ok: true, departmentIndex: saved }
  }

  async function loadRoster(opts: {
    config?: FlowDeckConfigV1 | null
    workspaceDir?: string | null
    allowWorkspaceOverrides?: boolean
    forceReload?: boolean
    departmentIndex?: DepartmentIndex | null
  } = {}): Promise<LoadedRoster> {
    const cfg = await resolveConfig(opts.config)
    const byKey = new Map<string, RosterMemberRecord>()
    const memberSkillsByKey = new Map<string, RosterMemberRecord>()

    // Role Roster strictly contains ONLY the 3 Track Default Roles;
    // all imported role files & non-default overrides are held as Member Skills (bodies unchanged, excluded from matching).
    const upsertLayered = (list: RosterMemberRecord[], isBuiltinLayer: boolean): void => {
      for (const m of list) {
        if (isTrackDefaultRoleKey(m.key)) {
          byKey.set(m.key, m)
        } else if (!isBuiltinLayer) {
          memberSkillsByKey.set(m.key, m)
        }
      }
    }

    // Layer 0: Builtin Track Default Roles only (`builtin/architect`, `builtin/researcher`, `builtin/implementer`)
    const builtins = await loadMembersFromDir({
      dir: builtinDir,
      origin: 'builtin',
      sourceId: 'builtin',
      defaultNamespace: 'builtin',
      explicitNamespace: 'builtin',
    })
    upsertLayered(builtins, true)

    // Layer 1: Enabled user prompt packs (`snapshot` or `link`) -> Member Skills (original file bodies unchanged)
    for (const src of cfg.prompts.sources) {
      if (!src.enabled) continue
      if (isReservedSourceNamespace(src.namespace)) continue
      const targetDir = src.mode === 'snapshot' ? src.snapshotDir ?? src.path : src.path
      if (!targetDir) continue
      const packMembers = await loadMembersFromDir({
        dir: path.resolve(targetDir),
        origin: 'user-pack',
        sourceId: src.id,
        defaultNamespace: src.namespace || src.id,
        explicitNamespace: src.namespace,
      })
      upsertLayered(packMembers, false)
    }

    // Layer 2: Global overrides (`<dataDir>/prompts/overrides/`)
    const globalOverrides = await loadMembersFromDir({
      dir: globalOverridesDir,
      origin: 'global-override',
      sourceId: 'global-override',
      defaultNamespace: 'custom',
    })
    upsertLayered(globalOverrides, false)

    // Layer 3: Workspace overrides (`<workspaceDir>/.flowdeck/prompts/`, local only)
    if (opts.allowWorkspaceOverrides !== false && opts.workspaceDir) {
      const wsPromptsDir = path.join(path.resolve(opts.workspaceDir), '.flowdeck', 'prompts')
      const wsOverrides = await loadMembersFromDir({
        dir: wsPromptsDir,
        origin: 'workspace-override',
        sourceId: 'workspace-override',
        defaultNamespace: 'workspace',
      })
      upsertLayered(wsOverrides, false)
    }

    const members = [...byKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const memberSkills = [...memberSkillsByKey.values()].sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    const index = buildRosterIndex(members)

    const storedIndex =
      opts.departmentIndex !== undefined
        ? opts.departmentIndex
        : (await readStoredDepartmentIndex()) ?? options.defaultDepartmentIndex ?? null
    const departmentIndex = storedIndex
      ? hydrateDepartmentIndex(normalizeDepartmentIndex(storedIndex), memberSkills)
      : deriveFallbackDepartmentIndex(memberSkills)

    const divCounts = new Map<string, number>()
    for (const m of members) {
      divCounts.set(m.division, (divCounts.get(m.division) ?? 0) + 1)
    }
    const divisions: DivisionSummary[] = [...divCounts.entries()]
      .sort((a, b) => a[0].localeCompare(b[0]))
      .map(([name, count]) => ({
        name,
        label: name,
        labelEn: name,
        tagline: null,
        count,
      }))

    return {
      members,
      byKey,
      index,
      divisions,
      sources: cfg.prompts.sources,
      memberSkills,
      memberSkillsByKey,
      departmentIndex,
    }
  }

  async function readPersonaMarkdown(
    member: Pick<RosterMemberRecord, 'personaPath' | 'name' | 'key'>,
  ): Promise<{ markdown: string; personaPath: string }> {
    if (!member.personaPath) {
      return {
        markdown: `You are acting as ${member.name} (${member.key}).`,
        personaPath: '',
      }
    }
    try {
      const raw = await readTextWithRetry(member.personaPath)
      const fm = parseFrontmatter(raw)
      const body = (fm ? fm.body : raw).trim()
      return {
        markdown: body || `You are acting as ${member.name} (${member.key}).`,
        personaPath: member.personaPath,
      }
    } catch {
      return {
        markdown: `You are acting as ${member.name} (${member.key}).`,
        personaPath: member.personaPath,
      }
    }
  }

  function toMemberSummary(
    member: RosterMemberRecord,
    config?: FlowDeckConfigV1 | null,
  ): MemberSummary {
    const cfg = normalizeFlowDeckConfigV1(config)
    const ov = cfg.routing.agents[member.key] ?? cfg.routing.agents[member.slug]
    const track = ov?.track ?? member.recommendedTrack
    const trackRow = cfg.routing.tracks[track]
    const agent = ov?.agent ?? (trackRow.agent !== 'inherit' ? trackRow.agent : cfg.dispatch.agent || 'claude')
    const model = ov?.model ?? (trackRow.model !== 'inherit' ? trackRow.model : cfg.dispatch.model || 'auto')
    const effort = ov?.effort ?? (trackRow.effort !== 'inherit' ? trackRow.effort : cfg.dispatch.effort || 'auto')
    const isolation =
      ov?.workspaceIsolation ??
      (trackRow.workspaceIsolation !== 'inherit' ? trackRow.workspaceIsolation : member.workspaceIsolation)

    return {
      key: member.key,
      roleKey: member.key,
      slug: member.slug,
      name: member.name,
      division: member.division,
      description: member.description,
      whenToUse: member.whenToUse,
      origin: member.origin,
      layer: member.layer,
      implementation: member.implementation,
      recommendedTrack: track,
      recommendedAgent: agent,
      recommendedModel: model,
      recommendedEffort: effort,
      workspaceIsolation: isolation,
      writeTools: member.writeTools,
      personaBytes: member.personaBytes,
    }
  }

  async function importSource(opts: {
    sourcePath: string
    mode: 'snapshot' | 'link'
    namespace?: string
    label?: string
    config?: FlowDeckConfigV1 | null
  }): Promise<{
    ok: boolean
    source?: PromptSource
    sources?: PromptSource[]
    importedFiles?: number
    error?: string
  }> {
    const rawPath = typeof opts.sourcePath === 'string' ? opts.sourcePath.trim() : ''
    if (!rawPath) return { ok: false, error: 'sourcePath is required' }
    if (isReservedSourceNamespace(opts.namespace)) {
      return { ok: false, error: 'namespace "builtin" is reserved' }
    }

    const absSrc = path.resolve(rawPath)
    try {
      const st = await fs.stat(absSrc)
      if (!st.isDirectory()) return { ok: false, error: 'sourcePath must be an existing directory' }
    } catch {
      return { ok: false, error: `sourcePath does not exist: ${absSrc}` }
    }

    const mdFiles = await collectMarkdownFiles(absSrc)
    if (mdFiles.length === 0) {
      return { ok: false, error: 'No persona markdown (.md) files found in source directory' }
    }

    const mode: 'snapshot' | 'link' = opts.mode === 'link' ? 'link' : 'snapshot'
    const baseName = path.basename(absSrc)
    const ns = slugifySegment(opts.namespace || baseName, 'pack', absSrc)
    if (isReservedSourceNamespace(ns)) {
      return { ok: false, error: 'namespace "builtin" is reserved' }
    }

    const id = `${ns}-${crypto.createHash('sha256').update(`${absSrc}:${Date.now()}`).digest('hex').slice(0, 6)}`
    let snapshotDir: string | undefined
    let importedFiles = mdFiles.length

    if (mode === 'snapshot') {
      snapshotDir = path.join(packsDir, id)
      importedFiles = await copyMarkdownTree(absSrc, snapshotDir)
    }

    const newSource: PromptSource = {
      id,
      mode,
      enabled: true,
      path: absSrc,
      ...(snapshotDir ? { snapshotDir } : {}),
      label: opts.label?.trim() || baseName,
      namespace: ns,
    }

    const cfg = await resolveConfig(opts.config)
    const nextSources = [...cfg.prompts.sources.filter((s) => s.id !== id), newSource]
    if (options.configStore) {
      const saved = await options.configStore.patch({ prompts: { sources: nextSources } })
      if (!saved.ok) return { ok: false, error: saved.errors.join('; ') }
    }

    return { ok: true, source: newSource, sources: nextSources, importedFiles }
  }

  async function toggleSource(opts: {
    sourceId: string
    enabled: boolean
    config?: FlowDeckConfigV1 | null
  }): Promise<{ ok: boolean; sources?: PromptSource[]; error?: string }> {
    const cfg = await resolveConfig(opts.config)
    const target = cfg.prompts.sources.find((s) => s.id === opts.sourceId)
    if (!target) return { ok: false, error: `Prompt source not found: ${opts.sourceId}` }

    const nextSources = cfg.prompts.sources.map((s) =>
      s.id === opts.sourceId ? { ...s, enabled: Boolean(opts.enabled) } : s,
    )
    if (options.configStore) {
      const saved = await options.configStore.patch({ prompts: { sources: nextSources } })
      if (!saved.ok) return { ok: false, error: saved.errors.join('; ') }
    }
    return { ok: true, sources: nextSources }
  }

  async function removeSource(opts: {
    sourceId: string
    config?: FlowDeckConfigV1 | null
  }): Promise<{ ok: boolean; sources?: PromptSource[]; error?: string }> {
    const cfg = await resolveConfig(opts.config)
    const target = cfg.prompts.sources.find((s) => s.id === opts.sourceId)
    if (!target) return { ok: false, error: `Prompt source not found: ${opts.sourceId}` }

    // Only delete managed snapshotDir inside `<dataDir>/prompts/packs`; NEVER delete linked external user directories!
    if (target.mode === 'snapshot' && target.snapshotDir) {
      const resolvedSnap = path.resolve(target.snapshotDir)
      const rel = path.relative(packsDir, resolvedSnap)
      if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) {
        await fs.rm(resolvedSnap, { recursive: true, force: true }).catch(() => undefined)
      }
    }

    const nextSources = cfg.prompts.sources.filter((s) => s.id !== opts.sourceId)
    if (options.configStore) {
      const saved = await options.configStore.patch({ prompts: { sources: nextSources } })
      if (!saved.ok) return { ok: false, error: saved.errors.join('; ') }
    }
    return { ok: true, sources: nextSources }
  }

  async function exportOverride(opts: {
    roleKey: string
    content: string
    scope?: 'global' | 'workspace'
    workspaceDir?: string | null
  }): Promise<{ ok: boolean; filePath?: string; error?: string }> {
    const cleanKey = opts.roleKey.trim()
    if (!cleanKey || !cleanKey.includes('/')) {
      return { ok: false, error: 'roleKey must be in "<namespace>/<slug>" format' }
    }
    const safeName = `${cleanKey.replace(/\//g, '__').replace(/[^a-zA-Z0-9._-]/g, '-')}.md`
    const targetDir =
      opts.scope === 'workspace' && opts.workspaceDir
        ? path.join(path.resolve(opts.workspaceDir), '.flowdeck', 'prompts')
        : globalOverridesDir
    const filePath = path.join(targetDir, safeName)
    await atomicWriteText(filePath, opts.content, { mode: 0o600, dirMode: 0o700 })
    return { ok: true, filePath }
  }

  function toMemberSkillSummaries(
    loaded: Pick<LoadedRoster, 'memberSkills' | 'departmentIndex'>,
  ): MemberSkillSummary[] {
    const extras: MemberSkillSummary[] = loaded.memberSkills.map((s) => ({
      key: s.key,
      name: s.name,
      departmentId: null,
      departmentName: '其他',
      scope: s.description || s.whenToUse || '',
      path: s.personaPath,
      origin: s.origin,
      personaBytes: s.personaBytes,
    }))
    return listMemberSkillsWithDepartment(loaded.departmentIndex, extras)
  }

  return {
    departmentsIndexPath,
    loadRoster,
    readStoredDepartmentIndex,
    writeDepartmentIndex,
    renameDepartment,
    dissolveDepartment,
    moveMemberSkill,
    setDepartmentScope,
    readPersonaMarkdown,
    toMemberSummary,
    toMemberSkillSummaries,
    importSource,
    toggleSource,
    removeSource,
    exportOverride,
  }
}
