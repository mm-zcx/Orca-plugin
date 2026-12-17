# Orca MattPocock Deck v0.2 体验升级规格书（Spec）

> 本文件是 `mm-zcx/Orca-plugin` 中 Orca MattPocock Deck 插件 `v0.2.0` 的唯一权威实施规格，可直接按 §9 切分为实施工单。各设计决策票正文（含勘误）若与本文件冲突，以本文件为准：本文件逐字吸收跨工单审校报告的「Reconciled v0.2 Decision Baseline」（16 节）、全部 18 项裁决 `AUD-01`…`AUD-18`，以及窄栏原型在真实 Headless Chrome 下的实测锁定值（§7.7）。

## 0. 元数据

| 项 | 值 |
| --- | --- |
| 版本 | `v0.2.0`（`plugins/mattpocock-deck/orca-plugin.json` 的 `"version": "0.2.0"`） |
| 状态 | Ready for Implementation Slicing（S1 已于 2026-12-15 完成，见 §9「S1 实施记录」） |
| 日期 | 2026-12-14（修订 1：2026-12-15，见 §0.2） |
| 目标宿主 | Orca `>=1.4.308` / Host API `1.10`（`engines.orca: ">=1.4.308"`，较 v0.1 的 `>=1.4.300` 升级以保证 `agents.list({ workspaceId })` 可用） |
| 规划地图 | [Orca MattPocock Deck v0.2 体验升级规划地图](https://github.com/mm-zcx/Orca-plugin/issues/2) |
| 关联 ADR | `docs/adr/0001-detach-from-upstream-orca-native.md`（Accepted，2026-12-14） |
| 关联词表 | `GLOSSARY.md`（7 项规范术语，见 §1.4） |
| 设计真源 | 跨工单审校报告「Reconciled v0.2 Decision Baseline」+ `AUD-01`…`AUD-18` 裁决 + 窄栏原型 Headless Chrome 实测（§7.7） |
| 源码落点 | `packages/mattpocock-deck/`（唯一源码与构建工作区）、`plugins/mattpocock-deck/`（唯一可安装 Orca 插件包） |
| 实施分支 | `mm-zcx/orca-mattpocock` |
| 规范用语 | 「必须 / 禁止 / 不得」为强制条款；「宜」为建议条款；未标注即为强制 |

### 0.1 已关闭决策票索引（8 份）

| 工单 | 标题 | 职责 | 本 Spec 吸收位置 |
| --- | --- | --- | --- |
| [issues/3](https://github.com/mm-zcx/Orca-plugin/issues/3) | 调研 FeatherHunter 原仓高效交互机制与可借鉴设计 | 拆解 FeatherHunter 一手交互机制并映射到 Host API 1.10（Quick Dispatch、写账本合成 WorkRoute、`capFold`、`suggest_next_steps` 胶囊） | §4、§6、§7 |
| [issues/4](https://github.com/mm-zcx/Orca-plugin/issues/4) | 实测 Orca 1.4.308 原生能力、权限矩阵与 Hooks 真实语义 | 实测 15 项封闭权限、`terminal.sendText` 裸写约束、零权限面板 API、Hooks 仅拦程序化输入且 fail-open | §3、§4.2、§7.4 |
| [issues/5](https://github.com/mm-zcx/Orca-plugin/issues/5) | 确定脱离上游后的自有代码结构与遗留清理边界 | 目录所有权重构、遗留清零、构建流水线与体积预算、技能资产解耦 | §2 |
| [issues/6](https://github.com/mm-zcx/Orca-plugin/issues/6) | 设计 Quick Dispatch、自动切焦与 Ticket Worktree 并发规则 | 四路传输、提示词分类器、目标路由状态机、Confirm Dispatch 红线、Ticket Worktree 命名与并发 | §4 |
| [issues/7](https://github.com/mm-zcx/Orca-plugin/issues/7) | 设计 Onboarding Card 首次上手引导与零摩擦技能安装流程 | 四阶段状态机、托管技能清单与 5 态、按项目记忆收起 | §5 |
| [issues/8](https://github.com/mm-zcx/Orca-plugin/issues/8) | 设计 Runtime Coordination、实时 WorkRoute 与 Explicit Rule Opt-in 双轨契约 | 四源融合、5 态 WorkRoute、三级会话身份链、MCP 精简为 11 工具、`AGENTS.md` 托管区块 | §6（Explicit Rule Opt-in 轨 v0.2 不启用，附录 C.2） |
| [issues/9](https://github.com/mm-zcx/Orca-plugin/issues/9) | 设计 Orca 原生桌面联动面与最小权限预算门禁 | 8 项 Capabilities / 2 项 Hooks 门禁（修订 1 后 7 / 1）、双状态栏、6 条命令、导航意图握手、桌面能力边界 | §3、§7（`notifications:show` v0.2 不申请，`agent.prompt.before` v0.2 不启用，附录 C.1 / C.3） |
| [issues/10](https://github.com/mm-zcx/Orca-plugin/issues/10) | 验证 v0.2 核心交互流（引导卡 / 快发 / 新建需求 / WorkRoute）的窄栏原型 | Headless Chrome 84 单元矩阵与 14 项真实点击断言，锁定断点、派生令牌与 Sticky Footer | §7、§10 L3 |

> 审校基线：跨工单对抗审校共 18 项发现（6 Blocker / 9 Important / 3 Nit）全部已裁决并写入上表各票的「审校勘误」。本 Spec 的逐条落点见附录 A。

### 0.2 修订记录

| 修订 | 日期 | 范围决定 | 结果 |
| --- | --- | --- | --- |
| 修订 1 | 2026-12-15 | 用户从 14 项功能清单中选定 v0.2 范围，指示「按你推荐的来」（采纳协调者推荐列） | 撤回下列 7 项（延后 v0.3 候选），完整设计移入附录 C；连带收口 Capabilities `8 → 7`、Hooks `2 → 1`、Settings `6 → 5`（Events 仍 4、Commands 仍 6、MCP 工具仍 11）；§9 切片与 §10 验收矩阵按新范围重切；附录 A 逐行标注受影响裁决 |

修订 1 撤回的 7 项：

| 代号 | 撤回项 | 随之撤回的接口与令牌 | v0.2 保留物 | 设计去向 |
| --- | --- | --- | --- | --- |
| D-A | 建议胶囊（`suggest_next_steps` 的面板 UI） | `SuggestBubbleBar`、推送事件 `deck.suggestions.changed`、RPC `deck.suggestions.dismiss`、每终端建议缓存 `suggestionsByTerminal`、`agent.prompt.before` 的提示表 `terminalPromptHints` | MCP 工具 `suggest_next_steps` 本身保留，改为紧凑纯文本降级，无任何面板 UI（§6.8） | 附录 C.1 |
| D-B | Explicit Rule Opt-in（托管 `AGENTS.md` 区块） | RPC `deck.rules.{status,preview,apply,remove}`、常量 `RULES_V1_SHA256`、Settings / Checks 信息行 | 无（Deck 绝不写 `AGENTS.md`） | 附录 C.2 |
| D-C | 桌面通知 | Capability `notifications:show`、设置 `notificationsEnabled`、防刷屏纪律与全部 4 类通知场景 | 通知兜底改为状态栏提示态（§7.1、§7.2） | 附录 C.3 |
| D-D | 经 `orca.files.saveAs` 导出诊断包 | `files.saveAs` 调用、`LogsExportData.content` | v0.1 日志导出（`exportPath` 落盘 `<dataDir>/cache/logs/`）不变 | 附录 C.4 |
| D-E | 从 WorkRoute 恢复会话 | `agent.resume` 调用、`[恢复会话]` 动作、`[在同工作区新开会话]` 兜底、RPC `deck.workroute.resume`、账本持久化 `orcaSessionId` | 已退出会话给 `workspace.open` + `[新开会话]`（T1）；`focus-active-ticket` 只针对存活终端；§6.6 身份链仅作关联 | 附录 C.5 |
| D-F | 撞单告警 | 正交字段 `collision`、30 分钟成对窗口（`1,800,000 ms`）及其徽章 | 账本保留期仍为 30 天 / 2 MiB / 24 小时 | 附录 C.6 |
| D-G | 10 s 撤销关闭（关闭新开终端） | `terminal.close` 调用、`[撤销关闭]` 按钮 | 无（`terminal:send` 在 v0.2 仅覆盖 `terminal.sendText`） | 附录 C.7 |

连带收口：

- `notifications:show` 与 `agent.prompt.before` 都是合法枚举名，v0.2 只是不申请 / 不注册（§3.2、§3.5），并非永久禁止；§3.12 新增「修订 1 撤回的令牌」表。
- `terminalPresence` 收敛为 `live | exited | worktree-only | worktree-deleted`（§6.3）；账本契约不再含 `collision`，也不再持久化 `orcaSessionId`（§6.2）。
- 导航命令 300 ms 内无 `deck.intent.ack` 时，`deck-workroute` 状态栏项显示 `点击打开 Deck · <intent label>`（`accent`，15 s；点击执行其绑定命令并消费挂起意图）；直接命令失败时 `deck-env` 显示 15 s `danger` 短提示；两者随后各自回到正常状态机（§7.1、§7.2）。
- §0.1 各票标题与「职责」列中的「Explicit Rule Opt-in」「`notifications:show`」「`agent.prompt.before`」「`suggest_next_steps` 胶囊」是已关闭决策票的原始职责描述；这些部分在 v0.2 不启用，以本表与附录 C 为准。

---

## §1 目标、范围与领域术语

### 1.1 核心升级目标

v0.1 的两个根因缺陷是：面板强制所有动作经过三步 `DeliveryModal`，且派发层从未调用 `terminal.focus`。v0.2 在彻底脱离上游零补丁同步（ADR-0001）之后，把核心交互升级为：

1. **Quick Dispatch + 自动切焦**：就绪动作零弹窗单击直达目标并聚焦；仅含占位符、需编辑、需指定目标或高危动作才进入 **Confirm Dispatch**。
2. **Onboarding Card**：四阶段单步展开的首次上手引导，本地技能安装凭托管清单实现零弹窗直装 / 更新。
3. **实时 WorkRoute**：零 `history:read` 的四源融合（MCP 写账本 + `agents.list` / `agent.status.changed` + 只观测 Hook + Ticket Worktree 命名关联），输出严格 5 态，存活终端一键直跳。
4. **Ticket Worktree 并发**：确定性 `ticket-<number>-<slug>` 命名、同票直跳、软提醒不阻断。
5. **Orca 原生桌面联动**：双状态栏（含提示态兜底）+ 6 条命令 + 15 s 导航意图握手；同步用户手势的 `shell.openExternal` 与 Worker 白名单 `editor.open`。
6. **最小权限与旧宿主清零**：7 项 Capabilities + 1 项零权限只观测 Hook；Antigravity / DSH 残留字面量在产物中清零（S1 已完成）。

修订 1（§0.2）后的范围以上述 6 项目标为限；被撤回项列入 §1.3 与附录 C。

### 1.2 In-Scope

- 自有代码提升与 `vendor/upstream/` 删除、构建门禁与体积预算回写（§2；S1 已完成，见 §9）。
- 插件清单 `v0.2.0`：7 项 Capabilities、1 项 Hooks、4 项 Events、5 项 `contributes.settings`、2 项 Status Bar Items、6 条 Commands、1 个 MCP Server（§3）。
- Quick Dispatch（自动切焦）/ Confirm Dispatch / Ticket Worktree 传输与路由引擎，含向已有智能体会话的多行续发（T3b）（§4）。
- Onboarding Card、`.matt-deck-skills.json` 托管清单、4 写入目标 / 5 级探测（§5）。
- Runtime Coordination、实时 WorkRoute（存活终端绑定与点击直跳）、11 个 MCP 工具（§6）。
- 桌面联动：浏览器打开链接、Orca 编辑器打开文件、状态栏提示态兜底、窄栏 UI/UX 锁定规则（§7）。
- 持久化总表、v0.1.0 → v0.2.0 迁移、`orca-catalog.json` 发布门禁（§8）。
- 实施切片 S1–S7 与验收矩阵 L1–L4（§9、§10）。

### 1.3 Out-of-Scope

- **DSH 完整 Git 版本管理页签**（改动 / 提交历史 / Stash / Rebase / Submodules）：Orca 已提供原生 Source Control 与 Worktree 侧栏，不重复造轮子。
- **v0.3+ Orca Orchestration 地图级 DAG 自动编排派发**：v0.2 只做单票 Ticket Worktree 并发与会话直跳，并与 `local.team-agent-router` 保持零强耦合。
- **v0.3+ Linear / Jira 后端**：v0.2 沿用 GitHub / GitLab / Gitea / 本地 Markdown 四后端。
- **零补丁 `vendor/upstream/` 上游同步机制**：已彻底分开独立维护（ADR-0001）。
- 不引入新前端框架；不改写为声明式 `ui: "components"`；不把构建源码或 `node_modules` 放入 `plugins/mattpocock-deck/`；不修改 `plugins/team-agent-router/`。
- 不申请 `history:read`、`storage:own`、`terminal:read` 等被拒权限；不注册第 2 个 Hook（`agent.prompt.before` 随 D-A 延后，附录 C.1）（§3.3、§3.5）。
- **v0.2 之后的面板深度视觉打磨**（自定义骨架动效、信息架构重排）：原型锁定值直接作为 S6 验收标准（§7.5–§7.8），更深打磨待 v0.2 真机反馈后再立票。
- **修订 1 延后 v0.3 的 7 项（完整设计见附录 C；v0.2 正文任何位置均不得实施）**：
  - **D-A 建议胶囊**：`suggest_next_steps` 的面板 UI（`SuggestBubbleBar`、推送事件 `deck.suggestions.changed`、RPC `deck.suggestions.dismiss`、每终端建议缓存 `suggestionsByTerminal`、`terminalPromptHints`）；MCP 工具本身保留为紧凑纯文本降级（§6.8），附录 C.1。
  - **D-B Explicit Rule Opt-in**：托管 `AGENTS.md` 区块与 RPC `deck.rules.{status,preview,apply,remove}`、常量 `RULES_V1_SHA256`、Settings / Checks 信息行（含原「仅托管 `AGENTS.md`、`CLAUDE.md`-only 仓库只在 Diff 预览页提示」的边界），附录 C.2。
  - **D-C 桌面通知**：Capability `notifications:show`、设置 `notificationsEnabled`、防刷屏纪律与全部 4 类通知场景（附录 C.3）；兜底由状态栏提示态承接（§7.1）。
  - **D-D 经 `orca.files.saveAs` 导出诊断包**（含 `LogsExportData.content`，附录 C.4）；v0.1 日志导出（`exportPath`）不变。
  - **D-E 从 WorkRoute 恢复会话**：不调用 `agent.resume`，无 `[恢复会话]` 与 `[在同工作区新开会话]`（附录 C.5）。
  - **D-F 撞单告警**：`collision` 字段、30 分钟成对窗口（`1,800,000 ms`）与徽章（附录 C.6）。
  - **D-G 10 s 撤销关闭**：不调用 `terminal.close`，无 `[撤销关闭]`（附录 C.7）。

### 1.4 规范术语速查（真源 `GLOSSARY.md`）

| 规范术语 | 定义（`GLOSSARY.md` 原文语义） | 禁用的同义旧称 |
| --- | --- | --- |
| **Quick Dispatch** | 从工单、地图、技能或检查单击即把已备好的提示词直接送往首选目标并聚焦，不被多步确认弹窗打断 | Prompt injection、one-click inject、fast send |
| **Confirm Dispatch** | 用户需要编辑提示词、选择非默认目标或执行受保护的高影响动作时的显式「先审后发」流程 | T4 modal、delivery wizard |
| **Ticket Worktree** | 为单张工单创建的隔离 Git worktree 与智能体会话，使多张工单可在独立 Orca 工作区并行推进 | Worker branch、task sandbox |
| **WorkRoute** | 工作区中哪些智能体会话与终端正在处理、等待输入、阻塞于或已完成特定工单的实时视图 | Running markers、session list、status bar |
| **Onboarding Card** | 面板内渐进式、自卸载的首次运行引导，直到本地技能、工单后端与工作区初始化全部就绪 | Setup banner、init wizard |
| **Runtime Coordination** | 由 Orca 宿主事件与 Hooks 被动派生的、对活跃智能体会话、工具活动与工单进度的零文件编辑感知 | Auto-hook、background tracking |
| **Explicit Rule Opt-in** | 由用户发起、把精简的 Deck 工作流规则写入项目或用户指令，使手工输入的智能体对话也遵守 Deck 约定。**修订 1：v0.2 不启用**（延后 v0.3 候选，附录 C.2） | Auto-AGENTS injection、silent rules |

全文统一约束：内联破坏性确认条一律称 **inline alertdialog（内联确认条）**，不得与传输层 `T3a` / `T3b` 撞名；Orca Worker 进程内引擎不得称「Sidecar」（仅在上游遗留组件专名 Antigravity Sidecar HTTP/Web 与历史兼容文件名中出现）。

### 1.5 决策来源映射

| 本 Spec 节 | 主要决策票 |
| --- | --- |
| §2 | [确定脱离上游后的自有代码结构与遗留清理边界](https://github.com/mm-zcx/Orca-plugin/issues/5) + ADR-0001 |
| §3 | [设计 Orca 原生桌面联动面与最小权限预算门禁](https://github.com/mm-zcx/Orca-plugin/issues/9)、[实测 Orca 1.4.308 原生能力、权限矩阵与 Hooks 真实语义](https://github.com/mm-zcx/Orca-plugin/issues/4) |
| §4 | [设计 Quick Dispatch、自动切焦与 Ticket Worktree 并发规则](https://github.com/mm-zcx/Orca-plugin/issues/6) |
| §5 | [设计 Onboarding Card 首次上手引导与零摩擦技能安装流程](https://github.com/mm-zcx/Orca-plugin/issues/7) |
| §6 | [设计 Runtime Coordination、实时 WorkRoute 与 Explicit Rule Opt-in 双轨契约](https://github.com/mm-zcx/Orca-plugin/issues/8)（其中 Explicit Rule Opt-in 轨 v0.2 不启用，附录 C.2） |
| §7 | [设计 Orca 原生桌面联动面与最小权限预算门禁](https://github.com/mm-zcx/Orca-plugin/issues/9)、[验证 v0.2 核心交互流（引导卡 / 快发 / 新建需求 / WorkRoute）的窄栏原型](https://github.com/mm-zcx/Orca-plugin/issues/10)、[调研 FeatherHunter 原仓高效交互机制与可借鉴设计](https://github.com/mm-zcx/Orca-plugin/issues/3) |

---

## §2 自有代码架构与构建流水线（脱离上游后）

### 2.1 双层所有权边界

依据 Orca 1.4.309 `plugin-content-hash.js` 实测：`MAX_PLUGIN_FILES = 2000`、`MAX_PLUGIN_TOTAL_BYTES = 52428800`（50 MiB），`DEV_FOLDER_SKIPPED_DIRECTORIES = ['.git', '.orca', 'node_modules']`。v0.1 `vendor/upstream/` 仅源码即 696 文件（`src/` 670 个），不得进入可安装包。因此冻结双层模型：

- **`packages/mattpocock-deck/`**：唯一源码与构建工作区。领域引擎、薄 MCP 代理、React 19 面板、共享契约、YAML 配置、测试与构建脚本全部归此所有；**不再有 `vendor/upstream/`**。
- **`plugins/mattpocock-deck/`**：唯一可安装 Orca 插件运行包。仅含 `orca-plugin.json`、Orca Worker 胶水层 `src/`、编译产物 `bundle/` 与 `panel/`、27 个双语技能资产 `skills/` + `skills-zh/`。**严禁放入源码树或 `node_modules`**。

### 2.2 目标目录结构（精确）

```text
packages/mattpocock-deck/
├── package.json                        # 仅真实运行时与构建依赖（移除 @modelcontextprotocol/ext-apps）
├── tsconfig.json
├── skills-source.json                  # 独立 27 技能资产清单（取代 UPSTREAM.json 的技能摘要）
├── config/                             # copy/*.yaml、prompts/*.yaml、intervals/languages/timeouts/ttl.yaml
├── scripts/
│   ├── build.mjs                       # 统一构建入口（--target core,mcp,panel | --all | --metafile-dir <dir>），内置体积预算门禁
│   ├── build-panel.mjs                 # 面板单文件 IIFE 构建 + 零外链 / 零 chunk 门禁（由 build.mjs --target panel 调用）
│   ├── gen-config.mjs                  # 合并 4 个 YAML 配置生成器（locale / prompt / time / md-format）；顶部 OUTPUTS 表逐项列出 6 个生成文件
│   ├── gen-contract.mjs                # 由 src/shared/api-contract/index.ts 生成插件侧 deck-contract.d.ts + protocol.ts
│   ├── inspect-gate.mjs                # inspect:deck 门禁脚本（≤300 files / ≤10 MiB、技能资产、逐产物预算）
│   ├── skills-manifest.mjs             # 27 技能校验与导入（--verify / --import <dir> / --rehash）
│   ├── ts-hook.mts                     # 自有 Node 测试 TS 加载钩子
│   └── lib/                            # copy-config.mts、prompt-config.mts、md-format-config.mts、time-config-expr.mts、web-bundle.mts、gates.mjs（FORBIDDEN_LITERALS 禁止字面量门禁）
├── src/
│   ├── engine/                         # 一等自有后端引擎（取代 src/core-entry.ts + vendor/upstream/src/{server,host,deck,tracker,refresh,workspace-snapshot}）
│   │   ├── index.ts                    # bundle/core.mjs 唯一入口（导出 createDeckCoreRuntime、createWorkerSessionId、WEB_ROUTES、apiErr / apiOk / isApiErrorCode / isWriteDeckTool）
│   │   ├── assembly.ts                 # 静态装配点：createSidecarAssembly({ dataDir, snapshotRootDir, planCursorDir }) 显式注入
│   │   ├── runtime-check.ts
│   │   ├── ipc-server.ts               # 仅 127.0.0.1 内部 IPC（唯一从 server/http 提升的文件）
│   │   ├── ports/                      # 原生 Node 宿主端口（env / fs / process / skills / timer）
│   │   ├── services/                   # health / workspace / snapshot / tickets / checks-skills / settings-logs / shell
│   │   ├── host/                       # bootstrap、configStore、handoffClaim、issuePage、mapBody、mapTickets、notifications、publishFlow、sessionLifecycle、skillDoc、skillProbe、snapshotEnvelope、ticketGrouping、workspaceKey、workspaceLabelColors、platform/*
│   │   ├── deck/                       # 11 个 MCP 工具实现 + WorkRoute 账本 / 读出 / 脱敏 + plan-cursor（原生 dataDir 注入）
│   │   ├── tracker/                    # 4 后端追踪器（GitHub / GitLab / Gitea / 本地 Markdown）
│   │   ├── refresh/                    # 出站配额账本、刷新闸门、snapshot-library-handles（模块级 setSnapshotLibraryRootDir，由装配点按自身 dataDir 设置，dispose 不撤回）
│   │   └── workspace-snapshot/         # SQLite 快照持久化与投影
│   ├── mcp/                            # 无状态薄 MCP stdio 代理（server.ts、ipc-client.ts、workspace-resolver.ts；原 index.ts 为死桶文件，S1 已删除）
│   ├── panel/                          # 一等自有 React 19 + 原生 CSS 面板
│   │   ├── main.tsx                    # 直接挂载 OrcaPanelApp（无 withOrcaDelivery / withSkillInstall / sidecarApi 包装）
│   │   ├── rpc/                        # OrcaRpcClient（orca.plugin.request + 48 KiB 双向分片 rpc-chunk.ts）+ DeckApiClient（业务 API 客户端），取代 FetchLike
│   │   ├── bridge/                     # PanelHost 接口、OrcaPanelHost（主题 host-theme.ts、事件、navigator.userActivation 守卫的 openExternal）、orca-frame.ts
│   │   ├── shell/                      # AppShell、shell-parts、i18n、uri-utils、feature-props、delivery-modal、delivery-outcome（纯决策逻辑）；S6 在此新增顶栏高频胶囊条（capFold 折叠机）、OnboardingCard、WorkRouteDrawer、EntryChooserModal、QuickSkillFloat
│   │   ├── features/                   # board / map-v2 / skills（含 skill-install.tsx）/ checks / settings 五个业务视图；S6 在此新增新建需求内联双卡
│   │   ├── state/                      # store / snapshot-merge / sync-controller / visibility / shared-prefs（仅监听 document.hidden + ResizeObserver）
│   │   ├── shared/                     # DetailShell / CardMoreMenu / safe-markdown / css.d.ts；S6 在此新增 ConfirmDispatchSheet / SkillInstallSection
│   │   ├── styles/                     # 单一 --orca-* 令牌桥接体系 + --ms-* 派生令牌 + 组件样式（base / tokens / board / checks-settings / map-v2 / narrow-pane / pixel-cards / skills / orca 共 9 个 CSS）
│   │   └── generated/                  # 构建期生成（.gitignore）：locale-data.ts、prompt-data.ts
│   └── shared/                         # 跨层纯类型与工具（S1 后共 40 个文件）
│       ├── api-contract/               # 自有 RPC / IPC 契约真源
│       ├── config-store/ doc-layout/ issue-file/ label-color/ time-config/   # 各含 README.md 与 src/（time-config 另含生成的 values.d.ts）
│       ├── command-cleanup/            # 规划命令清洗（README + src/command-cleanup.ts）
│       ├── tracker/                    # guide-steps（ONBOARDING_STEPS 单一真源）、check-catalog-views、backendWritePermissions、chain-{evaluate,types,validate}、check-catalog-dirs、list-dedupe、shape
│       ├── matt-skills.ts              # 27 技能目录与 3 链技能定义
│       ├── plugin-data-dir.ts          # 3 级 Orca 推导：显式参数 → ORCA_MPD_DATA_DIR → ~/.orca/mattpocock-deck
│       └── op-id.ts、session-cwd.ts、skill-probe-channels.ts、snapshot-row-fields.ts、log-event-list.ts、workspaceKey.ts   # 连同 command-cleanup/、tracker/ 7 个、time-config/ 3 个，共 17 个原目标树未列但被引擎或面板导入的文件
└── tests/                              # 面板 SSR 与浏览器冒烟测试（browser-harness.mjs）、delivery-outcome / panel-bootstrap / panel-host / orca-rpc-client / ssr-states / upstream-models 测试、skills-manifest 与 inspect-gate 脚本测试；引擎与契约测试在 plugins/mattpocock-deck/src/__tests__/（经 orca plugin test）

plugins/mattpocock-deck/                # 精简可安装 Orca 插件包
├── orca-plugin.json
├── package.json
├── LICENSE                             # 自有 MIT + 上游派生 MIT 归属声明（删除 vendor/upstream/LICENSE 时不得丢失）
├── README.md
├── tsconfig.json
├── src/
│   ├── worker.ts                       # Worker 生命周期、命令 / 事件 / Hooks 注册
│   ├── rpc-router.ts                   # 面板 RPC 路由（桌面动作、Quick Dispatch、WorkRoute、分片）
│   ├── delivery.ts                     # Quick Dispatch / Confirm Dispatch / Ticket Worktree 执行层（含 classifyPrompt、DTR、状态机）
│   ├── orca-cli.ts                     # （S4 新增）T3b 本地 CLI 路径解析（缓存 10 min、Windows .cmd 护栏），独立实现
│   ├── work-route-runtime.ts           # （S3 新增）Runtime Coordination：四源融合引擎
│   ├── desktop-actions.ts              # （S4 新增）editor.open 白名单校验 + terminal.focus / workspace.open + 状态栏提示态
│   ├── status-bar.ts                   # 双状态栏格式化与同步
│   ├── workspace-sync.ts               # Orca 工作区同步与 host-workspace.json 持久化
│   ├── skill-installer.ts              # 本机技能安全安装器（4 目标 / 5 级探测 / .matt-deck-skills.json）
│   ├── mcp-sync.ts                     # 同步 bundle/mcp-server.mjs 至 dataDir
│   ├── rpc-chunk.ts                    # 48 KiB 双向分片（应对 64 KiB 桥接上限）
│   ├── atomic-fs.ts
│   ├── core-facade.ts                  # bundle/core.mjs 强类型门面
│   ├── deck-contract.d.ts              # 由 gen-contract.mjs 生成（重命名自 upstream-contract.d.ts）
│   ├── protocol.ts                     # 由 gen-contract.mjs 生成（declare module 'orca'）
│   ├── orca-types.ts
│   └── __tests__/                      # orca plugin test 套件
├── bundle/   { core.mjs, mcp-server.mjs }
├── panel/    { index.html, app.js, app.css }
├── skills/                             # 27 英文技能 + LICENSE + README.md + VERSION（v1.3.2）
└── skills-zh/                          # 27 中文技能 + GLOSSARY.md + README.md
```

引擎运行约束：Worker 进程内直调 `core.mjs`；**严禁**起 Web 端口、引用 `sidecar_sdk`、注册 `SIG*` 信号处理器；内部 IPC 仅监听 `127.0.0.1`。

S1 实施后（2026-12-15，隔离副本验证）上树已与 `packages/mattpocock-deck/` 和 `plugins/mattpocock-deck/` 的现有部分一致；标注 S3 / S4 / S6 新增的文件尚未存在，逐路径的 S1 状态见 §2.3。注入方式：`createSidecarAssembly({ dataDir, snapshotRootDir, planCursorDir })` 显式接受三项；快照根目录是模块级设置（`setSnapshotLibraryRootDir`），由每个装配点按自己的 `dataDir` 设置；`planCursorDir` 接收的是已哈希的宿主目录（`<dataDir>/deck-plans/<sha256(cwd)[:16]>/`）。

### 2.3 v0.1 遗留清零清单（逐路径判定）

| 类别 | 清理目标 | 处置 | 替代方式 | S1 状态（2026-12-15） |
| --- | --- | --- | --- | --- |
| 上游同步脚手架 | `packages/mattpocock-deck/UPSTREAM.json`、`scripts/sync-upstream.mjs`、`vendor/upstream/`（含其 `package.json`） | 整目录删除 | 技能校验由 `skills-manifest.mjs` + `skills-source.json` 接管；MIT 归属保留在 `plugins/mattpocock-deck/LICENSE` 与 `plugins/mattpocock-deck/skills/LICENSE` | 已完成：三者均已删除，`skills:verify` 通过 |
| Antigravity Sidecar HTTP/Web 服务死代码 | `server/sidecar-main.ts`、`sidecar-sdk.d.ts`、`server/index.ts`、`http/{static-web,web-routes}.ts`、`http/index.ts` | 删除（不提升） | 仅提升 `ipc-server.ts`；会话启动走 `agent.launch` / `workspace.create`，外链走面板 `orca.shell.openExternal` | 已完成：仅 `engine/ipc-server.ts` 存活；产物中 `sidecar_sdk` / `SIG*` 处理器 = 0 |
| Antigravity Language Server 与目录选择器 | `services/shell-service.ts` 的 `startConversation`（`ANTIGRAVITY_LS_ADDRESS`、`ANTIGRAVITY_CSRF_TOKEN`、`x-antigravity-csrf-token`）、`pickDirectory`、系统浏览器 `openExternal` 兜底；`host/pickerShell.ts` | 裁剪删除 | 工作区来自 `workspace.list`；本地文件走 `deck.desktop.openFile`（§7.4） | 已完成：`pickerShell` / `SidecarPickerOps` 删除，无注入开启器时 `openExternal` 答 `backend_unsupported`；`deck.shell.openPath` 暂保留 v0.1 行为，S5 以 `deck.desktop.openFile` 替代 |
| 旧宿主残留字面量与路径回退 | `'antigravity-session'`（`mcp/server.ts:643`、`core-entry.ts:165`）；Antigravity 文案（`ipc-client.ts:355`、`server.ts:201,462`、`workspace-resolver.ts:194`）；`ANTIGRAVITY_*` 与 `.gemini/antigravity` 回退（`plugin-data-dir.ts`）；`web/inline/{status-bar,suggest-bubble}`（`com.google.antigravity/ui`）；`<home>/.dsh/mattskillsdeck/work-path/`；`.dsh-mattskillsdeck-cache/deck-plans`；8 个 `deck_*` 工具描述与 `config/copy/*.yaml` 中的 DSH 话术 | 删除 / 清洗 | 三级 Orca 会话身份链（§6.6）；Orca 中英文案；3 级 `dataDir` 推导；账本迁至 `<dataDir>/work-route/`；`planCursorDir = <dataDir>/deck-plans`；工具描述统一为 `Orca MattPocock Deck 插件`、注册名 `orca-mattpocock-deck-tools` | 部分完成：`'antigravity-session'` 已换为进程唯一 ID（仅身份链 Level 3，§6.6）；`ANTIGRAVITY_*` / `.gemini/antigravity` 回退、DSH 话术与 `DSH harness` 已清洗；8 个工具描述已改为 `Orca MattPocock Deck 插件`；`dataDir` 回退已为 `~/.orca/mattpocock-deck`；`planCursorDir` 显式注入已落地。**留给后续切片**：MCP 握手名（现为 `mattpocock-skills-deck`）与 `cwd` schema 文案「Antigravity 工作区」（`mcp/server.ts:194,338`）归 S3；`.gemini/config/plugins/mattpocock-skills-deck/skills` 技能候选路径（`engine/host/skillDoc.ts`、`engine/host/bootstrap.ts`、`engine/ports/skills-port.ts`）归 S5；账本迁移归 S3，旧缓存一次性迁移归 S2 |
| Antigravity 内联 UI 资源与专属 `_meta` | `ui://matt-skills-deck/suggest.html`、`ui://matt-skills-deck/status.html`、MCP `resources` 能力声明、`@modelcontextprotocol/ext-apps`、工具 `deck_status_bar` / `deck_status_refresh` / `deck_status_prefs` | 删除 | MCP Resources `2 → 0`、工具 `14 → 11`（§6.7）；`suggest_next_steps` 纯文本降级（§6.8；面板胶囊已延后 v0.3，附录 C.1） | 部分完成：Resources `2 → 0`、`resources` 能力声明与 4 个工具的 `_meta` 已移除，`@modelcontextprotocol/ext-apps` 已从依赖删除（工具仍 14 个）；工具 `14 → 11` 归 S3 |
| 死分包加载器 | `web/shell/tab-loader.ts`（`loadClassicTabChunk`、`__MSD_CLASSIC_CHUNKS__`、`__MSD_TABS__`、`/assets/chunks/tab-${tabId}.js`） | 删除（不提升） | 单一经典 IIFE，所有页签静态导入；`MAX_DEAD_CHUNK_LITERALS` 由 `1` 收紧为 `0` | 已完成：`/assets/chunks/` 字面量 = 0，`build-panel.mjs` 的面板禁止字面量门禁已开启 |
| 编译期 shim 与全局单测钩子劫持 | `src/shims/plan-cursor.ts` + `build.mjs` `createOrcaCoreShimsPlugin`；`core-entry.ts` 对 `setSnapshotLibraryOpenerForTest` / `library.openSnapshot` 的模块级劫持；`worker.ts` 的 `keepRedirects` 补丁 | 删除并改为原生注入 | `src/engine/assembly.ts` 显式接受 `{ dataDir, snapshotRootDir, planCursorDir }` | 已完成：`src/shims/` 与 `core-entry.ts` 已删除，`createSidecarAssembly` 显式注入（见 §2.2 注入说明），`worker.ts` 去 `keepRedirects` |
| 外部 monkey-patch 面板适配壳 | `web/main.tsx`、`theme-probe.ts`、`sidecar-host.ts`；`src/panel/{rpc-fetch.ts, sidecar-api.ts}`；`createAlwaysFocusedDocument`、`createResizeOnlyWindow`、`withOrcaDelivery`、`withSkillInstall`、`featureOverrides`；`orca.css` 的 `[data-testid="pick-dir-btn"] { display: none }`；`build-panel.mjs` 的 `keepQuotedSelector` | 删除并重构为直连 | 自有 `OrcaRpcClient`、`OrcaPanelHost` 与原生组件；消除 `FetchLike` 假 HTTP 往返、DOM 焦点伪造与 CSS 隐藏 | 已完成：`main.tsx` 直接挂载，`FetchLike` / `withOrcaDelivery` / `withSkillInstall` / `rpc-fetch.ts` / `sidecar-api.ts` 全部删除 |
| 历史契约命名 | `plugins/mattpocock-deck/src/upstream-contract.d.ts`；`api-contract` 中 3 条死 Web 路由 `shell.pickDirectory` / `shell.openExternal` / `shell.startConversation` | 重命名 / 删减 | `deck-contract.d.ts`；Web 路由 `38 → 35`；IPC 路由 `4 → 2`（§6.7） | 部分完成：`deck-contract.d.ts` 已由 `gen-contract.mjs` 生成；4 条 `shell.*` Web 路由仍在契约中（`shellOpenPath` / `shellPickDirectory` / `shellOpenExternal` / `shellStartConversation`，其中 2 条从未注册），S3 删 3 条 → 35，`deck.shell.openPath` 由 S5 替代；IPC 路由 `4 → 2` 归 S3 |
| 搬迁期死文件 | 提升至 `src/engine/` 后的不可达模块 | `esbuild --metafile` 扫描清零 | 以 `core.mjs` / `mcp-server.mjs` / `app.js` 三份 metafile 列出零引用文件并删除 | 部分完成：三份 `--metafile-dir` 扫描已跑，面板侧零引用文件已删；引擎内仍有 45 个从 `core.mjs` 不可达的文件（如 `src/engine/tracker/rooms/github/**`、`src/engine/deck/rules/index.ts`）留给后续切片清理 |
| 依赖已废弃面的测试 | `worker.smoke.test.ts:451` 与 `workspace-sync.test.ts:1021`（引用 `deck_status_bar`）、`rpc-router.test.ts`（`DECK_RPC_HANDLER_COUNT = 44`）、`tests/{rpc-fetch,sidecar-api,upstream-models,ssr-states}.test.mts`（经 `vendor/upstream/scripts/ts-hook.mts` 加载） | 更新 / 迁移 | 断言随 §6.7 契约重算；面板测试改经 `scripts/ts-hook.mts`；根 `package.json` 的 `test:deck:panel` 同步改路径 | 已完成：面板测试经自有 `scripts/ts-hook.mts` 加载（`rpc-fetch` / `sidecar-api` 测试删除，新增 `orca-rpc-client` / `panel-host` / `panel-bootstrap` / `delivery-outcome` 测试）；`deck_status_bar` 相关断言与 `DECK_RPC_HANDLER_COUNT` 随 S3 重算 |

**必须保留、不得清理的兼容解析锚**：存量仓库工单正文中已落盘的 `<!-- DSH-IDEMPOTENCY-KEY: ... -->`、`DSH-ISSUE-KIND`、`DSH-FORMAT`、`DSH-PARENT`、`DSH-CREATED`、`DSH-LABELS`（解析点 `original-words.ts:45`、`minimal-spec.ts:134`、`map-plan-readback.ts:103`、`issue-patch-status.ts:7,29,104`）。构建门禁的负向正则不得误伤这些解析器。

**产物负向门禁**：`core.mjs`、`mcp-server.mjs`、`app.js` 三份产物中以下 7 个字面量出现次数必须为 `0`：`antigravity-session`、`ANTIGRAVITY_`、`com.google.antigravity`、`.gemini/antigravity`、`ui://matt-skills-deck`、`dsh-mattpocock-skills-deck`、`DSH harness`。该门禁在 S1 已实现为 `scripts/lib/gates.mjs` 的 `FORBIDDEN_LITERALS`（上述 7 项）与 `PANEL_FORBIDDEN_LITERALS`（`/assets/chunks/`），2026-12-15 实测三份产物计数均为 `0`。

### 2.4 构建与校验命令流水线（职责单一的命令；S1 后根 `package.json` 共 16 个脚本）

| 命令 | 底层脚本 | 输入 → 输出 | 强制门禁 |
| --- | --- | --- | --- |
| `gen:config` | `scripts/gen-config.mjs` | `config/**/*.yaml` → 6 个生成文件（顶部 `OUTPUTS` 表：`src/shared/time-config/src/values.ts`、`src/shared/time-config/values.d.ts`、`src/engine/tracker/rooms/markdown/format/{original-skills.yaml, generated.ts}`、`src/panel/generated/{locale-data.ts, prompt-data.ts}`；均 gitignored，紧邻其导入方） | YAML Schema 校验失败即中断 |
| `gen:contract` / `gen:contract --check` | `scripts/gen-contract.mjs` | `src/shared/api-contract/index.ts` → `plugins/mattpocock-deck/src/{deck-contract.d.ts, protocol.ts}` | `PluginRequests` 与自有契约 + v0.2 新增 RPC 1:1 覆盖；CI 跑 `--check` 零漂移 |
| `build:core` | `scripts/build.mjs --target core` | `src/engine/index.ts` → `plugins/mattpocock-deck/bundle/core.mjs` | `node --check`；metafile 导出含 `createDeckCoreRuntime` / `createWorkerSessionId` / `WEB_ROUTES`；禁 `sidecar_sdk`、`SIG*` 处理器、`@modelcontextprotocol/ext-apps`；7 个禁止字面量 = 0；`≤ 3.5 MiB` |
| `build:mcp` | `scripts/build.mjs --target mcp` | `src/mcp/server.ts` → `plugins/mattpocock-deck/bundle/mcp-server.mjs` | `minify: true`；`node --check`；校验导出 `runThinMcpCli` 与 `createThinMcpServer`；禁止字面量 = 0；`≤ 350 KiB` |
| `build:panel` | `scripts/build.mjs --target panel`（内部调用 `scripts/build-panel.mjs`） | `src/panel/main.tsx` → `plugins/mattpocock-deck/panel/{index.html, app.js, app.css}` | 单文件 IIFE；`node --check`；**0** 顶层 `import/export`、**0** 动态 `import()`、**0** `/assets/chunks/`、**0** `__MSD_CLASSIC_CHUNKS__`、**0** `preload.js`；`app.js ≤ 2.5 MiB`、`app.css ≤ 120 KiB`、`index.html ≤ 6 KiB` |
| `skills:verify` | `scripts/skills-manifest.mjs --verify` | `plugins/mattpocock-deck/{skills, skills-zh}/` vs `skills-source.json` | 27 EN + 27 ZH 完整同名目录、零符号链接、`VERSION` 一致、SHA-256 精确匹配、`matt-skills.ts` 1:1 对齐 |
| `validate` | `scripts/validate-all.mjs`（逐目标 `orca plugin validate`，含 `orca-catalog.json`） | `plugins/*`、`orca-catalog.json` | `valid: true, errors: []`；无 worker / panel 运行面错配告警 |
| `inspect:deck` | `scripts/inspect-gate.mjs` | `plugins/mattpocock-deck/` | `≤300 files / ≤10.0 MiB`；`skills/ + skills-zh/ ≤200 files / ≤2.0 MiB`；逐产物预算复核（§2.5） |
| `test:deck` / `test:deck:panel` / `test:deck:scripts` | `orca plugin test plugins/mattpocock-deck`；`node --import ./scripts/ts-hook.mts --test tests/*.test.mts`（在 `packages/mattpocock-deck` 下）；`node --test tests/{skills-manifest,inspect-gate}.test.mjs` | 插件 / 面板 / 脚本测试 | 全绿（§10 L2） |

根 `package.json` 脚本（S1 已落地，共 16 个）：`validate`（`node scripts/validate-all.mjs`）、`validate:catalog`（`orca plugin validate orca-catalog.json`）、`test`（`test:tar` + `test:deck`）、`test:tar`、`test:deck`（`orca plugin test plugins/mattpocock-deck`）、`test:deck:panel`（`sh -c 'cd packages/mattpocock-deck && node --import ./scripts/ts-hook.mts --test tests/*.test.mts'`）、`test:deck:scripts`（`node --test packages/mattpocock-deck/tests/skills-manifest.test.mjs packages/mattpocock-deck/tests/inspect-gate.test.mjs`）、`inspect:deck`（`node packages/mattpocock-deck/scripts/inspect-gate.mjs`）、`check`（`orca plugin check plugins/team-agent-router`）、`build:deck`（`build.mjs --all`）、`build:core` / `build:mcp` / `build:panel`（`build.mjs --target core|mcp|panel`）、`gen:config`、`gen:contract`、`skills:verify`。

### 2.5 包体与产物体积硬预算（同步回写 `build.mjs` / `build-panel.mjs` / `inspect:deck`）

| 产物 / 指标 | v0.1.0 实测 | S1 实测（2026-12-15） | v0.2 硬预算门禁 | Orca 硬限 |
| --- | --- | --- | --- | --- |
| `plugins/mattpocock-deck/` 总文件数 | `171` files | `171` files | **≤ 300 files** | `2,000`（`MAX_PLUGIN_FILES`） |
| `plugins/mattpocock-deck/` 总字节数 | `5.75 MiB`（`6,031,275 B`） | `6,000,758 B` | **≤ 10.0 MiB** | `50.0 MiB`（`MAX_PLUGIN_TOTAL_BYTES`） |
| `bundle/core.mjs` | `3.04 MiB`（`3,192,893 B`） | `3,163,912 B` | **≤ 3.5 MiB**（未压缩；`MAX_CORE_BYTES = 3,670,016 B`） | — |
| `bundle/mcp-server.mjs` | `301.7 KiB`（`308,932 B`） | `306,005 B` | **≤ 350 KiB**（已压缩；`MAX_MCP_SERVER_BYTES = 358,400 B`） | — |
| `panel/app.js` | `1.44 MiB`（`1,509,466 B`） | `1,469,981 B` | **≤ 2.5 MiB**（未压缩） | — |
| `panel/app.css` | `69.2 KiB`（`70,825 B`） | `70,670 B` | **≤ 120 KiB** | — |
| `panel/index.html` | `4.3 KiB`（`4,357 B`） | `4,357 B` | **≤ 6 KiB** | — |
| `skills/` + `skills-zh/` | `83 + 52 = 135` files（~808 KiB） | `83 + 52 = 135` files | **≤ 200 files / ≤ 2.0 MiB** | — |
| `/assets/chunks/` 字面量 | 1 | `0` | **0** | — |

实施要求（`AUD-13`，S1 已回写）：`build.mjs` 常数已改为 `core.mjs 3.5 MiB` / `mcp-server.mjs 350 KiB`，`build-panel.mjs` 已改为 `app.js 2.5 MiB` / `app.css 120 KiB` / `index.html 6 KiB`（达到上限即构建失败）；`inspect:deck`（`scripts/inspect-gate.mjs`）强校验 `≤ 300 files`、`≤ 10.0 MiB`、技能资产 `≤ 200 files / ≤ 2.0 MiB` 与逐产物预算；`orca-plugin.json` 的 `engines.orca` 已为 `">=1.4.308"`。

### 2.6 独立 `skills-source.json` + `skills-manifest.mjs`

`packages/mattpocock-deck/skills-source.json` 结构（零外部依赖）：

```json
{
  "schemaVersion": 1,
  "upstreamRepo": "https://github.com/mattpocock/skills",
  "version": "v1.3.2",
  "updatedAt": "2026-12-14",
  "expectedSkillCount": 27,
  "trees": {
    "en": {
      "dir": "plugins/mattpocock-deck/skills",
      "metaFiles": ["LICENSE", "README.md", "VERSION"],
      "fileCount": 83,
      "treeSha256": "<sha256>",
      "skills": { "ask-matt": { "fileCount": 1, "sha256": "<sha256>" } }
    },
    "zh": {
      "dir": "plugins/mattpocock-deck/skills-zh",
      "metaFiles": ["GLOSSARY.md", "README.md"],
      "fileCount": 52,
      "treeSha256": "<sha256>",
      "skills": { "ask-matt": { "fileCount": 1, "sha256": "<sha256>" } }
    }
  },
  "combinedSha256": "<sha256>"
}
```

`skills-manifest.mjs` 三种运维流：

1. **CI / 发布门禁 `--verify`**：两侧技能目录集合完全一致且恰为 `expectedSkillCount`（27）个合法目录名（`/^[a-z0-9][a-z0-9-]{0,63}$/`），每个目录含普通文件 `SKILL.md`；拒绝任何符号链接或非常规文件；`skills/VERSION` 与 `skills-source.json#version` 精确相等；逐技能与整树 SHA-256 精确匹配（漂移时输出 `missing` / `extra` / `modified <lang>/<skill>` 并非零码退出）；交叉校验 `src/shared/matt-skills.ts` 的 27 技能名 1:1 吻合。
2. **人工升级 `--import <dir> [--lang en|zh|both] [--version <tag>]`**：仅从操作者本地已审查目录读取（构建与 CI 永不访问外网）；逐文件比对拷贝、裁剪已删除旧文件、清理空目录并回写摘要与版本。
3. **本仓修订中文译文 `--rehash`**：通过结构与零符号链接校验后重算 `skills-source.json`。

解耦边界：升级技能文案或修订中文译文只变更 `plugins/mattpocock-deck/skills*` 与 `skills-source.json`，零引擎 / 面板源码改动（仅当上游增删技能数量时 `--verify` 提示同步 `matt-skills.ts`）。

S1 状态（2026-12-15）：`skills-source.json` 与 `skills-manifest.mjs` 三种运维流已落地，`skills:verify` 通过；`SKILLS_DATA` 已指向自有 `src/shared/matt-skills.ts`（无 `vendor/upstream` 回退）。

---

## §3 插件清单（`orca-plugin.json` v0.2.0）与最小权限 / Hook 门禁

### 3.1 Manifest 身份

| 字段 | 值 |
| --- | --- |
| `manifestVersion` | `2` |
| `id` / `name` | `"mattpocock-deck"` / `"Orca MattPocock Deck"` |
| `version` | `"0.2.0"` |
| `engines.orca` | `">=1.4.308"`（Host API `1.10`） |
| `execution` / `pluginApi` / `main` | `"trusted-worker"` / `1` / `"src/worker.ts"` |
| `contributes.panels` | 1 项：`{ id: "deck", title: "MattPocock Deck", icon: "layers", entry: "panel/index.html", ui: "html", whenHidden: "keep" }` |
| `contributes.mcpServers` | 1 项：`name: "mattpocock-deck"`（§3.10） |
| `contributes.capabilities` | 精确 7 项（§3.2） |
| `contributes.hooks` | 精确 1 项（§3.5） |
| `contributes.events` | 精确 4 项（§3.6） |
| `contributes.settings` | 精确 5 项（§3.7） |
| `contributes.statusBarItems` | 精确 2 项（§3.8） |
| `contributes.commands` | 精确 6 项（§3.9） |

修订 1 前的 Manifest（6 键 settings + mcpServers + 2 hooks）已在 Orca `1.4.309` 以 `orca plugin validate --json` 实测 `valid: true, errors: []`；修订 1 后的 Manifest（5 键 settings + mcpServers + 1 hook + 7 Capabilities）由 S2 重新实测并记录同一结论（§9 S2 DoD）。

### 3.2 批准的 Capabilities（精确 7 项，全部逐字取自 Orca 15 项封闭枚举）

| # | `kind` | 状态 | 绑定的 Host API / 事件 | 拒绝项与护栏 |
| --- | --- | --- | --- | --- |
| 1 | `workspace:read` | 保留 v0.1 | `workspace.readContext`、`workspace.list`、`project.list`、`terminal.list`、`workspace.{changed,created,removed}` | 只读工作区元数据与终端标题；**零 `terminal:read`**（不读屏） |
| 2 | `workspace:write` | v0.2 新增 | `terminal.focus`、`workspace.open`、`editor.open`（工作区相对路径白名单）、`workspace.rename` | **代码门禁禁调 `commands.run` 与 `project.setHidden`**；`editor.open` 仅限 §7.4 白名单 |
| 3 | `workspace:create` | v0.2 新增 | `workspace.create`（带 `agent` 时动态叠加 `agent:launch`；`open: true` 无需 `workspace:write`） | 仅用户显式点击触发，绝不后台静默建仓；拒绝 folder 项目 |
| 4 | `agent:read` | v0.2 新增 | `agents.list({ workspaceId })`、`agent.status.changed` | 仅结构化 Agent 状态元数据；**零 `history:read`**（不调用 `agent.listSessions`、不读对话正文） |
| 5 | `agent:launch` | 保留 v0.1 | `agent.launch`、`workspace.create({ agent })`（`agent.resume` v0.2 不启用，附录 C.5） | 仅用户显式派发时触发；提示词 ≤4,096 字 |
| 6 | `terminal:send` | 保留 v0.1 | `terminal.sendText`（单行 / 聚焦工作区）；本 capability 在 v0.2 **仅覆盖该 API**（`terminal.close` v0.2 不启用，附录 C.7） | 严禁多行裸写（§4.2 T3a 条件） |
| 7 | `settings:own` | 保留 v0.1 | `settings.get` / `settings.set`（声明 `contributes.settings` 时 Manifest 强制要求） | 仅访问本插件自有 5 键命名空间；**零 `storage:own`** |

**v0.2 不申请（枚举内合法，延后 v0.3 评估）**：`notifications:show`——桌面通知整体随 D-C 延后（附录 C.3）；原由通知承担的导航兜底与直接命令异常反馈改由状态栏提示态承接（§7.1、§7.2）。

**明确拒绝（7 项枚举内，v0.2 零申请）**：`history:read`（`agent.listSessions` 暴露全机历史会话标题；`agent.resume` 实测仅需 `agent:launch`，其调用随 D-E 延后 v0.3，v0.2 不启用，附录 C.5）、`storage:own`（已有 `trusted-worker` 私有 `dataDir` + `settings:own`）、`terminal:read`（可读 2,000 行原始终端屏，零需求）、`secrets:own`（认证完全委托本机 `gh` / `glab` / `tea` CLI，不保存凭证）、`appearance:write`（仅被动消费宿主 `--orca-*` 令牌）、`automation:read`、`automation:write`（高危且不在范围）。

**禁止臆造名（写入即校验失败）**：`agent:resume`、`editor:open`、`terminal:focus`、`commands:run`（实际由 `agent:launch` / `workspace:write` 管控）、`shell:openExternal`、`files:saveAs`（零权限，`capability: null`）、`filesystem:*`、`git:*`、`network:*`。

**零权限面板 / Worker API（不进入 `capabilities`）**：`orca.shell.openExternal`（仅 `https:` / `http:`、≤4,096 字、同步用户手势）、`statusBar.update`（Worker 侧零权限）。`orca.files.saveAs` v0.2 不启用（附录 C.4）。

### 3.3 权限门禁不变量

- Manifest `contributes.capabilities` 恰为上述 7 项；任何新增必须重走权限预算门禁审查，不得在切片实施中「顺手」追加。
- Worker 侧禁止调用 `commands.run`（含 `sidebar.right.toggle` 盲切换）与 `host-admin` 类 RPC（`plugins.open`）；禁止在 Worker 中调用 `orca plugin open` 等越权 CLI 绕过面板 / UI 契约。**唯一例外**为 T3b 受控本地中继 `orca terminal send --terminal <id> --text <prompt> --enter --json`（§4.3，`AUD-02`）。
- `editor.open` 只在 Worker 运行面调用，且必须命中 §7.4 白名单；`shell.openExternal` 只在面板运行面调用（Worker 调用必报 `not_permitted`；`files.saveAs` v0.2 不启用，附录 C.4）。

### 3.4 关键 Host API 签名（逐字核对 Host API 1.10 类型）

- `terminal.sendText(params: { terminalId, text, enter? })`：原始写 PTY、硬限 `4,096` 字、仅限当前聚焦工作区；**不存在**原生 bracketed-paste / `agentPrompt` 接口。
- `terminal.focus({ terminalId })` → `{ focused: true | false }`；错误码 `unavailable`（headless / `renderer_unavailable`）、`action_failed`（`terminal_exited` / `terminal_not_found`）。
- `agent.resume(params: { workspaceId: string; agent: <26 项字面量联合>; sessionId: string })` → `{ terminalId: string; started: boolean }`，仅需 `agent:launch`——签名仅供附录 C.5 的延后设计参考，v0.2 不启用。
- `agents.list({ workspaceId })` 与 `agent.status.changed` 字段：`sessionId`、`terminalId`、`title`、`task?.title`、`state`、`stateStartedAt`、`paneKey`、`workspaceListId`、`mainAgent.{state, outcome, stateStartedAt}`。
- `workspace.created` 事件携带 `{ workspaceId, workspaceListId?, kind, path, branch }`（较 Hook 多出规范 `workspaceListId`，且已由 `workspace:read` 覆盖）。
- `workspace.create(params: { projectId, name, baseBranch?, agent, prompt, setup?, open })`；未决 setup 脚本报 `action_failed: "this project's setup script needs a decision; pass setup: 'skip' or create it in Orca"`。
- `orca.shell.openExternal(url)`：仅 `panel | editor` 运行面、`capability: null`、需 `userActivation`（`orca.files.saveAs({ suggestedName, mimeType, data })` 同一运行面约束，v0.2 不启用，附录 C.4）。

### 3.5 Hooks（精确 1 项，零额外 Capability，严格纯度与延后出队契约）

Manifest：`[ { "event": "agent.tool.after", "onError": "pass" } ]`。

| Hook `event` | `onError` | 同步回调内唯一允许的操作 | 异步出队（回调返回后执行） | 性能预算 |
| --- | --- | --- | --- | --- |
| `agent.tool.after` | `"pass"` | Observe-only；O(1) 规范名过滤（剥离可选 `mcp__<server>__` 前缀），仅匹配 `deck_*`：写工具（`deck_issue_report` 与其余 4 个写工具）的完成信号连同 `event.terminalId` 入内存队列后立即返回；读工具仅刷新 `lastDeckTouchAt` | 在内存绑定 `terminalId↔ticketKey`（`deck_issue_report` 命中时立即生效，其余写工具经异步 `bind` 补录）、刷新 `lastActivityAt`、节流 `≥500 ms` 的 `panels.post('deck.workroute.changed')` | 目标 `<5 ms` / 硬限 `<50 ms`；**严禁磁盘 / 网络 / Host RPC** |

纯度契约（`AUD-05`）：该 Hook 的回调同步栈内**只允许纯同步内存读写**；任何 `orca.panels.post`、日志写盘、状态栏更新或账本持久化必须经 `queueMicrotask` / 调度器在 Hook 返回**之后**执行，否则计入每插件 2,000 ms 阻塞窗口并拖慢与 `local.team-agent-router` 的串行链。票号绑定只信任工具入参里的显式票号（经 `chainTicketKey` 归一）与 `event.terminalId`，**绝不对自由聊天文本盲目正则猜票号**。

已知盲区（必须显式降级、不得谎报）：`agent.tool.after` 在 SSH / WSL 远端主机与未挂工具钩子的 CLI（如标准 Codex CLI）上不触发。全部盲区下 WorkRoute 自动退化到 (a) 账本 + (b) `agents.list` / `agent.status.changed` + (d) Ticket Worktree 命名三源闭环（§6.1）。

**v0.2 不注册（不启用）**：`agent.prompt.before`（合法枚举名；修订 1 前它承担建议缓存清理与 `terminalPromptHints` 提示表，随 D-A 延后 v0.3，设计见附录 C.1）。

**明确拒绝的 Hooks（6 项）**：`terminal.send`、`agent.tool.before`、`agent.launch.before`（若 v0.3 需注入环境变量，前缀用 `MPD_*`，严禁 `ORCA_*`）、`workspace.create.before`、`workspace.create.after`（由 `workspace.created` 事件取代，`AUD-01`）、`editor.save.before`。

### 3.6 Events（精确 4 项）

`workspace.changed`、`workspace.created`、`workspace.removed`、`agent.status.changed`（后者 Manifest 编译期强校验依赖 `agent:read`）。Ticket Worktree 生命周期统一由 `workspace.created` / `workspace.removed` 承载。

### 3.7 `contributes.settings`（精确 5 项，全部 camelCase；经 `settings:own` 的 `settings.get` / `settings.set` 读写）

| Key | `type` | `default` | `enum` / 约束 | 迁移与说明 |
| --- | --- | --- | --- | --- |
| `dataDir` | `string` | `""` | placeholder `~/.orca/mattpocock-deck` | 自定义路径，缺省 `~/.orca/mattpocock-deck`；沿用 v0.1 |
| `defaultAgent` | `string` | `"claude"` | Agent ID | 沿用 v0.1 |
| `defaultDeliveryMode` | `string` | `"auto"` | `["auto", "new-terminal", "ticket-worktree"]` | **读旧值自动迁移**：`"launch" → "new-terminal"`、`"type" → "auto"` |
| `dispatchAutoFocus` | `boolean` | `true` | — | v0.2 新增；支持单工作区覆写（§4.4 Step 4） |
| `deliveryAutoEnter` | `boolean` | `true` | — | 默认值由 v0.1 `false` 改为 `true`；仅作 Confirm Dispatch「已有终端」勾选初始值，Quick Dispatch 永远自动提交 |

`notificationsEnabled` 随 D-C 撤回（v0.2 不启用，附录 C.3），不得出现在 Manifest。

每个 setting 的 Manifest 形状沿用 v0.1：`{ key, title, type, description, default, placeholder?, enum?, enumLabels? }`。

### 3.8 Status Bar Items（精确 2 项；`text ≤64`、`tooltip ≤256`、`alignment: "right"`、无 `panel` / `action` 字段）

| `id` | 默认声明 | 绑定命令 |
| --- | --- | --- |
| `deck-workroute`（替换 v0.1 `deck-counts`） | `text: "Deck: --"`, `icon: "layers"`, `tone: "neutral"`, `tooltip: "Orca MattPocock Deck — 点击查看 WorkRoute 与当前在办工单"` | `mattpocock-deck.open-workroute` |
| `deck-env`（v0.1 绑定 `runChecks`，v0.2 改绑） | `text: "环境 --"`, `icon: "check"`, `tone: "neutral"`, `tooltip: "Orca MattPocock Deck — 后端健康状态，点击强制刷新快照与环境检查"` | `mattpocock-deck.refreshStatus` |

绑定边界（`AUD-06`）：`deck-workroute` 的展示摘要与独立命令 `mattpocock-deck.focus-active-ticket` **共用同一个高优目标挑选纯函数**（`blocked > waiting > working`，优先当前聚焦工作区），但点击状态栏只执行 `open-workroute`；直跳终端走命令面板 / 快捷键 `focus-active-ticket`。v0.2 实施须同步更新 `plugins/mattpocock-deck/src/status-bar.ts:7` 的 `StatusBarItemId` 枚举（`deck-counts → deck-workroute`）及相关单测。动态状态机见 §7.1。

### 3.9 Commands（精确 6 项，`when: "workspace"`，零返回值依赖）

| Command `id` | `title` | 主职责 |
| --- | --- | --- |
| `mattpocock-deck.open-workroute` | `MattPocock Deck: Open WorkRoute` | 15 s 意图 `{ view: "workroute" }` + `panels.post('deck.navigate')` + 300 ms ack / 状态栏提示态兜底（§7.1） |
| `mattpocock-deck.new-demand` | `MattPocock Deck: New Demand (Explore / Implement)` | 15 s 意图 `{ view: "new-demand" }` + `panels.post` / 状态栏提示态兜底（§7.1） |
| `mattpocock-deck.refreshStatus` | `MattPocock Deck: Force Refresh Snapshot & Checks` | 保留 v0.1 ID；置 `deck-env` `刷新中…` → 强制刷新快照与检查 → 更新状态栏与 `deck.changed` |
| `mattpocock-deck.focus-active-ticket` | `MattPocock Deck: Focus Active Ticket Terminal` | Worker 直达：按 `blocked > waiting > working`（聚焦仓优先）**仅在存活终端中**挑目标并 `terminal.focus`；已退出会话不恢复（`agent.resume` v0.2 不启用，附录 C.5）；无可聚焦终端时 `deck-env` 显示 15 s `danger` 提示（§7.1） |
| `mattpocock-deck.run-skill` | `MattPocock Deck: Run Skill Quick-Pick` | 15 s 意图 `{ view: "skill-quick-pick" }` + `panels.post` / 状态栏提示态兜底（§7.1） |
| `mattpocock-deck.runChecks` | `MattPocock Deck: Run Environment Checks` | 保留 v0.1 ID；强制重跑检查链 → 更新 `deck-env` + 意图 `{ view: "checks" }` |

状态栏点击、命令面板与快捷键均丢弃 command 返回值，**所有命令禁止依赖返回值向用户传达结果**。

### 3.10 MCP Server 注册（双命名边界，`AUD-18`）

- `contributes.mcpServers[0].name` 保持 **`"mattpocock-deck"`** 不变（决定工具名前缀 `mcp__mattpocock-deck__*`，并与 `agent.tool.after` 过滤一致）；`command: "node"`，`args` 沿用 v0.1 的 `-e` 内联引导脚本（按 §8.1 的同一规则解析 `dataDir`：`ORCA_MPD_DATA_DIR` → Worker 维护的指针文件 `<home>/.orca/mattpocock-deck/data-dir.json` → 默认 `~/.orca/mattpocock-deck`，随后 `import` 该目录的 `mcp-server.mjs` 并调用 `runThinMcpCli(['--plugin-root', d, '--data-dir', d])`）。
- MCP 协议握手 `serverInfo.name` 清洗为 **`"orca-mattpocock-deck"`**；工具描述统一 `Orca MattPocock Deck 插件`，`cwd` 入参说明不再出现旧宿主名称。
- 工具面 `14 → 11`（§6.7；已随工单 #12 实施）、Resources `2 → 0`（S1 已完成）。

### 3.11 与 `local.team-agent-router`（catalog 键 `mm-zcx.team-agent-router`）零冲突共存契约

| 共存维度 | `local.team-agent-router` 实测行为 | `mattpocock-deck` v0.2 契约 |
| --- | --- | --- |
| MCP 工具前缀 | 9 个 `tar_*`（服务名 `team-agent-router`） | 10 个 `deck_*` + `suggest_next_steps`（服务名 `mattpocock-deck`），命名空间 100% 正交 |
| `agent.prompt.before` | `onError: "pass"`；Team Mode 开启或命中裸 `@namespace/role` 时在 prompt 头部注入引导语 | v0.2 不注册 / 不启用（修订 1，附录 C.1）；Deck 不参与该 Hook 链，不存在双前置头叠加问题 |
| `agent.tool.after` | observe-only，仅处理 `event.tool.includes('tar_')` | observe-only，仅处理 `deck_*`（`suggest_next_steps` 不再捕获） |
| Events / 状态栏 / 数据目录 | `workspace.changed`、`agent.status.changed`；状态栏 `team-mode`；`~/.orca/team-agent-router` | `workspace.{changed,created,removed}`、`agent.status.changed`；`deck-workroute` / `deck-env`；`~/.orca/mattpocock-deck` |
| `AGENTS.md` 定界符 | 不写 `AGENTS.md` | v0.2 不写、不启用（Explicit Rule Opt-in 延后 v0.3，附录 C.2）；`/setup-matt-pocock-skills` 的 `## Agent skills` 块仍只由用户触发的智能体会话落盘 |
| 代码依赖 | — | **零跨插件导入**（T3b CLI 解析器在本插件 `src/orca-cli.ts` 独立实现，遵循 ADR-0001） |

防误触护栏：Deck 构造的全部提示词中，仓库路径 / 角色 / handle 一律包反引号（如 `` `mm-zcx/Orca-plugin` ``），禁止正文出现裸 `@owner/repo`。`team-agent-router` 真实完整正则为：

```js
const MENTION_RE = /(?<![\w.+/@:-])@([a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*)(?![\w/:@-]|\.\w)/gi;
```

尾部排除 `.ext`（`@foo/bar.ts` 不触发），但 `@mm-zcx/Orca-plugin` 会命中，故反引号护栏为强制项（`AUD-17`）。

### 3.12 已废止 / 迁移 / 撤销令牌负向清单（实现与评审禁用；全文仅允许在本表出现）

| 废止令牌 | 状态 | v0.2 唯一替代 |
| --- | --- | --- |
| `workspace.create.after`（Hook） | 撤销（`AUD-01`） | `workspace.created` / `workspace.removed` 事件 |
| `'orca-mcp-session'`（缺省会话常量） | 废止、从未发布（`AUD-04`） | 进程唯一 `orca-mcp:<pid>-<hex8>`（§6.6 Level 3） |
| `'antigravity-session'`（v0.1 硬编码假会话 ID） | 清零 | 同上 |
| `.orca-mattpocock-skills.json` | 废止、从未发布 | `<targetDir>/.matt-deck-skills.json`（§5.4） |
| `dispatch.autoFocus` | 撤销（`AUD-03`） | `dispatchAutoFocus`（setting）与工作区覆写字段 `autoFocus` |
| `worktree.baseBranch` | 撤销（`AUD-03`） | 工作区覆写对象字段 `baseBranch` |
| `matt-deck:dispatch-mode` | 撤销、不新增（`AUD-15`） | `contributes.settings.defaultDeliveryMode`（全局）+ `matt-deck:dispatch:ws:<wsHash16>`（单工作区覆写） |
| `matt-deck:antigravity-send-mode`、`matt-deck:auto-inline-bar`、`matt-deck:pane-bar-pos` | v0.1 遗留偏好键，v0.2 停止读写、升级时静默忽略 | 无（不迁移值） |
| `deck-counts`（v0.1 状态栏 ID） | 迁移 | `deck-workroute` |
| `deck.shell.openPath`（静默 OS `open`） | 撤销（`AUD-09`） | `deck.desktop.openFile`（`editor.open` 白名单 + 面板内预览） |
| `deck_status_bar` / `deck_status_refresh` / `deck_status_prefs` | 下线 | 无（状态栏 / 刷新 / 偏好改由 Orca 原生状态栏与面板直连 RPC） |
| `/ipc/v1/statusBar.read`、`/ipc/v1/prefs.mutate` | 下线 | Worker 进程内直调 `runtime.readStatusBar` 与 `services.settingsLogs` |
| `upstream-contract.d.ts` | 重命名 | `deck-contract.d.ts` |
| `shell.pickDirectory` / `shell.openExternal` / `shell.startConversation`（Web 路由） | 删除 | 面板 `orca.shell.openExternal`；`workspace.list`；`agent.launch` |
| T3b「16 MiB」字数上限表述 | 撤销（`AUD-02`，实测 `ARG_MAX` 会 `spawn E2BIG`） | argv 安全阈 `≤64 KiB`（Windows `≤16 KiB`）+ 落盘短指引（§4.3） |
| 「T3 alertdialog」代号 | 撤销（`AUD-16`） | inline alertdialog（内联确认条） |
| `[▾]` 宽 `26px`、下拉最大宽 `220px`、新建需求 `400px` 堆叠阈值 | 被原型实测取代 | `[▾]` 宽 `28px`、下拉 `max-width: min(256px, calc(100vw - 12px))`、阈值 `360px`（§7.5） |

**修订 1 撤回的令牌（延后 v0.3 候选；全文仅允许在 §0.2、§1.3、本表与附录 C 出现）**：

| 撤回令牌 | 原用途 | 状态 | 设计去向 |
| --- | --- | --- | --- |
| `notificationsEnabled` | 设置键：后台跃迁通知开关 | 撤回（D-C）；`contributes.settings` 收敛为 5 键 | 附录 C.3 |
| `deck.rules.status` / `deck.rules.preview` / `deck.rules.apply` / `deck.rules.remove` | Explicit Rule Opt-in 的 4 条 RPC | 撤回（D-B） | 附录 C.2 |
| `deck.suggestions.dismiss`（RPC）、`deck.suggestions.changed`（推送）、`SuggestBubbleBar`、`suggestionsByTerminal`、`terminalPromptHints` | 建议胶囊的 UI、事件与每终端缓存 | 撤回（D-A）；`suggest_next_steps` 工具本身保留 | 附录 C.1 |
| `terminal.close`、`[撤销关闭]` | T1 新终端 10 s 撤销关闭 | 撤回（D-G）；`terminal:send` 仅覆盖 `terminal.sendText` | 附录 C.7 |
| `agent.resume`、`deck.workroute.resume`、`exited-resumable`、`exited-unresumable` | 从 WorkRoute 恢复会话 | 撤回（D-E）；`terminalPresence` 收敛为 4 值 | 附录 C.5 |
| `collision`、`WorkRouteCollision`、`1,800,000 ms` 成对窗口 | 30 分钟撞单告警 | 撤回（D-F）；账本保留期 30 天 / 2 MiB / 24 小时不变 | 附录 C.6 |
| `LogsExportData.content`、`orca.files.saveAs` 两步式导出 | 诊断包另存为 | 撤回（D-D）；保留 v0.1 `exportPath` | 附录 C.4 |

---

## §4 Quick Dispatch、Confirm Dispatch 与 Ticket Worktree 并发规格

### 4.1 提示词分类器 `classifyPrompt(text)`（纯函数，位于 `plugins/mattpocock-deck/src/delivery.ts`）

```ts
export interface PromptClassification {
  singleLine: boolean;      // !/[\r\n]/.test(text)
  length: number;           // text.length
  hasPlaceholder: boolean;  // /【[^【】\n]*】/.test(text) || /\[在此填写/.test(text)
  needsInput: boolean;      // hasPlaceholder || /[：:]\s*$/.test(text.trimEnd())
  hasControlChars: boolean; // /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(text)
  overHostCap: boolean;     // text.length > 4096
  safeForSendText: boolean; // singleLine && length <= 2048 && !hasControlChars && !hasPlaceholder
}
```

模板实测依据：全部工单 / 地图 / 初始化 / 新建需求模板展开后均为 3–40 行多行（227–2,800 字，全部 <4,096、不含占位符）；仅 `/<skill-name>` 触发词为单行。

### 4.2 四路传输矩阵

| 通道 | 底层机制 | 权限 / 条件 | 长度上限与溢出策略 | 多行安全 | 跨工作区 | 焦点与验证 |
| --- | --- | --- | --- | --- | --- | --- |
| **T1** | `agent.launch` + `terminal.focus` | `agent:launch` + `workspace:write` | Host 上限 `4,096` 字；本地超限写 `<dataDir>/prompts/<ts>-<rand8>.md`（`0600`，启动清理 >7 d）并发短指引；远端超限转 Confirm Dispatch | **安全**（`promptInjectionMode: 'argv'`，零 PTY 竞态） | 是 | `autoFocus=true` 时紧跟 `terminal.focus`；early-resolve 后按 §4.9 验证 |
| **T2** | `workspace.create({ projectId, name, baseBranch?, agent, prompt, setup?, open })` | `workspace:create` + `agent:launch`（`open: true` 无需 `workspace:write`）；仅 Git 项目 | Host 上限 `4,096` 字；溢出同 T1 | **安全**（argv 注入） | 建并切入 | `open: autoFocus`（`true` 时原生原子切焦，不重复调 `workspace.open` / `terminal.focus`）；遇未决 setup 报错弹 inline alertdialog 供选 `setup: "skip"` |
| **T3a** | `terminal.sendText({ terminalId, text, enter: true })` | `terminal:send`；**仅限 `safeForSendText`（单行、无控制字符、无占位符、≤2,048 字）且目标在当前聚焦工作区** | Host 上限 `4,096`；**Deck 安全阈 `2,048` 字** | **仅单行**（严禁多行，严禁手工 `\x1b[200~`） | **否**（非聚焦工作区报 `action_failed`） | 发送后按 `autoFocus` 调 `terminal.focus` |
| **T3b** | Worker 受控子进程 `execFile(cli, ['terminal','send','--terminal',id,'--text',text,'--enter','--json'], { shell: false, timeout: 20_000 })` | 仅限本地宿主（`hostId == null || hostId === 'local'`）；独立 CLI 路径解析（缓存 10 min）+ Windows `.cmd` 护栏 | **argv 安全阈 `≤64 KiB`（Windows `≤16 KiB`）** 防 `E2BIG`；超阈值写 `<dataDir>/prompts/` 临时文件并发短指引 | **安全**（`sendTerminalAgentPrompt` 括号粘贴 + ESC 清洗 + Render Gate） | **是**（本地） | 须验退出码 `0` 与 JSON 回执；发送后按 `autoFocus` 调 `terminal.focus`；任何失败 fail-closed 返 `relay_failed` 转 Confirm Dispatch，**绝不回退裸 T3a** |

强制传输规则：

1. **新建智能体会话（同工作区）→ 始终 T1**。零外部 CLI 依赖，本地 / SSH / WSL 通用，多行无损。
2. **新建 Ticket Worktree → 始终 T2**。
3. **向已有空闲终端续发**（Relay，目标 `state ∈ {waiting, done}`）：`safeForSendText === true` 且目标在当前聚焦工作区 → T3a；多行、`> 2,048` 字、含控制字符、或目标在非聚焦的本地工作区 → T3b；T3b 不可用（远端 / 无 CLI / 失败）→ Confirm Dispatch（首选「新开终端」+ 次选「跳转原终端」）。
4. **超 4,096 字**：目标为本地新建会话（T1 / T2）或本地已有空闲终端（T3b 超阈）时，Worker 原子写 `<dataDir>/prompts/<timestamp>-<rand8>.md`（权限 `0600`，启动时清理 >7 天旧文件），再派发短指引（`< 200` 字）：`请先完整阅读 <absolute-path> 中的任务说明，并严格按其中要求执行。`；目标为远端工作区 → Confirm Dispatch 并显示 `4,096` 字上限提示，**不允许静默截断**。

### 4.3 T3b 强制护栏（`AUD-02`）

- 仅本地宿主；SSH / WSL 远端工作区跳过 T3b。
- CLI 路径解析在 `plugins/mattpocock-deck/src/orca-cli.ts` 独立实现（PATH + Orca 内置 CLI 路径语义，等价于 `resolveOrcaCliCommand`；缓存 10 min；`ENOENT` 时下次调用重试），**绝不从 `team-agent-router` 跨插件导入**。
- argv 安全阈：以 `Buffer.byteLength(text, 'utf8')` 计 `--text` 载荷，`≤ 65,536 B` 放行；Windows `≤ 16,384 B` 且校验 `CMD_UNSAFE_RE`（拒绝 `cmd.exe` 元字符），超出即落盘短指引。实测依据：macOS `ARG_MAX = 1,048,576`，`n = 1,048,576` 时抛 `spawn E2BIG`（`921,600 B` 通过）；Windows `CreateProcess` 命令行上限 `32,767` 字。
- 必须附 `--json` 并校验退出码 `0` 与结构化回执；`ENOENT`、非零退出、超时（20 s）、远端宿主一律返回 `status: 'relay_failed'` 并转入 Confirm Dispatch（提供 `[新开终端发送]` / `[复制提示词]` / `[重试]`）。
- 硬禁令：任何情况下不得用 `terminal.sendText` 强发多行文本，也不得手工拼接 `\x1b[200~` 绕过。

### 4.4 默认目标决策树（Deterministic Target Resolution，DTR）

```
Step 0 · 提示词安全闸门
  ├─ classifyPrompt(text).needsInput === true（含 【…】 或以冒号结尾待补全）
  │    → 中止 Quick Dispatch，打开 Confirm Dispatch（光标定位到首个 【…】 区间或末尾）
  └─ 否则进入 Step 1

Step 1 · 票据已绑定的实时 WorkRoute（仅工单 / 地图动作适用）
  查询 WorkRoute 账本 + agents.list({ workspaceId })（workspaceId 必须取 workspace.list 返回的 canonical identity: id）：
  ├─ 存在存活绑定终端且 agent.state ∈ {'waiting','done'} → 复用：满足 T3a 条件走 T3a，否则尝试 T3b；
  │    T3b 不可用 → Confirm Dispatch（首选「新开终端」+ 次选「跳转原终端」）
  ├─ 存在存活绑定终端且 agent.state ∈ {'working','blocked'} → 【绝不盲注】不发送！直接 terminal.focus({ terminalId })，
  │    并弹持久操作提示 "#<n> 正在终端处理中，已跳转未派发" + [另开终端派发] / [新建 Ticket Worktree]
  └─ 无存活绑定终端（或已退出 / 非工单动作）→ Step 2

Step 2 · 用户保存的默认派发策略（当前工作区覆写 → 全局 defaultDeliveryMode）
  ├─ 'auto'（推荐默认）：
  │    ├─ safeForSendText === true 且当前聚焦工作区存在唯一明确的空闲智能体终端
  │    │   （优先上次本工作区 Deck 派发终端且 state ∈ {'waiting','done'}；其次全工作区仅 1 个空闲智能体终端）→ T3a
  │    └─ 否则（多行提示词，或空闲终端 0 个 / 多个不明确 / 状态未知）→ T1
  ├─ 'new-terminal' → 始终 T1
  └─ 'ticket-worktree'：
       ├─ 工单 / 地图动作 且 当前工作区为 Git 项目（kind === 'worktree' && projectId != null）→ 按 §4.10（同票已有则跳转，否则 T2）
       └─ 技能 / 检查修复 / 非 Git 文件夹 → 自动降级 T1

Step 3 · 智能体解析：per-workspace pref.agent → 全局 defaultAgent（默认 'claude'）→ 'claude'

Step 4 · 自动切焦：全局 dispatchAutoFocus（默认 true，可单工作区覆写 autoFocus）
  ├─ autoFocus === true：T1 在 agent.launch 返回 terminalId 后立即 terminal.focus；T2 传 open: true；T3a / T3b 发送成功后 terminal.focus
  └─ autoFocus === false：T1 / T3 不调 terminal.focus；T2 传 open: false；成功 Toast 保留 [查看]（点击时调 deck.deliver.focus）

Step 5 · 派发后送达验证与 WorkRoute 记账（见 §4.9）
```

### 4.5 Confirm Dispatch：动作 × 条件安全边界与 5 条红线

| 动作来源 | 默认模式 | 强制转入 Confirm Dispatch / inline alertdialog 的条件 |
| --- | --- | --- |
| 看板 / Map V2 工单卡片主动作（分诊 / 推进 / 排查 / 接手 / 核对完成等）与容器三态动作 | Quick Dispatch | 存在 `working` / `blocked` 绑定终端（先跳转，强发须 Confirm）；用户显式「编辑后再发 / 指定目标」；含 `【…】`；T3b 失败 / 远端超 4,096 字 |
| Skills 列表行触发（`/<skill-name>`） | Quick Dispatch | 同上（单行无占位符优先 T3a） |
| 环境检查修复 / Onboarding Card 初始化（`/setup-matt-pocock-skills`、CLI 登录修复） | Quick Dispatch | 仅「编辑后再发」或 T3b 失败 |
| 新建需求（探索 / 实施） | 选定流程 + 填完描述后 Quick Dispatch | 描述为空 → 主按钮保持引导占位态或转入 Confirm Dispatch 补全 |
| 次级菜单「编辑提示词 / 指定目标」、`Shift+Click` 主按钮、右键主按钮 | Confirm Dispatch | 始终进入 |
| 高影响 / 破坏性本地动作（清空诊断日志、覆盖用户修改过的本地技能、重置后端选择） | inline alertdialog（复用 `.orca-confirm-strip`，**严禁 `window.confirm`**） | 始终需显式确认，绝不静默执行 |

**5 条不可违背的 Confirm Dispatch 红线**：

1. 提示词含未填写的 `【…】` 占位符（或 `needsInput` 结尾冒号）。
2. 目标终端 `agent.state` 为 `working` 或 `blocked`（默认直接 `terminal.focus` 跳转 + 提示；仅用户在 Confirm Dispatch 显式勾选「仍向运行中终端发送」才放行）。
3. 破坏性 / 高影响动作必须 inline alertdialog 明确告知不可逆范围。
4. 用户主动选择「编辑后再发 / 指定目标」。
5. 传输安全降级（多行提示词指向已有终端但 T3b 不可用 / 远端工作区超 4,096 字）。

### 4.6 交付状态机（Delivery State Machine）

```
idle
  ▼ 用户点击主动作 / Confirm 提交
preflight（预算 ≤300 ms；读 ≤2 s 缓存或并行拉取 agents.list + workspace.list + classifyPrompt）
  ├─ 命中任一红线 → confirm（打开内联 Confirm Dispatch 抽屉，载入 / 保存草稿）
  │                    ├─ 取消 / Esc → idle（保留草稿）
  │                    └─ 确认派发 → dispatching
  ├─ 命中 bound working/blocked → focusing（直接 terminal.focus）→ done(jumped_busy)
  └─ 通过 → dispatching（按钮 spinner + 防重复点击锁；单工作区串行队列）
              ├─ T1 agent.launch（超时 60 s）  ├─ T2 workspace.create（超时 120 s）
              ├─ T3a terminal.sendText（超时 30 s）  └─ T3b orca terminal send（超时 20 s）
              ├─ 失败 → failed（持久 Toast：原因 + [重试] / [编辑后再发] / [复制提示词]）
              └─ 成功 → focusing（autoFocus=true 且非 T2 时 terminal.focus，超时 5 s）
                        └─ done（更新 WorkRoute 账本；3.5 s 成功 Toast + [查看]）
```

### 4.7 `terminal.focus` 返回值处理

- `{ focused: true }` → 正常成功。
- `{ focused: false }`（被宿主 coalescer 合并 / 用户刚切到别处）→ 软提示 Toast `已派发，但焦点被其他操作接管` + `[查看]`（WorkRoute 行内为 `焦点被其他操作接管` + `[重试聚焦]`）。
- 错误 `unavailable`（headless / 无渲染器）→ 静默忽略切焦失败，按派发成功提示（WorkRoute 行提示仅桌面端支持切焦）。
- 错误 `action_failed`（`terminal_exited` / `terminal_not_found`）→ 报错 Toast `终端已退出，请重新派发`；WorkRoute 侧立即摘除存活态并按 §6.4 降级。

### 4.8 草稿防丢与跨工作区隔离

面板内存 + sessionStorage 维护 `Map<DraftKey, DispatchDraft>`，键 `${canonicalWorkspaceKey}::${actionKey}`（如 `/repo/a::ticket:42:implement`、`/repo/a::new-demand:explore`），值 `{ text, mode, agent, terminalId, baseBranch, updatedAt }`。保留时机：Quick Dispatch 转 Confirm Dispatch、修改文案后取消 / `Esc`、同工作区内切 Tab（入口显示「有未发草稿」圆点）。清空时机：该 `(workspaceKey, actionKey)` 派发成功后立即删除；收到 `deck.focus.changed` 且 `canonicalWorkspaceKey` 变化时**严格按 `workspaceKey` 全等隔离**（非前缀匹配），立即关闭未提交的 Confirm Dispatch 抽屉并隔离旧仓草稿。

### 4.9 派发后送达验证（T1）与 WorkRoute 记账

- 写入派发记录 `{ terminalId, workspaceId, ticketKey?, dispatchedAt, promptHash, transport }`（入账本 `kind: 'dispatch'`，§6.2）。
- T1 因 `agent.launch` 在提示词送达前即 early-resolve：经 `agent.status.changed`（或每 `2 s` 轮询 `agents.list`，最长 `8 s`）观察新终端是否进入 `working` / `waiting`；若 `8 s` 内终端已退出或始终无启动迹象，弹可操作告警 Toast `新终端已打开，但提示词可能未送达` + `[重发]` / `[查看]`。

### 4.10 Ticket Worktree 命名、识别与并发

- **标准名** `ticket-<number>-<slug>`（总长 `≤40` 字符，无前导 `-`、无空白；同时作为 Orca 工作树名与 Git 分支名）：
  - `<number>`：**严格 `[a-z0-9]{1,12}`（严禁连字符）**；远程后端为正整数，本地 Markdown 非纯数字 key 去除所有非 `[a-z0-9]` 字符后小写截断 ≤12 字（`md-04` → `md04` → `ticket-md04-auth-flow`）。
  - `<slug>`：NFD 去音标 → 小写 → 非 `[a-z0-9]` 合为单 `-` → 去首尾 `-`，`≤24` 字符，禁以 `-c\d+` 结尾；ASCII 化后剩余字母数字 `<3` 个时取标题 UTF-8 SHA-256 前 6 位十六进制（`ticket-6-a3f91c`）。
  - 副本后缀 `-c<k>`（`k = 2, 3, …`，跳过已存在编号），仅藏在折叠子菜单。
- **唯一识别正则** `^ticket-([a-z0-9]{1,12})-`（`AUD-10`）：对 `workspace.list` 同 `projectId` 项的 `name` 与 `branch` 同时检查；捕获组 1 经 `chainTicketKey` 归一后与账本对照；并发计数 `N` 亦用此正则。
- **同票已存在**：菜单项动态改名 `跳转到 Worktree (#<n>)`（副标题为分支名）；点击 `workspace.open({ workspaceId: existing.id })`（canonical `identity:` id）后查 `terminal.list` / `agents.list`，优先 WorkRoute 绑定终端、其次任一存活智能体终端追加 `terminal.focus`；无存活终端且动作带提示词 → 切入后按 T1 补起。`另建副本 (-c2)` 仅作折叠子项。
- **基线分支**：默认**省略 `baseBranch`**（走项目默认分支）；可由工作区覆写字段 `baseBranch` 或 Confirm Dispatch 选择器指定（校验无前导 `-`、无空白）。非 Git 文件夹（`kind === 'folder'` 或 `projectId == null`）置灰并提示 `仅 Git 仓库支持 Ticket Worktree`。
- **并发软提醒（永不硬阻断）**：同 `projectId` 下 `N >= 4` 显示琥珀徽章 `当前已有 N 个 Ticket Worktree 在办`；`N >= 8` 文案加强为 `并行工作树较多（N 个），建议先清理已完成分支`。
- **错误恢复**：未决 setup 脚本（错误信息含 `"setup script needs a decision"`）→ inline alertdialog 提供 `[跳过 setup 脚本创建]`（以 `setup: "skip"` 重试）与 `[在 Orca 中处理]`，**绝不静默传 `setup: "skip"`**；半成功孤儿（Worktree 已建但 agent 启动失败，错误带出新工作树 ID）→ 解析 ID 并刷新 `workspace.list`，Toast 提供 `[打开已创建的 Worktree]`。

---

## §5 Onboarding Card 与零摩擦本地技能管理

### 5.1 单一真相源 `ONBOARDING_STEPS`

```ts
export type OnboardingStageId =
  | 'skills:installed' | 'selection:backendSelected'
  | 'tracker:initialized' | 'checks:coreReady';

export interface OnboardingStepDef {
  id: OnboardingStageId;
  order: 1 | 2 | 3 | 4;
  scope: 'machine' | 'project';
  blocksStages: OnboardingStageId[];
}
```

定义于 `packages/mattpocock-deck/src/shared/tracker/guide-steps.ts`，由 **Onboarding Card**、顶栏 `引导` 胶囊与 Checks 页三方共同消费（one order, three readers）。

### 5.2 四阶段探测信号、通过条件与交互

| Order | `OnboardingStageId` | Scope | 唯一真相源与通过条件 | 阻断关系 | 窄栏主交互 |
| --- | --- | --- | --- | --- | --- |
| 1 | `skills:installed` | `machine`（含工作区可见范围） | 5 级探测 + `.matt-deck-skills.json`；27 个内置技能全部按其已安装语言（`en` 或 `zh` 任一）对齐 `VERSION`（`v1.3.2`）与 `treeSha256`；用户确认「保留本地」的 `conflict` 视为已确认；**切换面板 UI 语言不触发回退** | 阻断 ③ | 摘要 `缺少 27 个` / `有 4 个可更新` + `[一键安装 27 个技能]`（零弹窗）；折叠行「安装位置 & 语言」 |
| 2 | `selection:backendSelected` | `project` | `docs/agents/workspace.yaml` 或 `docs/agents/issue-tracker.md` 显式选定；**绝不自动写入 `workspace.yaml`**，仅用户点击 `[使用 <后端>]` 后调 `deck.workspace.selectBackend` | 阻断 ③ | 2×2 选择卡 GitHub / GitLab / Gitea / 本地 Markdown；远程卡实时 CLI 徽章 `已就绪` / `需登录` / `未安装`；Markdown 卡 `工单存于 .scratch/<feature>/，无需远程账号` |
| 3 | `tracker:initialized` | `project` | **`FILE_EXISTS docs/agents/issue-tracker.md`**（非 `workspace.yaml`）；点击主按钮走 Quick Dispatch T1 `setupRun`（`/setup-matt-pocock-skills` + 选定后端 `{{shared:repoBootstrap}}`）；**Deck 绝不静默写 `AGENTS.md`**（该技能 `disable-model-invocation: true`，由用户触发的智能体会话经用户确认落盘） | 被 ①② 阻断 | `[一键初始化工作区]`（`≤359px` 收缩为 `▶ 一键初始化`）；派发后 `等待生成 docs/agents/issue-tracker.md…` + 监听 `workspace.changed` 自动推进 + `[我已完成，重新检测]`；`partial` 时按钮变 `[补齐工作区配置]`（`switchAlign` 模板） |
| 4 | `checks:coreReady` | `project` | `deck.checks.run` 所选后端核心子集（GitHub `gh:installed` / `gh:authed` / `gh:remote`；GitLab `glab:*`；Gitea `tea:*`；Markdown 本地 `.scratch/` 可写；`gh:remote` / `glab:repoAccess` / `tea:repoAccess` 为 `blocksSetup: true`）+ `deck.bootstrap`（`ipcReady === true` 且 `sqliteAvailable === true`，`deck.health` 可达） | 终态闸门 | 仅展示失败阻断项（≤3 行），每行一键修复（`[去登录 gh]` → Quick Dispatch `cliLogin`；`[修复远端]` → `fixes-action`；IPC 异常 → `[重启检查]`）+ `[重新检测]` |

### 5.3 卡片显隐、单步聚焦与按项目记忆

- 仅当 `!isDismissedForProject && !allPassed` 时渲染在看板 / Map V2 顶部，高度预算 `≤220 px`（实测 4 阶段 `125.9–195.0 px`，§7.7）。顶部一行紧凑进度头 `新手引导 · 第 k/4 步` + 4 段迷你进度条 + `收起`；主体**只展开首个未通过阶段**。
- 探测未就绪（`deck.bootstrap` / `deck.checks.list` / `deck.skills.list` 未返回或失败）显示中性占位条 `正在检测工作区环境…` 或 `环境探测暂不可读` + `[重新检测]`，**绝不误报「缺少技能」或「未初始化」**。
- 毕业自动折叠：4 阶段全 `passed` → 卡片卸载（`0 px`）、清除该项目 dismiss 记录、3.5 s Toast `工作区已就绪，可以开始派发工单`。
- 收起 / 跳过：写入 `matt-deck:onboarding:proj:<projHash16>`（Git 项目按 `projectId`，同仓多个 Ticket Worktree 共享）或 `matt-deck:onboarding:ws:<wsHash16>`（非 Git），值 `{ dismissedAt, dismissedStageHash }`（如 `"tracker:initialized|checks:coreReady"`）。此后重载面板 / 切 Tab / 重启 Orca / 新建同仓 Ticket Worktree **绝不自动重弹**；发生环境回退（`failingStageHash !== dismissedStageHash`）也**不强弹**，仅将顶栏 `引导 k/4` 胶囊（高 `20–22 px`）切换为琥珀色 `6 px` 提示圆点；点击胶囊即清除 dismiss 并重开卡片。
- 确定性重入：Settings 与 Checks 页常驻 `重新打开新手引导` 与 `管理本地技能（27 个 · v1.3.2）`。

### 5.4 托管清单 `<targetDir>/.matt-deck-skills.json`（经 `atomic-fs.ts` 原子写入）

```json
{
  "schemaVersion": 1,
  "pluginVersion": "0.2.0",
  "skillsVersion": "v1.3.2",
  "lang": "en",
  "updatedAt": "2026-12-14T19:00:00Z",
  "skills": { "wayfinder": { "treeSha256": "<sha256>", "fileCount": 3 } }
}
```

`treeSha256` 定义：按 POSIX 相对路径字典序拼接 `relPath + '\0' + sha256(bytes)` 后取 SHA-256。EN 树 `83` 文件 / `27` 目录，ZH 树 `52` 文件 / `27` 目录，按所选 `lang` 分别校验。

### 5.5 技能 5 态机

| 状态 | 判定条件 | 一键安装默认行为 | 弹窗 |
| --- | --- | --- | --- |
| `missing` | 目标目录无 `<name>/SKILL.md`（且 5 级探测未命中） | 直接复制安装（`overwrite: false`） | 否 |
| `ready` | 目标 `treeSha256 === bundledTreeSha256[selectedLang]` | 跳过，汇报 `已是最新` | 否 |
| `outdated` | 清单存在 **且** 目标当前 `treeSha256 === manifest.skills[name].treeSha256` **且**（`skillsVersion` 落后 **或** 用户在技能安装器显式切换目标语言 `manifest.lang !== selectedLang`） | 原子备份替换（`overwrite: true`，`.bak-<hex>` 失败自动恢复），汇报 `已更新 M 个` | 否 |
| `conflict` | ① 无清单且 `treeSha256 !== bundled`；或 ② 有清单但目标当前 `treeSha256 !== manifest.treeSha256` | **绝不静默覆盖**；主安装跳过并保留本地，结果中逐项提供 `[保留本地]`（记为本次接受，不再卡阶段 ①）与 `[覆盖…]` | 点 `[覆盖…]` 时强制 inline alertdialog（技能名 + ≤5 个差异相对路径 + 不可撤销提示），确认后仅对该子集 `overwrite: true` |
| `symlink-blocked` | 目标路径或目录内含符号链接 / 非目录节点 | 永久拒绝覆盖（即使 `overwrite: true`），提示 `检测到符号链接，安全起见已跳过` + `[复制目录路径]` | 不提供覆盖 |

**实施判定补充（工单 #14 回写，2026-12-15）**：

- 逐项判定顺序：路径不存在 → `missing`；路径存在但不是目录（软链接或普通文件）→ `symlink-blocked`；是目录但没有 `SKILL.md`（残留的半成品目录）→ `conflict`，差异路径记为 `['SKILL.md']`。
- `ready` 优先于 `outdated`：目标当前树哈希等于所选语言的随包树哈希时即判 `ready`，即使清单记录的是旧版本号。
- 未显式选择技能语言时，技能按自身已安装语言自查；只有用户显式切换语言，才把干净的托管技能标为 `outdated`。
- `deck.skills.install` 遇到 `conflict` 或 `symlink-blocked` 时仍返回 `ok: true`：冲突项与阻断项在结构化字段里逐项列出，可安装的技能照常安装。

`symlink-blocked` 的 `[复制目录路径]` 为本 Spec 对决策稿 `[打开目录]` 的收口：Host API 1.10 无目录唤起 API、`editor.open` 仅限文件白名单且禁止静默 OS `open`，故只复制路径到剪贴板。

### 5.6 UI 语言与技能 `manifest.lang` 解耦（`AUD-11`）

面板界面语言 `matt-deck:locale`（`"zh" | "en"`）与目标目录托管技能语言 `manifest.lang` **严格解耦**：切换面板 UI 语言**绝不**把已装好的 27 个技能标为 `outdated` 或破坏毕业态；仅当用户在技能安装器 / 管理页显式切换目标技能语言（`en` / `zh`）时，才在管理视图将干净托管技能标为 `outdated` 供一键原子切换。`listBundledSkillNames` 与 `installSkills` 增加 `lang: 'en' | 'zh'`（`en` 读 `pluginRoot/skills`，`zh` 读 `pluginRoot/skills-zh`，排除根目录元文件 `GLOSSARY.md` / `README.md` / `VERSION`）。

### 5.7 4 个写入目标与 5 级探测

- **4 个写入目标**：`global-claude`（`~/.claude/skills`）、`global-agents`（`~/.agents/skills`）、`workspace-claude`（`<cwd>/.claude/skills`）、`workspace-agents`（`<cwd>/.agents/skills`）。不扩张宿主未约定目录。
- **5 级探测顺序**（`locateInstalledSkill`，首个命中 `SKILL.md` 生效）：`<cwd>/.claude/skills`（`source: 'workspace-claude'`）→ `<cwd>/.agents/skills`（`'workspace-agents'`）→ `<cwd>/.agent/skills`（**只读兼容级**，`'workspace-agent'`，不作写入目标）→ `~/.claude/skills`（`'global-claude'`）→ `~/.agents/skills`（`'global-agents'`）。v0.2 修正 `skill-installer.ts:147-154` 将 `<cwd>/.claude/skills` 误标为 `workspace-agents` 的缺陷，使 `source` 与目标目录级托管清单一一对应。
- **默认目标优先级**（`deck.skills.targets` 返回 `{ id, path, exists, installedCount, hasManifest }`）：① 已有 `.matt-deck-skills.json`（优先全局，其次当前工作区）→ ② `installedCount` 最大（平局 `global-claude → global-agents → workspace-claude → workspace-agents`）→ ③ 按 `defaultAgent`：`claude` 选 `global-claude`，非 `claude` 选 `global-agents`。切到工作区目标且位于 Git 仓时提示 `写入工作区目录会产生 Git 未跟踪文件，建议优先全局安装或按需加入 .gitignore`。

### 5.8 安装后引导

本次写入 ≥1 个技能（`copiedSkills.length > 0`）时立即展示非阻断提示条：`已安装 N 个技能（更新 M 个）。请新开对话或重启当前智能体会话以加载新技能。`（有冲突项时附 `另有 K 个本地修改技能已保留，点击下方可逐个处理`）。按钮：主 `[▶ 新开智能体会话]` → `agent.launch({ workspaceId, agent })` + `terminal.focus({ terminalId })`（不传 `prompt`）；次 `[继续下一步]`（切到阶段 ② 或全部完成时收起）。

`deck.skills.list` 扩展字段：`status: 'missing' | 'ready' | 'outdated' | 'conflict' | 'symlink-blocked'`、`installedLang`、`installedVersion`、`bundledVersion`、`diffFiles?`；`deck.skills.install` 扩展 `lang`、`updateOutdated?`，返回 `updatedSkills` / `conflictSkills`；新增 `deck.onboarding.state` / `deck.onboarding.dismiss`。

---

## §6 Runtime Coordination、实时 WorkRoute 与精简 MCP

### 6.1 四源融合引擎 `plugins/mattpocock-deck/src/work-route-runtime.ts`（零 `history:read`）

Worker 进程内维护按项目根聚合的融合内存态（同 Git `projectId` 下所有 Ticket Worktree 共享一张项目级 WorkRoute 视图；非 Git 按 `canonicalWorkspaceKey` 独立），严格融合 4 类信号源，全部只用 §3.2 已批准能力，不新增任何 Capability 或 Hook：

| 源 | 权威级别 | 底层来源 | 贡献与硬不变量 |
| --- | --- | --- | --- |
| **(a) MCP 写账本 + 派发回执账本** | 票-会话归属最高权威（持久化） | `<dataDir>/work-route/<wsHash>.jsonl`（原子追加 + 阈值压缩）；写入方：5 个写工具 `status === 'ok'` 与 `release=true`（`hasWork` 守卫）、`delivery.ts` 派发回执、`agent.tool.after` 观测到写工具完成时的增量 `bind` 补录 | 保留期 **30 天**（`2,592,000,000 ms`）、**2 MiB** UTF-8 上限（`2,097,152 B`，超限原子压缩裁剪最旧条目）、**24 小时**在办窗口（`86,400,000 ms`）；读工具与 `partial` 回执绝不入账；写盘前经 `work-path-privacy.ts` 封闭字段白名单 + 10 条凭证正则扫描。**兼容迁移**：首次读取若 `.jsonl` 不存在且旧路径 `<dataDir>/home/.dsh/mattskillsdeck/work-path/<wsHash>.json`（v0.1 实际落盘于 `<home>/.dsh/mattskillsdeck/work-path/` 时同样探测）存在，只读一次性导入 v3 记录，旧文件不改不删 |
| **(b) Orca 实时宿主运行态** | 会话活性最高权威（实时内存） | `orca.events.on('agent.status.changed')`（`{ workspaceId, workspaceListId?, paneKey, terminalId?, title?, state: "working" \| "blocked" \| "waiting" \| "done", receivedAt, mainAgent?: { state, outcome?, stateStartedAt }, sessionId? }`）+ `orca.host.call('agents.list', { workspaceId })`（Worker 启动、`workspace.*` 事件、Quick Dispatch preflight 2 s 缓存、打开 WorkRoute 视图时对账） | 提供存活 `terminalId`、`workspaceId`、`agent`、`sessionId`（仅作关联；`agent.resume` v0.2 不启用，附录 C.5）、`state`、`mainAgent.outcome`。**Fail-closed**：`agents.list` 失败或远端离线时标记 `liveStatusAvailable: false`，绝不把「未知」谎报为「无人运行」。替换 `assembly.ts:991` 空桩 `workRouteRunning: async () => []`，使 `deck_work_route` 与面板同源 |
| **(c) 1 只观测 Hook** | 实时加速与绑定增强（纯内存，允许盲区） | `agent.tool.after`（§3.5 纯度契约） | 捕获 5 个 `deck_*` 写工具（尤其 `deck_issue_report`）完成信号，在内存绑定 `event.terminalId ↔ ticketKey` 并刷新 `lastActivityAt`；`deck_*` 读工具仅刷新 `lastDeckTouchAt`，不新增票行。盲区（SSH / WSL / 标准 Codex CLI）下无感退化到 (a)+(b)+(d) |
| **(d) Ticket Worktree 确定性命名关联** | 免 MCP 写入前置关联 | `workspace.list` + `workspace.created` + `workspace.removed`（均由 `workspace:read` 覆盖，零额外 Hook） | 匹配 `^ticket-([a-z0-9]{1,12})-` 的 `name` 或 `branch`：Agent 尚未调用任何 `deck_*` 工具也立即建立 `workspaceId ↔ ticketKey` 映射并叠加该 Worktree 的 `agents.list`；收到 `workspace.removed` 立即将该 Worktree 专属条目切为 `stale`（`worktreeDeleted: true`） |

### 6.2 JSONL 账本记录契约

```ts
export interface WorkRouteLedgerRecord {
  v: 4;
  ts: number;                      // epoch ms
  kind: 'write' | 'dispatch' | 'bind' | 'release' | 'dismiss';
  backend: string;                 // github | gitlab | gitea | markdown | ''
  sessionKey: string;              // orca-session:<sid> | orca-term:<tid> | orca-mcp:<pid>-<hex8>
  sessionLabel?: string;           // 可读标题快照（≤80 字，脱敏）
  // v0.2 不持久化 orcaSessionId（D-E，附录 C.5）；任何会话标识绝不返回给 MCP 工具或诊断日志
  agent?: string;
  workspaceId?: string;            // workspace.list 返回的 canonical identity:...
  terminalId?: string;
  ticketKey: string;               // 经 chainTicketKey 归一（去 # 去前导零）
  effortId?: string;
  title?: string;                  // ≤80 字
  action: 'report' | 'create' | 'edit' | 'plan' | 'link' | 'dispatch' | 'worktree' | 'bind' | 'release' | 'dismiss';
  source: 'reported' | 'auto' | 'deck-dispatch' | 'runtime-bind';
  hasWork?: boolean;               // true=建/改/关/建计划/挂边（不可 release）
}
```

隐私硬红线：原始 `sessionKey`（及任何宿主会话标识）**严禁**出现在 `deck_work_route` MCP 回执或日志中（仅暴露 `sessionLabel` 或 6 位短散列 `会话 ××××××`）。

### 6.3 统一 5 态与 `terminalPresence`

```ts
export type WorkRouteState = 'blocked' | 'waiting' | 'working' | 'done' | 'stale';
export type TerminalPresence = 'live' | 'exited' | 'worktree-only' | 'worktree-deleted';
```

严格优先级（不可违背）：**`blocked` (5) > `waiting` (4) > `working` (3) > `done` (2) > `stale` (1)**。

| 条件 | `WorkRouteState` | `terminalPresence` | 附加语义 |
| --- | --- | --- | --- |
| 存活 `terminalId` 且宿主 `state === 'blocked'` | `blocked` | `'live'` | 红色高优告警；主动作直跳终端 |
| 存活 `terminalId` 且 `state === 'waiting'` | `waiting` | `'live'` | 琥珀色待人回复；直跳 |
| 存活 `terminalId` 且 `state === 'working'` | `working` | `'live'` | 主题色脉冲；Quick Dispatch 禁盲注、改直跳 |
| 存活 `terminalId` 且 `state === 'done'` 且 `≤24h` | `done` | `'live'` | 绿色；`mainAgent.outcome === 'failure'` 附红色失败子标 |
| 无存活终端、`!worktreeDeleted` 且 `≤24h` | `done` | 24 h 内观察到过会话（宿主事件或账本派发回执）→ `'exited'`；从未观察到会话（仅账本写入 / 命名关联）→ `'worktree-only'` | 诚实标注 `会话已退出` / `近期活动`，绝不谎称 `working`；会话恢复 v0.2 不启用（附录 C.5） |
| `worktreeDeleted === true` 或 `>24h`（含存活 `done` 超 24h；仍在 30 d 留存期内） | `stale` | `'worktree-deleted'` 或对应值 | 灰态，默认收起于「展开陈旧 (N)」；超 30 天压缩清除 |

- **排序**：先按状态优先级降序，同级优先当前聚焦工作区，再按 `lastActivityAt` 降序；工单卡片聚合态取最高优先级状态，≥2 个会话附计数。撞单告警（正交字段 `collision` 与 30 分钟成对窗口徽章）v0.2 不启用，设计见附录 C.6。

### 6.4 点击 / 跳转矩阵（零 `history:read`）

| `terminalPresence` | 主点击 / 主 CTA | 次级 CTA | 失败与边界 |
| --- | --- | --- | --- |
| `live` | `terminal.focus({ terminalId })`（跨工作区切入并闪烁） | `打开工作区`、`查看工单详情` | `{ focused: false }` → 软 Toast + `[重试聚焦]`；`action_failed`（`terminal_exited` / `terminal_not_found`）→ 摘除存活态并转 `exited`（主 CTA 变为 `[打开工作区]`）；`unavailable` → 提示仅桌面端支持切焦 |
| `exited` / `worktree-only` | `[打开工作区]`（`workspace.open({ workspaceId })`） | `[新开会话]`（T1，带入该票上下文提示词）、`查看工单`、`释放误报`（仅 `hasWork === false`） | 工作区已从 `workspace.list` 消失 → 转 `worktree-deleted`；会话恢复 v0.2 不启用（附录 C.5） |
| `worktree-deleted` | 标 `stale` + `工作树已删除`；`[清理记录]`（追加 `dismiss` 从界面隐藏，不改工单本身） | `[新建 Ticket Worktree]`（T2 重建） | — |

### 6.5 单源多路分发

`work-route-runtime.ts` 为全插件唯一实时态势真源，驱动 3 个下游：

1. **面板**：状态变更经 `250 ms`（来自 `agent.tool.after` 时 `500 ms`）合并去抖后 `orca.panels.post('deck.workroute.changed', snapshot)`（单包 `<16 KiB`，远低于宿主 256 KiB / 200 条每 10 s 上限）；冷启动经 `deck.workroute.snapshot` 拉取。
2. **`delivery.ts`**：同步暴露 `getTicketLiveBinding(workspaceId, ticketKey)` 与 `listIdleAgentTerminals(workspaceId)`，为 DTR Step 1 / Step 2 提供零延迟视图。
3. **状态栏 `deck-workroute`**：§7.1 状态机（含提示态）；与 `focus-active-ticket` 共用高优挑选纯函数。

`notifications.show` 边缘触发器（WorkRoute 跃迁与撞单通知）v0.2 不启用，设计见附录 C.3；跃迁只在面板 WorkRoute 视图与状态栏文案中呈现。

### 6.6 三级 Orca 会话身份链（MCP → Worker IPC，`AUD-04` / `AUD-07`）

扩展 `IpcDeckExecRequest.callerMeta?: { processSessionId, terminalHandle?, paneKey?, orcaAgentSessionId?, providerSessionId?, workspaceId? }`。

1. **Level 1（环境变量精确关联，尽力而为）**：`mcp-server.mjs` 启动时只读采集 `ORCA_TERMINAL_HANDLE`（PTY 终端）、`ORCA_PANE_KEY`（Linux / WSL 终端）、`ORCA_AGENT_SESSION_ID`（结构化 / Agent 会话，**优先**匹配 `agents.list.sessionId`）、`CLAUDE_CODE_SESSION_ID`（**仅第二候选**，须与 `agents.list.sessionId` 核验命中后方可作为 `sessionKey` 关联；v0.2 不写入账本 `orcaSessionId`，附录 C.5）。四个变量因运行模式不同各自独立出现或缺失（Orca 1.4.309 实测：结构化会话中 `ORCA_AGENT_SESSION_ID` 与 `CLAUDE_CODE_SESSION_ID` 均存在且值不相等，`ORCA_TERMINAL_HANDLE` / `ORCA_PANE_KEY` 不存在），**绝不能假设四者同时存在**。命中后 `sessionKey = "orca-session:<sid>"` 或 `"orca-term:<tid>"`。
2. **Level 2（单活跃 Agent 辅助关联）**：无环境命中时，若该 `workspaceId` 下**恰好 1 个**未被认领的 `state === 'working'` Agent，挂辅助展示关联 `correlation: 'single-active'` 供 `terminal.focus`；**账本分桶主键仍保持 Level 3**。0 个或 ≥2 个时绝不猜测。
3. **Level 3（每 MCP 进程稳定唯一兜底）**：`createThinMcpServer()` 初始化时一次性生成 `processSessionId = "orca-mcp:" + process.pid + "-" + crypto.randomBytes(4).toString("hex")`；Worker 无 `callerMeta` 时生成 `orca-worker:<pid>-<hex8>`。任何跨会话固定常量都会把不同会话混为同一 `sessionKey`，令 (c) 的终端绑定与账本归属失真，故严格禁止（S1 已落地：`orca-mcp:<pid>-<hex8>` / `orca-worker:<pid>-<hex8>`，仅 Level 3；Level 1/2 与 `callerMeta` 归 S3）。

### 6.7 精简后 MCP 面：11 Tools / 0 Resources / 2 IPC Routes

| 类别 | 工具 | 处置 |
| --- | --- | --- |
| 5 个只读工具 | `deck_context`、`deck_issue_get`、`deck_map_snapshot`、`deck_issue_list`、`deck_work_route` | 保留并清洗文案；`deck_work_route` 接入实时 `workRouteRunning` |
| 4 个远端票面写工具（`IPC_WRITE_DECK_TOOLS`） | `deck_issue_create`、`deck_map_plan_create`、`deck_map_link`、`deck_issue_patch` | 保留；禁断连重发 + 触发远端快照刷新 + 记账 WorkRoute |
| 1 个 WorkRoute 上报写工具 | `deck_issue_report` | 保留；记账 / 释放 WorkRoute 并单独触发 `onWorkRouteMutated` 刷新实时 WorkRoute 与 `deck-workroute` 状态栏，**不触发远端快照刷新**（`AUD-14`：必须补入 `core-entry` 的独立回调，否则成功后不刷新） |
| 第 11 个工具 | `suggest_next_steps` | 保留；纯文本紧凑降级，无面板 UI（§6.8） |
| 下线 | `deck_status_bar`、`deck_status_refresh`、`deck_status_prefs` | 彻底移除（全仓 27 技能与提示词模板零引用；`visibility: ['app']` 会泄露给通用 MCP 客户端） |

连带精简：MCP Resources `2 → 0`（移除 `ui://matt-skills-deck/suggest.html` 与 `ui://matt-skills-deck/status.html` 及 `resources: {}` 能力声明）；引擎内部 IPC 路由 `4 → 2`（仅保留 `GET /ipc/v1/health` 与 `POST /ipc/v1/deck.exec`；Worker 进程内直调 `runtime.readStatusBar` 与 `services.settingsLogs`）；Web 路由 `38 → 35`。

**契约变更清单（`AUD-09`，`gen-contract.mjs --check` 零漂移）**：

- 移除：`shell.pickDirectory` / `shell.openExternal` / `shell.startConversation`；`deck.shell.openPath`（以 `deck.desktop.openFile` 替代，禁止静默 OS `open`）。
- 扩展：`deck.deliver.send`（`strategy` / `worktree` / `focus` 字段 + 结构化错误码 `relay_failed` 等）；`deck.skills.list` / `deck.skills.install`（§5.8）；`deck.bootstrap` 返回未过期 `pendingNavigationIntent`（§7.2）。`LogsExportData` 维持 v0.1 的 `exportPath`（可选 `content` 字段 v0.2 不启用，附录 C.4）。
- 新增 RPC：`deck.deliver.focus`、`deck.worktree.{create,open}`、`deck.onboarding.{state,dismiss}`、`deck.workroute.{snapshot,focus,reopen,dismiss,release}`、`deck.intent.ack`、`deck.desktop.openFile`、`deck.skills.readDoc`（`deck.workroute.resume`、`deck.rules.*`、`deck.suggestions.dismiss` v0.2 不启用，见 §3.12 撤回令牌表）。
- 新增面板推送事件：`deck.navigate`、`deck.workroute.changed`、`deck.notice`、`deck.changed`、`deck.focus.changed`（`deck.suggestions.changed` v0.2 不启用，附录 C.1）。
- 同步更新 `worker.smoke.test.ts` / `workspace-sync.test.ts` / `rpc-router.test.ts` 断言（`DECK_RPC_HANDLER_COUNT` 随新增 RPC 重算）；清理 `AppShell` / `PrefsSection` 对废弃偏好键的读写；`LogsSection.tsx` 维持 v0.1 的 `exportPath` 导出流程。

### 6.8 `suggest_next_steps`（仅 MCP 工具，修订 1 后无面板 UI）

1. **MCP 工具侧（纯内存、零 IPC、`<1 ms`）**：保持 `resolveSuggestItems` 冻结契约（2–4 条、按 `priority` 0–10 降序截前 4 条、`intro` 显示宽度 ≤30 格、`prompt` ≤500 字、`reason` / `gain` / `cost` 各 ≤48 字；规则留在 `definition.description`，绝不污染 `SKILL.md`）；`_meta` 已在 S1 移除；纯文本降级 `content[0].text` 升级为紧凑 Markdown 排序清单（`下一步建议（共 N 条，按推荐度排序）：` + 每行 `[分值] 标题 — 理由`），`structuredContent: { ok, reason, items, counts, notes }` 不变。
2. **面板与 Worker 侧不承接**：`agent.tool.after` 不捕获该工具、不暂存建议、不推送胶囊事件；`deck.suggestions.dismiss` RPC 与 `deck.suggestions.changed` 推送 v0.2 不启用。建议胶囊的面板 UI（`SuggestBubbleBar`、每终端建议缓存、`agent.prompt.before` 回合清场）完整设计原样移入附录 C.1，作为 v0.3 候选。

### 6.9 Explicit Rule Opt-in（v0.2 不启用；设计见附录 C.2）

修订 1 撤回 Explicit Rule Opt-in（D-B），v0.2 不启用：不注册 `deck.rules.status` / `preview` / `apply` / `remove` 四条 RPC，不冻结 `RULES_V1_SHA256`，不在 Settings / Checks 页提供托管区块行，Deck 绝不写任何 `AGENTS.md`。原「双轨架构」中的轨道 1（Runtime Coordination）即本章 §6.1–§6.8；轨道 2 的完整设计——托管区块 v1 正文（4 条铁律）、5 种状态徽章、标准 4 步交互（预览 Diff → 乐观锁原子写入 → `editor.open` 核对 → 一键精准撤销）、`CLAUDE.md`-only 仓库提示、与 Onboarding Card 严格解耦——原样移入附录 C.2，作为 v0.3 候选。

---

## §7 Orca 原生桌面联动与窄栏 UI/UX 规范（含原型实测锁定值）

### 7.1 双状态栏动态状态机（经 `statusBar.update` 驱动；`text ≤64`、`tooltip ≤256`）

合法枚举（已对照 Host API 1.10 `IconName` 54 项与 `tone` 封闭枚举核验）：本插件只使用 `IconName` ∈ {`layers`, `error`, `warning`, `activity`, `check`, `refresh`}，`tone` ∈ {`neutral`, `accent`, `success`, `warning`, `danger`}（**无 `info`**）；全部中英文样例 `≤30` 字符。

`deck-workroute`（按优先级，命中即止）：

| # | 条件 | `icon` / `tone` | `text`（zh / en） |
| --- | --- | --- | --- |
| 0 | **提示态**：导航命令（`open-workroute` / `new-demand` / `run-skill`）发出后 300 ms 内无 `deck.intent.ack`，且意图未过期（15 s） | `layers` / `accent` | `点击打开 Deck · <intent label>` / `Open Deck · <intent label>`（`<intent label>` ∈ `打开 WorkRoute` / `Open WorkRoute`、`新建需求` / `New Demand`、`运行技能` / `Run Skill`） |
| 1 | 存在 `blocked` 终端 | `error` / `danger` | `Deck #<n> 阻塞 · 2运行` / `Deck #<n> blocked · 2 active` |
| 2 | 存在 `waiting` 终端 | `warning` / `warning` | `Deck #<n> 待输入 · 2运行` / `Deck #<n> waiting · 2 active` |
| 3 | 存在 `working` 终端 | `activity` / `accent` | `Deck #<n> 运行中 · 可接3` / `Deck #<n> working · 3 ready` |
| 4 | 当前工作区无活跃 Agent（空闲） | `layers` / `bugs > 0 ? "danger" : diagnostics > 0 ? "warning" : "neutral"` | `可接 3 · 故障 1 · 诊断 2` |
| 5 | 无聚焦本地工作区 | `layers` / `neutral` | `Deck: --` |

Tooltip（`≤256` 字）列出工作区名、活跃票号与 `working / waiting / blocked` 计数及工单三项计数；提示态 tooltip 为 `Orca MattPocock Deck — 面板未响应，点击打开并跳转到<view>`。提示态优先于下文全部正常状态；意图过期（15 s）或被点击消费后立即回到正常状态机。点击提示态的 `deck-workroute` 项执行其绑定命令 `open-workroute`（§7.2 第 2 步：存在挂起意图时以其 `view` 为导航目标并消费该意图）。

`deck-env`：

| # | 条件 | `icon` / `tone` | `text`（zh / en） |
| --- | --- | --- | --- |
| 0 | **提示态**：直接命令失败——`focus-active-ticket` 无存活可聚焦终端、`refreshStatus` 错误 / 降级 / 无聚焦工作区（15 s 内） | `error` / `danger` | `命令失败 · <短原因>` / `Command failed · <short reason>`（短原因 ≤12 字，如 `无存活终端` / `No live terminal`、`刷新失败` / `Refresh failed`） |
| 1 | 刷新进行中 | `refresh` / `neutral` | `刷新中…` / `Refreshing…` |
| 2 | 后端就绪且检查全过 | `check` / `success` | `✓ GitHub` / `✓ Markdown` |
| 3 | Onboarding 未完或部分检查未过 | `warning` / `warning` | `环境 4/6` / `Env 4/6` |
| 4 | 快照降级 / 认证失败 | `error` / `danger` | `Deck 降级` / `Deck degraded` |
| 5 | 无聚焦工作区 | `check` / `neutral` | `环境 --` |

`deck-env` 提示态 15 s 后回到上表正常状态机；期间若触发刷新则先显示 `刷新中…`，刷新结束仍未超时则恢复提示态剩余时长。

### 7.2 15 s 内存导航意图 + `panels.post('deck.navigate')` + 300 ms `deck.intent.ack` 握手

Host API 1.10 无 `panels.open` / `panels.reveal`；`commands.run('sidebar.right.toggle')` 是盲切换（右侧栏已开时反而关闭）；`plugins.open` RPC 属 `host-admin`。**架构拍板**：严禁 `commands.run('sidebar.right.toggle')`，不采用 Worker 子进程 `orca plugin open` 逃生舱；统一采用纯 Host API 三步握手（并向 Orca 上游登记 `panels.open` / `statusBarItems[].panel` 诉求）。

1. **双写**：涉及面板导航的命令（`open-workroute`、`new-demand`、`run-skill`、`runChecks`）生成唯一 `intentId`，写入 Worker 内存 `pendingNavigationIntent = { id, view, filter?, ticketKey?, expiresAt: Date.now() + 15_000 }`，同时 `orca.panels.post('deck.navigate', intent)`。
2. **存活确认（300 ms 窗口）**：已挂载且可见（`!document.hidden && width > 0`）的面板收到后立即切视图并回发轻量 RPC `deck.intent.ack({ id })`（Worker 清除意图并取消兜底）；300 ms 内无 ack（`whenHidden: "keep"` 仅 best-effort、无通道时 `panels.post` 静默丢弃）→ 保留 15 s 意图并将 `deck-workroute` 状态栏项切入**提示态**（§7.1）：`点击打开 Deck · <intent label>`，`accent` 色调，持续至意图过期（15 s）或被点击。点击提示态的 `deck-workroute` 项执行其绑定命令 `open-workroute`；该命令在存在未过期 `pendingNavigationIntent` 时不再新建 `workroute` 意图，而是直接以挂起意图的 `view` 为本次导航目标（即挂起意图被消费），面板打开后一次性落入该视图。桌面通知兜底 v0.2 不启用（附录 C.3）。
3. **冷启动消费**：面板挂载拉取 `deck.bootstrap` 时，Worker 返回尚未过期的意图并立即清空（一次性消费，防刷新反复跳转）。

命令行为：`open-workroute` / `new-demand` / `run-skill` 在面板可见时静默切视图，面板不可见时经 §7.1 `deck-workroute` 提示态兜底；`refreshStatus` 无论面板开关均执行完整刷新并以状态栏更新为主反馈，仅在失败 / 降级 / 无聚焦工作区时让 `deck-env` 进入 15 s `danger` 提示态；`focus-active-ticket` 为纯 Worker 直达（面板开 / 关一致），仅在无存活可聚焦终端或 headless 时让 `deck-env` 显示 15 s `danger` 短提示（如 `命令失败 · 无存活终端`）；`runChecks` 面板关闭时以 `deck-env` 文案呈现结果（如 `环境 4/6`）。两类提示态 15 s 后各自回到 §7.1 的正常状态机；桌面通知 v0.2 不启用（附录 C.3）。

### 7.3 桌面通知（v0.2 不申请 `notifications:show`；设计见附录 C.3）

修订 1 撤回桌面通知（D-C），v0.2 不申请 / 不启用：Capability `notifications:show` 与设置 `notificationsEnabled` 不进入 Manifest，原「仅允许 4 类高信号事件 / 严禁通知 / 硬冷却与突发上限」纪律整体延后 v0.3，完整设计原样移入附录 C.3。v0.2 的承接方式：

- 面板关闭态导航命令兜底（原场景 ③）→ §7.1 `deck-workroute` 提示态（300 ms 无 ack 后显示 `点击打开 Deck · <intent label>`，15 s）。
- 无面板态直接命令异常（原场景 ④）→ §7.1 `deck-env` 提示态（`命令失败 · <短原因>`，`danger`，15 s）。
- WorkRoute 关键跃迁与跨会话撞单告警（原场景 ①②；撞单告警本身 v0.2 不启用，附录 C.6）→ 只在面板 WorkRoute 视图与 `deck-workroute` 状态栏文案 / tooltip 中呈现，不弹系统通知。

### 7.4 桌面能力边界与安全校验

| 能力 | Capability | 唯一合法运行面 | 触发入口 | 安全校验与硬契约 | 降级 |
| --- | --- | --- | --- | --- | --- |
| `orca.shell.openExternal(url)` | **零权限** | 仅面板（Worker 调用必报 `not_permitted`） | 远程 Issue / PR 链接；建仓后远端 URL；上游 `mattpocock/skills` 文档外链 | **同步用户手势铁律**：在 `onClick` / `onKeyDown` 回调内同步直接调用（`navigator.userActivation.isActive === true`），**调用前严禁任何 `await`**；经 `new URL(raw)` 解析，仅允许 `https:` 与 `http:`，拒绝 `javascript:`、`file:`、`data:`、`blob:`、`vbscript:`、`mailto:`，长度 `≤4,096` 字符（低于 Orca 8,192 上限），拒绝含控制字符 URL | API 不存在或 `{ opened: false, reason: 'consent-unavailable' }` → 复制 URL 到剪贴板 + 可手动复制提示条；`reason === 'cancelled'` → 静默结束 |
| `orca.host.call('editor.open', { workspaceId, path })` | `workspace:write` | 仅 Worker（面板发 `deck.desktop.openFile` RPC） | 本地 Markdown 工单与 `.scratch/handoff/*.md`；`AGENTS.md` / `CLAUDE.md` / `GLOSSARY.md` / `docs/agents/**` / `docs/adr/**`；工作区内技能 `.claude/skills/<name>/SKILL.md`、`.agents/skills/<name>/SKILL.md`、`.agent/skills/<name>/SKILL.md` | ① `workspaceId` 须命中 `workspace.list`（已知本地工作区）；② 相对路径格式护栏：拒绝前导 `/`、Windows 盘符、`..`、NUL 字节、长度 `>1,024`；③ 两道防越界：`fs.realpath` 落于规范工作区根内且为普通文件，且匹配上述**路径白名单**（拒绝 `.env` / 密钥等任意系统文件）；④ 工作区外全局技能 `~/.claude/skills/`、`~/.agents/skills/` **严禁传给 `editor.open`**，统一由面板内置双语阅读器 `deck.skills.readDoc` 承接并附复制路径按钮 | `unavailable`（headless）或 `action_failed` → 面板内 Markdown 只读预览 + `复制工作区相对路径`；**绝不静默调用 OS `open`** |
| 诊断日志导出（沿用 v0.1） | 零权限（Worker 自有 `dataDir`） | Worker（面板发 `deck.logs.export`） | 设置页「导出诊断日志包」 | Worker 侧脱敏后原子写 `${dataDir}/cache/logs/`（`0600`），`LogsExportData` 只返回 `exportPath`，面板展示路径 + `复制导出路径`；不增加 `content` 字段，`orca.files.saveAs` v0.2 不启用（附录 C.4） | 沿用 v0.1 |

**Worker CLI 禁令精确边界**：严禁调用 `commands.run` 或 `host-admin` 类越权 CLI（如 `orca plugin open`）绕过面板 / UI 契约；**不禁止**受控的 T3b `orca terminal send --terminal <id> --text <prompt> --enter --json`（Host API 1.10 无原生 `agentPrompt`，§4.3）。

### 7.5 Headless Chrome 窄栏原型锁定规则（488 PASS / 0 FAIL 基线）

验证环境：真实 `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --headless=new --remote-debugging-port=0` + Node 24 原生 WebSocket CDP（零外部依赖、零外部网络），复用 `packages/mattpocock-deck/src/panel/orca.css` 与 `tests/browser-harness.mjs` 的 22 个 `--orca-*` 亮 / 暗宿主变量；视口高 `760 px`、`deviceScaleFactor: 2`。原型与断言脚本随仓保存于 `docs/prototype/v0.2-narrow-pane/`（`index.html`、`styles.css`、`app.js`、`verify.mjs`，零依赖；运行 `node verify.mjs` 在同目录生成 `verify-results.json` 与 `shots/` 40 张 2× PNG，两者已 gitignore）；S6 / S7 必须把 `verify.mjs` 的门禁断言移植进 `packages/mattpocock-deck/tests/`（§10 L3）。

1. **单容器单滚铁律**：`.ms-shell { container-type: inline-size; container-name: ms-shell; height: 100vh; overflow: hidden; }`；头部 `.ms-header` 固定；主内容区 `.ms-main` 为全应用**唯一** `overflow-y: auto` 滚动容器；多行输入 `<textarea>` 自动增高（`resize: none; overflow: hidden`）；Diff `<pre>` 用 `white-space: pre-wrap; overflow-wrap: anywhere; overflow: visible`；嵌套纵向滚动数必须为 `0`。
2. **`@container ms-shell` 三档断点**（取代原假设的 `400 px` 堆叠阈值）：

| 断点 | 布局与尺寸 | 文案预算 |
| --- | --- | --- |
| `<= 359 px`（320 px 极窄栏） | 主边距 `6 px`；Topbar 标签内边距 `0 5px` + `11 px` 字号（5 个 Tab 含 WorkRoute 计数角标总宽 `≤240 px`，绝不横向溢出）；新建需求双卡**单列堆叠**；Diff 预览 `.ms-diff-box { font-size: 10.5px; padding: 6px; }`；主按钮 `min-width` 放宽（实测 `55.7 px`） | 短文案：`+ 新建`、`▶ 推进` / `▶ 查看` / `▶ 补充` / `▶ 继续`、`▶ 一键初始化`（每按钮 `≤4` 汉字） |
| `360–399 px`（380 px 默认窄栏） | 主边距 `8 px`；按钮高度在 `>= 380 px` 升至 `30 px`；新建需求切 **2 列并排**；技能行主按钮显示 `▶ 运行` | 完整文案：`+ 新建需求`、`▶ 推进工单`、`▶ 一键初始化 (/setup-matt-pocock-skills)` |
| `>= 400 px`（460 px 宽栏） | 技能行主按钮展开命令名 | `▶ /code-review` 等 |

3. **Split Control 铁律**：`[▶ primary]` 与 `[▾]` 为两个独立 `<button>`，物理分离 `gap: 4px`；`[▾]` 固定宽 `28 px`、高 `28 px`（`<380 px`）/ `30 px`（`>=380 px`），`aria-haspopup="menu"`、`aria-expanded`、`aria-label="更多派发选项"`；下拉菜单挂载到独立顶层 `#dropdown-layer`（`position: fixed; max-width: min(256px, calc(100vw - 12px))`），打开时以 `6 px` 视口留白动态钳制四边坐标，不足时自动向上翻转；键盘：`Tab` 顺序主按钮 → `[▾]`，`Enter` / `Space` / `ArrowDown` 打开，`ArrowUp` / `ArrowDown` 移动，`Esc` 关闭并归还焦点至 `[▾]`。主按钮动态文案：`分诊讨论` / `推进工单` / `故障排查` / `接手确认` / `补充信息` / `拆票` / `核对完成`；该票已有存活 WorkRoute 绑定终端时自动切换为 `继续处理`（`waiting` / `done`）或 `查看终端`（`working` / `blocked`，带脉冲圆点）。
4. **Sticky Footer 无透字贴底公式**：`.ms-main.has-subview { padding-bottom: 0 }` + `.orca-subview { min-height: 100%; display: flex; flex-direction: column }` + `.orca-subview-actions { position: sticky; bottom: 0; z-index: 15; margin: auto -8px 0 -8px; background: var(--ms-bg); border-top: 1px solid var(--ms-border) }`（`<=359px` 负边距同步为 `-6px`）；底栏必须不透明（`elementFromPoint` 遮挡验证）。
5. **Toast 纪律**：全局底栏最多同时 `1` 条（队列上限 `3`，新错误优先顶替成功 Toast）；成功 `3.5 s` 自动消失（悬停 / 键盘聚焦暂停计时，至多 1 个动作按钮 + 关闭 `×`）；运行中终端冲突提示 `persist: true` 常驻，自带 `[另开终端派发]` 与 `[新建 Ticket Worktree]`；告警与错误持久直到用户关闭并给出明确下一步按钮。
6. **WorkRoute 与 Onboarding Card 密度**：Card 固定单步展开、高度预算 `≤220 px`，点击 `[稍后引导]` 卸载并在 Topbar 显示琥珀色 `引导 k/4` 胶囊（含 `6 px` 指示圆点），点击即刻重开；WorkRoute 严格按 `blocked > waiting > working > done > stale` 排序，左侧 `3 px` 状态色条 + 右侧状态胶囊；`exited` / `worktree-only` 行主 CTA 为 `[打开工作区]`、次级 `[新开会话]`（§6.4）；`≥4` 并发 Ticket Worktree 仅顶部软提醒不阻断。
7. **新建需求双卡抗长命令铁律**（勘误后锁定）：标题行只放标题（`.ms-demand-name`，`12 px / 600`），不再放命令徽章；命令由链路首个 token 承载并以 `--ms-link-fg` 强调（`.ms-chain-token.is-lead`）。链路按不可切断的步骤渲染：`A → B → C` 拆为若干 `.ms-chain-step`（`display: inline-block; white-space: nowrap`，每步 = 一个 token + 尾部箭头 `margin: 0 3px`），`.ms-demand-chain { overflow-wrap: normal; word-break: normal }`，因此只在箭头边界换行且新行不以孤立箭头开头（`380 px` 实拍 `/grill-with-docs →` | `/to-spec → /to-tickets`）。说明与链路字号不变（`11 px` / `10 px` 等宽）。入口命令取自真实模板：探索流程 `newWayfinder`（`/wayfinder`）、实施流程 `newSpec`（`/grill-with-docs`）。

### 7.6 Deck 派生令牌（保留 22 个 `--orca-*` 宿主变量不变，零硬编码适配任意宿主主题）

| 令牌 | 定义 / 取值 | 用途与实测对比度 |
| --- | --- | --- |
| `--ms-control-border` | `color-mix(in srgb, var(--orca-border) 30%, var(--orca-muted-foreground))` | 交互控件边框（`<textarea>`、次级按钮、`[▾]`、单选卡片、中性徽章）；亮色 **`3.47:1`** on `#f6f8fa`、暗色 **`3.73:1`** on `#161b22`（满足 WCAG 2.1 SC 1.4.11 `≥3.0:1`）。直接使用 `--orca-border`（`#d0d7de` 亮 / `#30363d` 暗）实测仅 `1.36–1.45:1` / `1.49:1`，**禁止** |
| `--ms-border` | 结构分隔线派生变量 | 仅用于非交互结构分隔线与卡片底框 |
| `--ms-link-fg` | 亮 `#0969da` / 暗 `#79c0ff`（原型锁定值；S6 可由 `--orca-*` 语义变量派生，但验收对比度必须 `≥4.5:1` 且不低于原型实测） | 所有强调文字前景（胶囊分值、斜杠命令、链接）。暗色主题 **严禁**用 `--orca-primary`（`#1f6feb`）作正文 / 链接前景（在 `#161b22` 上仅约 `3.5:1`）；它只适合作白字按钮背景（`4.63:1`） |
| `--ms-bg` | 面板背景派生变量 | Sticky Footer 不透明背景 |

### 7.7 原型实测基线（实施验收的数值下限 / 上限）

**矩阵总览**：`320 / 380 / 460 px × light / dark × 14 交互态 = 84` 单元 + 8 组新建需求 A/B + 14 项真实鼠标点击端到端断言；自动门禁 **488 PASS / 0 FAIL**（新增 `demandTitleSingleLine` 与 `demandChainNoMidTokenBreak` 共 36 条断言；链路已分 token 而 CSS 未修时实测红灯：`/to-spec` 2 个 rect、盒子 `142.4 px` vs 单行文本 `48.2 px`）；`Runtime.consoleAPICalled` / `exceptionThrown` / `Log.entryAdded` 错误 `0`；横向溢出（`documentElement.scrollWidth <= innerWidth` 且 `.ms-main.scrollWidth <= clientWidth`）`84/84 = 0 px`；嵌套纵向滚动 `84/84 = 0`；Split Button `gap ≥4px`、`height ≥28px`、`0` 重叠；Dropdown 钳制 `6/6`；Sticky Footer 遮挡 `12/12`；WCAG 2.1 AA（文本 `≥4.5:1`、控件边框 `≥3.0:1`，Canvas 实绘 alpha 混合计算）`84/84`。

Onboarding Card 实测高度（px）：

| 阶段 / 状态 | `320` | `380` | `460` |
| --- | ---: | ---: | ---: |
| Stage 1 安装 27 个本地技能 | `155.9` | `139.9` | `139.9` |
| Stage 2 选择工单后端（2×2 网格） | `195.0` | `195.0` | `195.0` |
| Stage 3 初始化仓库协作规范 | `141.8` | `125.9` | `125.9` |
| Stage 4 核心自检（仅失败项） | `163.0` | `163.0` | `163.0` |
| Conflict 态（inline alertdialog + 3 条差异路径） | `335.0` | `319.0` | `303.1` |

Split Control、Dropdown 与 WorkRoute 实测：

| 指标 | `320` | `380` | `460` |
| --- | --- | --- | --- |
| `[▶ primary]` 与 `[▾]` 间距 | `4.0 px` | `4.0 px` | `4.0 px` |
| 按钮高度（primary / caret） | `28.0 / 28.0 px` | `30.0 / 30.0 px` | `30.0 / 30.0 px` |
| `[▶ primary]` 宽度 | `55.7 px`（`▶ 推进`） | `83.7 px`（`▶ 推进工单`） | `83.7 px` |
| `[▾]` 宽度 / 重叠 | `28.0 px` / `0` | `28.0 px` / `0` | `28.0 px` / `0` |
| Dropdown 钳制（`x..right`, `y..bottom`, 宽 `238.9`） | `64..302.9`, `279..418` | `122..360.9`, `256..395` | `202..440.9`, `256..395` |
| WorkRoute 5 态行高（`blocked / waiting / working / done / stale`） | `87 / 63 / 63 / 112 / 92` | `63 / 63 / 63 / 92 / 92` | `63 / 63 / 63 / 92 / 92`（`done` 行高原含已撤回的恢复 CTA，S6 以 `[打开工作区]` + `[新开会话]` 重测且不得超过） |
| Confirm Dispatch 滚动中段（`scrollHeight / clientHeight / scrollTop`） | `1083 / 693 / 100` | `855 / 691 / 100` | `787 / 691 / 96` |

新建需求双卡 A/B（锁定）：

| 视口 | 布局 | `grid-template-columns` | 卡片高度 | 结论 |
| --- | --- | --- | --- | --- |
| `320` | 强制并排 | `151px 151px` | `102 / 102` | **淘汰**（比堆叠高 `30 px`，`151 px` 列内链路折 2 行） |
| `320` | **单列堆叠** | `308px` | `72 / 72` | **锁定**（`≤78 px` 预算内，链路单行） |
| `380` | **双列并排** | `179px 179px` | `102 / 102` | **锁定**（标题单行、链路 2 行；比堆叠省 `48 px` = `72 + 6 + 72 − 102`） |
| `460` | **双列并排** | `219px 219px` | `87 / 87` | **锁定**（链路 1 / 2 行） |

勘误后候选对比（`380 px` 并排卡高 / 标题行数）：保留徽章 + `overflow-wrap: anywhere` 为 `121 / 2`（缺陷态）；徽章缩到 `10 px` 为 `104 / 1`（余量仅 `7.7 px`，`320 px` 并排仍 `122 / 2`，淘汰）；去掉徽章为 `102 / 1`（锁定）。

对比度实测底线：Light 最低文本 `4.58:1`（新建需求选中卡片底色上的强调链接 `#0969da` on `#eef1f4`，余量仅 `0.08`，S6 若调整选中底色必须重测该对）、其次 `4.77:1`（`badge-working` `#0969da` on `#eff6ff`）、`5.19:1`（`btn-primary` `#ffffff` on `#0969da`）；Dark 最低文本 `4.63:1`（`#ffffff` on `#1f6feb`）；控件边框 Light `3.47:1` / Dark `3.73:1`（§7.6）。

新建需求内联双卡内容（说明文案为原型示例稿，S6 定稿）：卡片 A 探索流程（示例说明 `模糊想法先画决策地图，拆解调研/原型/追问`，链条 `/wayfinder → 调研/原型 → /to-spec`，模板 `newWayfinder`）；卡片 B 实施流程（示例说明 `明确需求直接出计划、验收规格与工单`，链条 `/grill-with-docs → /to-spec → /to-tickets`，模板 `newSpec`，起始命令见 `packages/mattpocock-deck/src/panel/generated/prompt-data.ts:263`（S1 已迁移））；次级链接 `或：报告 BUG 缺陷`（`newBugWayfinder`）。选中后滑出自动增高文本框（3→6 行，placeholder `描述想解决的问题或目标…`）与底栏 `[▶ 开始探索]` / `[▶ 开始实施]`（T1，用户输入拼入模板末尾 `## 需求描述`）+ `[▾]`（`在 Ticket Worktree 启动`、`编辑完整提示词 (Confirm Dispatch)`）。

### 7.8 面板视觉减负的收口决定（关闭规划地图「Not yet specified」第 3 项「面板视觉减负与信息密度打磨」）

- **卡片紧凑度与深浅色对比度**：不单独立票，直接以 §7.5–§7.7 的原型锁定值作为 S6 的验收标准（断点、Split Control、Sticky Footer、`--ms-control-border` / `--ms-link-fg`、密度预算）。
- **加载骨架屏**：v0.2 不新增动效类骨架；仅约束现有加载态遵守三条最小规则——① 骨架块不得引入嵌套纵向滚动（`.ms-main` 仍是唯一滚动容器）；② 骨架块使用 `--ms-border` / `--ms-bg`，不得以 `--orca-border` 充当交互控件边框；③ 任何过渡动效必须响应 `prefers-reduced-motion`。更深的视觉打磨（自定义骨架动效、信息架构重排）延后至 v0.3 视真机反馈再立票。

---

## §8 状态持久化总表、v0.1 → v0.2 平滑迁移与发布节奏

### 8.1 全量持久化落点表（关闭规划地图「Not yet specified」第 2 项「状态持久化落点与既有数据兼容」；第 1 项「v0.2 规格汇总形态与实施切片节奏」由本 Spec 全文与 §8.2、§8.3、§9 共同收口）

| 数据 | 落点 | 写入方 / API | 作用域 | 限制 | 保留与清理 |
| --- | --- | --- | --- | --- | --- |
| 5 项插件设置 | Orca `contributes.settings`（`settings.get` / `settings.set`，`settings:own`） | Worker | 全局用户级 | 键名固定 §3.7 | 永久 |
| 面板 UI 语言 | `<dataDir>/ui-prefs.json`，键 `matt-deck:locale`（`"zh" \| "en"`） | `settingsLogs.setPrefs` | 全局 | 键长 `≤256` | 永久；独立于技能 `manifest.lang` |
| 工作区派发覆写 | 同文件，键 `matt-deck:dispatch:ws:<wsHash16>`（`wsHash16 = sha256(canonicalWorkspaceKey).slice(0,16)`），JSON `{ workspacePath, defaultMode?, agent?, autoFocus?, baseBranch?, updatedAt }` | 同上 | 单工作区 | 哈希定长防越过 `settings-logs-service.ts` 的 256 字符硬校验 | 仅用户显式「设为本工作区默认」时写入；LRU 上限 64 条；Settings「恢复跟随全局默认」删除 |
| Onboarding 收起记录 | 同文件，键 `matt-deck:onboarding:proj:<projHash16>`（Git 项目按 `projectId`，跨 Ticket Worktree 共享）/ `matt-deck:onboarding:ws:<wsHash16>`（非 Git），JSON `{ dismissedAt, dismissedStageHash }` | 同上 | 项目 / 工作区 | 同上 | 4 阶段全通过自动清除 |
| WorkRoute 账本 | `<dataDir>/work-route/<wsHash>.jsonl`（`WorkRouteLedgerRecord`，`v: 4`；`wsHash` 沿用 v0.1 `work-path-store.ts` 的项目根键哈希，保证与旧 `<wsHash>.json` 一一对应） | 引擎 `deck/shell/work-path-store`（原子追加 + 阈值压缩） | 项目级 | `2 MiB` UTF-8 | 30 d 保留 / 24 h 在办；写盘前 `work-path-privacy.ts` 脱敏；不持久化 `orcaSessionId`（附录 C.5） |
| 技能托管清单 | `<targetDir>/.matt-deck-skills.json` | `skill-installer.ts` 经 `atomic-fs.ts` | 4 个目标目录各自 | — | 随安装 / 更新重写 |
| 超长 / 超阈提示词 | `<dataDir>/prompts/<ts>-<rand8>.md`（`0600`） | `delivery.ts` | 单次 | — | Worker 启动清理 `>7 d` |
| 15 s 导航意图 | Worker 内存 `pendingNavigationIntent` | 命令 | 瞬时 | — | TTL 15 s；300 ms 无 ack 时驱动 `deck-workroute` 提示态（§7.1）；**不申请 `storage:own`** |
| Hook 内存态 | `terminalId↔ticketKey` 绑定表（`agent.tool.after` 写入，WorkRoute 读出） | Hook / Runtime Coordination | 瞬时 | — | 随 WorkRoute 快照刷新；进程退出即清 |
| 派发草稿表 | 面板内存 + sessionStorage | Confirm Dispatch | `${canonicalWorkspaceKey}::${actionKey}` | — | 派发成功清空 |
| SQLite 快照 | `<dataDir>/snapshots/`（`snapshotRootDir` 显式注入） | 引擎 | — | — | 沿用 v0.1，路径不变 |
| plan cursor | `<dataDir>/deck-plans`（`planCursorDir` 显式注入） | 引擎 | — | — | 一次性只读迁移旧缓存（§8.2） |
| 工作区同步 | `<dataDir>/host-workspace.json` | `workspace-sync.ts` | — | — | 沿用 v0.1 |
| IPC 发现 | `<dataDir>/sidecar-ipc.json`（历史文件名，v0.2 保留以兼容运行中的 MCP 进程） | 引擎 `ipc-server.ts` | — | — | 沿用 v0.1 |
| MCP 引导副本 | `<dataDir>/mcp-server.mjs` | `mcp-sync.ts` | — | — | 与 bundle SHA-256 不一致时重拷 |
| 数据目录指针 | `<home>/.orca/mattpocock-deck/data-dir.json` | Worker（原子写） | 全局 | `{ "dataDir": "<绝对路径>" }` | 设置指向非默认目录时写入；回到默认目录时删除；由环境变量决定时不动；缺失或损坏时 MCP 进程回退默认目录 |
| 诊断日志导出 | `<dataDir>/cache/logs/` | 引擎（`deck.logs.export`，仅 `exportPath`） | — | — | 沿用 v0.1；`orca.files.saveAs` v0.2 不启用（附录 C.4） |
| 后端选择 | `<workspaceRoot>/docs/agents/workspace.yaml` | 仅显式 `deck.workspace.selectBackend` | 仓库 | — | 用户文件，Deck 绝不自动写 |

`dataDir` 推导（Worker 与 MCP 进程同一规则）：`ORCA_MPD_DATA_DIR` → 设置 `dataDir`（支持 `~`）→ `~/.orca/mattpocock-deck`。MCP 进程读不到 Orca 设置，所以设置这一级经上面的指针文件传递（工单 #12 回写，2026-12-15）。

### 8.2 v0.1.0 → v0.2.0 平滑升级策略

| 项 | v0.1.0 | v0.2.0 | 迁移规则 |
| --- | --- | --- | --- |
| 版本 / `engines.orca` | `0.1.0` / `>=1.4.300` | `0.2.0` / `>=1.4.308` | 宿主低于 1.4.308 时拒绝安装（Manifest 校验） |
| Capabilities / Hooks / Events | 4 / 0 / 3 | 7 / 1 / 4 | 引发审批指纹重审（见下） |
| Commands | 2 | 6 | 保留 `refreshStatus` / `runChecks` ID，既有快捷键不失效 |
| Status Bar | `deck-counts` / `deck-env`→`runChecks` | `deck-workroute` / `deck-env`→`refreshStatus` | 无持久化状态；`StatusBarItemId` 枚举更新 |
| `defaultDeliveryMode` | `'launch'` / `'type'` | `'auto'` / `'new-terminal'` / `'ticket-worktree'` | 读取时自动映射 `'launch' → 'new-terminal'`、`'type' → 'auto'`，并各写回一次（每个 Worker 激活周期至多一次）；枚举外的未知值读取按 `auto`，不写回 |
| `deliveryAutoEnter` | 默认 `false` | 默认 `true` | 仅未显式设置时采用新默认；用户显式值保留 |
| `dispatchAutoFocus` | — | `true` | 新增键取默认（`notificationsEnabled` 随 D-C 撤回，v0.2 不启用，附录 C.3） |
| `ui-prefs.json` 遗留键 | 3 个内联条键 | — | 静默忽略、零报错、不迁移值（§3.12） |
| 面板内联条偏好 | 3 个内联条键及对应的面板开关（发送模式 / 自动中间条 / 状态条位置） | 开关移除，面板状态条固定在底部 | 发布说明需注明：把状态条移到顶部或隐藏过的用户会回到底部 |
| WorkRoute 账本 | `<dataDir>/home/.dsh/mattskillsdeck/work-path/<wsHash>.json`（v3；或 `<home>/.dsh/mattskillsdeck/work-path/`） | `<dataDir>/work-route/<wsHash>.jsonl`（v4） | `.jsonl` 不存在且旧文件存在 → 只读一次性导入（临时文件 + 原子 `rename`，旧文件不改不删） |
| plan cursor | `.dsh-mattskillsdeck-cache/deck-plans`（经编译期 shim 重定向） | `<dataDir>/deck-plans` | 新目录为空且旧目录存在 → 一次性只读复制 |
| SQLite 快照 | `<dataDir>/snapshots/` | 同 | 路径不变，零迁移 |
| `mcp-server.mjs` | `<dataDir>/mcp-server.mjs` | 同 | `mcp-sync.ts` 比对 SHA-256 不一致即重拷；已运行的 MCP 进程保持旧工具面直至该智能体会话重启（安装后提示「请新开对话或重启当前智能体会话」覆盖此场景） |
| 技能安装 | 无清单 | `.matt-deck-skills.json` | 首次探测无清单且目录哈希 ≠ 内置 → `conflict`（不静默覆盖）；用户 `[覆盖…]` 确认后写清单 |
| RPC 契约 | `upstream-contract.d.ts` / 44 handlers | `deck-contract.d.ts` / 重算 | `gen:contract --check` 零漂移 |

**审批指纹重审的预期说明**：Orca 的安装 / 更新审批覆盖 `execution`、`capabilities` 与 `hooks`（Hooks 零额外 Capability，但与 `trusted-worker` 一并在审批界面披露）。Manifest 由 4 → 7 Capabilities、0 → 1 Hooks 必然使旧审批失效并触发重新审批，预期列出新增 `workspace:write`、`workspace:create`、`agent:read` 与 `agent.tool.after`（`notifications:show` v0.2 不申请、`agent.prompt.before` v0.2 不注册 / 不启用，附录 C.1 / C.3）。宿主对审批失效 / 禁用 / 重载中的插件会把 Hook 强制降级为 `pass`（即使配置 `onError: "deny"`），不会锁死宿主。**测试要求**：L4-1 必须在真实宿主上实测并记录 (a) 是否弹出重新审批及审批文案；(b) 批准前 Worker 与 Hook 的实际行为；(c) 批准后 Worker 正常启动且 `orca plugin inspect` 指纹更新。实施不得在未实测的情况下假定宿主行为，实测结论写入发布说明。

### 8.3 发布节奏与 `orca-catalog.json` 发布前置门禁

- **节奏**：S1–S6 在 `mm-zcx/orca-mattpocock` 分支按切片落地，每片合并前通过 L1–L3；S7 执行 L4 真机回归；全部通过且用户明确确认后发布 `v0.2.0`。开发期仅通过本地文件夹 `orca plugin validate / inspect / test plugins/mattpocock-deck` 验证，**不写入 catalog**。
- **catalog 写入门禁（全部满足才允许编辑 `orca-catalog.json`）**：① L1 全绿；② L2 全绿（含变异矩阵与双插件共存）；③ L3 全绿（84 单元 + 8 组 A/B + 488 断言移植）；④ L4 全部检查项通过并留存记录（含 L4-1 升级审批实测）；⑤ `npm run validate:catalog`（`orca plugin validate orca-catalog.json`）通过；⑥ 用户明确确认。
- **catalog 条目形状**（遵循现有 `mm-zcx.team-agent-router` 条目约定）：`id: "mm-zcx.mattpocock-deck"`、`source: { kind: "git", url: "https://github.com/mm-zcx/Orca-plugin.git", ref: "main", path: "plugins/mattpocock-deck" }`、`ownerId` 与现有条目一致、`releases[0] = { version: "0.2.0", commit: <发布提交 SHA>, contentHash: <orca plugin inspect --json 输出>, execution: "trusted-worker", minimumOrca: "1.4.308", name: "Orca MattPocock Deck", contributes: [panels ×1, commands ×6, events ×4, hooks ×1, statusBarItems ×2, mcpServers ×1], capabilities: [§3.2 的 7 项] }`。
- **版本纪律**：`v0.2.x` 仅限缺陷修复；任何 Capabilities / Hooks 变更必须 bump minor 并重走 §3 权限门禁。`skills-source.json` 的技能版本（`v1.3.2`）独立于插件版本，技能资产升级不要求 bump 插件 minor，但必须重跑 `skills:verify`。

---

## §9 v0.2 实施切片计划（Vertical Slices，可直接拆分为实施工单）

每片为一个高内聚、可由单 Agent 会话闭环的垂直切片；合并顺序 S1 → S2 → {S3, S4} → S5 → S6 → S7（S3 与 S4 可并行，S4 依赖 S3 暴露的两个只读接口，可先以接口桩并行开发）。修订 1（§0.2）后各片按保留范围重切：S1 已完成；S2–S7 的内容以下文为准，被撤回功能（附录 C）不得在任何切片中实施。

**工单映射**（2026-12-15 发布，均为规格 [#11 Orca MattPocock Deck v0.2 体验升级实施规格](https://github.com/mm-zcx/Orca-plugin/issues/11) 的子 issue，阻塞关系为 GitHub 原生依赖）。工单按用户行为切成纵向切片，与下面的切片不是一一对应；每张工单的 Parent 段写明它主要落在哪一片：

| 切片 | 工单 |
| --- | --- |
| S2 | [#12 升级底座：设置迁移、数据目录统一与 MCP 工具面精简](https://github.com/mm-zcx/Orca-plugin/issues/12) |
| S3 | [#13 实时 WorkRoute 引擎与状态栏](https://github.com/mm-zcx/Orca-plugin/issues/13)、[#17 WorkRoute 视图与命令导航](https://github.com/mm-zcx/Orca-plugin/issues/17) |
| S4 | [#16 Quick Dispatch：工单卡片一键派发并自动切焦](https://github.com/mm-zcx/Orca-plugin/issues/16)、[#18 多行续写：把补充信息写回已有智能体会话](https://github.com/mm-zcx/Orca-plugin/issues/18)、[#19 Ticket Worktree：按票建工作区并行推进](https://github.com/mm-zcx/Orca-plugin/issues/19) |
| S5 | [#14 技能托管升级：清单、哈希与五态安装](https://github.com/mm-zcx/Orca-plugin/issues/14)、[#20 新手引导卡：四阶段首次上手](https://github.com/mm-zcx/Orca-plugin/issues/20) |
| S6 | [#15 打开链接与文件：系统浏览器与 Orca 编辑器](https://github.com/mm-zcx/Orca-plugin/issues/15)、[#21 新建需求双卡与技能速选](https://github.com/mm-zcx/Orca-plugin/issues/21)、[#22 窄栏与可访问性收口](https://github.com/mm-zcx/Orca-plugin/issues/22) |
| S7 | [#23 v0.2 验收与发布准备](https://github.com/mm-zcx/Orca-plugin/issues/23) |

### S1 脱离上游与目录收编（已完成，2026-12-15）

- **状态**：已完成并在隔离副本验证；目录与 §2.2 一致，逐路径状态见 §2.3 的「S1 状态」列。
- **依赖**：无（ADR-0001）。
- **主要改动**：`packages/mattpocock-deck/`——源码提升至 `src/{engine, mcp, panel, shared}`、`config/`、`scripts/`（新增 `gen-config.mjs`、`skills-manifest.mjs`、`inspect-gate.mjs`、`lib/gates.mjs`、`ts-hook.mts`、`skills-source.json`）、`tests/`；删除 `vendor/upstream/`、`UPSTREAM.json`、`scripts/sync-upstream.mjs`、`src/shims/`、`src/core-entry.ts`、`src/panel/{rpc-fetch.ts, sidecar-api.ts}`。`plugins/mattpocock-deck/`——`engines.orca` 升级、`upstream-contract.d.ts → deck-contract.d.ts`、`worker.ts` 去 `keepRedirects`。根 `package.json` 脚本收口为 16 个（§2.4）。
- **DoD（已满足）**：`gen:config`、`gen:contract`、`build --all`、`skills:verify`、`validate`、`inspect:deck` 全绿；三份产物 7 个禁止字面量 = 0、`/assets/chunks/` = 0；预算常数回写 §2.5；`esbuild --metafile` 零引用扫描已跑（引擎内残留见下）；`assembly.ts` 显式注入 `{ dataDir, snapshotRootDir, planCursorDir }` 且无模块级劫持；全部既有测试通过（MCP 仍为 14 工具）。

**S1 实施记录**（声明的行为变更与留给后续切片的事项）：

- **声明的行为变更**（与「零功能变更」的偏差，均为 DoD 所迫）：① MCP Resources `2 → 0`，`resources` 能力声明移除，4 个工具的 `_meta` 移除，工具仍为 14 个（名称与 `inputSchema` 不变）；② 会话标识改为进程唯一 `orca-mcp:<pid>-<hex8>`（`src/mcp/server.ts`，每个 `createThinMcpServer()` 一份）与 `orca-worker:<pid>-<hex8>`（`src/engine/index.ts` 的 `createWorkerSessionId()`），取代固定 `'antigravity-session'`——仅为身份链 Level 3，无 Level 1/2、无 `callerMeta`；③ 8 个 `deck_*` 工具描述由 `dsh-mattpocock-skills-deck 插件` 改为 `Orca MattPocock Deck 插件`；④ `engines.orca` `>=1.4.300 → >=1.4.308`；⑤ 体积预算强制执行（`core.mjs` ≤3.5 MiB、`mcp-server.mjs` ≤350 KiB、`app.js` ≤2.5 MiB、`app.css` ≤120 KiB、`index.html` ≤6 KiB、包 ≤300 files / ≤10 MiB）；⑥ 三份产物的禁止字面量门禁（7 个字面量 + 面板 `/assets/chunks/`）全部为 0；⑦ 插件 `dataDir` 回退由 `~/.gemini/antigravity/...` 改为 `~/.orca/mattpocock-deck`；⑧ `openExternal` 无注入开启器时答 `backend_unsupported`（面板已改走 `orca.shell.openExternal`）。
- **注入方式**：`createSidecarAssembly({ dataDir, snapshotRootDir, planCursorDir })` 显式注入；快照根目录是模块级设置（`setSnapshotLibraryRootDir`），由每个装配点按自身 `dataDir` 设置、`dispose()` 不撤回；`planCursorDir` 接收已哈希的宿主目录（`<dataDir>/deck-plans/<sha256(cwd)[:16]>/`）。
- **留给后续切片**：`plugins/mattpocock-deck/panel/index.html` 的 `<title>` / `<h1>` / 启动与失败文案仍为 MattSkillsDeck（S6）；工具 `cwd` schema 文案「Antigravity 工作区」与 MCP 握手名 `mattpocock-skills-deck`（S3）；`.gemini/config/plugins/mattpocock-skills-deck/skills` 技能候选路径（S5）；4 条 `shell.*` Web 路由仍在契约中（S3 删 3 条 → 35；`deck.shell.openPath` 保留 v0.1 行为，S5 以 `deck.desktop.openFile` 替代）；引擎内 45 个从 `core.mjs` 不可达的文件（如 `src/engine/tracker/rooms/github/**`、`src/engine/deck/rules/index.ts`）待后续切片清理；Manifest 仍为 v0.1 形状（4 键 settings、2 条命令、`deck-counts`、无 capabilities / hooks），由 S2 升级。审校修复清单（`skills-manifest.mjs` 的失效回退路径、`env-port.ts` 与 `config/*.yaml` 顶部过期注释、`build.mjs` 的 core 导出断言、`assembly.ts` 快照根按装配点设置）均已在 S1 收尾时闭合。

### S2 v0.2 Manifest / 设置 / 存储与持久化迁移

- **依赖**：S1（已完成）。
- **主要改动**：`plugins/mattpocock-deck/orca-plugin.json`（7 caps / 1 hook / 4 events / 5 settings / 2 status bar / 6 commands / mcpServers）；`src/worker.ts`（命令 / 事件 / Hook 注册骨架、`pendingNavigationIntent`、`deck.intent.ack`）；`src/status-bar.ts`（`deck-counts → deck-workroute` ID 枚举）；`src/rpc-router.ts`（`deck.bootstrap` 返回意图、prefs 哈希键）；`packages/mattpocock-deck/src/engine/services/settings-logs-service.ts`（键长校验保持 ≤256）。**修复 `dataDir` 分叉**：Worker 侧解析顺序为 env `ORCA_MPD_DATA_DIR` → `settings.dataDir` → 默认 `~/.orca/mattpocock-deck`，而 Manifest 的 MCP 启动行只认 env 或默认——用户只设 `settings.dataDir` 时两边会落到不同目录；S2 须让 MCP 启动行与 Worker 使用同一解析结果（启动行读取设置，或由 Worker 在 `mcp-sync.ts` 同步时把解析后的目录写进引导脚本），并补单测。
- **DoD**：`orca plugin validate --json` → `valid: true, errors: []`（7 caps / 1 hook / 5 settings 的实测结论回写 §3.1）；设置迁移单测（`'launch' → 'new-terminal'`、`'type' → 'auto'`、`deliveryAutoEnter` 默认、显式值保留）；prefs 键长用例（300 字符路径 → 键长 ≤256）；遗留 3 键静默忽略零报错；`agent.tool.after` 回调纯度单测（`onError: "pass"`，同步栈内桥接 / 磁盘 / RPC 调用 = 0）；`dataDir` 分叉修复单测（仅设 `settings.dataDir` 时 Worker 与 MCP 解析到同一目录）；状态栏 ID 单测更新；§10 M7、M9、M10 全部被杀。
- **实施记录（工单 #12，2026-12-15，已合入）**：5 项设置到位；`dataDir` 三级规则经 Worker 维护的指针文件贯通到 MCP 启动行（§8.1）；MCP 11 工具、握手名 `orca-mattpocock-deck`、Resources 0、IPC 路由 2、Web 路由 35、RPC 43（35 + 8）；3 个遗留偏好键停止读写；哈希偏好键辅助函数就位（`dispatchAutoFocus` 与 `ticket-worktree` 仅声明，行为在 S4）。新增模块：Worker 侧数据目录与派发设置读取、引擎侧偏好键辅助与 MCP 数据目录指针读取。本片未做、归工单 #13：状态栏 ID 更名、命令 / 事件 / Hook 注册骨架、`pendingNavigationIntent`。

### S3 WorkRoute 四源融合与 11 MCP 工具精简

- **依赖**：S1（引擎目录）、S2（事件 / Hook 注册）。
- **主要改动**：`plugins/mattpocock-deck/src/work-route-runtime.ts`（新增；四源融合，`terminalPresence` 4 值，无撞单告警（附录 C.6，v0.2 不启用）、无会话恢复（附录 C.5，v0.2 不启用））；`src/delivery.ts` 的记账接口与 `getTicketLiveBinding` / `listIdleAgentTerminals`；`src/status-bar.ts`；`packages/mattpocock-deck/src/engine/deck/shell/work-path-*.ts`（账本迁 jsonl、v3 → v4 迁移、脱敏；不持久化 `orcaSessionId`）；`src/mcp/server.ts`（14 → 11 工具、`serverInfo.name: "orca-mattpocock-deck"`、工具 `cwd` schema 文案去「Antigravity 工作区」；`processSessionId` 已在 S1 落地）；`src/engine/services`（IPC 路由 `4 → 2`）；`src/shared/api-contract/index.ts`（§6.7 契约变更：删 3 条 `shell.*` 死路由 → Web 路由 35，新增 `deck.workroute.*` 与 `deck.intent.ack`）；`engine/index.ts` 的 `onWorkRouteMutated`（取代原 `core-entry` 回调）；身份链 Level 1（环境变量）与 Level 2（单活跃 Agent）及 `callerMeta`。`agent.tool.after` 的 `terminalId↔ticketKey` 绑定在本片落地。
- **DoD**：5 态推导与 `terminalPresence` 单测全覆盖（含 `liveStatusAvailable: false` fail-closed、`worktree-deleted`、`exited` 与 `worktree-only` 的区分）；账本 30 d / 2 MiB / 24 h 常量与 v3 → v4 迁移单测；三级身份链（两个 `createThinMcpServer()` 的 `processSessionId` 必不同；Level 1 命中后 `sessionKey` 正确、账本无 `orcaSessionId`）；`deck_work_route` 回执零原始 `sessionKey`；MCP 工具恰 11 个、Resources 0、IPC 路由 2、Web 路由 35、握手名 `orca-mattpocock-deck`；`deck_issue_report` 触发 `onWorkRouteMutated` 且 Hook 在返回前完成内存绑定（同步栈零桥接）；`gen:contract --check` 零漂移；§10 M8、M13、M14、M22 全部被杀。
- **范围调整（2026-12-15）**：MCP 工具精简、握手名、IPC `4 → 2` 与三条 `shell.*` 死路由删除已随工单 #12 完成；本片只剩 WorkRoute 四源融合、账本、身份链 Level 1 / 2、`deck.workroute.*`、`deck.intent.ack` 与 Hook 绑定。

### S4 Quick Dispatch / Confirm Dispatch / Ticket Worktree 传输引擎

- **依赖**：S2（设置）、S3（两个只读接口，可先桩）。
- **主要改动**：`plugins/mattpocock-deck/src/delivery.ts`（`classifyPrompt`、DTR、状态机、T1–T3b、落盘、送达验证、草稿接口）；`src/orca-cli.ts`（新增）；`src/desktop-actions.ts`（`terminal.focus` / `workspace.open`；不调用 `terminal.close`，v0.2 不启用，附录 C.7）；`src/rpc-router.ts`（`deck.deliver.{send, focus}`、`deck.worktree.{create, open}`）；面板 `ConfirmDispatchSheet` 最小接线。
- **DoD**：传输矩阵每个分支单测（T1 / T2 / T3a 四条件 / T3b 护栏：70 KiB 落盘且 `execFile` 零调用、非零退出 `relay_failed` 且不回退 T3a、远端跳过、`--json` 回执校验）；5 条红线；DTR 5 步；命名函数与 `^ticket-([a-z0-9]{1,12})-`（`ticket-md04-auth-flow`、中文标题 SHA 兜底、`-c2`、`≤40`）；`autoFocus=false` 零 `terminal.focus`；T1 2 s / 8 s 送达验证；草稿按 `workspaceKey` 全等隔离；setup 未决 inline alertdialog 与半成功孤儿兜底；§10 M1–M6、M11、M12 全部被杀。

### S5 Onboarding Card + 托管技能清单（仅此两项）

- **依赖**：S2、S4（T1 派发 `setupRun` / `cliLogin`）。
- **主要改动**：`packages/mattpocock-deck/src/shared/tracker/guide-steps.ts`（`ONBOARDING_STEPS`）、`src/panel/shell/OnboardingCard.tsx`（功能版）、`src/panel/shared/SkillInstallSection`；`plugins/mattpocock-deck/src/skill-installer.ts`（清单、`lang`、5 态、`source` 修正）、`src/atomic-fs.ts`、`src/rpc-router.ts`（`deck.skills.{list, install, targets, readDoc}`、`deck.onboarding.{state, dismiss}`、`deck.desktop.openFile` 取代 `deck.shell.openPath`）、`src/desktop-actions.ts`（`editor.open` 白名单）；删除引擎内 `.gemini/config/plugins/mattpocock-skills-deck/skills` 技能候选路径（`engine/host/skillDoc.ts`、`engine/host/bootstrap.ts`、`engine/ports/skills-port.ts`）。
- **DoD**：4 阶段探测真源单测（阶段 ③ 以 `issue-tracker.md` 为准，`partial` 不阻断 ④）；探测未就绪中性条；毕业自动清 dismiss；UI 语言切换不回退；5 态判定全分支（`conflict` 无确认不覆盖、`symlink-blocked` 永拒、`outdated` 仅显式切语言或版本落后）；4 目标 / 5 级探测 `source` 正确；`.matt-deck-skills.json` 原子写；`editor.open` 白名单拒绝 `../.env` 与全局技能路径；产物中 `.gemini/config/plugins` = 0；§10 M15、M17、M21 全部被杀。
- **实施记录（工单 #14，2026-12-15，技能托管部分已合入）**：托管清单、五态、哈希一致性（与 `skills-manifest.mjs` 逐项相同，54 个技能全等）、4 目标 / 5 级探测、技能语言与界面语言解耦均已实现，判定补充见 §5.5。留给后续工单：Onboarding Card、`deck.desktop.openFile`、引擎内 `.gemini/config/plugins/...` 技能候选路径删除（随工单 #20 处理）、安装后「新开智能体会话」（随工单 #16）。

### S6 窄栏原生面板重构与桌面联动（仅保留功能）

- **依赖**：S3（`deck.workroute.*`、`deck.workroute.changed`）、S4、S5。
- **主要改动**：`packages/mattpocock-deck/src/panel/**`（`styles/` 的 `--ms-*` 派生令牌与三档断点、`shell/{AppShell, WorkRouteDrawer, OnboardingCard, QuickSkillFloat}`、新建需求内联双卡、`ConfirmDispatchSheet`、`#dropdown-layer`、`.ms-toast`；不新增建议胶囊组件）；`bridge/OrcaPanelHost`（`openExternal` 同步手势）；`plugins/mattpocock-deck/src/desktop-actions.ts`（15 s 意图、状态栏提示态驱动）；`src/status-bar.ts`（§7.1 状态机含两个提示态）；`plugins/mattpocock-deck/panel/index.html` 的 `<title>` / `<h1>` / 启动与失败文案由 MattSkillsDeck 改为 Orca MattPocock Deck（S1 遗留）。
- **DoD**：§10 L3 全绿（`320 / 380 / 460 × light / dark`：横向溢出 0、嵌套滚动 0、对比度不低于 §7.7、Split Control、Dropdown 钳制、Sticky Footer 遮挡、66,560 B 分片往返；WorkRoute `done` 行高不超过 §7.7 实测）；§7.1 状态栏文案模板（含两个提示态）与 `IconName` / `tone` 校验单测；15 s 意图 + 300 ms ack + 冷启动一次性消费 + 提示态点击消费挂起意图；`shell.openExternal` 零 `await` 前置与 URL 白名单；`deck.desktop.openFile` 在工单 / WorkRoute / 技能文档入口接线；§10 M16、M18、M19、M20 全部被杀。

### S7 全链路自动化验收与真机回归（按保留范围缩减）

- **依赖**：S1–S6 全部合并。
- **主要改动**：`packages/mattpocock-deck/tests/`（移植原型 `verify.mjs` 断言、扩展 `browser-harness.mjs`；不含胶囊门禁）；`plugins/mattpocock-deck/src/__tests__/`（变异矩阵、双插件共存、`sandbox-exec` 包装）；`scripts/`（L1 门禁脚本：预算、禁止字面量、静态禁用扫描）；发布说明草稿与 catalog 条目草稿（**不写入** `orca-catalog.json`）。
- **DoD**：§10 L1–L4（修订 1 后的 16 项 L4）全部通过并留存记录；L4-1 升级审批实测结论写入发布说明；向协调者提交 catalog 条目草稿，等待用户明确确认后才进入 §8.3 门禁 ⑤–⑥。

---

## §10 自动化验收与真机回归矩阵（关闭规划地图「Not yet specified」第 4 项「v0.2 自动化验收与真机回归矩阵」）

### L1 静态与打包门禁（每次合并前）

| 门禁 | 命令 | 通过标准 |
| --- | --- | --- |
| 契约零漂移 | `npm run gen:contract --check` | 生成文件零 diff；`PluginRequests` 与 v0.2 RPC 1:1 覆盖 |
| 构建 | `npm run build:deck`（`--all`） | 三产物 `node --check` 通过；逐产物预算 ≤ §2.5；`/assets/chunks/` 字面量 = 0；7 个禁止字面量 = 0；面板 0 顶层 `import/export`、0 动态 `import()`、0 `__MSD_CLASSIC_CHUNKS__`、0 `preload.js` |
| 技能资产 | `npm run skills:verify` | 27 EN + 27 ZH、零符号链接、`VERSION` 一致、SHA-256 精确匹配 |
| Manifest | `npm run validate` | 每个目标 `valid: true, errors: []` |
| 包体 | `npm run inspect:deck` | `≤300 files` / `≤10.0 MiB`，逐产物预算复核 |
| 类型 | `tsc --noEmit`（`plugins/mattpocock-deck` 与 `packages/mattpocock-deck`） | 零新增错误（以基线 diff 为准） |
| 静态禁用扫描 | `rg` 门禁脚本 | Worker 源码零 `commands.run`、零 `project.setHidden`、零 `sidebar.right.toggle`、零 `orca plugin open`、零跨插件 import；Manifest 恰 7 Capabilities / 1 Hooks / 4 Events / 5 Settings / 2 Status Bar / 6 Commands / 1 MCP Server |
| 遗留清零 | 路径存在性脚本 | `vendor/upstream/`、`UPSTREAM.json`、`scripts/sync-upstream.mjs`、`src/shims/` 不存在 |

### L2 沙箱单元测试与变异测试矩阵

- **运行器**：`orca plugin test plugins/mattpocock-deck`（真实 `orca/testing` `mockHost` + `mountWorker`；已在 Orca 1.4.309 验证 22 个 host 方法的零权限拒绝码与条件权限语义）。面板测试：`npm run test:deck:panel`。
- **隔离纪律**：以 `sandbox-exec` profile 拒绝写真实 `~/.orca`（`(version 1)(allow default)(deny file-write* (subpath "<home>/.orca"))`），并设 `ORCA_MPD_DATA_DIR=<tmp>`；任何对真实 `~/.orca` 的写入企图必须使测试失败（避免被热重载的开发 Worker 镜像到 `~/.orca`）。测试数据目录一律指向临时目录并在结束后清理。
- **变异测试矩阵**（每个变异必须被指名测试杀死）：

| # | 变异 | 必须失败的测试 |
| --- | --- | --- |
| M1 | `safeForSendText` 阈值 `2,048` → `4,096` | `classifyPrompt`：3,000 字单行必须 `false` |
| M2 | `safeForSendText` 忽略 `hasPlaceholder` | `【…】` 单行必须 `false` |
| M3 | T3b 移除 argv 阈值 | 70 KiB 提示词必须落盘且 `execFile` 零调用 |
| M4 | T3b 不校验退出码 / 去掉 `--json` | 非零退出必须 `relay_failed` 且 `terminal.sendText` 零调用（不回退 T3a） |
| M5 | T3b 允许远端宿主 | `hostId: 'ssh-1'` 必须跳过 T3b |
| M6 | 识别正则回退为 `^ticket-(\d+)-` | `ticket-md04-auth-flow` 必须命中 |
| M7 | Hook 回调内同步 `panels.post` | spy 断言 `next()` 返回前桥接 / 磁盘 / RPC 调用 = 0 |
| M8 | `agent.tool.after` 收到 `deck_issue_report` 后不绑定 `terminalId↔ticketKey` | 下一次 `deck.workroute.changed` 快照中该票必须出现存活绑定（§6.1(c)），且回调同步栈内桥接调用 = 0 |
| M9 | 删除 `defaultDeliveryMode` 迁移 | `'launch'` / `'type'` 映射断言 |
| M10 | prefs 键直接拼绝对路径 | 300 字符路径 → 键长 ≤256 |
| M11 | `autoFocus=false` 仍调 `terminal.focus` | 零调用断言 |
| M12 | 对 `working` 终端盲注 | DTR Step 1 只 focus 不 send |
| M13 | 账本原始 `sessionKey` / 宿主会话标识泄露到 MCP 回执 | `deck_work_route` 输出扫描 |
| M14 | 两个 MCP 进程共享 `sessionKey` | 两个 `createThinMcpServer()` 的 `processSessionId` 必须不同 |
| M15 | `conflict` 无确认即覆盖 | `overwrite` 调用断言 |
| M16 | 导航命令 300 ms 无 `deck.intent.ack` 时 `deck-workroute` 不进入提示态 | `statusBar.update` 断言：`tone: "accent"` + `点击打开 Deck · <intent label>`，15 s 后回落 |
| M17 | `editor.open` 白名单绕过（`../.env`） | 必须拒绝 |
| M18 | `shell.openExternal` 接受 `javascript:` | 必须拒绝 |
| M19 | 直接命令失败后 `deck-env` 不进入（或 15 s 后不退出）`danger` 提示态 | `statusBar.update` 断言：失败即 `命令失败 · <短原因>`，15 s 后回到正常状态机 |
| M20 | 状态栏文案超 64 字符 | 截断 / 校验断言 |
| M21 | `symlink-blocked` 允许 `overwrite: true` | 符号链接目标必须拒绝 |
| M22 | `deck_issue_report` 不触发 `onWorkRouteMutated` | 上报后状态栏必须刷新 |

- **切片归属**（每片的 DoD 必须点名并杀死自己的变异；修订 1 后 M8 / M13 / M16 / M19 重新映射，原「prompt-before 恒等」「规则区块乐观锁」「通知突发上限」三个变异随功能撤回而删除，对应功能 v0.2 不启用，附录 C.1 / C.2 / C.3）：S2 → M7、M9、M10；S3 → M8、M13、M14、M22；S4 → M1–M6、M11、M12；S5 → M15、M17、M21；S6 → M16、M18、M19、M20。
- **与 `team-agent-router` 双插件共存测试**：同一 `mockHost` 挂载 `mattpocock-deck` 与 `team-agent-router` Worker（`ORCA_TAR_ENDPOINT_DIR` 与 `ORCA_MPD_DATA_DIR` 均指向各自 tmp）：(a) Deck 不注册 `agent.prompt.before`（v0.2 不注册 / 不启用，附录 C.1），TAR 的该 Hook 在两种加载顺序下照常生效、prompt 字节不变且 TAR 注入至多生效一次；(b) `agent.tool.after` 对 `deck_issue_report` / `tar_dispatch` 各自只被对应插件处理；(c) Deck 全部提示词模板展开后经 §3.11 `MENTION_RE` 扫描零命中；(d) 状态栏 ID 与数据目录互不覆盖。

### L3 Headless Chrome 窄栏面板门禁

- **工具**：`packages/mattpocock-deck/tests/browser-harness.mjs`（22 个 `--orca-*` 宿主变量）+ Chrome `--headless=new --remote-debugging-port=0` + Node 24 原生 WebSocket CDP；断言由原型 `verify.mjs`（`docs/prototype/v0.2-narrow-pane/`）移植。
- **矩阵**：`320 / 380 / 460 px × light / dark`（高 `760 px`、DPR 2）× 14 交互态 = 84 单元 + 8 组新建需求 A/B + 14 项真实点击断言。
- **通过标准**：全部断言 PASS（基线 488 / 0）；`consoleAPICalled` / `exceptionThrown` / `entryAdded` 错误 0；横向溢出 0 px；嵌套纵向滚动 0；Split Button `gap ≥4px`、`height ≥28px`、0 重叠；Dropdown 严格钳制在 `[0, innerWidth] × [0, 760]`；Sticky Footer `elementFromPoint` 遮挡通过；WCAG 2.1 AA（文本 `≥4.5:1`、控件边框 `≥3.0:1`）且不低于 §7.7 实测底线；Onboarding Card 各阶段 `≤220 px`、新建需求堆叠卡 `≤78 px`；新建需求卡片标题单行且链路 token 不中断（`demandTitleSingleLine`、`demandChainNoMidTokenBreak`）。
- **分片门禁**：`66,560 B`（65 KiB，超过 64 KiB 桥接上限）的快照 / WorkRoute 载荷必须经 `rpc-chunk.ts`（48 KiB 分片）往返字节一致，且在 3 个宽度下渲染 0 嵌套滚动、0 横向溢出（`LogsExportData.content` v0.2 不启用，附录 C.4）。

### L4 真实 Orca `>=1.4.308` 宿主手工 / 半自动回归清单

| # | 检查项 | 通过标准 |
| --- | --- | --- |
| L4-1 | 从 0.1.0 升级到 0.2.0 | 宿主按 §8.2 预期弹出重新审批（新增 3 Capabilities + 1 Hook）；批准前 Hook 强制 pass、特权调用被拒且宿主不锁死；批准后 Worker 正常启动；实测结论记录 |
| L4-2 | `orca plugin inspect --json` / `validate --json` | 文件数与字节在预算内；`valid: true, errors: []` |
| L4-3 | 状态栏 `deck-workroute` 点击 | 面板可见 → 300 ms 内切 WorkRoute 视图；面板关闭 → 300 ms 后 `deck-workroute` 进入提示态（`点击打开 Deck · 打开 WorkRoute`，`accent`），点击后面板打开并落入意图视图；15 s 无操作则回落 |
| L4-4 | 6 条命令 | 命令面板 / 快捷键全部可用；`focus-active-ticket` 面板关闭态直达存活终端；无可聚焦终端时 `deck-env` 显示 `命令失败 · 无存活终端` 15 s |
| L4-5 | Quick Dispatch T1 | 新终端 + 切焦 + 提示词送达；`{ focused: false }` 软提示 |
| L4-6 | T3a / T3b | 单行技能到聚焦空闲终端；多行到非聚焦本地工作区终端；破坏 PATH → `relay_failed` → Confirm Dispatch |
| L4-7 | Ticket Worktree T2 | `open: true` 原子切焦；同票 `跳转到 Worktree (#<n>)`；`≥4` 软徽章；非 Git 置灰；setup 未决 → inline alertdialog → `setup: "skip"` 重试 |
| L4-8 | WorkRoute | 5 态实时；`exited` 行 `[打开工作区]` + `[新开会话]`（T1）；`worktree-deleted` → `[清理记录]` / `[新建 Ticket Worktree]`；`deck_issue_report` 后 Hook 绑定立即反映 |
| L4-9 | Onboarding Card | 隔离 HOME 下全新机 4 阶段流转；冲突 inline alertdialog；安装后 `[▶ 新开智能体会话]`；收起 → `引导 k/4` 胶囊 → 重开 |
| L4-10 | 桌面能力 | `shell.openExternal` 同步手势打开 Issue / PR 链接；`deck.desktop.openFile` 打开工单与技能文档，`../.env` 被拒；headless `orca serve` 下降级路径 |
| L4-11 | 状态栏提示态 | 导航命令面板关闭态 → `deck-workroute` 提示态 15 s 后回落；`refreshStatus` 失败 → `deck-env` `命令失败 · <短原因>` 15 s 后回落；两提示态文案 `≤64` 字 |
| L4-12 | 双插件共存 | 两插件同时启用；TAR `@owner/repo` 路由仍生效；TAR 的 `agent.prompt.before` 照常生效（Deck v0.2 不注册 / 不启用该 Hook，附录 C.1）；Deck 派发不触发 TAR |
| L4-13 | 盲区 | SSH 工作区：`agent.tool.after` 不触发，WorkRoute 退化到账本 + `agents.list` + 命名三源，无谎报 |
| L4-14 | 数据迁移 | 以 v0.1.0 `dataDir` 启动 v0.2.0：设置迁移、遗留键忽略、账本导入、快照路径不变、`mcp-server.mjs` 重拷；仅设 `settings.dataDir` 时 Worker 与 MCP 落到同一目录 |
| L4-15 | 主题与窄栏 | light / dark；320 / 380 / 460 手工抽查 §7.5 全部规则 |
| L4-16 | 包体复核 | `inspect` 文件数 / 字节与 §2.5 一致 |

---

## 附录 A：审校裁决落点映射（`AUD-01`…`AUD-18`）

审校报告全文（发现表、核验记录与 Reconciled v0.2 Decision Baseline）随仓保存于 `docs/specs/orca-mattpocock-deck-v0.2-audit.md`；本规格与其冲突时以本规格为准。

| 裁决 | 落点 | 修订 1 注记（2026-12-15） |
| --- | --- | --- |
| `AUD-01` 撤销第 3 个 Hook | §3.5、§3.6、§3.12、§6.1(d) | 不受影响：v0.2 仅注册 1 个 Hook，第 3 个 Hook 仍不注册 |
| `AUD-02` T3b argv 护栏与 CLI 禁令收窄 | §3.3、§4.2、§4.3、§7.4 | 不受影响 |
| `AUD-03` 6 项 camelCase 设置与覆写字段 | §3.7、§3.12、§4.10、§4.4 Step 4 | 设置由 6 项收敛为 5 项：`notificationsEnabled` 随 D-C 撤回（v0.2 不启用，附录 C.3） |
| `AUD-04` 废止固定会话常量 | §3.12、§6.6 | 部分失效：仅 Level 3 的进程唯一常量废止仍适用（S1 已落地）；账本不再持久化 `orcaSessionId`，`deck.workroute.resume` 随 D-E 撤回（v0.2 不启用，附录 C.5） |
| `AUD-05` Hook 纯度与延后出队 | §3.5、§9 S2 DoD | 仅适用于 `agent.tool.after`；`agent.prompt.before` 随 D-A 延后（v0.2 不注册 / 不启用，附录 C.1） |
| `AUD-06` 状态栏绑定与共享挑选器 | §3.8、§6.5、§7.1 | 状态栏新增两个提示态承接通知兜底（§7.1）；`focus-active-ticket` 仅针对存活终端 |
| `AUD-07` 环境变量实测范围 | §6.6 Level 1 | 不受影响；Level 1 命中仅作 `sessionKey` 关联 |
| `AUD-08` 哈希化 prefs 键、关闭 `storage:own` | §5.3、§8.1 | 不受影响 |
| `AUD-09` 契约裁撤与桌面路由迁移 | §2.3、§6.7、§7.4、§8.1 | 撤回 `LogsExportData.content`、`deck.rules.*`、`deck.suggestions.dismiss` / `deck.suggestions.changed`（v0.2 不启用，附录 C.1 / C.2 / C.4）；`deck.workroute.resume` 撤回（附录 C.5） |
| `AUD-10` `<number>` 字符集与唯一正则 | §4.10、§6.1(d) | 不受影响 |
| `AUD-11` UI 语言与技能语言解耦、5 级探测 `source` | §5.2 阶段 ①、§5.6、§5.7 | 不受影响 |
| `AUD-12` 第 1 条铁律条件与 `CLAUDE.md`-only 提示 | 附录 C.2 | 落点由 §6.9 改为附录 C.2：Explicit Rule Opt-in 随 D-B 延后 v0.3（v0.2 不启用） |
| `AUD-13` `engines.orca` 与预算常数回写 | §2.5、§3.1 | S1 已回写（§2.5「S1 实测」列） |
| `AUD-14` `terminal.close` 归属与 4 + 1 写工具 | §3.2、§6.7 | `terminal.close` 随 D-G 撤回（v0.2 不启用，附录 C.7）；4 + 1 写工具划分保留 |
| `AUD-15` 废止冗余派发偏好键 | §3.12、§8.2 | 不受影响 |
| `AUD-16` 术语统一 | §1.4 | 不受影响 |
| `AUD-17` 完整 `MENTION_RE` | §3.11 | 不受影响 |
| `AUD-18` MCP Server 双命名 | §3.10 | 不受影响（握手名清洗归 S3） |

已核验无冲突项（IconName / tone 合法性、零权限面板 API、`agent.resume` 签名（仅供附录 C.5，v0.2 不启用）、`agents.list` 字段名、WorkRoute 裁剪常量、Onboarding 真源与 `blocksSetup`、与 `local.team-agent-router` 正交性）均已在对应章节逐字采用。

## 附录 B：规划地图 `## Not yet specified` 收口对照

| 原 Fog 项 | 收口位置 |
| --- | --- |
| v0.2 规格汇总形态与实施切片节奏（含 v0.1.0 升级迁移与 catalog 节奏） | 本 Spec 全文；§8.2、§8.3、§9 |
| 状态持久化落点与既有数据兼容 | §8.1、§8.2 |
| 面板视觉减负与信息密度打磨 | §7.5–§7.8 |
| v0.2 自动化验收与真机回归矩阵 | §10 |

## 附录 C：延后设计（v0.3 候选）

修订 1（§0.2）从 v0.2 撤回的 7 项功能的完整设计原样收录于此，供 v0.3 立票时直接取用。**全部内容在 v0.2 不启用**：不得出现在 Manifest、契约、代码或任何切片的 DoD 中；正文对应位置只保留一行指针。每小节首行标注原位置。

### C.1 建议胶囊（`suggest_next_steps` 面板 UI，D-A）

原位置：§6.8 第 2–3 条、§3.5 的 `agent.prompt.before` 行与纯度契约末句、§4.1 模板实测依据、§4.5 动作表胶囊行、§7.7 实测表胶囊行、§8.1「Hook 内存态」行、§6.7 的 `deck.suggestions.dismiss` 与 `deck.suggestions.changed`。

1. **Worker Runtime Coordination 侧**：`agent.tool.after` 命中规范名 `suggest_next_steps`（兼容 `mcp__*__suggest_next_steps`）→ 校验后按 `terminalId` 暂存 LRU-32 `suggestionsByTerminal`；收到该 `terminalId` 的 `agent.status.changed` 进入 `waiting` / `done`（或 `1,500 ms` 兜底定时器仍无新工具调用）→ `panels.post('deck.suggestions.changed', { terminalId, workspaceId, callId, items, updatedAt })`；该 `terminalId` 触发 `agent.prompt.before` 或在 `receivedAt + 1,000 ms` 后再次进入 `working` → 立即删除缓存并推送空列表。
2. **面板 `SuggestBubbleBar`**：面板底部渲染 2–4 枚胶囊（`320px` 每行 1 枚共 3 行零截断；`≥360px` ≤2 行），悬停 / 键盘聚焦 / 窄栏 info 图标展开 4 行决策卡（推荐分 / 理由 / 优点 / 缺点，视口钳制防裁切）。单击经 `classifyPrompt(item.prompt)` 分流：`needsInput === false` → Quick Dispatch 回发来源 `terminalId`（存活且 `waiting` / `done` 走 T3a / T3b + `terminal.focus`；已退出且有 `orcaSessionId` 可恢复，或同 `workspaceId` 走 T1）；含 `【…】` 或冒号结尾 → Confirm Dispatch 并选中首个占位符。`Esc` / `×` 记入该 `callId` 已关闭集合（`deck.suggestions.dismiss`），刷新不复活。
3. **`agent.prompt.before` Hook**（`onError: "pass"`）：**永不改写 `prompt`、永不返回 `{ deny }`、原样 `return next()`**；仅同步标记清该 `terminalId` 过期建议缓存，并在命中结构化派发 / 已有票号标记时写 LRU-128 内存提示表 `terminalPromptHints`（TTL 30 min）；一切桥接调用经 `queueMicrotask` / `setTimeout(0)` / 调度器执行（如 `panels.post('deck.suggestions.changed', 空态)`）；目标 `<5 ms` / 硬限 `<50 ms`，严禁磁盘 / 网络 / Host RPC。提示表只在匹配本仓快照已有票号的结构化派发标记（`promptHash` 命中刚发出的 Deck 回执、显式 `Ticket #<n>` / `工单 #<n>` 头或斜杠技能 `/<skill>`）时写入，**绝不对自由聊天文本盲目正则猜票号**。盲区：对人类手工终端输入与 `terminal.sendText` 不触发。与 `team-agent-router` 的同名 Hook 链式组合严格可交换（Deck 为恒等函数），无双前置头叠加。
4. **配套条款**：§4.5 动作表「`suggest_next_steps` 胶囊 | Quick Dispatch | 含 `【…】` 或以 `：` / `:` 结尾 → 强制 Confirm Dispatch 并选中首个占位符」；§4.1 实测依据「部分无占位符的 `suggest_next_steps` 胶囊为单行」；§7.7 实测「胶囊行数 `320px` 3 行（每行 1 枚，零截断）/ `380px` 2 行 / `460px` 2 行」；§8.1 持久化「Hook 内存态：`terminalPromptHints`（LRU-128，TTL 30 min）、`suggestionsByTerminal`（LRU-32），回合结束 / 新回合清空」；§3.11 共存表「`agent.tool.after` 仅处理 `deck_*` 与 `suggest_next_steps`」；§4.2 T3a「向已有空闲终端续发」在胶囊场景下的回发路径。

### C.2 Explicit Rule Opt-in（D-B）

原位置：§6.9 全节、§3.11 共存表「`AGENTS.md` 定界符」行、§7.4 `editor.open` 白名单注、§8.1「Explicit Rule Opt-in 区块」行、§1.3「写入 `CLAUDE.md` 等其它规则文件」条。

**双轨架构**：轨道 1 Runtime Coordination（零文件写入、默认开启）覆盖 Deck 派发、MCP 写账、宿主事件、Ticket Worktree 命名与 `suggest_next_steps`；轨道 2 Explicit Rule Opt-in（用户显式预览确认写入、一键可逆）让人类在终端手工发起的对话也遵守 Deck 约定（Orca 对 `agent.prompt.before` 与 `terminal.send` 设 `inputSource === 'programmatic'` 硬门禁，手工输入永不触发 Hook）。

**唯一托管写入目标** `<workspaceRoot>/AGENTS.md`，定界符 `<!-- orca-mattpocock-deck:rules:start v1 -->` … `<!-- orca-mattpocock-deck:rules:end -->`。v1 区块正文（7 行 / 4 条铁律 / ~125 tokens，英文撰写；实施时必须逐字节冻结并记录 SHA-256 常量 `RULES_V1_SHA256` 供 `enabled` 比对）：

```markdown
<!-- orca-mattpocock-deck:rules:start v1 -->
## Orca MattPocock Deck Workflow Rules
- Use `deck_*` MCP tools (`deck_context`, `deck_issue_*`, `deck_map_*`, `deck_work_route`) instead of raw `gh`/`glab`/`tea` CLI when inspecting or updating tracked issues and maps in this repo (when deck_* MCP tools are available; fall back to the tracker CLI described in docs/agents/issue-tracker.md if unavailable).
- Call `deck_issue_report` when starting, switching, or finishing an issue so live WorkRoute stays accurate; check `deck_work_route` before claiming or editing shared tickets.
- Treat each ticket's `originalWords` section as highest authority; preserve verbatim user intent and follow the canonical triage label state machine (`needs-triage` -> `needs-info` / `ready-for-agent` / `ready-for-human` / `wontfix`).
- Always wrap repo slugs, roles, and handles in backticks (e.g. `` `owner/repo` ``, `` `@role` ``); never write bare `@owner/repo` outside code spans (prevents accidental GitHub pings and `team-agent-router` mention routing).
<!-- orca-mattpocock-deck:rules:end -->
```

与 `/setup-matt-pocock-skills` 的 `## Agent skills` 块（含 `### Issue tracker` / `### Triage labels` / `### Domain docs`）定界符完全正交、绝不互覆；第 1 条的括号条件（`AUD-12`）与 `docs/agents/issue-tracker.md` 的 `gh` CLI 约定形成清晰优先级。**严禁静默改写全局 `~/.claude/CLAUDE.md` / `~/.codex/AGENTS.md`**（Settings 仅提供只读 `[复制用户级规则片段]`）。

**5 种状态徽章**（`deck.rules.status` 实时计算，零设置键）：`disabled`（`未启用`：文件不存在或无定界符）、`enabled`（`已启用 (v1)`：成对有序且正文 SHA-256 等于 `RULES_V1_SHA256`）、`outdated`（`可更新 (v<old> → v1)`）、`modified`（`检测到手动修改`：覆盖或卸载前均须 Diff 确认，绝不静默冲掉手改）、`malformed`（`标记异常`：半边标记 / 顺序颠倒 / 多组定界符 → **fail-closed 拒绝写盘**，提供 `[在 Orca 编辑器打开 AGENTS.md]`）。

**标准 4 步交互**：

1. **预览 Diff**：`[预览 Diff]` → `deck.rules.preview` 在内存计算目标内容（文件已有内容时在末尾追加 `\n\n<managed-block>\n`，**区块外用户字节 100% 逐字节保留**；文件不存在则仅含托管区块），返回统一行 Diff 与 `expectedFileSha256`。
2. **显式确认原子写入**：`[写入托管区块]` → `deck.rules.apply({ workspaceId, expectedFileSha256 })` 执行 4 道安全校验：① `realpath` 落于规范工作区根内；② 拒绝符号链接（`lstat`）；③ 磁盘当前哈希必须等于 `expectedFileSha256`，否则返回 `conflict` 要求重新预览（乐观锁）；④ `atomic-fs.ts`（同目录临时文件 + `rename`）原子落盘并保留原文件权限位。
3. **原生编辑器核对**：`[在 Orca 编辑器打开 AGENTS.md]` → `deck.desktop.openFile({ workspaceId, path: 'AGENTS.md' })`（底层 `editor.open`）。
4. **一键精准撤销**：`[撤销托管区块]` → 先展示移除 Diff（仅删定界符及正文和多余相邻空行）→ 确认后 `deck.rules.remove` 原子写回。**空文件边界**：移除后 `AGENTS.md` 仅剩空白时，inline alertdialog 二选一 `[删除空白 AGENTS.md]` / `[保留空文件]`，绝不未经同意静默删文件。

**`CLAUDE.md`-only 仓库显著提示**（`AUD-12`）：仓内存在 `CLAUDE.md` 且不存在 `AGENTS.md` 时，Diff 预览页必须醒目提示：`检测到本仓使用 CLAUDE.md，Claude Code 默认不自动读取新建的 AGENTS.md；启用后建议在 CLAUDE.md 中添加 @AGENTS.md 引用，或仅点击 [复制规则片段] 手动贴入 CLAUDE.md`。§1.3 原边界：仅托管 `AGENTS.md` 定界区块，不写 `CLAUDE.md` 等其它规则文件。

**与 Onboarding Card 严格解耦**：插件激活、切换工作区、选择后端与阶段 ①–④ 永不触碰托管区块；Explicit Rule Opt-in 独立定位于 Settings 与 Checks 页（非阻断信息行），Onboarding Card 毕业后仅给纯导航链接。配套：§3.11「Deck 仅写 `<!-- orca-mattpocock-deck:rules:start v1 -->` 区块」；§7.4 `editor.open` 白名单含 `AGENTS.md` / `CLAUDE.md` / `GLOSSARY.md` / `docs/agents/**` / `docs/adr/**`（含直开）；§8.1「Explicit Rule Opt-in 区块 | `<workspaceRoot>/AGENTS.md`（仓库文件，不入插件数据目录） | Worker `atomic-fs.ts` | 仓库 | 7 行 | 用户可逆」。

### C.3 桌面通知（D-C）

原位置：§3.2 第 8 行、§3.7 `notificationsEnabled`、§6.5 第 4 个下游、§7.2 第 2 步与命令行为中的通知句、§7.3 全节、§8.2 新增键行。

- Capability：`notifications:show` | v0.2 新增 | `notifications.show` | 30 s 单键冷却 + 3 条 / 60 s 突发上限 + `notificationsEnabled` 开关。
- 设置：`notificationsEnabled` | `boolean` | `true` | — | 控制后台跃迁通知，不抑制用户主动点击命令的必要引导。
- §6.5 第 4 个下游「`notifications.show` 边缘触发器」：仅在 `* → blocked`、`* → waiting`、`* → done(outcome='failure')` 与新检测到的 30 分钟撞单触发；面板在同工作区可见聚焦时静默；执行冷却与突发上限。
- §7.2 原兜底与命令行为：300 ms 内无 ack → 保留 15 s 意图并触发一次 `notifications.show` 引导打开面板；`refreshStatus` 仅在失败 / 降级 / 无聚焦工作区时通知；`focus-active-ticket` 仅 `focused === false`、无活跃票或 headless 时通知原因；`runChecks` 面板关闭时通知通过项数（如 `环境检查 5/6 通过`）。
- §7.3 防刷屏纪律：
  - **仅允许 4 类高信号事件**：① WorkRoute 关键跃迁（某已追踪工单切入 `waiting`、`blocked`，或 `done` 且 `mainAgent.outcome === 'failure'`；仅当面板未聚焦可见或终端位于非当前聚焦工作区）；② 30 分钟跨会话撞单（`collisions` 非空）；③ 面板关闭态导航命令兜底（300 ms 无可见回执）；④ 无面板态直接命令异常（`focus-active-ticket` 无可聚焦终端、`refreshStatus` 错误 / 降级）。
  - **严禁通知**：后台周期性快照轮询、常规 `working` 心跳、用户正聚焦该终端时的普通 `done(success)`、同一状态重复上报。
  - **硬冷却与突发上限**：单键冷却 `≥ 30,000 ms`，键 `${category}:${workspaceId}:${ticketKey || terminalId}`（用户主动点击命令触发的引导通知不受后台冷却抑制）；任意 60 s 窗口内后台跃迁通知 **≤ 3 条**，超出折叠到状态栏 `tone` + `tooltip`；`notificationsEnabled` 关闭时静默全部后台跃迁通知。

### C.4 经 `orca.files.saveAs` 导出诊断包（D-D）

原位置：§7.4 表第 3 行、§6.7 契约变更「`LogsExportData` 增加可选 `content?: string`」、§10 L3 分片门禁。

- §7.4 行：`orca.files.saveAs({ suggestedName, mimeType, data })` | **零权限** | 仅面板 | 设置页「导出诊断日志包」（替代 v0.1 仅落盘 `${dataDir}/cache/logs/`）；可选单条交接文档 / 本地工单快照 | **两步式保手势**：第 1 步点击「准备诊断包」→ 异步 `deck.logs.export`（Worker 侧脱敏、载荷 `≤8 MiB`，远低于 Orca 64 MiB 硬限；超 48 KiB 走 `rpc-chunk.ts` 双向分片）→ 暂存 UTF-8 文本于面板内存；第 2 步若第 1 步 `<500 ms` 内返回且 `navigator.userActivation?.isActive === true` 可立即调 `saveAs`，否则渲染「保存到文件…」主按钮，点击回调**零 `await` 同步调用** `orca.files.saveAs({ suggestedName: 'mattpocock-deck-diagnostics-YYYYMMDD-HHmmss.json', mimeType: 'application/json', data })`；文件名白名单清洗仅保留 `[a-zA-Z0-9._-]` | API 不可用 → Worker 侧原子写 `${dataDir}/cache/logs/` + `复制导出路径`；`{ status: 'cancelled' }` → 中性提示「已取消保存」，内存中已准备诊断包保留 60 s 供重试。
- §6.7：`LogsExportData` 增加可选 `content?: string`（脱敏 UTF-8、≤8 MiB、超 48 KiB 经 `rpc-chunk.ts` 分片），保留 `exportPath` 供 headless 降级；`LogsSection.tsx:201-235` 改读 `content`。
- §10 L3：`66,560 B` 的 `LogsExportData.content` 经 `rpc-chunk.ts`（48 KiB 分片）往返字节一致。

### C.5 从 WorkRoute 恢复会话（D-E）

原位置：§3.2 第 5 行、§3.4 `agent.resume` 签名、§3.9 `focus-active-ticket`、§6.1(b)、§6.2 `orcaSessionId` 字段与隐私段末句、§6.3 `exited-resumable` / `exited-unresumable`、§6.4 `exited-resumable` 行、§6.7 `deck.workroute.resume`。

- §3.2：`agent:launch` 绑定 `agent.resume`（仅需 `agent:launch`）；仅用户显式派发或恢复时触发。
- §3.4：`agent.resume(params: { workspaceId: string; agent: <26 项字面量联合>; sessionId: string })` → `{ terminalId: string; started: boolean }`，仅需 `agent:launch`。
- §3.9：`focus-active-ticket` 按 `blocked > waiting > working`（聚焦仓优先）挑目标并 `terminal.focus` / `agent.resume`。
- §6.1(b)：宿主运行态提供 `sessionId`（供 `agent.resume`）。
- §6.2：`orcaSessionId?: string; // 仅存于本机账本供 agent.resume；绝不返回给 MCP 工具或诊断日志`；仅 Worker 内部受信任面板的 `deck.workroute.resume` 可按行 ID 读取本地账本中的 `orcaSessionId` 调用 `agent.resume`。
- §6.3：`TerminalPresence = 'live' | 'exited-resumable' | 'exited-unresumable' | 'worktree-only' | 'worktree-deleted'`；无存活终端行：有可恢复 `orcaSessionId` 且命中 26 种可恢复 Agent 枚举 → `'exited-resumable'`，否则 `'exited-unresumable'` 或 `'worktree-only'`；语义 `会话已退出 · 可恢复` / `近期活动`。
- §6.4 行：`exited-resumable` | `[恢复会话]` → `agent.resume({ workspaceId, agent, sessionId: orcaSessionId })` → `terminal.focus({ terminalId })` | `[在同工作区新开会话]`、`查看工单` | `session_not_found` / 转录已清理 / 远端不可用 → 标 `sessionResumable: false`，持久 Toast 给 `[在同工作区新开会话]` 与 `[打开工作区]`；`live` 行失败列：有 `orcaSessionId` 转 `exited-resumable`，否则 `workspace.open({ workspaceId })`。
- §6.7 新增 RPC 含 `deck.workroute.{snapshot,focus,resume,reopen,dismiss,release}`。

### C.6 撞单告警（D-F）

原位置：§6.1(a) 写入方与保留期、§6.3 撞单 bullet 与排序 bullet、§6.6 Level 2 / Level 3 理由、§7.5 第 6 条、§7.3 场景 ②。

- §6.1(a)：账本保留期另含 **30 分钟**跨会话成对最小间隔撞单（`1,800,000 ms`，提醒不阻断）。
- §6.3：`collision: WorkRouteCollision | null` 不占 5 态枚举，以独立琥珀徽章叠加在任意状态行（`● 运行中 · ⚠ 撞单`）：同 `projectId`（含跨多个 Ticket Worktree）内两个不同 `sessionKey` 在 30 分钟内均对同一规范 `ticketKey` 发生写工具或派发活动时置真，列出对端 `sessionLabel` 与时间差；工单卡片聚合态 ≥2 个会话附计数 / 撞单提示。
- §6.6：Level 2「账本分桶与撞单主键仍保持 Level 3」；Level 3「任何跨会话固定常量都会令 30 分钟撞单检测失效，故严格禁止」。
- §7.5 第 6 条：30 分钟撞单为独立琥珀徽章正交叠加。

### C.7 10 s 撤销关闭（D-G）

原位置：§3.2 第 6 行、§4.2 T1 行、§4.6 状态机、§9 S4、§10 L4-5。

- §3.2：`terminal:send` 绑定 `terminal.close`（仅 T1 10 s `[撤销关闭]` 关闭本插件 `agent.launch` 打开的终端）。
- §4.2 T1 行焦点列：10 s 内提供 `[撤销关闭]`（`terminal.close`）。
- §4.6：`done` 状态「T1 新建终端 10 s 内提供 [撤销关闭]」。

