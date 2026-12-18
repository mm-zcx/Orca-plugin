# Orca MattPocock Deck v0.3 实施规格（Chat 一等支持 · Orca 原生编排 · Reference / Checks 联动）

> **文档状态**：已确认、实施中（2026-12-17：开启 M5 桌面通知 `notifications:show`，`launchSurface` 默认 `"auto"`）
> **基线提交**：`41f00ee`（`mm-zcx/orca-mattpocock`，v0.2.0 自动化验收全绿）
> **目标宿主**：Orca `>=1.4.312`（Host API `1.10` + 本机 `orca` CLI `1.4.312`）
> **关联上下文**：
> - 上游宿主需求：[stablyai/orca#71063](https://github.com/stablyai/orca/issues/71063)（*Let a plugin start an agent in the chat interface*，截至 2026-12-17 仍为 `OPEN`）
> - v0.2 基线规格：[orca-mattpocock-deck-v0.2.md](orca-mattpocock-deck-v0.2.md)（含附录 C 延后项）

---

## 0. 背景与实测前提（不靠猜测）

在 Orca `1.4.312` 上以剥离全部 `ORCA_*` 环境变量的纯净子进程（`env -i HOME=... PATH=...`，精确模拟插件 Worker 进程）逐条实测后，确认以下硬事实：

1. **Plugin Host API `1.10` 仍将 `agent.launch` 写死为终端（`surface: 'terminal'`）**，且尚未开放 `orchestration.*`、Chat 聚焦或 `ChecksPanel` 读写接口。
2. **本机 `orca` CLI 不依赖 `ORCA_*` 环境变量鉴权**，Deck Worker 通过唯一的受控边界 [orca-cli.ts](../../plugins/mattpocock-deck/src/orca-cli.ts)（`shell: false`、零闪终端）即可直接调用 `orca agent`、`orca worktree`、`orca chat`、`orca reference`、`orca orchestration` 命令行。
3. **纯净 Worker 环境下各命令实测边界**：
   - ✅ **完全可用（零 `--from` / 零 `ORCA_*`）**：
     - 启动与命名：`orca agent launch [--surface chat|terminal] [--model] [--effort] [--focus] --json`、`orca worktree create [--surface chat|terminal] [--activate] [--reference <url>] --json`、`orca chat rename`
     - Chat 续写与发现：`orca agent send <orca_session_id:...> <text> [--now] [--retry-request <id>] --json`、`orca agent installed --json`、`orca agent models --agent <id> --json`、`orca agent list --json`、`orca agent show <id> --json`、`orca worktree ps --json`、`orca worktree show --json`
     - 引用：`orca reference list/add/remove/find --json`
     - 编排只读全量观测：`orchestration run-list`、`run-show --id`、`task-list --run`、`worker-list [--run]`、`worker-show --dispatch`、`worker-read --dispatch`、`gate-list --run`、`inbox --terminal run:<id>`
     - 编排安全停机与回收：`orchestration worker-stop --dispatch`、`worker-release --dispatch`（不校验 `--from`）
   - ❌ **硬限制（架构必须正面绕开，绝不越权或伪造 `--from`）**：
     1. `orchestration run-create` / `task-create` / `worker-start` / `send` / `gate-resolve` / `deny` 无 `ORCA_TERMINAL_HANDLE` 且无 `--from` 时一律返回 `no_active_sender_terminal`。**铁律：插件 Worker 永不伪造其他会话的 `--from`**；发起编排必须拉起真实的 **Coordinator Chat**，对 Gate 裁决或中途转向由面板经 `orca agent send <coordinatorSessionId>` 投递给 Coordinator 执行规范命令。
     2. 已有 Chat 页签无精确聚焦命令（`orca chat` 仅有 `rename`；`terminal.focus` / `terminal switch` 只接受 `term_*`）。**退路**：启动瞬间靠 `--focus` / `--activate` 精确切焦；启动后点击 WorkRoute 中的 Chat 行调用 `workspace.open({ workspaceId })` 切到所属工作区，并在 UI 清晰显示该 Chat 的页签标题（等 `#71063` 落地后无缝升级为精确切焦）。
     3. Chat 状态与编排 Run/Worker 无推送事件，必须依赖面板可见态低频防重入轮询（5–8 s）+ 用户操作/切焦即时刷新。
     4. 远端工作区（`hostId` 为 `ssh:*` / `runtime:*`）无法走本机无 `--environment` CLI，一律 fail-closed 回退至现有 Host API 路径。

---

## 1. 目标与非目标

### 1.1 五大核心交付目标

| # | 模块 | 核心用户价值 | 对应权限变化 |
| --- | --- | --- | --- |
| **M1** | **Chat 模式一等支持** | 派发与 Ticket Worktree 按用户习惯直接进 Chat（并自动命名为 `#<n> <标题>`）；自动发现本机 Agent 与模型/思考强度；Chat 原生多行续写（T3c）与 WorkRoute 实时感知 | 0 新增 |
| **M2** | **Orca 原生编排接入** | Map V2 / 看板按工单依赖（`blocks`/`blockedBy`）一键拉起 Coordinator Chat 跑标准 `orca orchestration` DAG；WorkRoute 升级为实时编排控制台（Run → Task DAG → Workers → Gates + `worker-read` 预览 + 安全停机/释放 + 经领队转达裁决） | 0 新增 |
| **M3** | **原生 Reference & Orca Checks 联动** | 创建 Ticket Worktree 与发现 PR 时自动通过 `orca reference add` 挂接 Issue/PR（直接点亮 Orca 侧栏与原生 Checks 面板）；反读 `worktree ps` / `reference list` 作为 WorkRoute 第 5 数据源；工单/WorkRoute 支持一键打开 Orca Checks 面板 | 0 新增（复用 `workspace:write`） |
| **M4** | **会话恢复（`agent.resume`）** | WorkRoute 中已退出且可恢复的终端会话支持一键 `[恢复会话]` 并切焦（失败自动落回 `[新开会话]`） | 0 新增（复用 `agent:launch`） |
| **M5** | **克制桌面通知（`notifications:show`，可选）** | 仅在编排 Run 完成、Decision Gate / `waitingOnHuman` 阻塞、Worker 异常退出时推送系统通知，带 30 s 单键冷却与 3 条/60 s 突发上限 | **+1 Capability（`notifications:show`）**，触发一次升级重审（见 §8 确认项） |

### 1.2 明确非目标（v0.3 不做）

- 不修改 `plugins/team-agent-router/`（仅在编排简报生成时可选检测并兼容共存）；
- 不修改 `orca-catalog.json`（保留至 v0.3 验收发布阶段）；
- 不改变 MCP 11 工具面（`mcp-tools-v0.2.json` 仍保持 11 Tools / 0 Resources）；
- 不在插件 Worker 内伪造 `--from`、不绕过 Orca 审批、不直接读写 Orca 内部 SQLite / `app.asar` 私有状态。

---

## 2. Manifest、权限与设置增量

### 2.1 `engines.orca` 与版本

- `version`: `"0.3.0"`
- `engines.orca`: `">=1.4.312"`（保障 `orca agent launch --surface`、`orca agent send`、`orca reference`、`orca agent models` 与 `orca orchestration` 1.4.312 JSON 契约一致；旧宿主 CLI 返回错误码时自动回退 Host API）

### 2.2 权限预算

- 保留 v0.2 的 7 项 Capabilities + 1 项只观测 Hook（`agent.tool.after`）：
  `workspace:read`、`workspace:write`、`workspace:create`、`agent:read`、`agent:launch`、`terminal:send`、`settings:own`。
- **可选第 8 项**：`notifications:show`（仅当 §8 确认启用 M5 桌面通知时加入；若暂不启用则保持精确 7 项权限不变）。
- **新增设置项**（在现有 5 项基础上增量，严守向后兼容）：
  1. `launchSurface`: `"auto" | "chat" | "terminal"`（默认 `"auto"`——遵循用户在 Orca 中对该 Agent 的 Chat | CLI 选择；选 `"chat"` 则强制 `--surface chat`，不支持时诚实报错不静默退回终端）。
  2. `defaultModel`: `string`（默认 `""`——留空使用 Agent 默认模型；非空时传 `--model`）。
  3. `defaultEffort`: `"" | "low" | "medium" | "high" | "xhigh" | "max"`（默认 `""`——仅在 `defaultModel` 非空且模型声明支持时传 `--effort`）。
  4. `notificationsEnabled`（仅启用 M5 时声明）: `boolean`（默认 `true`，允许用户在设置页一键静音）。

---

## 3. 模块一：Chat 模式一等支持与 Agent/模型发现

### 3.1 `orca-cli.ts` 唯一 CLI 边界扩展

严格维持 v0.2 静态门禁：**`plugins/mattpocock-deck/src/orca-cli.ts` 仍是全插件唯一允许引入 `node:child_process` 的文件**。在其内部新增以下纯净、强校验、带超时与 `retry-request`/`retry-launch` 支持的封装函数：

| 函数 | 底层命令 | 关键护栏 |
| --- | --- | --- |
| `listInstalledAgentsViaCli(hostId, workspacePath?)` | `orca agent installed [--worktree path:<p>] --json` | 仅本机；结果缓存 60 s；失败降级为空列表（设置页仍可手填） |
| `listAgentModelsViaCli(agent, hostId, workspacePath?)` | `orca agent models --agent <id> [--worktree path:<p>] --json` | 按 `(agent, ws)` 缓存 5 min；超时 15 s；提取 `id`、`label`、`isDefault`、`efforts`、`chatEfforts` |
| `listLiveAgentsViaCli(hostId, workspacePath?)` | `orca agent list [--worktree path:<p>] --json` | 仅本机；timeout 8 s；解析 `kind: "chat" \| "terminal"`、`orcaSessionId`、`state`、`worktreeId`、`paneKey`、`title`、`updatedAt` |
| `launchAgentViaCli(params)` | `orca agent launch --agent <id> --worktree <sel> --prompt <text> [--surface ...] [--model ...] [--effort ...] [--focus] --json` | 复用 `checkCliTextGuard`（POSIX 64 KiB / Win 16 KiB + `.cmd` 元字符护栏），超限自动落盘 `<dataDir>/prompts/*.md`（`0600`）改发短指引；校验 `result.launch.outcome.kind`（`structured`/`chat` vs `terminal`）与 `handle` |
| `renameChatTabViaCli(orcaSessionId, title)` | `orca chat rename <id> <title> --json` | best-effort（失败仅记 debug log，绝不阻断派发成功结果）；标题规范化并截断至 ≤48 字 |
| `createWorktreeViaCli(params)` | `orca worktree create --name <n> --repo <sel> --agent <id> --prompt <text> [--surface ...] [--model ...] [--effort ...] [--setup run\|skip] [--activate] [--reference <url>...] --json` | 仅本机 Git 仓库；保留未决 setup 脚本检测与 inline alertdialog 跳过流程；拿到 `worktreeId` + `launch.outcome` |
| `sendChatMessageViaCli(params)` | `orca agent send <orca_session_id:...> <text> [--now] [--retry-request <id>] --json` | 同样执行 `checkCliTextGuard` + 超限落盘短指引；返回 `{ requestId, accepted }` |

### 3.2 派发传输矩阵升级（T1 / T2 / T3a / T3b / **T3c**）

| 通道 | 适用场景 | 执行路径 | 降级策略 |
| --- | --- | --- | --- |
| **T1-CLI（本机新会话）** | 同工作区新开会话（`launchSurface` 为 `auto`/`chat`/`terminal`） | `launchAgentViaCli`（`--focus` 跟随 `autoFocus`）→ 若 `outcome.kind === 'chat'` 且有工单号则 `renameChatTabViaCli('#<n> <短标题>')` | 远端工作区或 CLI 不可用（且非强制 `chat`）时回退 Host API `agent.launch` + `terminal.focus`；强制 `surface: 'chat'` 且被宿主拒绝时诚实报错并提示改用终端 |
| **T2-CLI（本机 Ticket Worktree）** | 为工单新建隔离工作区并启动会话 | `createWorktreeViaCli`（同步附带 `--reference <issueUrl>` 若为 GitHub/GitLab 远程票）→ Chat 命名 | 远端工作区或 CLI 不可用时回退 Host API `workspace.create` |
| **T3a / T3b（已有终端续写）** | 绑定目标为 `kind: 'terminal'` 且空闲 | 保持 v0.2 全部红线（单行 ≤2,048 走 `terminal.sendText`；多行走 `orca terminal send`） | 失败进 Confirm Dispatch |
| **T3c（已有 Chat 续写，新增）** | 绑定目标为 `kind: 'chat'`（有 `orcaSessionId`） | `sendChatMessageViaCli`（支持多行；若 Chat 正在 `working` 默认给出 `[排队发送]` / `[立即插队 --now]` 两个显式动作，不盲发！） | 失败返回 `relay_failed` 进 Confirm Dispatch，草稿不丢 |

### 3.3 WorkRoute 账本与数据融合升级（四源 → **五源**）

- **账本结构（向后兼容 v4 JSONL，字段增量不破坏旧行）**：
  - `sessionKind?: 'chat' | 'terminal'`
  - `orcaSessionId?: string`（本地账本私有，沿用 M13 红线：**永不返回给 MCP 工具或诊断日志**）
  - `chatTitle?: string`
  - `orchestrationRunId?: string` / `dispatchId?: string`
- **新增第 5 数据源融合**：
  1. v4 JSONL 账本（派发与 `deck_issue_report` 记录）
  2. Host API `agents.list` / `agent.status.changed`（实时终端状态）
  3. 只观测 Hook `agent.tool.after`（终端工具调用绑定）
  4. `orca agent list --json`（本机低频融合：补齐全部 `kind: 'chat'` 的实时 4 态、页签标题与 `worktreeId`）
  5. `orca worktree ps --json` + `orca reference list`（反读 Orca 原生 `linkedIssue` / `linkedPR` / `linkedGitLabMR` 与 worktree 命名，精准绑定工单与 PR）
- **WorkRoute 面板轮询纪律**：
  - 仅在面板可见（或存在未完结的活跃 Chat / 编排 Run）时按 `6,000 ms` 防重入轮询本机 `agent list` + `orchestration` 摘要；面板隐藏且无活跃编排时停止 CLI 轮询，零后台空转。
- **Chat 行交互动作**：
  - 主按钮：`[继续对话]`（直接打开内联续写框，走 T3c `orca agent send`）
  - 次按钮：`[打开工作区]`（调用 `workspace.open` 切过去，并 Toast 提示「已切至工作区，请查看 Chat 页签：`<title>`」）

---

## 4. 模块二：接入 Orca 原生编排（Orchestration）

### 4.1 架构原则

遵循实测边界：**Deck 负责「规划发起」+「可视化监控」+「安全回收/经领队转达干预」，Orca 原生 `orchestration` 与 Coordinator Chat 负责「Run 托管、DAG 解锁、Worker 调度与事件唤醒」**。

### 4.2 发起端：Map V2 地图 & 看板一键「编排执行」

1. **入口位置**：
   - **Map V2 地图页**：顶栏新增 `[编排此图 / 编排选中]` 按钮（支持勾选多个节点或一键选中当前阻塞链 / 整个未完成子图）。
   - **工单列表 / 工单详情 Split Control**：二级下拉菜单新增「以编排领队拆解执行…」。
2. **编排启动确认卡（复用 Confirm Dispatch 视觉体系，窄栏友好）**：
   - 展示计算好的 **拓扑分层预览**（Wave 1 并行票 → Wave 2 被阻塞票，自动检测环依赖并阻止非法图）；
   - 选择 **领队 Agent**（默认选本机支持 Chat 且推荐自动唤醒的 Agent，如 `claude` / `antigravity`；若选中不支持 Chat 的引擎给予明确提示）+ 可选 **模型 / 思考强度** + **工作区隔离策略**（`new-child` 每票独立 worktree 默认 / `current` 共享）；
   - 若检测到本机安装了 `team-agent-router`（`local.team-agent-router` 或已启用），提供一个默认关闭的可选勾选框「附带团队角色路由（TAR）提示」，启用后在简报里告知领队可结合 `tar_resolve_member` 分配专业角色。
3. **落盘与拉起**：
   - 将完整工单 DAG 规格（含每张票的号、标题、依赖 `deps`、验收条件、Issue URL 与最终需回写 `deck_issue_report` 的要求）原子写入 `<dataDir>/orchestration-briefs/<ts>-<rand8>.md`（`0600`，7 天自动清理）；
   - 调用 `launchAgentViaCli`（`surface: 'chat'`，`focus: true`）拉起 **Coordinator Chat**，并经 `renameChatTabViaCli` 命名为 `编排: <目标摘要>`；
   - 提示词明确指导领队：
     1. 读简报文件；
     2. 调 `orca orchestration run-create --environment local --objective "<目标>"`；
     3. 按拓扑顺序 `task-create --deps [...]` 建 DAG（每个 Task 标题包含 `[#<ticketNumber>]` 便于 WorkRoute 自动关联回工单！）；
     4. 每批并发 ≤4 个 `worker-start --worktree new-child`；
     5. 遵守反应式唤醒纪律（发完立即结束回合，等 `worker_done` / `ask` / `escalation` 唤醒），并在每票结单时调用 `deck_issue_report` 更新看板。
   - 在 Deck 本地账本写入一条 `orchestration-launch` 记录（含 `coordinatorSessionId`、`ticketKeys[]`、`workspaceId`、`briefPath`），使 WorkRoute 立刻显示「编排领队已启动」，待领队建出 Run 后自动按工作区/票号关联归并。

### 4.3 观测与干预端：WorkRoute 升级为实时编排控制台

WorkRoute 视图顶部新增轻量分段切换（窄栏 320 px 下两段等宽零换行）：**`工单会话`** | **`编排运行 (N)`**（有待决 Gate 或阻塞 Worker 时带 `warning` 红点数字）。

在 **编排运行** 分区中：
1. **数据拉取（全部经 `orca-cli.ts` 纯净只读命令）**：
   - `orca orchestration run-list --json`（过滤掉 `legacy: true` 或折叠至底部）
   - 对近期活跃/匹配当前工作区的 Run 并行拉取：`run-show --id <id> --full`、`task-list --run <id>`、`worker-list --run <id> --include-remote`、`gate-list --run <id>`
   - 自动解析 Task 标题中的 `#<n>` 关联到当前快照的工单卡片（卡片上也可显示 `编排中` 徽标）
2. **层级展示（适配 320 / 380 / 460 px 窄栏）**：
   - **Run 卡片**：显示目标、Coordinator 状态（关联 `agent list` 查 `coordinator_handle` 或 `coordinatorSessionId`）、任务进度条（`completed / total`，标出 `blocked` / `failed`）。
   - **Pending Decision Gates 置顶警示块**：显示阻塞的 `taskId`、问题全文与可选项；提供输入框/快捷选项按钮，点击「发送裁决给领队」→ 经 `orca agent send <coordinatorSessionId>` 投递结构化裁决指示（如 `请对 gate <gateId> 执行 orca orchestration gate-resolve --id <gateId> --resolution "<用户选择>"`），绝不伪造 `--from`。
   - **Worker 列表行**：展示 `dispatchId`、`taskTitle`、`state`、`liveness`（`live`/`exited`/`unverifiable`）、`waitingOnHuman` 标记、`terminalState`（`active`/`reclaimable`/`released`）：
     - `[查看输出]` → 调 `orca orchestration worker-read --dispatch <id> --limit 20 --json`，在面板抽屉内渲染最近助手发言与工具调用摘要（支持翻页 `cursor`）；
     - `[引导领队]` → 展开内联输入框，经 `orca agent send <coordinatorSessionId>` 让领队向该 `dispatch:<id>` 发转向/补充指令；
     - `[停机]`（仅 `live`/`unverifiable` 且未结算）→ 弹出 inline `alertdialog` 二次确认后调 `orca orchestration worker-stop --dispatch <id> --json`；
     - `[释放]`（已结算但 `terminalState` 为 `reclaimable`/`retained`）→ 调 `orca orchestration worker-release --dispatch <id> --json`。

---

## 5. 模块三：原生 Reference 与 Orca 检查项（Checks）联动

### 5.1 调研结论：Orca Checks vs Deck Checks

| 维度 | Deck 检查页（现有） | Orca 右侧栏 Checks 面板（宿主内置） |
| --- | --- | --- |
| **定位** | 开工前工作流环境自检链（技能托管、后端 CLI 登录、`docs/agents/*` 初始化、标签与规则） | 开发中/提交后的 **PR / MR CI 流水线与代码评审检查**（GitHub Actions、Check Runs、Reviewers、Comments） |
| **宿主开放度（1.4.312）** | 插件自有 | Host API 仅有 `commands.run({ action: "sidebar.checks.toggle" })`（需 `workspace:write`）；CLI 有 `orca reference add/list/remove/find` 与 `worktree set --pr/--gitlab-mr`（写入后 Orca 原生 Checks 面板自动点亮对应 PR 的 CI 状态）；另 CLI 有 `orca vm env doctor` 检查运行环境 |
| **关系** | **完全正交、前后衔接**（Deck 管「立项→开工→多票编排」，Orca Checks 管「提 PR→CI/Review 收口」） | — |

### 5.2 三个高价值联动落地

1. **自动 & 手动原生 Reference 挂接（`orca reference add`）**：
   - **创建时自动挂接**：通过 T2-CLI 创建 Ticket Worktree 时，若工单具备远程 URL（GitHub / GitLab Issue），自动传 `--reference <issueUrl>`；
   - **工作区/PR 联动挂接**：提供 RPC `deck.reference.attach`（底层 `orca reference add <url> --worktree path:<p> --json`），在工单详情与 WorkRoute 行上支持一键「挂接到当前 Orca 工作区」，且当工单评论或 `deck_issue_report` 包含同仓 PR/MR URL 时，自动提议或同步挂接 PR URL——**直接点亮 Orca 原生 Checks 面板的 CI 与 Review 状态**。
2. **反读原生 Reference 充实 WorkRoute（第 5 数据源）**：
   - 本机融合 `orca worktree ps --json`（内含 `linkedIssue`、`linkedPR`、`linkedGitLabMR`、`linkedItems`）与 `orca reference list`：
     - 工单卡与 WorkRoute 行展示原生关联徽标（如 `PR #42` / `MR !12`）；
     - 即使分支不叫 `ticket-<n>-*`，只要工作区通过 Orca 原生关联了 Issue，WorkRoute 也能精准识别并绑定到对应工单！
3. **一键跳转 Orca PR Checks + 可选 `vm env doctor` 诊断**：
   - 在已关联 PR/MR 的工单卡与 WorkRoute 行提供 `[查看 PR Checks]` 按钮：先确保位于对应工作区（必要时 `workspace.open`），再调用 `commands.run({ action: "sidebar.checks.toggle" })` 唤起 Orca 原生 Checks 面板（并在 tooltip/文案明确写「切换 Orca 右侧栏 PR Checks 面板」避免 toggle 误解）；
   - 在 Deck 的「检查（Checks）」页底部增加一个非阻断的折叠诊断项「Orca 运行环境体检（`orca vm env doctor`）」，供远端/Recipe 工作区用户按需一键运行，与现有环境自检链互补。

---

## 6. 模块四 & 五：v0.2 延后项精选补齐

### 6.1 已退出终端会话恢复（`agent.resume`，零新增权限）

沿用 v0.2 规格附录 C.5 已评审完备的设计（复用现有 `agent:launch` 权限）：
- WorkRoute 中 `sessionKind === 'terminal'` 且状态为 `done:exited`、本地账本保存了有效 `orcaSessionId` 的行，细分为 `exited-resumable`：
  - 主按钮显示 `[恢复会话]`，调用新 RPC `deck.workroute.resume` → Worker 内部按行 ID 读取账本中的 `orcaSessionId`（绝不暴露给面板/MCP）→ 调用 Host API `agent.resume({ workspaceId, agent, sessionId })` → `terminal.focus({ terminalId })`；
  - 若返回 `session_not_found` / 转录已清理 / 远端不可用，自动标 `sessionResumable: false` 并给持久 Toast `[在同工作区新开会话]` + `[打开工作区]`。
- 若行是 `sessionKind === 'chat'`，则无需 `agent.resume`，直接走 T3c `orca agent send` 即可唤醒续聊。

### 6.2 克制桌面通知（`notifications:show`，待确认是否纳入）

沿用 v0.2 规格附录 C.3 节流纪律：
- **仅 3 类高价值触发源**（聚焦在后台编排与长任务场景，绝不为普通点击弹通知）：
  1. 编排 Run 全部完成（`succeeded`）或出现 Task 失败/熔断；
  2. 出现新的 Pending Decision Gate 或 Worker 进入 `waitingOnHuman` / `blocked`；
  3. 后台派发/编排的 Worker 异常退出（`escalation`）。
- **硬节流**：同一 `(eventKind, key)` **30 s 冷却**；全局 **60 s 内最多 3 条**；受设置 `notificationsEnabled` 开关控制；无权限或 headless 环境下静默降级为状态栏提示态。

---

## 7. 新增 RPC 契约总览（同步入 `gen:contract`）

在 v0.2 的 54 条契约路由基础上，预计新增 **11 条** Worker RPC（全部走强类型 `PluginRequests` 与分片保护）：

| RPC 名称 | 所属模块 | 作用 |
| --- | --- | --- |
| `deck.agents.catalog` | M1 | 返回本机 `orca agent installed` 与选中 Agent 的 `models` / `efforts` 目录 |
| `deck.chat.send` | M1 | T3c 向已有 `orca_session_id:...` 发送续写消息（支持 `now: boolean` 与超长落盘） |
| `deck.orchestration.launch` | M2 | 校验工单 DAG、落盘编排简报、经 `agent launch --surface chat --focus` 启动 Coordinator Chat 并命名 |
| `deck.orchestration.snapshot` | M2 | 拉取活跃 Runs + Tasks + Workers + Pending Gates（纯净只读 CLI 聚合） |
| `deck.orchestration.workerRead` | M2 | 调用 `worker-read --dispatch <id>` 分页拉取 Worker 输出预览 |
| `deck.orchestration.workerStop` | M2 | 调用 `worker-stop --dispatch <id>` 安全停机 |
| `deck.orchestration.workerRelease` | M2 | 调用 `worker-release --dispatch <id>` 回收已结算资源 |
| `deck.orchestration.steer` | M2 | 经 `orca agent send <coordinatorSessionId>` 向领队发送 Gate 裁决或 Worker 转向指令 |
| `deck.reference.attach` | M3 | 调用 `orca reference add` 将工单或 PR URL 挂接到工作区 |
| `deck.desktop.openChecks` | M3 | 切换目标工作区并调用 `commands.run({ action: "sidebar.checks.toggle" })` |
| `deck.workroute.resume` | M4 | 调用 Host API `agent.resume` 恢复已退出的终端会话并切焦 |

---

## 8. 分阶段实施切片与验收门禁

建议按 **5 个独立可测切片** 推进（每个切片跑全套 `tsc` + 沙箱插件单测 + 面板单测 + 浏览器门禁 + MCP 11 工具逐字节校验）：

| 切片 | 范围 | 核心验收标准 |
| --- | --- | --- |
| **S1：CLI 能力层与 Agent/模型目录** | 扩展 `orca-cli.ts`（唯一 `child_process` 边界）、新增 `launchSurface`/`defaultModel`/`defaultEffort` 设置与迁移、`deck.agents.catalog`、`orca-cli.test.ts` 全套单元与变异测试 | 零 `ORCA_*` 环境下全部 CLI 封装单测全绿；POSIX 64 KiB / Win 16 KiB + `.cmd` 护栏覆盖 `launch`/`worktree`/`chat send`；远端工作区 fail-closed 回退 |
| **S2：Chat 启动、续写（T3c）与 WorkRoute 五源融合** | `delivery.ts`（T1-CLI / T3c）、`worktree.ts`（T2-CLI + `--reference`）、`work-route-runtime.ts`（融合 `agent list` + `worktree ps`）、`orca chat rename`、面板派发与 WorkRoute Chat UI | 本机默认走 `launchSurface`；Chat 行正确展示徽标/标题/状态与续写；`orcaSessionId` 永不泄露至 MCP/日志；启动后点击 Chat 切工作区并提示标题 |
| **S3：Orca 原生编排（发起 + 控制台）** | `orchestration.ts`（DAG 拓扑校验、环检测、简报生成、只读快照聚合、`worker-read/stop/release`、经领队 `steer`）、Map V2 / 看板「编排执行」入口与确认卡、WorkRoute「编排运行」分段页 | 无 `--from` 伪造静态审计 = 0；环依赖被拒绝；Run/Task/Worker/Gate/输出抽屉在 `320/380/460 px × light/dark` 零溢出零嵌套滚 |
| **S4：Reference / Orca Checks 联动 + `agent.resume` + 桌面通知（若启用）** | `deck.reference.attach`、`deck.desktop.openChecks`、`orca vm env doctor` 辅助检查项、`deck.workroute.resume`、`notifications.ts` 节流器 | PR/Issue 挂接后反读命中第 5 数据源；`agent.resume` 成功切焦、失败回落；通知 30 s 冷却 + 3/60 s 突发上限单测杀死变异 |
| **S5：v0.3.0 集成回归与真机安装验证** | 升级版本号 `0.3.0`、全套 `gates.sh`（浏览器门禁扩展覆盖 Chat / 编排 / Reference / Resume）、双插件共存回归（`test:tar` + `coexistence.test.ts`）、更新安装到本机 Orca `1.4.312` | 所有单测、浏览器门禁、`inspect:deck`、MCP 11 工具逐字节一致、本机 Orca 实装运行零报错 |

---

## 9. 已确认决策记录（2026-12-17）

1. **M5 桌面通知（`notifications:show`）**：**开启**（权限由 7 项增至精确 **8 项**，`notificationsEnabled` 默认 `true`，30 s 单键冷却 + 3 条/60 s 突发上限）。
2. **默认 `launchSurface`**：**`"auto"`**（遵循用户在 Orca 中对各 Agent 的 Chat | CLI 偏好；用户可在设置或单工作区覆写切为 `"chat"` / `"terminal"`）。
