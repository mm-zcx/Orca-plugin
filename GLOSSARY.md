# Orca FlowDeck (`mm-zcx/Orca-plugin`)

Shared domain language for **Orca FlowDeck**, the unified Orca-native engineering workbench and demand-driven multi-agent orchestration plugin replacing legacy `mattpocock-deck` and `team-agent-router`.

## Language

**Quick Dispatch**:
A single-click action from a ticket, map, skill, or check that sends a prepared prompt directly to the preferred target and focuses it, without interrupting the user with a multi-step confirmation modal.
_Avoid_: Prompt injection, one-click inject, fast send

**Confirm Dispatch**:
An explicit review-before-send flow used when the user chooses to edit the prompt, pick a non-default target, or perform a guarded high-impact action.
_Avoid_: T4 modal, delivery wizard

**Ticket Worktree**:
An isolated Git worktree and agent session created for a single ticket so multiple tickets can be worked concurrently in separate Orca workspaces.
_Avoid_: Worker branch, task sandbox

**WorkRoute**:
The live view of which agent sessions, terminals, and Orchestration Runs are working on, waiting for input on, blocked on, or finished with specific tickets in the workspace.
_Avoid_: Running markers, session list, status bar

**Onboarding Card**:
A progressive, self-dismissing first-run guide shown inside the deck until local skills, a tracker backend, and workspace initialization are all ready.
_Avoid_: Setup banner, init wizard

**Runtime Coordination**:
Passive, zero-file-edit awareness of active agent sessions, tool activity, and ticket progress derived from Orca host events and hooks.
_Avoid_: Auto-hook, background tracking

**Explicit Rule Opt-in**:
User-initiated writing, migration, synchronization, or removal of bounded, idempotent rule blocks (such as FlowDeck workflow rules or optional Lean Coding discipline rules) in workspace instructions (`AGENTS.md`) so manually typed agent conversations follow plugin conventions without silent repository edits.
_Avoid_: Auto-AGENTS injection, silent rules

### Sessions

**Chat Session**:
An agent session that lives in Orca's chat interface rather than in a terminal.
_Avoid_: chat mode, structured session, T3c

**Terminal Session**:
An agent session that lives in an Orca terminal.
_Avoid_: CLI session, terminal agent

**Surface**:
Which kind of session a dispatched prompt opens: a Chat Session or a Terminal Session. "Auto" follows the person's own chat-or-CLI choice for that agent in Orca.
_Avoid_: launch mode, session kind, launchSurface

**Session Resume**:
Reopening an exited Terminal Session in its own workspace with its conversation intact.
_Avoid_: restore session, reopen session, resume

### Orchestration

**Coordinator Chat**:
The Chat Session that plans and drives an Orchestration Run on the person's behalf and is the one to speak to about it.
_Avoid_: 领队, 领队 Chat, lead, leader chat, orchestrator agent

**Orchestration Run**:
A unit of parallel agent work owned by Orca, made of a task graph, Workers, and Decision Gates.
_Avoid_: orchestration, run, DAG, 动态 DAG, 受监管派发, supervised dispatch

**Worker**:
An agent session that a Coordinator Chat starts for one task of an Orchestration Run.
_Avoid_: child agent, sub-agent, subagent, 成员进程

**Decision Gate**:
A point in an Orchestration Run where Workers wait for a person's ruling before they continue.
_Avoid_: gate, approval

### Links and checks

**Reference**:
Orca's own link between a workspace and an issue, pull request, or merge request.
_Avoid_: 挂接, attach, link

**Deck Checks**:
The environment checks the Deck runs to show whether a workspace is ready to work in.
_Avoid_: checks (unqualified), 体检

**Orca Checks**:
The host's own panel showing review and CI status for a workspace's linked pull requests.
_Avoid_: PR checks, Checks panel, sidebar checks

### Status bar and navigation

**Navigation Intent (导航意图)**:
A short-lived, worker-held request to direct a plugin panel to a specific view when a status bar item or command is clicked — delivered immediately if the panel is open, or surfaced as an honest status-bar prompt and consumed once when the person opens the panel.
_Avoid_: panels.open, 状态栏弹窗, 盲切换侧栏

### Notifications

**Deck Notification**:
A throttled desktop notification the Deck raises when an Orchestration Run needs attention or a ticket session remains blocked or waiting for input — distinct from in-panel toasts for immediate UI feedback.
_Avoid_: toast, push, system notification

