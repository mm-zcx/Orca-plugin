/**
 * packages/flowdeck/src/panel/domain/lean-coding-preview.ts
 *
 * Pure deterministic panel-side domain helpers for FlowDeck v1.1 Lean Coding Module
 * (ADR-0011, ADR-0012, ADR-0013).
 *
 * Strictly zero DOM, zero Node built-ins, zero browser storage APIs.
 */
import type {
  ActiveLeanCodingLevel,
  CodeHygieneSnapshot,
  ExternalBandSummary,
  FlowDeckConfigV1,
  HostKind,
  LeanCodingLevel,
  LeanCodingRulesStatus,
  ObservationCoverageReason,
  ObservationCoverageState,
  WorkspaceDispatchPresetV1,
} from '../../../../../plugins/flowdeck/src/orca-types.ts'
import {
  DEFAULT_LEAN_CODING_LEVEL,
  isLeanCodingLevel,
  LEAN_CODING_LEVELS,
} from '../../shared/lean-coding-types.ts'
import { SKILLS, type MattSkillImportance } from '../../shared/matt-skills.ts'
import { PONYTAIL_OPTIONAL_SKILL_PACK } from '../../shared/optional-skill-packs.ts'

const SKILL_DESC_MAP: Readonly<Record<string, { readonly zh: string; readonly en: string }>> = Object.freeze({
  'ask-matt': { zh: '技能路由器：不知道该用哪个 skill 时问它', en: 'Skill router: ask it when unsure which skill to use' },
  'setup-matt-pocock-skills': { zh: '仓库初始化：issue tracker / 标签 / 文档路径', en: 'Repo bootstrap: issue tracker / labels / doc paths' },
  'wayfinder': { zh: '为多议题项目建决策地图与子票拆解', en: 'Build decision maps + sub-ticket breakdowns for big projects' },
  'triage': { zh: 'issue 分流：归类→验证→追问，直至 ready-for-agent', en: 'Route issues: classify -> verify -> grill, until ready-for-agent' },
  'grilling': { zh: '在你拍板前反复追问澄清，直到设计落地', en: 'Relentlessly question you until the design is locked down' },
  'grill-with-docs': { zh: '对照仓库文档追问，直到说法与文档一致', en: 'Interview against repo docs until claims match the docs' },
  'grill-me': { zh: '不读写仓库，纯对话里反复追问', en: 'Pure conversation interview without reading or writing the repo' },
  'domain-modeling': { zh: '梳理领域术语，让代码 / 文档 / 对话用同一套词', en: 'Lock down domain terms so code, docs and chat use one language' },
  'research': { zh: '后台调研，写进 repo 内 markdown 并引源', en: 'Background research written into repo markdown with sources' },
  'prototype': { zh: '一次性原型回答设计问题', en: 'One-off prototype answering a design question' },
  'implement': { zh: '把规格文档拆成代码任务，逐项实现', en: 'Break a spec into code tasks and implement them one by one' },
  'implement-spec': { zh: '把整份规格在集成分支上一次跑完', en: 'Run the whole spec on one integration branch in one go' },
  'pr': { zh: '按固定三段形状写 PR 正文', en: 'Write a PR body in the fixed three-section shape' },
  'retro': { zh: '复盘编码会话，只提环境改进', en: 'Review a coding session for environment improvements only' },
  'code-review': { zh: '按仓库规范 + 原规格，双轴审查你的改动', en: 'Review your diff on both repo standards and the originating spec' },
  'codebase-design': { zh: '为代码找清晰的模块边界与接口', en: 'Find clean module boundaries and interfaces for your code' },
  'diagnosing-bugs': { zh: '硬 bug / 性能回归：定位→假设→验证，循环往复', en: 'Hard bugs / perf regressions: locate -> hypothesize -> verify, loop' },
  'improve-codebase-architecture': { zh: '扫出代码库的深化机会，输出 HTML 报告', en: 'Scan the codebase for deepening opportunities, output an HTML report' },
  'tdd': { zh: '测试驱动开发：先写失败测试，再写最小实现', en: 'Test-driven dev: failing test first, then minimal implementation' },
  'wizard': { zh: '生成一步一步带人操作的人工步骤向导', en: 'Generate a step-by-step wizard for human-only steps' },
  'handoff': { zh: '把当前对话压缩成交接文档', en: 'Compress this conversation into a handoff doc' },
  'teach': { zh: '跨 session 教你新技能', en: 'Teach you new skills across sessions' },
  'to-spec': { zh: '把零散讨论固化成可执行的规格文档', en: 'Turn scattered discussions into an executable spec' },
  'to-tickets': { zh: '把规格拆成 tickets', en: 'Split specs into tickets' },
  'to-questionnaire': { zh: '把答不上来的决定整理成问卷请人填', en: 'Turn an unanswerable decision into a fill-in questionnaire' },
  'wait-what': { zh: '用大白话重讲上一段没听懂的内容', en: 'Rephrase the last message in plain language' },
  'writing-for-agents': { zh: '写给 agent 看的文档写法', en: 'How to write docs that agents read' },
  'role-classification': { zh: '将新导入或未归类的成员 skill 分类写入部门索引', en: 'Classify new member skills into the department index' },
  'role-selection': { zh: '部门角色与默认 Agent 按任务挑选要加载的成员 skill', en: 'Select fitting member skills for the current task' },
  'ponytail': { zh: '精简编码纪律：用最少必要代码完成改动并保持校验与测试', en: 'Lean coding discipline: minimal necessary code while keeping validations and tests' },
  'ponytail-review': { zh: '六维生产风险与跨调用点回归精简审查（与 code-review 互补）', en: 'Six-dimension production-risk and cross-caller minimalism review (complements code-review)' },
  'ponytail-audit': { zh: '代码库生产隐患、安全、并发、热点与死代码只读审计', en: 'Read-only codebase audit for production bugs, security, concurrency, hotspots, and dead code' },
  'ponytail-debt': { zh: '扫描 shortcut: 技术债注释并标出缺少复审触发条件的条目', en: 'Scan shortcut: debt comments and flag entries missing revisit triggers' },
})

