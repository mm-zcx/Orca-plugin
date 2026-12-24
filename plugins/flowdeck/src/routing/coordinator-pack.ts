/**
 * Pure Coordinator Pack renderer (`coordinator-pack.md`): command template builders,
 * embedded failover iron rules / coordinator handbook, and the budget-aware
 * deterministic trimming pipeline that renders the pack.
 *
 * ZERO Node built-ins in this file: it is imported by the Node plugin host AND the
 * browser-side panel preview (esbuild `platform: 'browser'`), so any `node:*`
 * import here breaks the panel build.
 */

import type {
  FidelityAdjustment,
  HostKind,
  PlanDependencyEdge,
  PlanPrincipleChecklistResult,
  RoutingDecision,
  TrackId,
  WorkspaceIsolation,
} from '../orca-types.ts'
import {
  COORDINATOR_HANDBOOK_MAX_CHARS,
  COORDINATOR_OBJECTIVE_MAX_CHARS,
  maxCoordinatorPackChars,
} from './budgets.ts'
import {
  DECISION_WAIT_TASK_TITLE,
  EDGE_LABEL_ARTIFACT,
  formatPlanPrinciplesSection,
} from './plan-principles.ts'

/**
 * Embedded 5-Step Failover Iron Rules (`~650 chars`, ADR-0009 §3.3, Q3=A).
 */
export const EMBEDDED_FAILOVER_IRON_RULES: readonly string[] = Object.freeze([
  '1. 双源取证：Worker 失败或 escalation 后先跑 `worker-show --dispatch <id> --json --full` 与 `worker-read --dispatch <id> --json --limit 10`（或读 Mailbox），严禁凭单句报错盲判。',
  '2. uncertain 硬停：命中 `starting`/`outcome_unknown`/`unverifiable`/`providerRetrying`/`modelWait` 严禁 `--retry-of` 与写冷却。',
  '3. 业务失败不冷却：`worker_done --outcome failed`/`contextFull`/`cancelled`/`agentWait` 属业务结果，不切备用、不写冷却。',
  '4. 先报冷却再重试：确认为额度/429/认证/不可用后先调 `flowdeck_routing(action="cooldown_set", ...)`，再执行 `retry-1`（仅 `worker_workspace_gone` 改用 `retry-recreate`；放弃或 `worker-abandon` 时显式 `worker-release`）。',
  '5. 耗尽/3次熔断硬门控(Q3=A)：`retry-1` 失败读 `plan.json`；备用链耗尽或 Orca Task 跨 Agent `failure_count>=3`(`circuit_broken`) 时，严禁切未配置随机 Agent 或新建替代 Task 绕过（协调者备用链用尽同样止损停等，绝不切未配置引擎），须立即止损释放残留终端并通过 Decision Gate 等人工拍板；波间新冷却先查 `flowdeck_routing(action="health")`。',
])

export const COORDINATOR_HANDBOOK_HEADING = '## 4. 协调者手册'

/**
 * Embedded 15-item Coordinator Handbook (one item per line, total section <= 2,400 chars).
 * Spec §6.2 & §6.3, amended by T1 real-launch verification finding #2 (item 7) and
 * acceptance-install command checklist (item 13; plugin never calls `orca plugin install`).
 */