### Judging a release

**Experience Pass**:
Using a build the way its maintainer does, to judge whether it can be trusted for daily use. It is neither Acceptance nor Audit.
_Avoid_: 体验 (unqualified), dogfooding, trial run

**Acceptance**:
Checking a build criterion by criterion against its specification.
_Avoid_: 验收走查, experience pass

**Audit**:
Checking that decisions recorded across tickets agree with one another.
_Avoid_: review, 审校走查

**Release Verdict**:
The decision that ends an Experience Pass: release as is, repair a wave of findings first, or hold.
_Avoid_: go/no-go, ship decision

**Must-fix List**:
The findings a Release Verdict requires to be repaired before release.
_Avoid_: blockers, bug list

**Friction**:
The extra clicks, waiting, or attention a flow costs compared with the previous release.
_Avoid_: 费劲, UX issue, papercut

### Fitting the host interface

**贴合 (UI fit)**:
A Deck panel that reads as a page Orca shipped itself: tokens, control shapes, colour use, type scale and density all come from the host and can each be measured. 贴合 is judged per screen against the host reference, not by overall impression.
_Avoid_: 视觉统一, 界面一致, 风格对齐, 和 Orca 一样

**令牌映射表 (Token Map)**:
The table that lists, for every token or alias a wave changes, its current value and place in the source, its new value (host variable or measured value, light and dark), and the finding ids the change closes.
_Avoid_: 令牌对照表, 变量表, palette

**同屏验收矩阵 (Side-by-side Acceptance Matrix)**:
The set of surface × width × theme screenshot cells that counts as acceptance, each closed one by one against a 贴合前 | 改后 | 宿主参照 triptych and a measured value.
_Avoid_: 截图清单, 验收表, 对比图

**信得过 (Trust Rider)**:
A repair outside 贴合 itself that rides along with the wave because it is small and clearly makes the panel more honest (a failure no longer shown as success, an error drawn differently from an empty state, copy that says what happened).
_Avoid_: 顺手修, 附带修复, 信任项

**推迟清单 (Deferral List)**:
The changes the verdict explicitly leaves out of this wave, each with its finding ids; they are not counted as debt at acceptance.
_Avoid_: 待办, 后续, backlog

**例外清单 (Exception List)**:
The situations where a 贴合 rule deliberately does not apply (type colour appears only in a 6 px dot; the 36 px control height is reserved for Confirm Dispatch). Used to settle reviews that disagree.
_Avoid_: 特例, 除外, 豁免

**结构候选 (Structure Candidate)**:
A proposed change to DOM structure rather than to styling. It enters an implementation ticket only after a prototype triptych and the maintainer's confirmation.
_Avoid_: 结构改动（指已确认的）, 布局方案, 重排

**Surface Tier (表面层级)**:
The five-level elevation system for FlowDeck panels — panel base, primary card, recessed trough, inset group, and floating overlay — each defining one deterministic background, border, shadow, and radius rule so adjacent levels never stack hard borders.
_Avoid_: 柔和化层级, 四层柔和表面, tonal elevation

**Harness–Host Token Drift (台架与宿主错位)**:
A discrepancy between the CSS host variables injected by a verification harness and the real Orca host values, causing a build to pass harness checks while looking off in the live host.
_Avoid_: 假令牌, 令牌错位

### Multi-agent switching and shared skills

**Effective Agent (生效 Agent)**:
The agent that will actually be launched for a dispatch in a workspace, resolved in strict five-level precedence: One-off Dispatch, Workspace Dispatch Preset, Smart Routing Module effective hop (when enabled), Global Default, or machine installed default fallback.
_Avoid_: 当前模型, 默认终端, active provider

**Canonical Skill Root (技能真源)**:
The single machine-global directory (`~/.agents/skills/`) where the plugin stores bundled skills alongside its unified skill manifest, so multiple agents discover one copy without duplication.
_Avoid_: 通用目录, `.agent/skills`, 公共仓库

**Managed Symlink (托管软链)**:
A relative directory symlink (or Windows junction) inside an agent-specific skills folder whose resolved real path points directly to a valid skill directory inside the Canonical Skill Root, allowing hash verification instead of being rejected as an unsafe external link.
_Avoid_: 软链接（不区分内外）, 代理链接