export { DEFAULT_LEAN_CODING_LEVEL, isLeanCodingLevel, LEAN_CODING_LEVELS }

export interface LeanLevelMeta {
  readonly level: LeanCodingLevel
  readonly label: string
  readonly tone: 'muted' | 'info' | 'purple' | 'warning'
  readonly summaryZh: string
  readonly summaryEn: string
  readonly approxChars: number
}

export const LEAN_LEVEL_META: Readonly<Record<LeanCodingLevel, LeanLevelMeta>> = Object.freeze({
  off: {
    level: 'off',
    label: 'off',
    tone: 'muted',
    summaryZh: '关闭精简编码纪律注入',
    summaryEn: 'Disable lean coding injection',
    approxChars: 0,
  },
  lite: {
    level: 'lite',
    label: 'lite',
    tone: 'info',
    summaryZh: '最小必要改动 + shortcut: 触发器格式',
    summaryEn: 'Minimal necessary edits + shortcut: trigger format',
    approxChars: 580,
  },
  full: {
    level: 'full',
    label: 'full',
    tone: 'purple',
    summaryZh: '完整精简纪律 + 复用优先 + TDD 红绿优先保护',
    summaryEn: 'Full lean discipline + reuse-first + TDD protection',
    approxChars: 742,
  },
  ultra: {
    level: 'ultra',
    label: 'ultra',
    tone: 'warning',
    summaryZh: '动手前质疑范围与抽象 + 完整精简纪律',
    summaryEn: 'Scope & abstraction questioning + full lean discipline',
    approxChars: 812,
  },
})

export function getEffectiveLeanCoding(
  config: FlowDeckConfigV1,
  workspacePreset?: Partial<WorkspaceDispatchPresetV1> | null,
): boolean {
  if (workspacePreset && typeof workspacePreset.leanCoding === 'boolean') {
    return workspacePreset.leanCoding
  }
  return Boolean(config.modules?.leanCoding)
}