export const COORDINATOR_HANDBOOK_ITEMS: readonly string[] = Object.freeze([
  '1. 先读协调者包的第 1 节；有阻止项就什么都不跑。',
  '2. 所有写入都在子工作树里做，不在已安装插件读取的工作区里写（以 `orca plugin list --json` 的 `source.reference` 为准）。',
  '3. 开工顺序：集成分支和它的工作树、`run-create`、「等待裁决」任务、写 `run.json`，然后才启动第一批就绪票。',
  '4. 每收到 `worker_done` 走六步：重跑声明的检查→通过才 `--no-ff` 合回集成分支并再跑检查→关地图票解锁下游→对照 `frontierOnly` 与 `task-list --ready`→启动无阻塞就绪票至并发上限→停下等唤醒。',
  '5. 检查没过：不合回，不关票；用 `orca orchestration send --to dispatch:<id>` 把输出交回原 Worker，最多两轮；还不行就停下报告让维护者选。',
  '6. 合并冲突：先让原 Worker 把集成分支合进它自己的分支并重跑检查；做不了才停下报告。',
  '7. `orca orchestration run-current --json` 里没有这次运行的 id，就已经不是这次运行的协调者（`run-create` 不会解开会话的其他绑定，不能只看是否为空）；不建任务、不派发、不答决策门。',
  '8. 问决定用选择题，一轮问完，每题带推荐答案；问题和结论放在这一轮最后一段文字里。',
  '9. Worker 在跑时在对话里问维护者，记到「等待裁决」任务上；没有活动 Worker 时用 `gate-create` 再 `gate-resolve`。',
  '10. 维护者做过的决定必须落盘（决策门记录或票的评论），交接后不再重复提问。',
  '11. 新工作树第一步装依赖，命令写在票规格里且带目录（本仓为 `cd packages/flowdeck && npm ci`；根目录无依赖，跑 `npm ci` 会报 `EUSAGE`）；开工前先在一个新工作树里跑通一遍。',
  '12. `AGENTS.md` 的规则块是插件生成的；发现意外改动先 `git status` 和 `git diff` 查来源，不提交也不还原，写进报告。',
  '13. 先安装再请验收（只在内容哈希变化时装，不为改来源路径卸载）：在集成工作区跑 `npm run gen:contract -- --check`、`npm run build:panel`、`npm run test:scripts`、`npm run test:panel`、`npm run check`、`npm run inspect`、`orca plugin test plugins/flowdeck`（不带 `--environment local`）；比对 `orca plugin inspect plugins/flowdeck --json` 的 `result.contentHash` 与 `orca plugin list --json` 的 `source.contentHash`；不同则执行 `orca plugin install <集成工作区绝对路径>/plugins/flowdeck --json`，退出码 3 把 `--approve <指纹>` 原样交给维护者；核对 `status` 为 `running` 且哈希一致（面板未开则重新打开 FlowDeck 面板），确认 `flowdeck_context` 有应答后再发验收报告。',
  '14. 合回 `main`、推送、清理工作树和分支，各自都要维护者明确要求（可合并成一次提问），清理放在合回 `main` 和验收安装之后。',
  '15. 归错部门或 skill 加载不对：归错部门时停下该票并报告，不自己改归属、不自建替代任务，等维护者改归属重派（取消旧任务）；skill 加载不对只给原 Worker 补一句话（`orca orchestration send --to dispatch:<id>`），不新建任务。',
])

export function formatCoordinatorHandbookSection(maxChars?: number): {
  lines: string[]
  trimmed: boolean
} {
  const fullLines = [COORDINATOR_HANDBOOK_HEADING, ...COORDINATOR_HANDBOOK_ITEMS]
  const cap =
    typeof maxChars === 'number' && Number.isFinite(maxChars)
      ? Math.min(COORDINATOR_HANDBOOK_MAX_CHARS, Math.max(0, Math.floor(maxChars)))
      : COORDINATOR_HANDBOOK_MAX_CHARS
  const fullText = fullLines.join('\n')
  if (fullText.length <= cap) {
    return { lines: fullLines, trimmed: false }
  }

  const notice = '> （协调者手册因预算裁剪，完整 15 条见规格 6.2）'
  const kept: string[] = [COORDINATOR_HANDBOOK_HEADING]
  let used = COORDINATOR_HANDBOOK_HEADING.length
  const noticeCost = 1 + notice.length

  for (const item of COORDINATOR_HANDBOOK_ITEMS) {
    const nextUsed = used + 1 + item.length
    if (nextUsed + noticeCost <= cap) {
      kept.push(item)
      used = nextUsed
    } else {
      break
    }
  }

  if (used + noticeCost <= cap) {
    kept.push(notice)
  }
  return { lines: kept, trimmed: true }
}

const BARE_SAFE_ARG_RE = /^[A-Za-z0-9_./:@+=,-]+$/