**Skill Projection (技能投影)**:
The synchronization of bundled or evolved skills from the Canonical Skill Root into each installed agent's discovery location — creating Managed Symlinks for agents with dedicated folders (`claude`, `claude-agent-teams`, `antigravity`), recognizing canonical-root readers (`dsh`, `codex`, `gemini`), or surfacing setup guidance for self-managed agents (`hermes`).
_Avoid_: 技能拷贝, 多份安装, 强制同步

**Optional Skill Pack (可选技能包)**:
A physically isolated, upstream-tracked set of bilingual skills (such as the Ponytail pack) gated by a FlowDeck module switch so it is projected into the Canonical Skill Root only when enabled and hash-safely removed when disabled, without perturbing core bundled skills.
_Avoid_: 附加技能目录, 扩展包混装, 强制捆绑技能

### Workbench and dispatch presets

**Workbench (工作台)**:
The three primary high-frequency Deck tabs — Board, Map, and WorkRoute — where a person tracks tickets, explores maps, and monitors live runs during daily coding.
_Avoid_: 主界面, 一级页签集合, 业务页

**Environment & Settings (环境与设置)**:
The single secondary operational view opened from the top bar that consolidates Deck Checks, Skill Projection, preferences, prompt templates, and diagnostic logs outside the daily Workbench.
_Avoid_: 运维台, 后台管理页, 偏好弹窗, Config 页

**Quick Skill Float (快捷技能浮层)**:
The lightweight floating popover anchored to the top bar for searching, quick-dispatching, and reading bilingual documentation for bundled skills without hiding the underlying Workbench tab.
_Avoid_: 技能页, 技能全屏抽屉, QuickPick 弹窗

**Workspace Dispatch Preset (工作区派发预设)**:
The workspace-scoped override — Effective Agent, model, reasoning effort, Surface, delivery mode, Workspace Isolation, and optional module toggles (Smart Routing, Lean Coding) — that overrides global settings for one workspace without affecting other workspaces.
_Avoid_: 工作区覆写表单, 派发覆盖项, 局部配置

**Global Default (全局默认)**:
The plugin-wide baseline dispatch parameters stored in Unified Config that apply to every workspace unless overridden by Smart Routing (when enabled), a Workspace Dispatch Preset, or a One-off Dispatch.
_Avoid_: 宿主配置副本, 本机设置, settings.yaml 默认

**One-off Dispatch (单次派发)**:
A per-action choice of agent, Surface, or target made for a single dispatch that never mutates the Workspace Dispatch Preset or Global Default.
_Avoid_: 临时覆写, 单票覆盖, 一次性设置

**Takeover (接管)**:
A per-ticket action from Board, Map, or Ticket Detail that brings the person directly to that ticket's active Terminal Session, Chat Session workspace, pending Decision Gate, or resumable session based on object type.
_Avoid_: 聚焦会话, 跳转运行态

### Role routing

**Team Advisor (编排顾问层)**:
The planning-only role played by the Smart Routing Module (formerly standalone Team Agent Router) when assisting a Coordinator Chat — resolving roles, Routing Tracks, write conflicts, and Role Briefs — while leaving Worker execution, messaging, and lifecycle control entirely to Orca's native Orchestration Run.
_Avoid_: 领队代理, 团队调度器, 团队模式, Team Mode, 受监管派发执行器

**Role Roster (角色名录)**:
The catalog of built-in Track Default Roles (`builtin/architect`, `builtin/researcher`, `builtin/implementer`, plus any explicit overrides of those three). Under default-first roles (`ADR-0016`), user-imported specialist roles live outside the Role Roster as Member Skills indexed in `<dataDir>/prompts/departments.json` and grouped into generated Department Roles.
_Avoid_: 成员库, 提示词池, agent catalog

**Role Persona (角色人设)**:
The reusable domain instructions and behavioral guardrails assigned to a Worker for a specific specialty, independent of which Orca agent or model executes it.
_Avoid_: 成员定义, 系统提示词模板, subagent prompt

**Department Role (部门角色)**:
The generated role that stands for one department of Member Skills, such as 设计部. Its prompt holds only the department's scope, its member list, and the rule to load the fitting members for a task and name them in the report. A task goes to a Department Role only when its ticket falls within the department's scope; otherwise it goes to the Track Default Role. A Department Role is itself one Worker and spawns no sub-agents.
_Avoid_: 领导角色, 主管, 分类角色, team lead, manager agent