export interface ResolvedLeanLevel {
  readonly level: LeanCodingLevel
  readonly source: string
  readonly sourceEn: string
}

export function resolveEffectiveLeanCodingLevel(
  config: FlowDeckConfigV1,
  workspacePreset?: Partial<WorkspaceDispatchPresetV1> | null,
  oneOffOverride?: string | null,
): ResolvedLeanLevel {
  if (!getEffectiveLeanCoding(config, workspacePreset)) {
    return {
      level: 'off',
      source: '模块关闭 (强制 off)',
      sourceEn: 'Module disabled (forced off)',
    }
  }
  if (oneOffOverride && isLeanCodingLevel(oneOffOverride)) {
    return {
      level: oneOffOverride,
      source: 'Level 1 · Confirm Dispatch 单次覆写',
      sourceEn: 'Level 1 · Confirm Dispatch one-off override',
    }
  }
  if (workspacePreset?.leanCodingLevel && isLeanCodingLevel(workspacePreset.leanCodingLevel)) {
    return {
      level: workspacePreset.leanCodingLevel,
      source: 'Level 2 · 工作区预设 (ui-prefs.json)',
      sourceEn: 'Level 2 · Workspace Preset (ui-prefs.json)',
    }
  }
  const rawGlobal = config.leanCoding?.defaultLevel
  const globalLevel: LeanCodingLevel = isLeanCodingLevel(rawGlobal) ? rawGlobal : DEFAULT_LEAN_CODING_LEVEL
  return {
    level: globalLevel,
    source: 'Level 3 · 全局默认 (config.json)',
    sourceEn: 'Level 3 · Global Default (config.json)',
  }
}

export interface DifferentialRoleBudget {
  readonly roleKey: string
  readonly roleShort: string
  readonly capBytes: number
  readonly actualBytes: number
  readonly label: string
  readonly note: string
  readonly tone: 'muted' | 'purple' | 'info' | 'warning' | 'success'
}