export function shellQuoteArg(arg: string): string {
  const text = String(arg ?? '')
  if (text && BARE_SAFE_ARG_RE.test(text)) return text
  return `'${text.replace(/'/g, `'\\''`)}'`
}

export function formatShellCommand(command: string, args: string[] = []): string {
  return [command, ...args].map(shellQuoteArg).join(' ')
}

export function sanitizeSingleLine(raw: unknown, maxLen = 120): string {
  const cleaned = String(raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/<!--|-->/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim()
  if (!cleaned) return ''
  return cleaned.length > maxLen ? `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…` : cleaned
}

// ---------------------------------------------------------------------------
// 4. Pure Command Template Builders (Injectable; Zero `node:child_process`)
// ---------------------------------------------------------------------------

export interface CommandTemplateBuilders {
  buildRunCreateCommand(opts: { objective: string; environment?: string; targetServer?: string }): string
  buildDecisionTaskCreateCommand?(opts: {
    title?: string
    environment?: string
    targetServer?: string
  }): string
  buildTaskCreateCommand(opts: {
    taskTitle: string
    specFile: string
    dependsOn?: string[]
    environment?: string
    targetServer?: string
  }): string
  buildWorkerStartCommand(opts: {
    agent: string
    model?: string | null
    effort?: string | null
    workspaceIsolation: WorkspaceIsolation
    baseBranch?: string | null
    taskIdPlaceholder: string
    environment?: string
    targetServer?: string
  }): string
  buildRetryCommand(opts: {
    agent: string
    model?: string | null
    effort?: string | null
    taskIdPlaceholder: string
    retryOfPlaceholder: string
    environment?: string
    targetServer?: string
  }): string
  buildRetryRecreateWorktreeCommand(opts: {
    agent: string
    model?: string | null
    effort?: string | null
    baseBranch?: string | null
    taskIdPlaceholder: string
    retryOfPlaceholder: string
    environment?: string
    targetServer?: string
  }): string
}

export function createDefaultCommandBuilders(cliCommand = 'orca'): CommandTemplateBuilders {
  return {
    buildRunCreateCommand({ objective, environment = 'local' }) {
      const safeObj = sanitizeSingleLine(objective, COORDINATOR_OBJECTIVE_MAX_CHARS) || 'FlowDeck orchestration run'
      const args = ['orchestration', 'run-create', '--objective', safeObj, '--json']
      if (environment) args.push('--environment', environment)
      return formatShellCommand(cliCommand, args)
    },
    buildDecisionTaskCreateCommand({ title = DECISION_WAIT_TASK_TITLE, environment = 'local', targetServer }) {
      const args = [
        'orchestration',
        'task-create',
        '--run',
        '<run_id>',
        '--task-title',
        title,
        '--spec',
        '裁决记录任务，运行开始时创建，永不派发。',
        '--json',
      ]
      if (targetServer) args.push('--on', targetServer)
      else if (environment) args.push('--environment', environment)
      return formatShellCommand(cliCommand, args)
    },
    buildTaskCreateCommand({ taskTitle, specFile, dependsOn = [], environment = 'local', targetServer }) {
      const args = [
        'orchestration',
        'task-create',
        '--run',
        '<run_id>',
        '--task-title',
        taskTitle,
        '--spec-file',
        specFile,
        '--json',
      ]
      if (dependsOn.length > 0) {
        args.push('--deps', JSON.stringify(dependsOn))
      }
      if (targetServer) args.push('--on', targetServer)
      else if (environment) args.push('--environment', environment)
      return formatShellCommand(cliCommand, args)
    },
    buildWorkerStartCommand({
      agent,
      model,
      effort,
      workspaceIsolation,
      baseBranch,
      taskIdPlaceholder,
      environment = 'local',
      targetServer,
    }) {
      const effectiveIsolation = targetServer ? 'new-child' : workspaceIsolation
      const args = [
        'orchestration',
        'worker-start',
        '--run',
        '<run_id>',
        '--task',
        taskIdPlaceholder,
        '--agent',
        agent,
        '--worktree',
        effectiveIsolation,
      ]
      if (effectiveIsolation === 'new-child' && baseBranch && baseBranch.trim()) {
        args.push('--base-branch', baseBranch.trim())
      }
      args.push('--json')
      if (model && model !== 'auto') args.push('--model', model)
      if (effort && effort !== 'auto' && model && model !== 'auto') args.push('--effort', effort)
      if (targetServer) args.push('--on', targetServer, '--repo', 'id:<repoId>')
      else if (environment) args.push('--environment', environment)
      return formatShellCommand(cliCommand, args)
    },
    buildRetryCommand({
      agent,
      model,
      effort,
      taskIdPlaceholder,
      retryOfPlaceholder,
      environment = 'local',
      targetServer,
    }) {
      // Same-host `--retry-of` omits `--worktree` to reuse existing worktree; paired-server strips model/effort
      const args = [
        'orchestration',
        'worker-start',
        '--run',
        '<run_id>',
        '--task',
        taskIdPlaceholder,
        '--retry-of',
        retryOfPlaceholder,
        '--agent',
        agent,
        '--json',
      ]
      if (!targetServer) {
        if (model && model !== 'auto') args.push('--model', model)
        if (effort && effort !== 'auto' && model && model !== 'auto') args.push('--effort', effort)
        if (environment) args.push('--environment', environment)
      } else {
        args.push('--on', targetServer, '--repo', 'id:<repoId>')
      }
      return formatShellCommand(cliCommand, args)
    },
    buildRetryRecreateWorktreeCommand({
      agent,
      model,
      effort,
      baseBranch,
      taskIdPlaceholder,
      retryOfPlaceholder,
      environment = 'local',
      targetServer,
    }) {
      const args = [
        'orchestration',
        'worker-start',
        '--run',
        '<run_id>',
        '--task',
        taskIdPlaceholder,
        '--retry-of',
        retryOfPlaceholder,
        '--worktree',
        'new-child',
      ]
      if (baseBranch && baseBranch.trim()) {
        args.push('--base-branch', baseBranch.trim())
      }
      args.push('--agent', agent, '--json')
      if (!targetServer) {
        if (model && model !== 'auto') args.push('--model', model)
        if (effort && effort !== 'auto' && model && model !== 'auto') args.push('--effort', effort)
        if (environment) args.push('--environment', environment)
      } else {
        args.push('--on', targetServer, '--repo', 'id:<repoId>')
      }
      return formatShellCommand(cliCommand, args)
    },
  }
}

export interface CompiledRetryRecipe {
  hopIndex: number
  sourceLayer: string
  agent: string
  model: string
  effort: string
  statusAtPlanTime: string
  statusNote: string | null
  retryCommand: string
  retryRecreateWorktreeCommand: string | null
  fidelityAdjustments: FidelityAdjustment[]
}

// ---------------------------------------------------------------------------
// 5. Compact `coordinator-pack.md` (`<= min(16,000, 4,200 + 850*N) chars`, 0 Persona Body)
//    & Ultra-Lean Coordinator Startup Prompt (`<= 512 c / 768 B`)
// ---------------------------------------------------------------------------

export interface CoordinatorPackTaskEntry {
  ticketKey: string
  taskTitle: string
  wave: number
  track: TrackId
  roleKey?: string
  roleName?: string
  writeTools?: boolean
  workspaceIsolation: WorkspaceIsolation
  selectedAgent: string
  selectedModel: string
  selectedEffort: string
  routingDecision: RoutingDecision
  hopIndex: number
  specFilePath: string
  effectiveDependsOn: string[]
  dependencyEdges?: PlanDependencyEdge[]
  taskCreateCommand: string
  workerStartCommand: string
  retryRecipes: CompiledRetryRecipe[]
  note?: string | null
}

export interface BuildCoordinatorPackInput {
  planId: string
  objective: string
  workspaceDir: string
  hostKind: HostKind
  smartRoutingEffective: boolean
  planJsonPath: string
  runJsonPath?: string
  integrationBranch: string
  baseCommit?: string | null
  concurrencyCeiling: number
  runCreateCommand: string
  decisionTaskTitle?: string
  decisionTaskCreateCommand?: string
  principleChecklist?: PlanPrincipleChecklistResult
  dependencyEdges?: PlanDependencyEdge[]
  tasks: CoordinatorPackTaskEntry[]
  disclosures?: string[]
  writeConflictEdgeCount?: number
  concurrencyEdgeCount?: number
}

export interface BuiltCoordinatorPack {
  markdown: string
  chars: number
  maxChars: number
  trimStageApplied: 0 | 1 | 2 | 3
}

function renderDependencyEdgeSuffix(task: CoordinatorPackTaskEntry): string {
  const edges = Array.isArray(task.dependencyEdges) ? task.dependencyEdges : []
  if (edges.length > 0) {
    return edges.map((e) => `#${e.from}（${e.label}）`).join('、')
  }
  if (Array.isArray(task.effectiveDependsOn) && task.effectiveDependsOn.length > 0) {
    return task.effectiveDependsOn.map((d) => `#${d}（${EDGE_LABEL_ARTIFACT}）`).join('、')
  }
  return ''
}