**Member Skill (成员 skill)**:
A role file that belongs to a department or to 其他 and is loaded into a Worker's session by the Role Selection skill when a task needs it. Its body is the original role's text, unchanged. A Member Skill is not in the Role Roster and is never assigned to a ticket directly.
_Avoid_: 子角色, 子 Agent, 专家角色, subagent, expert persona

**Role Classification (角色分类)**:
The bundled `role-classification` skill (`disable-model-invocation: true`) dispatched as an independent task off the planning path only when unclassified Member Skills exist (checked on import, worker startup, and a provisional 24-hour fallback). Three or more roles of the same domain with distinct functions form a department and get a Department Role; the rest stay in `other` (其他). It writes only to `<dataDir>/prompts/departments.json`, notifies the panel once, and never rewrites a user role file.
_Avoid_: 归类确认, 人工分组, taxonomy editor

**Role Selection (角色选择)**:
The bundled `role-selection` skill (`disable-model-invocation: true`) a Worker calls first to decide which Member Skills to load for a task: a Department Role picks from its own department's members, while a Track Default Role picks from `other` only when explicitly relevant. It returns zero or more Member Skills, each with one sentence of reason; the Worker loads them directly without spawning sub-agents and names them in its report.
_Avoid_: 角色匹配器, 二次路由, skill router

**Routing Track (路由轨道)**:
A named capability tier (`deep`, `balanced`, or `execution`) that resolves a Role Persona or task division to a validated Orca agent, model, reasoning effort, and Workspace Isolation choice.
_Avoid_: 复杂度档位, 模型预设, tier profile

**Track Default Role (轨道默认角色)**:
The built-in Role Persona every task gets by default, unless the ticket falls within a department's scope: `builtin/architect` for `deep`, `builtin/researcher` for `balanced`, `builtin/implementer` for `execution`. These three are the only roles the plugin ships.
_Avoid_: 兜底角色, 回退角色, fallback persona

**Workspace Isolation (工作区隔离策略)**:
Whether a Worker executes inside the current workspace or in a newly created child Git worktree, serving as the single canonical term for worktree isolation across planning and dispatch.
_Avoid_: workspaceMode, worktreeMode, dispatchMode, workspaceStrategy, 工作区策略

**Write Conflict Matrix (写冲突矩阵)**:
A pre-dispatch static analysis across planned tasks that detects overlapping write targets and recommends separating conflicting tasks into child worktrees or ordering them sequentially.
_Avoid_: 并发锁, 文件锁表, 冲突检测器

**Readonly Workspace Map (只读工作区地图)**:
A bounded (`<= 2,048 B`), ignore-aware workspace orientation map injected into read-only task specs and Role Briefs: it selects scope roots from ticket hints, path-like mentions, or package-root lexical overlap, renders a depth-2 directory map per scope root with recursive non-metadata file counts and common prefixes written once, fills remaining bytes with verified ticket-mentioned and entry files, and drops the weakest scope root with an explicit omission-rule line when over budget (keeping an exact-files fast path when all explicit hints are existing files). Its guardrail directs the Worker to locate files with the map and search for unlisted paths rather than treating it as a closed allowlist.
_Avoid_: 只读工作区文件清单, 文件白名单, 完整文件清单, 文件树快照, repo dump

**Role Brief (角色派发简报)**:
The compiled task specification combining a Role Persona, guardrails, optional Readonly Workspace Map, and task context for a Coordinator Chat to pass directly into an Orchestration Run or for a person to launch via Quick Dispatch.
_Avoid_: 派发包, prompt 包, worker spec

### Routing resilience and failover

**Fallback Chain (备用链)**:
An ordered, deduplicated list of up to four validated `(agent, model, effort)` candidates compiled from a Routing Track, optional Role Persona override, and Agent-level global fallback mapping so work shifts cleanly when the primary Agent is unavailable, cooled, or saturated.
_Avoid_: 备选池, 重试列表, failover list, backup agents

**Concurrency Cap (并发上限)**:
An optional per-Agent limit on simultaneous locally active sessions (`working` plus unmapped `starting` workers across all local workspaces) configured to prevent provider rate-limit or concurrency-slot exhaustion.
_Avoid_: 并发锁, 最大线程数, 限流阈值, rate cap