export function getDifferentialRoleBudget(
  roleKey: string,
  effectiveLevel: LeanCodingLevel,
): DifferentialRoleBudget {
  const normalized = (roleKey || 'builtin/implementer').trim()
  const roleShort = normalized.replace(/^(?:builtin|agency|ws)\//, '') || 'implementer'

  if (effectiveLevel === 'off') {
    return {
      roleKey: normalized,
      roleShort,
      capBytes: 0,
      actualBytes: 0,
      label: `${roleShort} 0B`,
      note: '档位为 off，0 字节注入（FLOWDECK-META v3 省略 leanLevel）',
      tone: 'muted',
    }
  }

  if (normalized === 'builtin/implementer' || normalized === 'builtin/tester' || roleShort === 'implementer' || roleShort === 'tester') {
    const bytes = effectiveLevel === 'lite' ? 410 : (effectiveLevel === 'full' ? 540 : 592)
    return {
      roleKey: normalized,
      roleShort,
      capBytes: 600,
      actualBytes: bytes,
      label: `${roleShort} <=600B (TDD 优先)`,
      note: `实注 ${bytes} B / 600 B · 显式声明红绿 TDD 优先于极简实现，保留全部校验与测试，含 shortcut: 规范`,
      tone: 'purple',
    }
  }

  if (normalized === 'builtin/reviewer' || normalized === 'builtin/debugger' || roleShort === 'reviewer' || roleShort === 'debugger') {
    const bytes = effectiveLevel === 'ultra' ? 242 : 214
    return {
      roleKey: normalized,
      roleShort,
      capBytes: 250,
      actualBytes: bytes,
      label: `${roleShort} <=250B`,
      note: `实注 ${bytes} B / 250 B · 审查过度抽象与缺失触发器的 shortcut: 注释，不压制双轴评审或根因排查`,
      tone: 'info',
    }
  }

  if (normalized === 'builtin/architect' || roleShort === 'architect') {
    if (effectiveLevel === 'ultra') {
      return {
        roleKey: normalized,
        roleShort,
        capBytes: 200,
        actualBytes: 176,
        label: 'architect <=200B (ultra 范围提示)',
        note: '实注 176 B / 200 B · 仅注入 2 行范围质疑提示，保护深模块与 /codebase-design 设计自由',
        tone: 'warning',
      }
    }
    return {
      roleKey: normalized,
      roleShort,
      capBytes: 0,
      actualBytes: 0,
      label: 'architect 0B',
      note: '0 B · lite/full 零注入，完整保留深度模块与接缝设计自由',
      tone: 'success',
    }
  }

  if (normalized === 'builtin/researcher' || normalized === 'builtin/writer' || roleShort === 'researcher' || roleShort === 'writer') {
    return {
      roleKey: normalized,
      roleShort,
      capBytes: 0,
      actualBytes: 0,
      label: `${roleShort} 0B`,
      note: '0 B · 调研与文档角色零干扰，保持一手信源与文档清晰度',
      tone: 'success',
    }
  }

  // Custom write-capable roles default to writer budget (<=600B)
  const bytes = effectiveLevel === 'lite' ? 410 : (effectiveLevel === 'full' ? 540 : 592)
  return {
    roleKey: normalized,
    roleShort,
    capBytes: 600,
    actualBytes: bytes,
    label: `${roleShort} <=600B (TDD 优先)`,
    note: `实注 ${bytes} B / 600 B · 自定义写角色适用精简编写预算（保留校验与测试）`,
    tone: 'purple',
  }
}

export function formatCoverageReason(reason: ObservationCoverageReason): string {
  switch (reason) {
    case 'local_git_and_hook':
      return '本机 Git 扫描与测试态 Hook / worker-read 均已覆盖'
    case 'git_only_no_test_hook':
      return '本机 Git 已观测，但无测试态 Hook / worker-read 信号（测试态保持 —）'
    case 'diff_truncated':
      return '变更超过 50 文件或 500 KiB，已按确定性切片有界截断'
    case 'non_git_workspace':
      return '当前目录非本机 Git 仓库，跳过扫描并诚实降级为 —'
    case 'remote_host_skipped':
      return '远端工作区（如 relayed-wsl / SSH）fail-closed 跳过本地 Git 扫描，零 WSL 唤醒'
    case 'module_disabled':
      return '精简编码模块未开启'
    case 'external_claude_band_only':
      return '外部账本仅覆盖本机 Claude Code Ponytail 记录'
  }
}

export function formatCoverageState(state: ObservationCoverageState): {
  readonly badge: string
  readonly tone: 'success' | 'warning' | 'muted'
} {
  if (state === 'observed') return { badge: 'observed · 已实测', tone: 'success' }
  if (state === 'partial') return { badge: 'partial · 部分观测', tone: 'warning' }
  return { badge: 'unobserved · 未观测', tone: 'warning' }
}

export interface FormattedBandBridge {
  readonly sourceLabelZh: string
  readonly sourceLabelEn: string
  readonly metricsLine: string
  readonly twelveWeekText: string
  readonly boardHtmlPath: string | null
  readonly projectKey: string
  readonly caveat: string
}

function formatCompactTokens(tokens: number | null): string {
  if (tokens === null || !Number.isFinite(tokens)) return '—'
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(1)}M tok`
  if (tokens >= 1_000) return `${Math.round(tokens / 1_000)}k tok`
  return `${tokens} tok`
}

export function formatExternalBandSummary(band: ExternalBandSummary | null | undefined): FormattedBandBridge | null {
  if (!band) return null
  const costStr = band.costUsd !== null && Number.isFinite(band.costUsd)
    ? `$${band.costUsd.toFixed(2)}`
    : '—'
  const tokStr = formatCompactTokens(band.tokensTotal)
  const minStr = band.agentMinutes !== null && Number.isFinite(band.agentMinutes)
    ? `${Math.round(band.agentMinutes)}m`
    : '—'
  const sessions = band.twelveWeekSummary?.sessions ?? 0
  const weeks = band.twelveWeekSummary?.activeWeeks ?? 0
  return {
    sourceLabelZh: '外部 Ponytail 账本（仅 Claude Code）',
    sourceLabelEn: band.sourceLabel || 'External Ponytail Ledger (Claude Code only)',
    metricsLine: `${costStr} · ${tokStr} · ${minStr}`,
    twelveWeekText: `12 周：${sessions} 会话 / ${weeks} 活跃周`,
    boardHtmlPath: band.boardHtmlPath,
    projectKey: band.projectKey,
    caveat: '仅只读解析外部 Claude Code 账本；Codex / Antigravity / Gemini / DSH 会话不计入，FlowDeck 绝不写入 CSV。',
  }
}

export interface CodeHygieneDisplayModel {
  readonly mounted: boolean
  readonly level: LeanCodingLevel
  readonly coverageState: ObservationCoverageState
  readonly coverageBadge: string
  readonly coverageTone: 'success' | 'warning' | 'muted'
  readonly coverageReasons: readonly string[]
  readonly isRemoteSkipped: boolean
  readonly remoteBannerText: string | null
  readonly reuseDisplay: string
  readonly reusePct: number | null
  readonly reuseTone: 'success' | 'warning' | 'muted'
  readonly reuseNote: string
  readonly testsChipText: string
  readonly testsTone: 'success' | 'danger' | 'warning' | 'muted'
  readonly testsNote: string
  readonly showCallersWarningPill: boolean
  readonly callersOpenCount: number | null
  readonly callersDisplay: string
  readonly callersLocations: readonly { readonly symbol: string; readonly file: string; readonly line: number }[]
  readonly debtChipText: string
  readonly debtSummary: string
  readonly bandBridge: FormattedBandBridge | null
}

export function formatCodeHygieneDisplay(input: {
  readonly effectiveEnabled: boolean
  readonly effectiveLevel: LeanCodingLevel
  readonly snapshot: CodeHygieneSnapshot | null
  readonly bandBridgeEnabled: boolean
  readonly hostKind: HostKind
  readonly omittedHostIds?: readonly string[]
}): CodeHygieneDisplayModel {
  if (!input.effectiveEnabled) {
    return {
      mounted: false,
      level: 'off',
      coverageState: 'unobserved',
      coverageBadge: 'unobserved',
      coverageTone: 'muted',
      coverageReasons: [],
      isRemoteSkipped: false,
      remoteBannerText: null,
      reuseDisplay: '—',
      reusePct: null,
      reuseTone: 'muted',
      reuseNote: '',
      testsChipText: '测试 —',
      testsTone: 'muted',
      testsNote: '',
      showCallersWarningPill: false,
      callersOpenCount: null,
      callersDisplay: '—',
      callersLocations: [],
      debtChipText: 'debt —',
      debtSummary: '—',
      bandBridge: null,
    }
  }

  const snap = input.snapshot
  const covState: ObservationCoverageState = snap?.coverage?.state ?? 'unobserved'
  const covMeta = formatCoverageState(covState)
  const rawReasons = snap?.coverage?.reasons ?? (input.hostKind !== 'local' ? ['remote_host_skipped'] : ['non_git_workspace'])
  const reasonTexts = rawReasons.map(formatCoverageReason)
  const isUnobserved = covState === 'unobserved'
  const isRemoteSkipped = rawReasons.includes('remote_host_skipped') || input.hostKind !== 'local'
  const remoteHostLabel = input.omittedHostIds?.[0] || input.hostKind

  // Reuse: NEVER render unobserved or <3 symbols as 0%
  const reusePct = !isUnobserved && snap?.reuse?.reusePct !== null && snap?.reuse?.reusePct !== undefined
    ? snap.reuse.reusePct
    : null
  const reuseDisplay = reusePct !== null ? `${reusePct}%` : '—'
  const reuseTone: 'success' | 'warning' | 'muted' = reusePct === null
    ? 'muted'
    : (reusePct >= 65 ? 'success' : 'warning')
  let reuseNote: string
  if (isUnobserved) {
    reuseNote = isRemoteSkipped
      ? '远端工作区跳过本地 Git 扫描，诚实降级为 —'
      : '当前工作区未观测，诚实降级为 —'
  } else if (snap && snap.reuse.reused !== null && snap.reuse.created !== null) {
    const total = snap.reuse.reused + snap.reuse.created
    reuseNote = reusePct === null
      ? `样本不足 3 个符号 (${snap.reuse.reused} reused / ${snap.reuse.created} created = ${total})，诚实降级为 —`
      : `${snap.reuse.reused} reused / ${snap.reuse.created} created`
  } else {
    reuseNote = '暂无可计算符号样本，诚实降级为 —'
  }

  // Tests: NEVER render unobserved or no-hook as pass
  const testState = !isUnobserved ? (snap?.tests?.state ?? null) : null
  let testsChipText = '测试 —'
  let testsTone: 'success' | 'danger' | 'warning' | 'muted' = 'muted'
  let testsNote = isUnobserved
    ? '未观测，测试态诚实降级为 —'
    : '未观测 · 无测试态 Hook / worker-read 信号，测试态保持 —'

  if (testState === 'pass') {
    const passed = snap?.tests?.passed
    testsChipText = typeof passed === 'number' ? `测试 pass (${passed})` : '测试 pass'
    testsTone = 'success'
    testsNote = typeof passed === 'number'
      ? `pass · ${passed} passed（最近编辑后测试通过）`
      : 'pass · 最近编辑后测试通过'
  } else if (testState === 'fail') {
    const failed = snap?.tests?.failed
    const passed = snap?.tests?.passed
    testsChipText = typeof failed === 'number' ? `测试 fail (${failed})` : '测试 fail'
    testsTone = 'danger'
    testsNote = typeof failed === 'number'
      ? `fail · ${failed} failed${typeof passed === 'number' ? ` / ${passed + failed} total` : ''}（请先修复回归）`
      : 'fail · 最近测试存在失败用例'
  } else if (testState === 'stale') {
    testsChipText = '测试 stale'
    testsTone = 'warning'
    testsNote = 'stale · 最近测试之后源码已发生编辑，建议重新运行测试'
  }

  // Callers: NEVER render unobserved as "0 issues"; collapsed warning pill ONLY when openCount > 0
  const openCount = !isUnobserved && snap?.callers?.openCount !== null && snap?.callers?.openCount !== undefined
    ? snap.callers.openCount
    : null
  const showCallersWarningPill = openCount !== null && openCount > 0
  const callersDisplay = openCount !== null ? String(openCount) : '—'
  const callersLocations = !isUnobserved && snap?.callers?.locations ? snap.callers.locations : []

  // Debt (shortcut:): NEVER render unobserved as 0
  const shortcutCount = !isUnobserved && snap?.debt?.shortcutCount !== null && snap?.debt?.shortcutCount !== undefined
    ? snap.debt.shortcutCount
    : null
  const noTriggerCount = !isUnobserved && snap?.debt?.noTriggerCount !== null && snap?.debt?.noTriggerCount !== undefined
    ? snap.debt.noTriggerCount
    : null
  const debtChipText = shortcutCount !== null ? `debt ${shortcutCount}` : 'debt —'
  const debtSummary = shortcutCount !== null
    ? `${shortcutCount} total · ${noTriggerCount ?? 0} no-trigger`
    : '—（未观测）'

  // Conditional Read-Only External Band Bridge (ONLY when bandBridge === true AND externalBand present)
  const bandBridge = input.bandBridgeEnabled && snap?.externalBand
    ? formatExternalBandSummary(snap.externalBand)
    : null

  return {
    mounted: true,
    level: input.effectiveLevel,
    coverageState: covState,
    coverageBadge: covMeta.badge,
    coverageTone: covMeta.tone,
    coverageReasons: reasonTexts,
    isRemoteSkipped,
    remoteBannerText: isRemoteSkipped
      ? `远端工作区 (${remoteHostLabel}) · Fail-closed 跳过本地 Git 扫描，零 WSL 唤醒`
      : (isUnobserved ? '本机非 Git 工作区 · 跳过代码卫生扫描，数值诚实降级为 —' : null),
    reuseDisplay,
    reusePct,
    reuseTone,
    reuseNote,
    testsChipText,
    testsTone,
    testsNote,
    showCallersWarningPill,
    callersOpenCount: openCount,
    callersDisplay,
    callersLocations,
    debtChipText,
    debtSummary,
    bandBridge,
  }
}

export function formatLeanRulesStatusMeta(
  status: LeanCodingRulesStatus,
  blockLevel?: ActiveLeanCodingLevel | null,
  effectiveLevel?: LeanCodingLevel,
): {
  readonly badge: string
  readonly tone: 'success' | 'warning' | 'danger' | 'muted'
  readonly detail: string
} {
  switch (status) {
    case 'present':
      return {
        badge: '已同步',
        tone: 'success',
        detail: `已写入 flowdeck:lean-coding 块（level=${blockLevel || effectiveLevel || 'full'} · ≤900 chars），与 flowdeck:rules 物理隔离。`,
      }
    case 'outdated':
      return {
        badge: '存在漂移',
        tone: 'warning',
        detail: `仓库 AGENTS.md 当前为 ${blockLevel || '旧版'}，生效档位为 ${effectiveLevel || 'full'}；FlowDeck 绝不静默改仓，请点击一键同步。`,
      }
    case 'stale_disabled':
      return {
        badge: '待清理',
        tone: 'warning',
        detail: `仓库 AGENTS.md 仍保留 flowdeck:lean-coding (${blockLevel || 'v1'})，当前模块/档位已关闭；绝不静默改仓，可一键安全清理。`,
      }
    case 'malformed':
      return {
        badge: '标记畸形',
        tone: 'danger',
        detail: '检测到未配对、重复或嵌套的 flowdeck:lean-coding 标记；已硬拒绝自动写入与清理，请先手动修复 AGENTS.md。',
      }
    case 'absent':
    default:
      return {
        badge: '未写入',
        tone: 'muted',
        detail: '尚未写入 AGENTS.md 独立精简编码块（≤900 chars）；自由对话可按需一键写入，不影响既有 flowdeck:rules。',
      }
  }
}

export interface QuickSkillCatalogItem {
  readonly name: string
  readonly descZh: string
  readonly descEn: string
  readonly importance: MattSkillImportance
  readonly tone: 'info' | 'warning' | 'purple' | 'success'
  readonly pack: 'core' | 'ponytail'
  readonly userOnly: boolean
}

function importanceToTone(imp: MattSkillImportance, pack: 'core' | 'ponytail'): QuickSkillCatalogItem['tone'] {
  if (pack === 'ponytail') return imp === 'core' ? 'purple' : (imp === 'common' ? 'info' : 'warning')
  if (imp === 'core') return 'warning'
  if (imp === 'common') return 'success'
  return 'info'
}

function skillDescFor(name: string, lang: 'zh' | 'en'): string {
  const entry = SKILL_DESC_MAP[name]
  return entry ? entry[lang] : name
}

export function getQuickSkillsCatalog(): {
  readonly core: readonly QuickSkillCatalogItem[]
  readonly ponytail: readonly QuickSkillCatalogItem[]
} {
  const core: QuickSkillCatalogItem[] = SKILLS.map((s) => ({
    name: s.name,
    descZh: skillDescFor(s.name, 'zh'),
    descEn: skillDescFor(s.name, 'en'),
    importance: s.importance,
    tone: importanceToTone(s.importance, 'core'),
    pack: 'core',
    userOnly: false,
  }))
  const ponytail: QuickSkillCatalogItem[] = PONYTAIL_OPTIONAL_SKILL_PACK.skills.map((s) => ({
    name: s.name,
    descZh: skillDescFor(s.name, 'zh'),
    descEn: skillDescFor(s.name, 'en'),
    importance: s.importance,
    tone: importanceToTone(s.importance, 'ponytail'),
    pack: 'ponytail',
    userOnly: true,
  }))
  return { core, ponytail }
}