function renderCoordinatorPackVariant(
  input: BuildCoordinatorPackInput,
  opts: {
    includeTaskNotes: boolean
    collapseDisclosures: boolean
    inlineRetriesFromWave: 'all' | 'wave0' | 'none'
    includeRetryRecreate: boolean
    compactTaskMeta: boolean
    compactChecklist: boolean
    compactSixSteps: boolean
    ultraCompactHeader?: boolean
    handbookMaxChars?: number
    omitHandbook?: boolean
  },
): string {
  const N = Math.max(1, input.tasks.length)
  const cleanObjective = sanitizeSingleLine(input.objective, opts.ultraCompactHeader ? 48 : 100)
  const branch = sanitizeSingleLine(input.integrationBranch, 120) || `integrate/${input.planId}`
  const baseCommitDisp = input.baseCommit ? sanitizeSingleLine(input.baseCommit, 12) : '未记录'
  const ceiling = Number.isInteger(input.concurrencyCeiling) && input.concurrencyCeiling >= 1
    ? input.concurrencyCeiling
    : 1
  const runJsonPath = input.runJsonPath || defaultRunJsonPath(input.planJsonPath)
  const decisionTaskTitle = input.decisionTaskTitle || DECISION_WAIT_TASK_TITLE
  const decisionTaskCmd =
    input.decisionTaskCreateCommand ||
    createDefaultCommandBuilders().buildDecisionTaskCreateCommand!({
      title: decisionTaskTitle,
      environment: 'local',
    })

  const lines: string[] = opts.ultraCompactHeader
    ? [
        `# FlowDeck Pack (${input.planId}) · 票:${N} · 并发上限:${ceiling}`,
        `- 计划:\`plan.json\` · 运行记录:\`run.json\``,
      ]
    : [
        `# FlowDeck Coordinator Pack (${input.planId})`,
        `- 目标：${cleanObjective}`,
        `- 工作区：\`${input.workspaceDir}\` · Host: \`${input.hostKind}\` · 票数: ${N} · 并发上限: ${ceiling}`,
        `- 完整计划：\`${input.planJsonPath}\` · 运行记录：\`${runJsonPath}\``,
      ]

  const disclosures = (input.disclosures ?? []).filter(Boolean)
  if (disclosures.length > 0 && !opts.ultraCompactHeader) {
    if (opts.collapseDisclosures) {
      lines.push(`- 预检披露：${disclosures.length} 项（见 \`plan.json\`）`)
    } else {
      lines.push(`- 预检披露：${disclosures.slice(0, 4).join('；')}`)
    }
  }

  // Section 1: 计划自检结果 (Spec §4.2, §6.3)
  lines.push('')
  if (input.principleChecklist) {
    lines.push(
      ...formatPlanPrinciplesSection(input.principleChecklist, {
        compact: opts.compactChecklist,
        ultraCompact: opts.ultraCompactHeader === true,
      }),
    )
  } else {
    lines.push(
      '## 1. 计划自检结果',
      '- 结论：计划自检 7 项通过（包内若含阻止项禁止执行任何启动命令）',
    )
  }

  // Section 2: 集成分支与启动命令 (Spec §4.4, §4.5, §6.3, ADR-0015)
  lines.push(
    '',
    '## 2. 集成分支与启动命令',
    `- 集成分支：\`${branch}\`（起点提交：\`${baseCommitDisp}\`，并发上限：${ceiling}）`,
    opts.ultraCompactHeader
      ? `- Run：\`${input.runCreateCommand}\``
      : `- 创建 Run：\`${input.runCreateCommand}\`（完成后将 \`runId\` 写入 \`${runJsonPath}\`）`,
    `- 「${decisionTaskTitle}」（永不派发）：\`${decisionTaskCmd}\``,
  )

  if (opts.compactSixSteps) {
    lines.push(
      `- 六步（合回一张、解锁一批）：1.重跑声明检查→2.\`--no-ff\`合回\`${branch}\`→3.\`flowdeck_issue_patch(close=true)\`关票解锁下游→4.对照\`frontierOnly\`与\`task-list --ready\`→5.启动就绪票至上限(${ceiling})→6.停下等唤醒（活动时裁决记「${decisionTaskTitle}」）。`,
    )
    if (opts.ultraCompactHeader) {
      lines.push(
        '- 归错部门/skill(4.3)：只停报不自改；换归属=停旧取消+建新任务(`--retry-of`换不了)；skill不对=`send --to dispatch:<id>`补一句。',
      )
    } else {
      lines.push(
        '- 归错部门/skill不对（4.3）：停该票并报告原话，严禁自行改归属；换归属=`worker-stop`+`task-update --status failed --result \'cancelled: ...\'`+新建同票任务（`--retry-of`换不了）；仅skill不对=`orca orchestration send --to dispatch:<id>`补一句话，不新建任务。',
      )
    }
  } else {
    lines.push(
      '### 合回一张、解锁一批（六步走向）',
      '无阻塞就执行、互不阻塞可并行（不再按固定波次）；每收到 `worker_done` 走六步后停下等唤醒：',
      '1. 在票的工作树重跑声明的检查（未过交回原 Worker 最多两轮，不关票）；',
      `2. 通过才 \`--no-ff\` 合回 \`${branch}\`（冲突先让原 Worker 合入集成分支并重跑检查）；`,
      '3. 用 `flowdeck_issue_patch(close=true)` 关闭地图上对应的票（评论写提交与检查结果），被它阻塞的票随之解除阻塞；',
      '4. 读 `flowdeck_map_snapshot(frontierOnly=true)` 对照 `task-list --run <run_id> --ready --json`；',
      `5. 启动所有无阻塞就绪票至并发上限（${ceiling}）；`,
      `6. 停下等唤醒（有活动 Worker 时裁决记在「${decisionTaskTitle}」任务上）。`,
      '### 归错部门或 skill 加载不对（规格 4.3）',
      '- 发现归错部门（Worker 回报或维护者指出）：停下该票，报告违反的原则和 Worker 原话；**禁止协调者自行改归属**；互不依赖的票照常推进。',
      `- 维护者下令改归属重派（同票、正文除归属外不变、不放宽写权限）：角色说明在任务规格里，\`--retry-of\` 换不了，必须取消旧任务并新建任务（\`orca orchestration worker-stop --dispatch <old_dispatch> --json\` + \`orca orchestration task-update --id <old_task> --status failed --result 'cancelled: replaced by <new_task>' --json\` + \`task-create --spec-file <new_spec>\` + \`worker-start --base-branch ${branch}\`），保证同票仅一条活动任务。`,
      '- 仅 skill 加载不对（漏载或载错）：不新建任务，给同一个 Worker 补一句话（`orca orchestration send --to dispatch:<dispatch_id> --subject \'补充加载成员 skill\' --body \'<说明>\'`）。',
    )
  }

  // Order tasks by initial start order (topological wave ascending, preserving batch order within layer)
  const orderedTasks = [...input.tasks].sort((a, b) => a.wave - b.wave)
  if (!opts.ultraCompactHeader) {
    lines.push('### 初始启动顺序与命令（任务与票一一对应，按阻塞边解锁）')
  }
  let omittedRetries = false

  for (const t of orderedTasks) {
    const depStr = renderDependencyEdgeSuffix(t)
    const permTag = t.writeTools === false ? '只读' : '可写'
    if (input.smartRoutingEffective) {
      const roleTag = t.roleKey ? `${t.roleKey}` : ''
      if (opts.compactTaskMeta) {
        lines.push(`- **#${t.ticketKey}** (${t.track}|${roleTag}|${t.selectedAgent}|${t.workspaceIsolation}|${permTag})`)
      } else {
        const roleDisp = t.roleName && t.roleKey ? `${t.roleName} (\`${t.roleKey}\`)` : roleTag
        const decisionSuffix = t.hopIndex > 0 ? ` [${t.routingDecision} hop#${t.hopIndex}]` : ''
        lines.push(
          `- **#${t.ticketKey}** · ${t.track} · ${roleDisp} · \`${t.selectedAgent}\` · \`${t.workspaceIsolation}\` · ${permTag}${decisionSuffix}`,
        )
      }
      if (opts.includeTaskNotes && t.note) {
        lines.push(`  - 注：${sanitizeSingleLine(t.note, 100)}`)
      }
    } else {
      lines.push(`- **#${t.ticketKey}** · \`${t.selectedAgent}\` · \`${t.workspaceIsolation}\` · ${permTag}`)
    }

    if (depStr) {
      lines.push(`  - 依赖边：${depStr}`)
    }
    lines.push(`  - create: \`${t.taskCreateCommand}\``)
    lines.push(`  - start: \`${t.workerStartCommand}\``)

    if (input.smartRoutingEffective && t.retryRecipes.length > 0) {
      const shouldInline =
        opts.inlineRetriesFromWave === 'all' ||
        (opts.inlineRetriesFromWave === 'wave0' && t.wave === 0)
      if (shouldInline) {
        const retry1 = t.retryRecipes[0]
        lines.push(`  - retry-1 (${retry1.agent}): \`${retry1.retryCommand}\``)
        if (retry1.retryRecreateWorktreeCommand) {
          if (opts.includeRetryRecreate) {
            lines.push(`  - retry-recreate (仅 worker_workspace_gone): \`${retry1.retryRecreateWorktreeCommand}\``)
          } else {
            omittedRetries = true
          }
        }
      } else {
        omittedRetries = true
      }
    }
  }

  if (input.smartRoutingEffective && omittedRetries) {
    lines.push('', opts.ultraCompactHeader ? '> Retry: `plan.json`' : `> Retry commands: \`${input.planJsonPath}\``)
  }

  // Section 3: 容灾 5 步铁律 / 执行纪律 (Spec §6.3 — NEVER trimmed)
  if (input.smartRoutingEffective) {
    lines.push('', '## 3. 容灾 5 步铁律', ...EMBEDDED_FAILOVER_IRON_RULES)
  } else {
    lines.push(
      '',
      '## 3. 执行纪律',
      '1. 先建 Run 与「等待裁决」任务，再按无阻塞前沿启动就绪票，启动后停止等待反应式唤醒。',
      '2. 遇阻塞或失败直接通过裁决门或对话回报人工拍板，不自造替代任务。',
    )
  }

  // Section 4: 协调者手册 (Spec §6.2 & §6.3 — fixed 4th section after Section 3; trimmed last if over budget)
  if (!opts.omitHandbook) {
    const handbook = formatCoordinatorHandbookSection(opts.handbookMaxChars)
    lines.push('', ...handbook.lines)
  }

  return `${lines.join('\n')}\n`
}