**Concurrency Spillover (并发溢出分流)**:
The default proactive routing behavior that diverts a new or same-wave task to the next healthy, under-cap candidate in its Fallback Chain when the primary Agent reaches its Concurrency Cap, instead of letting tasks collide on the saturated Agent.
_Avoid_: 负载均衡, 自动排队, 强制切模型, overflow retry

**Agent Cooldown (Agent 冷却熔断)**:
A temporary, plugin-private exclusion window — scoped either to an entire Agent or to a specific `(agent, model)` pair — triggered by verified quota, 429 rate-limit, availability failures, or manual one-click circuit-breaking so subsequent routes bypass the impaired target until reset or manual recovery.
_Avoid_: 黑名单, 永久禁用, 熔断器状态机, ban list

**Coordinator Failover (协调者故障转移)**:
The automatic replacement of a Coordinator Chat that can no longer continue — because its engine's quota or account is exhausted, or the engine is unavailable — with a new Coordinator Chat on the next hop of the same Fallback Chain, which rebinds the same Orchestration Run (`run-use`) and continues it from the Run's own record without asking the person again. The old chat is never stopped automatically and is marked `已故障转移`. Human controls in WorkRoute are `钉住当前引擎` (`pin_coordinator_engine`, blocking automatic failover), `立即接替` (`handover_coordinator_now`, manual failover or uncertain-error override), and `选一个引擎接替` (`handover_coordinator_now` with a chosen configured chain engine when the Fallback Chain is exhausted).
_Avoid_: 接管, 领队迁移, 会话迁移, coordinator takeover, coordinator migration, session handoff

### Unified plugin, modularity, and migration

**Orca FlowDeck (FlowDeck)**:
The single unified Orca plugin combining issue tracking, skill workflows, and demand-driven multi-agent orchestration under one plugin identity, replacing legacy `mattpocock-deck` and `team-agent-router`.
_Avoid_: 合并版 Deck, 新 TAR, 双插件整合包, WorkDeck

**Smart Routing Module (智能路由模块)**:
The single toggleable module (enabled by default) that bundles three-track auto-routing, Fallback Chains, Concurrency Spillover, Agent Cooldown, and Role Roster together; when disabled, the plugin degrades cleanly to a pure single-agent ticket and skill workflow.
_Avoid_: 团队模式, 路由子插件, 角色开关, 自动派发模式

**Lean Coding Module (精简编码模块)**:
The opt-in toggleable module (disabled by default, with optional per-workspace override) that brings minimal-code engineering discipline, its Optional Skill Pack, and lightweight code-hygiene capabilities to Orca FlowDeck while imposing zero context overhead when disabled.
_Avoid_: Ponytail 模块, 少写代码插件, 极简模式开关

**Lean Coding Level (精简编码档位)**:
The active intensity tier (`off`, `lite`, `full`, or `ultra`) governing minimal-code discipline within an enabled Lean Coding Module, resolved deterministically from One-off Dispatch, Workspace Dispatch Preset, and Unified Config global default without mutating disk state on ad-hoc chat commands.
_Avoid_: ponytail mode flag, .ponytail-active, 会话模式文件

**Code Hygiene Snapshot (编码卫生快照)**:
A lightweight, workspace-scoped summary computed on demand for an enabled Lean Coding Module from local repository changes and observed tool activity — covering symbol reuse, dangling callers, post-edit test state, and shortcut debt — paired with its explicit Observation Coverage.
_Avoid_: Band 遥测面板, 全局指标流, 实时代码监控

**External Band Bridge (外部 Band 只读桥接)**:
An opt-in, strictly read-only FlowDeck adapter that surfaces locally generated external Ponytail usage summaries (such as Claude Code cost, token totals, and historical trends) with explicit source attribution, without writing external ledgers or adding host permissions.
_Avoid_: 内嵌账本引擎, 费用采集器, Band 双向同步

**Unified Config (统一配置真源)**:
The single plugin-owned configuration document that holds module switches (Smart Routing, Lean Coding), Global Defaults, routing policies, and Role Roster sources, eliminating split-brain settings across host settings and separate plugin configs.
_Avoid_: 双头配置, 同步配置副本, settings.yaml

**Host Settings (宿主基础设施设置)**:
The minimal set of host-owned plugin preferences reserved strictly for plugin infrastructure and interaction ergonomics — data directory, desktop notifications, terminal auto-focus, and terminal auto-submit — with no dispatch or routing keys.
_Avoid_: 全局派发配置, 路由宿主设置

**Legacy Migration (双旧插件零损迁移)**:
The idempotent, read-only copy pass run on first activation to import WorkRoute history, workspace presets, backend selections, routing rules, prompt packs, active cooldowns, and skill hash baselines from legacy `mattpocock-deck` and `team-agent-router` without altering or deleting legacy directories.
_Avoid_: 原地覆盖升级, 自动卸载迁移, 强制迁仓

**Coexistence Guard (共存防撞护栏)**:
The non-blocking detection and write-isolation safeguard active whenever a legacy plugin remains installed alongside Orca FlowDeck, surfacing an uninstall reminder to prevent duplicate MCP token overhead and guarding shared skill metadata against concurrent writes.
_Avoid_: 激活硬阻断, 强杀旧插件, 静默覆盖清单

**Orca Compatibility Layer (Orca 兼容层)**:
The single `child_process` boundary in Orca FlowDeck that owns all `orca` CLI transport, host capability classification, runtime feature probing, Surface fidelity checks, and orchestration observation or command compilation.
_Avoid_: CLI wrapper, 双 CLI 适配层, shell helper

**Demand Auto-Dispatch (需求自动分配)**:
The zero-LLM-token intake flow that deterministically classifies a submitted demand into a Routing Track and Role Persona, chooses between direct single-ticket execution and a Coordinator-driven Orchestration Run, and manages collision-safe Ticket Worktree escalation and failover disclosure.
_Avoid_: 智能派单, LLM 自动路由, 盲派

**Coordinator Execution Pack (编排执行包)**:
The compact, Worker-precomputed four-section markdown execution plan delivered to a Coordinator Chat containing: (1) the Plan Principle Checklist result, (2) the Integration Branch, initial start order, pre-compiled `--base-branch` orchestration commands, and primary retry recipes, (3) the embedded 5-Step Failover Iron Rules, and (4) the Coordinator Handbook, so orchestration begins with zero routing MCP round-trips.
_Avoid_: 编排大简报, tar_plan_team JSON, full plan dump

**Integration Branch (集成分支)**:
The single branch of one Orchestration Run that collects the work of its implementation tickets. Every ticket's isolated worktree starts from the branch's current tip, a ticket's work is merged into it after the Coordinator Chat has re-run its Declared Checks, and it is merged into the main branch only when the person explicitly asks.
_Avoid_: 主分支, 临时分支, 工作分支, feature branch, staging branch, develop

**Declared Checks (声明的检查)**:
The commands and their expected results that an implementation ticket lists in its spec. The Worker runs them and reports the output; the Coordinator Chat runs them again before merging the ticket into the Integration Branch, so a ticket is never merged on the Worker's word alone.
_Avoid_: 验收标准, 测试计划, 自报结果, acceptance criteria, self-report

**Plan Principle Checklist (计划原则清单)**:
The fixed list of rules a plan must satisfy before it can start. Each rule exists because of a specific past mistake, is checked automatically from what the plan already contains without a model call, and is either a block (the plan cannot start) or a warning (shown with its reason).
_Avoid_: 编码规范, 最佳实践, 检查清单, lint, coding standards

**Re-dispatch (重派)**:
Starting a ticket again with a different assignment — a different department, the default, or an explicit Member Skill (via `redispatch_assignment`) — on the person's order after the first dispatch was found wrong. It keeps the ticket and its task text except the assignment, never relaxes write permission (to make a read-only ticket writable, the person must first mark the ticket as code-modifying), cancels the first task, creates a new task (never `--retry-of`), and leaves exactly one active task for the ticket. The Coordinator Chat never does it on its own.
_Avoid_: 重试, 重跑, retry, reopen, 接管

**Run Stage (运行阶段)**:
One of the named phases of an Orchestration Run between plan and clean-up — implement, re-check, merge back, acceptance install, acceptance, merge to main, clean-up — each with a fixed entry condition and exit condition. The Coordinator Chat reports the stage it is in.
_Avoid_: 波次, 里程碑, 阶段门, wave, milestone, phase gate