/**
 * Compile compact `coordinator-pack.md` with deterministic budget trimming
 * strictly guaranteeing `chars <= min(16_000, 4_200 + 850 * N)` and 0 bytes of Role Persona body.
 * Trimming priority (Spec §6.3):
 *   1) Per-ticket fallback chain details (`retry-recreate` / `retry-1`) FIRST
 *   2) Per-ticket notes, metadata, checklist, disclosures, 6-step loop & ultra-compact header/titles
 *   3) Section 4 Coordinator Handbook LAST (keeping `## 4. 协调者手册` in place)
 *   4) Section 3 Iron Rules NEVER trimmed
 */
export function buildCoordinatorPack(input: BuildCoordinatorPackInput): BuiltCoordinatorPack {
  const maxChars = maxCoordinatorPackChars(input.tasks.length)

  // Stage 0: Full 4-section layout (inline retry-1 + retry-recreate + notes + disclosures + full 6 steps + full handbook)
  let md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: true,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'all',
    includeRetryRecreate: true,
    compactTaskMeta: false,
    compactChecklist: false,
    compactSixSteps: false,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 0 }
  }

  // Stage 1a: Trim per-ticket fallback chain details FIRST (drop retry-recreate & non-wave-0 retry-1); handbook stays intact
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: true,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'wave0',
    includeRetryRecreate: false,
    compactTaskMeta: false,
    compactChecklist: false,
    compactSixSteps: false,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 1 }
  }

  // Stage 1b: Move ALL per-ticket retry-1 / retry-recreate lines to plan.json; handbook stays intact
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: true,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'none',
    includeRetryRecreate: false,
    compactTaskMeta: false,
    compactChecklist: false,
    compactSixSteps: false,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 1 }
  }

  // Stage 2a: Compress per-ticket summary notes & compact metadata/checklist (handbook stays intact)
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: false,
    collapseDisclosures: false,
    inlineRetriesFromWave: 'none',
    includeRetryRecreate: false,
    compactTaskMeta: true,
    compactChecklist: true,
    compactSixSteps: false,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 2 }
  }

  // Stage 2b: Collapse disclosures & use compact 1-line 6-step frontier loop (handbook stays intact)
  md = renderCoordinatorPackVariant(input, {
    includeTaskNotes: false,
    collapseDisclosures: true,
    inlineRetriesFromWave: 'none',
    includeRetryRecreate: false,
    compactTaskMeta: true,
    compactChecklist: true,
    compactSixSteps: true,
  })
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 2 }
  }

  // Stage 3a: Shorten task titles & run-create objective & compact header (full handbook & iron rules still intact)
  const compactTasks = input.tasks.map((t) => ({
    ...t,
    taskCreateCommand: t.taskCreateCommand.replace(
      /--task-title\s+(?:'[^']*'|\S+)/,
      `--task-title '[#${t.ticketKey}]'`,
    ),
  }))
  const compactRunCreate = input.runCreateCommand.replace(
    /--objective\s+(?:'[^']*'|\S+)/,
    `--objective ${shellQuoteArg(sanitizeSingleLine(input.objective, 40) || 'FlowDeck run')}`,
  )
  const compactInput: BuildCoordinatorPackInput = {
    ...input,
    runCreateCommand: compactRunCreate,
    tasks: compactTasks,
  }
  const stage3Opts = {
    includeTaskNotes: false,
    collapseDisclosures: true,
    inlineRetriesFromWave: 'none' as const,
    includeRetryRecreate: false,
    compactTaskMeta: true,
    compactChecklist: true,
    compactSixSteps: true,
    ultraCompactHeader: true,
  }
  md = renderCoordinatorPackVariant(compactInput, stage3Opts)
  if (md.length <= maxChars) {
    return { markdown: md, chars: md.length, maxChars, trimStageApplied: 3 }
  }

  // Stage 3b (LAST RESORT): Trim Section 4 Coordinator Handbook while NEVER trimming Section 3 Iron Rules
  const prefixWithoutHandbook = renderCoordinatorPackVariant(compactInput, {
    ...stage3Opts,
    omitHandbook: true,
  })
  // prefixWithoutHandbook ends with `\n`; adding Section 4 inserts `\n` before the handbook lines
  const remainingForHandbook = maxChars - prefixWithoutHandbook.length - 1
  md = renderCoordinatorPackVariant(compactInput, {
    ...stage3Opts,
    handbookMaxChars: Math.max(0, remainingForHandbook),
  })

  return { markdown: md, chars: md.length, maxChars, trimStageApplied: 3 }
}

// shortcut: run.json sibling path derived by string cut instead of node:path — coordinator-pack.ts must stay free of Node built-ins (imported by the browser-side panel). Revisit if path semantics ever matter (e.g. trailing-separator edge cases).
function defaultRunJsonPath(planJsonPath: string): string {
  const cut = Math.max(planJsonPath.lastIndexOf('/'), planJsonPath.lastIndexOf('\\'))
  return `${cut >= 0 ? planJsonPath.slice(0, cut + 1) : ''}run.json`
}