**Acceptance Install (验收安装)**:
Installing the plugin build the person is asked to accept. It happens after every ticket has been merged into the Integration Branch and before the acceptance report is sent, from the Integration Branch's worktree, and only when its content hash differs from the installed one.
_Avoid_: 预览安装, 测试安装, 试运行, preview install, beta install

**Coordinator Handbook (协调者手册)**:
The fixed Section 4 of the Coordinator Execution Pack (`<= 2,400 chars`, 15 one-line items) that tells the Coordinator Chat how to carry one Orchestration Run through its Run Stages: where work may be written, how each `worker_done` is handled, how the person is asked, how the Acceptance Install is done, and which actions need an explicit ask. Its text is the same across runs; only names and paths vary. When the pack exceeds budget, per-ticket fallback details are trimmed first and the handbook is trimmed last (leaving a pointer to the full 15 items), while the 5-Step Failover Iron Rules are never cut.
_Avoid_: 协调者提示词, 系统提示, 工作流说明, system prompt, SOP

### Context and token governance

**MCP Tool Surface Budget (MCP 工具面预算)**:
The CI-enforced character and segmented-token ceiling governing the permanent `tools/list` schema footprint exposed by Orca FlowDeck in both Smart Routing enabled and disabled modes.
_Avoid_: Schema 大小限制, MCP 字符数上限

**Startup-Filtered Tool Registration (启动态工具裁剪)**:
Synchronous config-driven filtering during MCP `tools/list` at session start so disabled modules inject zero tool-schema tokens into new sessions, paired with call-time refusal guards for already-open sessions.
_Avoid_: 热删工具, 动态卸载 MCP

**Context Volume Gate (上下文体积门禁)**:
The deterministic byte/character ceiling and structured-boundary truncation contract bounding Coordinator execution packs, offline `--spec-file` payloads, Role Persona bodies, `FLOWDECK-META`, and `AGENTS.md` rule blocks.
_Avoid_: 截断配置, 简报长度限制

**Retired Skill Hash Guard (退役技能哈希清理)**:
The SHA-256 tree-hash verification rule that safely removes unmodified retired bundled skills (such as legacy `/team-router` and `/team-role`) after legacy plugin uninstall while preserving any user-edited copies untouched.
_Avoid_: 强制删技能, 旧技能清空

### Skill evolution (deferred standalone plugin)

> _Status_: Extracted out of `team-agent-router` in v0.5 (`#93`) for a future standalone plugin; definitions are retained here so the eventual standalone plugin preserves consistent domain language.

**SkillLens**:
The zero-LLM-cost observation and diagnostic pass that aggregates native Orca orchestration, session, and tool telemetry to classify Role Personas and skills into healthy, post-adopt regression, model mismatch, or content defect outcomes.
_Avoid_: 日志统计, 体检脚本, 埋点采集器

**SkillOpt**:
The human-approved evolution loop that turns SkillLens content-defect findings into bounded, gated revision proposals for Role Personas or skills, covering review, adoption, regression watching, and lossless rollback.
_Avoid_: 自动改写, 提示词自优化, 热更新

**Skill Overlay (技能覆写层)**:
A reversible, auditable revision applied by SkillOpt to a Role Persona override, a workspace-scoped skill, or a FlowDeck-owned / standalone SkillOpt-owned skill in the Canonical Skill Root, with provenance and backups stored exclusively in plugin-private state so host and sibling-plugin skill manifests remain untouched.
_Avoid_: 补丁文件, 技能热补丁, 原地覆盖

**Observation Coverage (观测覆盖面)**:
The explicit breakdown of which execution and workspace surfaces contributed evidence to an observability view — spanning FlowDeck's local Code Hygiene Snapshot, optional External Band Bridge, and future SkillLens diagnostics — so unobserved gaps are never mistaken for healthy or zero-cost behavior.
_Avoid_: 采集率, 埋点完整度, 日志覆盖

**Post-Adopt Baseline (采纳后基线)**:
The observational health snapshot frozen when a person adopts a SkillOpt proposal, used over the following observation window to detect performance or cost regressions against the same model before recommending rollback.
_Avoid_: 回归基线, 历史快照, 旧指标

**Staged Proposal (暂存提案)**:
A validated, human-reviewable SkillOpt revision candidate that has passed all deterministic and blind-judge gates and waits for explicit panel approval before touching any skill or Role Persona file.
_Avoid_: 草稿补丁, 自动建议, 待生效修改
