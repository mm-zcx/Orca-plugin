# Orca 1.4.314 原生编排、Agent 会话控制、技能与观测数据边界实测报告

- **研究工单**：`mm-zcx/Orca-plugin#72`（父规划地图 `#71`：Team Agent Router × Orca 深度融合优化规划地图）
- **调研日期**：2026-12-19
- **实测宿主环境**：macOS arm64，本机实装 Orca `1.4.314`（`runtimeId: 364ae977-cf54-4b7e-b372-fe33e0408e30`，Host API `1.10`，`pluginApi: 1`；本机 `orca agent installed --json` 检出 `claude`、`claude-agent-teams`、`antigravity`、`hermes`、`dsh` 共 5 个 Agent）。
- **既有基线复用**：Host API `1.10` 插件权限矩阵、交付/切焦语义、Hooks 执行链与状态栏/面板联动沿用既有报告 [`docs/research/orca-1.4.308-capabilities-and-hooks.md`](./orca-1.4.308-capabilities-and-hooks.md)（核心结论：Host API `1.10` 含 15 项封闭 capability、8 个 hooks、无原生面板拉起 API、`terminal.sendText` 裸写不适合多行 Prompt）。经实测 `diff -u` 比对 `1.4.309` 基线（`perch/plugins/mattpocock-deck/.orca/types/orca-host/index.d.ts`）与本机 `1.4.314`（`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`），**二者类型契约零功能变化**（仅差首行 `orca plugin types` 生成注释，Host API 仍为 `1.10`，41 个 `HostMethods`、5 个 `PluginEvents`、8 个 `PluginHooks`、`agent.resume` 26 个 Agent 枚举及 15 项 `PLUGIN_CAPABILITY_KINDS` 完全一致）。
- **一手信源清单**：
  1. 本机 Orca `1.4.314` CLI 实时输出与 `--help`：`orca --version`、`orca status --json`、`orca orchestration <subcmd> --help`、`orca skills get orchestration`（及 `--reference references/{coordinator-loop,messaging-and-gates,worker-teardown,placement-and-remote}.md`）、`orca agent <subcmd> --help`、`orca agent installed/models/list/read/hooks status --json`、`orca skills list/installed --json`、`orca search --help / --index-status --json`、`orca automations list/runs --help`、`orca orchestration run-list/run-show/task-list/worker-list/worker-read/run-current --json`。
  2. Orca `1.4.314` 类型声明与解包源码（只读）：`/Applications/Orca.app/Contents/Resources/plugins/types/*.d.ts`、`/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/{shared/plugins,cli/orchestration,cli/agents,cli/skills,cli/mcp,cli/session-search,cli/runtime,shared/agent-launch,shared/agent-session,shared/skills}/**/*.js`。
  3. Orca `1.4.314` 宿主后端（只读解析 `/Applications/Orca.app/Contents/Resources/app.asar`）：`out/main/chunks/{packed-backend-BzwI6jRJ,packed-backend-ready-DnFXRbwW,packed-backend-deferred-B7N3YYr3,packed-backend-lazy-agent-session-CvncYTWL,packed-backend-lazy-bots-BL3y05XF,packed-backend-lazy-misc-CN23DqVg,packed-backend-lazy-orchestration-db-BNsZlyD4,main-lazy-plugins-DITSKV-m,main-lazy-plugin-startup-C_WyGwHk,node-cli-workers-B5kBvFMg}.js`。
  4. 本仓插件一手源码：`GLOSSARY.md`、`plugins/mattpocock-deck/src/skill-installer.ts`、`plugins/team-agent-router/{orca-plugin.json,src/mcp/mcp-server.mjs,src/core/orca-dispatcher.js,src/core/skillopt/harvester.js}`。

---

## 核心摘要（面向 `#71` 规划地图直接决策）

1. **【最关键发现】独立插件进程（MCP → Worker IPC）代调 `orca orchestration worker-start` 对 Coordinator Chat 存在硬性身份断层，设计上不可绕过**：
   - 经源码实证（`packed-backend-BzwI6jRJ.js::Jfn`）与本机实时复现：当协调者是 **Chat Session** 时，Orca 仅认该 Chat 自身进程环境注入的 `ORCA_AGENT_SESSION_ID`（及共享进程 `ORCA_AGENT_SESSION_TOOL_TOKEN` 令牌换取机制），**严禁任何外部进程通过 `--from orca_session_id:<id>` 冒充或声明 Chat 身份**，否则直接硬拒 `session_caller_chat_not_declarable`（`effectsApplied: false`）；若省略 `--from`，则回退 `terminal.resolveActive({ requireUnambiguous: true })`，无终端或多终端报 `no_active_sender_terminal`，恰有 1 个无关终端时更会**静默劫持该无关终端作为 Run Coordinator**，导致 `worker_done` 唤醒错对象且真 Coordinator Chat 后续 `send` 吃 `consumer_fenced`。
   - **架构结论**：`team-agent-router` 的 MCP 工具应定位为**规划/选人/生成 Brief 与命令模板**，真正的受监管编排动词（`run-create` / `worker-start` / `send` / `reply`）必须由 **Coordinator Chat / Terminal 自身直接执行**。
2. **Surface（Chat vs Terminal）与 `--model`/`--effort` 存在三处非对称约束**：
   - `orca agent launch` 支持 `--surface chat|terminal`，但 `orca orchestration worker-start` **故意不提供 `--surface`**（强行遵循用户在 Orca 设置中对该 Agent 的 Chat | CLI 偏好）。
   - `--effort` 恒依赖 `--model`；`dsh` 仅支持 **Chat 模式**下的 `--model`/`--effort`（Terminal 模式硬拒）；Claude 的 `chatEfforts`（本机实测为 `ultracode`）在 CLI argv 编译阶段被显式跳过/剥离，仅 Chat 原生选择器有效。
   - `orca agent send` / `wait` **仅支持 Chat Session**（拒绝 Terminal Agent）；`orca agent read` 同时支持 Chat 与 Terminal，但工具条目**仅含 `{ name, state }` 不含入参/出参**。
3. **`contributes.skills` 在 1.4.314 仍为保留字段（`maxItems: 0`）；`team-agent-router` 可零冲突复用 `mattpocock-deck` 的 Canonical Skill Root + Skill Projection 契约**：
   - Orca `1.4.314` 内置 `orca skills install/update` 已统一以 `~/.agents/skills/` 为共享真源并软链到各 Agent 目录（备份放 `~/.agents/.orca-skill-backups`），与 `mattpocock-deck` 的 `~/.agents/skills/` + 4 类投影矩阵（`claude`/`antigravity` 相对软链、`dsh`/`codex` 等 `reads-canonical`、`hermes` `manual-config`）天然对齐。
   - `team-agent-router` 共存须遵守三项隔离纪律：独立清单/溯源文件（`.tar-origin.json`）、独立备份根（`~/.agents/.tar-skill-backups/`）、硬拒 11 个 Orca 保留技能名（`ORCA_RESERVED_SKILL_NAMES`）。
4. **SkillLens / SkillOpt 观测数据面呈现清晰分层：`worker-read` 是受监管任务的最高质量结构化数据源，`agent.tool.after` 存在原生 Chat 盲区，`orca search` 默认关闭且排除工具输出**：
   - `agent.status.changed` 已覆盖 **Chat + Terminal 双面**（Chat 事件 `paneKey` 为 `structured-agent-session-...`、`terminalId` 缺省），但无工具调用细节。
   - `agent.tool.after` 仅由本地 HTTP Hook Listener 驱动，**原生 ACP/Chat 后端（`packed-backend-lazy-agent-session`）零触发**，且不覆盖 SSH/WSL。
   - `orca orchestration worker-read --dispatch <id> --json` 实测返回完整结构化 `tool-call`（`name`, `input`, `callId`, `exitCode`）与 `tool-result`（`output`, `isError`），且在 worker 自动释放后仍可读；而 `orca search` 在本机默认 `enabled: false` 且无论 `--scope conversation|all` 均**排除工具输出**。

---

## 一、Orca 1.4.314 原生 Orchestration Run 完整原语与身份归属实测

### 1.1 核心原语全量契约与约束

一手信源：`orca orchestration <cmd> --help`、`orca skills get orchestration`（及 `references/{coordinator-loop,messaging-and-gates,worker-teardown,placement-and-remote}.md`）、`orca status --json`（本机 runtime 宣告 `orchestration.contract.v1`、`orchestration.worker-start-implicit-run.v1`、`orchestration.worker-auto-release.v1`、`orchestration.ask-returns-at-once.v1`、`orchestration.remote-owned-workers.v1`、`orchestration.send-interrupt.v2`、`orchestration.send-delivery-mode.v1` 等能力）。

| 原语命令 | 核心参数与契约 | 真实约束与生命周期语义 |
| --- | --- | --- |
| `run-create` | `--objective <text> [--from <handle>] [--retry-request <id>]` | 创建并绑定轻量 Run（仅作命名空间与协调者收件箱 `run:<run_id>`，不负责调度）。多次 `run-create` **保留旧 Run 绑定**（旧 Run 邮件仍唤醒协调者，缺省 `--run` 指向最新 Run）。 |
| `run-use` | `--id <run_id> [--from <handle>] [--takeover-legacy]` | 接管/切回指定 Run，**同时解绑当前协调者的其他全部 Run**。Worker 严禁绑定自身或祖先 Run（`worker_cannot_coordinate_own_run`），且禁用 `--takeover-legacy`（`worker_cannot_take_over_run`）。 |
| `task-create` | `(--spec <text> \| --spec-file <path\|->) [--task-title] [--display-name] [--deps <json_array>] [--parent <task_id>] [--run <run_id>]` | 创建 Task DAG 节点；须先存在已绑定 Run（或传 `--run`）。`--deps` 为 JSON 任务 ID 数组；上游任务 `succeeded` 即解锁下游（即使报告正文列出了问题，仍算解锁）。 |
| `worker-start` | `(--task <id> \| --spec <text> \| --spec-file <path\|->) [--worktree current\|selector\|new-child\|new-top-level] (--agent <id> \| --terminal <handle>) [--model] [--effort] [--keep-open] [--on <server>] [--retry-of <dispatch_id>] [--deps] [--parent] [--task-title] [--name] [--repo] [--base-branch] [--setup run\|skip\|inherit] [--item <n>] [--for <msg_id>] [--run] [--from]` | 1. **隐式建 Run**：传 `--spec` 且未绑定 Run 时，自动创建并绑定以 Task 首行为名的新 Run。<br>2. **无 `--surface` 参数**：运行形态（Chat 或 Terminal）强制跟随用户在 Settings 中对该 Agent 的 Chat \| CLI 偏好。<br>3. **工作区语义**：`current`/已有 selector 不重跑 setup；`new-child`/`new-top-level` 仅限 Git 仓库且默认 `keepOpenByDefault`；同一 workspace 已有本 Run 启动的 worker 时应改用 `send` 续跑而非重复 `worker-start`。<br>4. **自动释放**：`orchestration.worker-auto-release.v1` 下，已结算（`worker_done`）且未设 `--keep-open` 的 worker（含 Chat worker）在空闲约 **2 分钟**后按 `autoReleaseAt` 自动关闭释放。<br>5. **退出码与恢复**：`state !== 'ready'` 在 `--full` 下退出 1（精简视图下仅 `failed`/`outcome_unknown` 退出 1），失败回执含 `failedStage`、`residualResources` 与恢复命令；严禁自行重跑，应按 `--retry-request` 或 `worker-show` 核实。 |
| `send` | `--subject <text> [--to run:id\|dispatch:id\|bot:name\|@group\|term_...\|orca_session_id:...] [--body \| --body-file] [--type status\|dispatch\|worker_done\|merge_ready\|escalation\|handoff\|decision_gate\|question] [--interrupt \| --delivery queue\|immediate] [--task-id] [--dispatch-id] [--outcome succeeded\|failed] [--files-modified] [--report-path] [--phase] [--thread-id] [--on <server>]` | 1. **全态可发与续跑**：对活跃 worker 可排队或 `--interrupt` 插队；对**已结束/已关闭**的本 Run worker（本机或支持 `orchestration.remote-owned-workers.v1` 的配对端）直接 `send --to dispatch:<id>`（默认 `--type status` 等，禁 `--type question`）可原地续跑或重开会话作为 follow-up Task，回执报告 `follow_up` / `reopened` / `started_fresh`。<br>2. **`worker_done` 强校验**：必须携带 `--outcome succeeded\|failed`，且**仅来自被派发窗格/身份匹配者**才结算 Task。<br>3. **静默规则**：活跃 worker 给自身协调者发无 `--thread-id` 的 `--type status` 仅被动记入任务笔记，**不唤醒协调者**。 |
| `ask` | `(--question <text> \| --resume <msg_id>) [--to <run:id>] [--options <csv>] [--wait] [--timeout-ms <1..1800000>]` | 在 `orchestration.ask-returns-at-once.v1` 下，活跃 worker 调用 `ask` **立即返回**，worker 结束本轮即可，协调者调用 `reply --id <msg_id>` 后由 Orca 自动唤醒 worker；加 `--wait` 则阻塞等待（默认 10 分钟、上限 30 分钟）。 |
| `gate-create` | `--task <task_id> --question <text> [--options <json_array>] [--from <handle>]` | 创建阻塞指定 Task 的 Decision Gate；配套 `gate-resolve --id <gate_id> --resolution <text>` 解除阻塞，`gate-list [--task] [--status] [--run]` 查询。 |
| `worker-read` | `--dispatch <dispatch_id> [--source auto\|transcript\|terminal] [--cursor <cursor>] [--limit <n>]` | 统一读取任意 worker（Chat 或 Terminal）的近期输出。`auto` 优先返回 hook/结构化 transcript，其次终端文本；**worker 终端释放后仍可读**；`--source terminal` 在无终端的 Chat worker 上被拒绝。 |
| `worker-list` | `[--run <run_id>] [--terminal-state active\|reclaimable\|retained\|release_pending\|release_unknown\|released] [--include-remote] [--on <server>] [--cursor] [--limit 1-100]` | 列出受监管 worker 资源账本（与 Task 状态解耦：Task `completed` 时终端仍可能为 `active`/`reclaimable`/`retained`）。无 `--run` 时默认按调用者绑定 Run 过滤，无绑定则列全量（回执 `scope.source` 标明 `flag`/`bound`/`all`）。 |
| `brief` | `--dispatch <dispatch_id>` | 打印指定 Dispatch 完整派发简报（含 Orca 注入的 preamble 与 Task spec）。 |
| 其余辅助原语 | `run-current` / `run-list` / `run-show` / `task-list` / `task-update` / `worker-show` / `worker-stop` / `worker-abandon` / `worker-release` / `worker-keep-open` / `check` / `reply` / `inbox` / `dispatch` / `request-show` / `reset` | 关键纪律：`check` 默认消费 FIFO 批次并标记已处理，外部监控脚本严禁调用普通 `check`（须用 `--peek` 或 `inbox`），否则会“偷吃”协调者邮件导致 Orca 不再唤醒协调者。 |

### 1.2 关键痛点实证：MCP Server（独立插件进程）代调 `worker-start` vs Coordinator 直接调用

#### 1. 现状调用链解剖（`team-agent-router` 当前实现）

一手信源：`plugins/team-agent-router/orca-plugin.json`、`plugins/team-agent-router/src/mcp/mcp-server.mjs:290-339`、`plugins/team-agent-router/src/core/orca-dispatcher.js:70-125,310-355`、`plugins/team-agent-router/src/worker.ts`。

当前 `team-agent-router` 的 MCP 派发链路为：
```text
Coordinator Chat / Terminal
  ──(stdio JSON-RPC)──▶ mcp-server.mjs
  ──(HTTP POST 127.0.0.1:<port>/ipc/v1/tar.exec)──▶ team-agent-router Plugin Worker (src/worker.ts，独立常驻 Node 进程)
  ──(execFile)──▶ orca orchestration worker-start [--from <fromHandle>] ...
```
由于 `src/worker.ts` 是 Orca 插件宿主（`main-lazy-plugins`）启动的**独立插件进程**，其 `process.env` 中**完全不包含**调用方 Chat 的 `ORCA_AGENT_SESSION_ID` / `ORCA_AGENT_SESSION_SPAWN_TOKEN`（或共享进程 `ORCA_AGENT_SESSION_TOOL_TOKEN`），也不包含调用方 Terminal 的 `ORCA_TERMINAL_HANDLE`。

#### 2. Orca 1.4.314 身份解析与防伪机制（源码实证）

一手信源：
- CLI 侧：`app.asar.unpacked/out/cli/orchestration/identity/terminal-identity.js:18-48,145-199`、`session-caller-flags.js:10-46`、`app.asar.unpacked/out/shared/agent-session/lifecycle/launch/agent-session-caller-env.js:12-97`、`app.asar.unpacked/out/cli/runtime/session-tool-caller.js:126-171`。
- 后端侧：`app.asar::out/main/chunks/packed-backend-BzwI6jRJ.js:536932-536960,2058823-2058950,2062200-2064250`。

Orca 1.4.314 对编排调用者身份采用**强绑定 + 不可伪造**设计：
1. **Chat Session 身份只能由其自身进程环境自动证明，严禁通过 `--from` 声明**：
   - 在 Coordinator Chat 内直接运行 `orca` 时，Orca 向其子进程注入 `ORCA_AGENT_SESSION_ID` + `ORCA_AGENT_SESSION_SPAWN_TOKEN`（或在 Antigravity / Hermes 等共享 ACP 进程中通过 `ORCA_AGENT_SESSION_TOOL_TOKEN` / 磁盘会话文件经 `agentSession.toolCaller` RPC 换取当前会话身份）。
   - `terminal-identity.js:21-24` 检测到注入 `sessionId` 后主动将 `--from` 置 `undefined` 交由宿主 RPC 认证会话接管；`session-caller-flags.js:10-25` 还会拦截任何指向他人的 `--from` 并直接报 `consumer_fenced`。
   - 最关键的是后端 `packed-backend-BzwI6jRJ.js:2058872` 的 **`Jfn()` 硬门禁**：
     ```js
     function Jfn(e, t) {
       let n = n3(e, t);
       if (n.terminalHandle === null)
         throw new f.Ai(
           cl.chatNotDeclarable, // "session_caller_chat_not_declarable"
           `Agent session ${n.orcaSessionId} is a chat, and a chat is identified only by the Orca session ID its own environment sends, never by naming it. No effects were applied.`,
           Gfn
         );
       return n;
     }
     ```
     当无会话认证的外部进程（如插件 Worker）传入 `--from orca_session_id:<uuid>` 时，`t.callerSession` 为 `undefined`，后端走 `s3() → Jfn()`，发现目标为 Chat（`terminalHandle === null`），**直接拒绝并抛出 `session_caller_chat_not_declarable`**。
2. **无环境身份且省略 `--from` 时的回退风险**：
   - `terminal-identity.js:46` 进入 `resolveImplicitOrchestrationCaller` → `terminal.resolveActive({ worktree, requireUnambiguous: true })`。
   - 若工作区无终端（Chat 场景常态）或有 ≥2 个终端，直接报 `no_active_sender_terminal`；
   - 若工作区**恰好有 1 个无关的活跃终端**，则会**静默绑定该无关终端为 Run Coordinator**！
3. **即便绕开 Plugin Worker IPC，直接在 `mcp-server.mjs` 内跑 `orca` 也不具备普适性**：
   - 经查 `app.asar.unpacked/out/cli/mcp/mcp-command-launch.js:15-31`，`orca mcp connect` 仅剥离 Electron 启动器变量（未剥离 `ORCA_AGENT_SESSION_ID` / `ORCA_TERMINAL_HANDLE`）；但对于 **共享 ACP 工具进程（如 Antigravity `agy acp`）** 或经 Orca MCP Relay（`ORCA_MCP_TOKEN`）跨会话共享的 MCP 服务，`agent-session-caller-env.js:73` 明确规定 `CALLER_IDENTITY_ENV`（含 `ORCA_AGENT_SESSION_ID` 与 `ORCA_TERMINAL_HANDLE`）不得出现在多会话共享进程中。

#### 3. 本机 Orca 1.4.314 实时只读验证记录

在当前 Antigravity Chat 会话（`ORCA_AGENT_SESSION_ID=f15626cf-2bcc-4a28-8e47-f1c8da608a44`）中执行只读命令 `orca orchestration run-current --json` 对照实验：

| 实验场景 | 执行命令 | 实测返回（原文节选） |
| --- | --- | --- |
| **对照组 1**：Coordinator Chat 直接调用 | `orca orchestration run-current --json` | `{"ok":true,"result":{"runId":null}}`（身份认证通过） |
| **实验组 2**：模拟插件 Worker 剥离环境并显式传 `--from orca_session_id:<self>` | `env -u ORCA_AGENT_SESSION_ID -u ORCA_AGENT_SESSION_SPAWN_TOKEN -u ORCA_TERMINAL_HANDLE -u ORCA_STRUCTURED_SESSION orca orchestration run-current --from "orca_session_id:f15626cf-2bcc-4a28-8e47-f1c8da608a44" --json` | `{"ok":false,"error":{"code":"session_caller_chat_not_declarable","message":"Agent session f15626cf-2bcc-4a28-8e47-f1c8da608a44 is a chat, and a chat is identified only by the Orca session ID its own environment sends, never by naming it. No effects were applied.","data":{"effectsApplied":false}}}` |
| **实验组 3**：模拟插件 Worker 剥离环境且省略 `--from` | `env -u ORCA_AGENT_SESSION_ID -u ORCA_AGENT_SESSION_SPAWN_TOKEN -u ORCA_TERMINAL_HANDLE -u ORCA_STRUCTURED_SESSION orca orchestration run-current --json` | `{"ok":false,"error":{"code":"no_active_sender_terminal","message":"Could not determine the calling terminal for this orchestration command..."}}` |

#### 4. 四象限行为全景对照（身份断层总表）

| 调用方式 | Run 归属（`coordinator_*`） | `worker_done` / `question` 自动唤醒 | 后续 Coordinator `send --to dispatch:<id>` 续跑 | 判定结论 |
| --- | --- | --- | --- | --- |
| **Coordinator Chat 直接执行** | 绑定至该 Chat 的 `coordinator_orca_session_id` | **正常自动唤醒**：邮件以完整聊天消息直接送达 Coordinator Chat | **正常续跑**（`follow_up` / `reopened` / `started_fresh`） | **唯一正确的 Chat 编排路径** |
| **Coordinator Terminal 直接执行** | 绑定至该终端的 `coordinator_handle` + `coordinator_pane_key`（自动校验/remint） | **正常自动唤醒**：向该终端注入 `check` 唤醒通知 | **正常续跑** | **唯一正确的 Terminal 编排路径** |
| **插件 Worker（MCP → IPC）代调 + 省略 `--from`** | 0 或 ≥2 终端时失败（`no_active_sender_terminal`）；**恰有 1 个无关终端时静默归属该无关终端** | 失败，或**错误唤醒无关终端**（真 Coordinator 永远收不到唤醒） | 真 Coordinator 尝试续跑报 **`consumer_fenced`**（Run 绑定在另一句柄上） | **严重身份断层 + 静默劫持风险** |
| **插件 Worker（MCP → IPC）代调 + `--from orca_session_id:<lead>`** | **直接失败**（`session_caller_chat_not_declarable`，`effectsApplied: false`） | 无（未创建） | 无 | **Chat 场景 100% 不可行**（`team-agent-router` 现有 `worker.test.ts` 中 mock `--from orca_session_id:lead-1` 在真实 1.4.314 宿主下必败！） |
| **插件 Worker（MCP → IPC）代调 + `--from term_...`** | 仅当协调者是本机活体 Terminal 且 `term_...` 有效且有稳定 `paneKey` 时可绑定该 Terminal | 唤醒该 `term_...` | 该 `term_...` 可续跑；任何 Chat 仍报 `consumer_fenced` | 仅限 Terminal-only 窄场景，无法兼容 Orca 原生 Chat 协调者 |

---

## 二、Orca 1.4.314 Agent 会话管控与 Surface（Chat vs Terminal）边界

### 2.1 `orca agent` 命令族与 `worker-start` 的 Surface / Model / Effort 全量矩阵

一手信源：`orca agent <cmd> --help`、`app.asar.unpacked/out/cli/agents/{agent-launch-request,agent-conversations,agent-send-wait,agent-models}.js`、`app.asar.unpacked/out/shared/agent-launch/choices/{agent-launch-model-preferences,agent-launch-choices}.js`、`app.asar.unpacked/out/shared/agent-session/options/{agent-session-option-catalog,launch/agent-session-option-launch,catalog-providers/agent-session-option-catalog-dsh}.js`、`app.asar.unpacked/out/shared/agent-launch/permissions/agent-chat-permission-support.js`。

| 命令 | 覆盖 Surface | `--surface` 支持 | `--model` / `--effort` 语义 | 核心硬约束与盲区 |
| --- | --- | --- | --- | --- |
| `orca agent launch` | **Chat + Terminal**（默认跟随 Settings → Chat \| CLI 偏好；结果返回 `outcome.kind`: `structured` \| `terminal`） | **支持** `--surface chat\|terminal` | 支持 `--model` 与 `--effort`（**`--effort` 必配 `--model`**） | `--surface chat` 若在启动前可确认不支持则直接拒绝；`--surface terminal` 恒跑 CLI。默认后台打开，传 `--focus` 才切焦。支持 `--retry-launch <operationId>` 幂等恢复。 |
| `orca orchestration worker-start` | **Chat + Terminal**（自动按用户设置决定） | **不支持**（无 `--surface` 参数） | 同上（统一经 `checkAgentLaunchModelPreferences` 校验） | **关键影响**：调用方无法按单次任务强制指定 Chat 或 Terminal；当指定仅 Chat 支持的模型/effort（如 `dsh`）而用户设置停留在 CLI 时，启动会因偏好不兼容失败或退化。 |
| `orca agent installed` | 宿主已装 CLI 列表 | — | — | 仅列 Settings → Agents 未禁用的可启动 Agent ID 及 `default` 标记；传 `--worktree` 检查对应 SSH/WSL 执行主机（不唤醒已停 WSL）。 |
| `orca agent models` | 原生 Chat Agent（25 种 `NATIVE_CHAT_AGENTS` 中支持启动模型偏好者） | — | 返回 `models[].{ id, resolvedModel, label, isDefault, efforts[], chatEfforts[], defaultEffort }` | 首次查询可能起临时探测会话（`origin: "probe"` 或 `"live-session"`）；支持 `--worktree` 读取特定工作区/远端目录。 |
| `orca agent list` | **Chat + Terminal**（当前主机所有工作区） | — | — | 返回 `orcaSessionId`、`kind`（`chat`\|`terminal`）、`agent`、`state`（`working\|blocked\|waiting\|done`）、`paneKey`、`title`、`lastAssistantMessage`（200 字预览）、`updatedAt`。终端 Agent 首次上报前无 `orcaSessionId`；Chat 跨 `/clear` 保留 ID，Terminal `/clear` 换新 ID；不含其他配对主机（需 `--environment`）。 |
| `orca agent show <id>` | **Chat + Terminal** | — | — | 按 `orca_session_id:<uuid>` 定位当前打开的所有窗格及睡眠状态（含 terminal handle）。 |
| `orca agent read <id>` | **Chat + Terminal**（活体或已睡且已知转录路径者；不启动进程） | — | — | 读取对话而非终端屏（`--limit` 默认 20、上限 **100**）。实测返回 `entries[]` 含 `message` / `tool` / `error`，但 **`tool` 仅含 `{ kind: "tool", name, state }`，无 `input`/`output`/`exitCode`**，长消息会被截断（`limited: true`）。 |
| `orca agent send <id> <text>` | **仅 Chat Session** | — | — | **明确拒绝 Terminal Agent**（报错提示改用 `orca orchestration send` 发往 terminal handle）。默认排队，`--now` 插队引导当前轮；返回 `requestId`；支持 `--retry-request` 仅重放不重发（约 30 天内有效）。 |
| `orca agent wait <reqId>` | **仅 Chat Session**（配套 `agent send`） | — | — | `--timeout` 默认 60s、上限 **600s**；状态为 `done`（退出 0）、`timed_out`（退出 2）、`unproven` / `fenced` / `refused`（退出 1）；收到 `done` 后需再调 `agent read` 取回复。 |

#### `--model` / `--effort` 与 Chat-Only Efforts 源码级特例

1. **`dsh`（DeepSeek Harness）**：`agent-session-option-catalog-dsh.js:18` 定义 `modelApply: {}`（无 `launchArgs`），因此 `isStructuredOnlyWorkerLaunchPreferences('dsh') === true`。
   - `agent launch --agent dsh --model ... --surface terminal` 直接硬拒：`Agent dsh only supports --model and --effort in Chat mode. Switch dsh to Chat mode (or pass --surface chat), or omit --model.`
   - 本机 `orca agent models --json` 实测 `dsh` 模型 ID 为 JSON 数组字符串 `'["deepseek-official","deepseek-v4-flash"]'`，`efforts` 为 `off | low | high | max`。
2. **`claude` 的 `chatEfforts`（`ultracode`）**：
   - 本机 `orca agent models --json` 实测 Claude 各模型均返回 `efforts: [low, medium, high, xhigh, max]` 及独立的 **`chatEfforts: [{ value: "ultracode", label: "Ultracode" }]`**。
   - 源码实证：`agent-session-option-launch.js:130` 在编译 CLI argv 时显式跳过 `agent === 'claude' && option.id === 'effort' && value === 'ultracode'`，`agent-launch-choices.js:11` 的 `terminalAgentChoices()` 同样直接剥离 `ultracode`；在 `checkAgentLaunchModelPreferences` 中因 `resolved.appliedValues.effort !== args.effort`，向 CLI 路径传入 `ultracode` 会被拒绝或无法落地到 Terminal！因此路由层仅可在确定走 Chat 时考虑 `chatEfforts`，且对 `worker-start`（无 `--surface`）必须只选 `efforts` 中的通用档位。
3. **其他 Agent 特殊规则**（`agent-launch-model-preferences.js` & `worker-start --help`）：
   - `opencode`：选模型必须用已有工作区（禁止 `new-child`/`new-top-level`）、需要执行主机校验 CLI，且 `--effort` 不可与 `#variant` 混用（Terminal 下非默认 effort 需 OpenCode 2.x）。
   - `pi`：`--model` 需 `provider/id` 格式，`--effort` 映射到 `--thinking`（`off|minimal|low|medium|high|xhigh|max`）。
   - `antigravity`：本机实测 `efforts` 为 `low|medium|high|xhigh`（部分模型如 `gemini-pro-orchestrator*` 为 `efforts: [], effortsKnown: false`）。

### 2.2 插件 Worker 与 Panel 在 Host API 1.10 下的聚焦、唤醒、推送与会话读取边界

一手信源：`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`、`app.asar::out/main/chunks/main-lazy-plugins-DITSKV-m.js:146402-159500`、既有基线 [`orca-1.4.308-capabilities-and-hooks.md`](./orca-1.4.308-capabilities-and-hooks.md)。

| 能力维度 | Host API 1.10 能做什么 | Host API 1.10 **不能**做什么（硬边界） | 工程绕过 / 推荐口径 |
| --- | --- | --- | --- |
| **聚焦（Focus）** | `terminal.focus({ terminalId })`（需 `workspace:write`，桌面端）可跨工作区切焦并高亮 PTY 窗格；`workspace.open({ workspaceId })` 可切工作区。 | **无法聚焦纯 Chat Session**（Chat 无 `terminalId`，`agents.list` 返回 `terminalId: null`）；**无法打开/聚焦指定插件侧栏面板**（无 `panels.open`，`commands.run` 仅含盲切换 `sidebar.right.toggle`）。 | 聚焦终端用 `terminal.focus`；切到 Chat 所在工作区只能退化为 `workspace.open({ workspaceId })`；新建 Chat 且需切焦走 CLI `orca agent launch --surface chat --focus`。 |
| **唤醒与会话启动（Wakeup / Launch）** | `agent.launch` / `agent.resume` / `workspace.create({ agent, prompt, open })`（需 `agent:launch` / `workspace:create`）。 | Host API `agent.launch` 与 `agent.resume` **仅面向新开 Terminal（不支持 `--surface chat`、`--model`、`--effort`）**；无法通过 Host API 向 Chat 发消息或唤醒受监管编排 Run。 | 需要 Chat Surface、模型/Effort 覆盖或编排能力时，在 `trusted-worker` 中调 CLI `orca agent launch / send / wait`（非受监管）或交由 Coordinator 直接运行 `orca orchestration`（受监管）。 |
| **消息推送（Push）** | `orca.panels.post(event, payload)` 向当前已打开面板推送（≤256 KiB，200 条/10s）；`statusBar.update`（零权限）；`notifications.show`（需 `notifications:show`）。 | 面板未打开时 `panels.post` **静默丢弃、无缓冲、不拉起面板**；状态栏/命令面板/快捷键点击均**丢弃 command 返回值**。 | 关键状态写内存/私有存储（`storage:own`），面板打开时主动拉取同步；需要打断用户时用 `notifications.show` + `statusBar.update`。 |
| **会话读取（Session Read）** | `agents.list({ workspaceId? })`（`agent:read`）读当前状态/标题/`sessionId`；`agent.listSessions`（`history:read`）读本机历史元数据（含 `messageCount`/`totalTokens`）；`terminal.read`（`terminal:read`）读 PTY 纯文本 ≤2,000 行。 | **Host API 1.10 没有任何读取 Chat 对话正文或结构化工具调用的接口**；`agent.listSessions` 不含正文、排除 Antigravity IDE 对话与 subagent 转录、不含 SSH。 | 读取对话或工具记录需在 `trusted-worker` 调用 CLI `orca agent read` 或 `orca orchestration worker-read`（见第四章）。 |

---

## 三、Orca 1.4.314 技能生态与 `mattpocock-deck` 技能投影机制复用核对

### 3.1 Orca 1.4.314 原生技能发现、安装与 `contributes.skills` 状态

一手信源：`app.asar.unpacked/out/shared/plugins/contributions/plugin-contribution-points.js:34-61`、`app.asar.unpacked/out/shared/skills/installation/skill-install-providers.js:6-286`、`app.asar.unpacked/out/shared/skills/bundled/bundled-skill-locations.js:31-36`、`app.asar.unpacked/out/cli/skills/bundled-skill-install-command.js`、`app.asar::out/main/chunks/packed-backend-deferred-B7N3YYr3.js:375000-379500`、`orca skills list/installed --json`。

1. **`contributes.skills` 仍为保留字段（不可使用）**：
   - `plugin-contribution-points.js:34-61` 明确定义 `PLUGIN_RESERVED_CONTRIBUTION_POINTS.skills = 'agent skills'`，校验器为 `reservedList()`（`maxItems: 0`，报错 `"is reserved for agent skills and must be empty for now"`）。因此 Orca 1.4.314 插件仍**不能**通过 `orca-plugin.json` 声明式分发技能，必须沿用运行期/安装期写入磁盘方案。
2. **Orca 内置技能 CLI（`orca skills list / get / install / update / installed`）**：
   - `orca skills list` 离线列出当前版本随附的 **11 个内置技能**（`jira-tickets`, `linear-tickets`, `orca-cli`, `orca-computer-use`, `orca-emulator`, `orca-emulator-android`, `orca-jira`, `orca-linear`, `orca-per-workspace-env`, `orca-plugin-authoring`, `orchestration`），`orca skills get <topic> [--full | --references | --reference <name>]` 离线输出 Markdown。
   - `orca skills install` / `update` 采用与 `mattpocock-deck` 高度一致的**单真源 + 软链**范式：将技能写入 `~/.agents/skills/<name>`（`--local` 写入 `<cwd>/.agents/skills/<name>`），再链接到检测到的各 Agent 专属技能目录；`--force` 覆盖前将旧副本移至 **`~/.agents/.orca-skill-backups/`**。
3. **Orca `orca skills installed` 与 `SKILL_INSTALL_PROVIDERS`（45 个 Agent）全局目录发现全表**：
   - **公共共享真源**：`~/.agents/skills`（工作区级 `<cwd>/.agents/skills`）——`SKILL_INSTALL_PROVIDERS` 中 `globalSegments: null` 的 **34 个 Agent**（含 `codex`, `gemini`, `droid`, `dsh`, `opencode`, `opencode2`, `pi`, `omp`, `prime-agent`, `copilot`, `muse`, `qwen-code`, `qoder`, `qoder-cn`, `devin`, `cline`, `kimi`, `mimo-code`, `jcode` 等）在安装阶段均只写 `~/.agents/skills`，不建重复软链。
   - **显式独立全局目录（`SKILL_INSTALL_PROVIDERS` 中 `globalSegments !== null`，安装时需软链投影）**：
     - `claude`：`~/.claude/skills`（支持 `CLAUDE_CONFIG_DIR` 覆盖；工作区 `.claude/skills`）
     - `antigravity`：`~/.gemini/config/skills`（工作区读 `.agents/skills`）
     - `cursor`：`~/.cursor/skills`（工作区读 `.agents/skills`）
     - `grok`：`~/.grok/skills`（`GROK_HOME`）；`kiro`：`~/.kiro/skills`（`KIRO_HOME`）；`openclaude`：`~/.openclaude/skills`（`OPENCLAUDE_CONFIG_DIR`）
     - `continue`：`~/.continue/skills`；`trae`：`~/.trae-cn/skills`（工作区 `.trae/skills`）；`aug`：`~/.augment/skills`；`zcode`：`~/.zcode/skills`；`codebuddy`：`~/.codebuddy/skills`。
   - **`orca skills installed` 额外扫描的 Agent 私有发现目录**（`packed-backend-deferred::yS`）：除上述目录外，还会扫描 `~/.codex/skills`、`~/.codex/plugins/cache`、`~/.gemini/skills`、`~/.factory/skills`、`~/.pi/agent/skills`、`~/.omp/agent/skills`、`~/.qoder/skills`、`~/.prime/agent/skills`、`~/.copilot/skills`、`~/.dsh/skills`（`DSH_HOME`）、`~/.qwen/skills`、`~/.config/muse/skills`、`~/.config/opencode/skills`、`~/.hermes/skills`（`HERMES_HOME`）、`~/.cursor/skills-cursor`、`~/.gemini/antigravity-cli/skills`，以及已注册本地仓库下对应 `.claude`/`.codex`/`.cursor`/`.dsh`/`.agents` 等工作区技能目录。

### 3.2 `mattpocock-deck` 技能投影机制剖析与 `team-agent-router` 共存/复用规范

一手信源：`GLOSSARY.md:145-164`、`plugins/mattpocock-deck/src/skill-installer.ts:30-355,1290-1895`。

`mattpocock-deck` 已经实现了生产级、经过原子回滚与跨设备（EXDEV）保护的 **Canonical Skill Root + Skill Projection + Managed Symlink** 体系：
1. **Canonical Skill Root（技能真源）**：唯一全局写入根 `~/.agents/skills/`，附带插件私有托管清单 `.matt-deck-skills.json`（记录每个技能的 `treeSha256`、`lang` 与各 Agent `projections`），迁移备份存放在 `~/.agents/.matt-deck-backups/<YYYYMMDD-HHMMSS>/`（权限 `0700`，绝不触碰 Orca 的 `.orca-skill-backups`）。
2. **4 类 Agent 投影矩阵（`resolveAgentSyncProfile`）**：
   - **Class 1（`symlink`，Claude 组去重）**：`claude` 与 `claude-agent-teams` 合并为 `groupKey: 'claude'`，投影到 `$CLAUDE_CONFIG_DIR/skills` 或 `~/.claude/skills`。
   - **Class 2（`symlink`，Antigravity）**：投影到 `~/.gemini/config/skills`。
   - **Class 3（`manual-config`，Hermes）**：目标 `$HERMES_HOME/skills` 或 `~/.hermes/skills`，绝不自动建软链，而是提示用户在 `~/.hermes/config.yaml` 添加 `skills.external_dirs: [~/.agents/skills]`。
   - **Class 4（`reads-canonical`，其他所有 Agent）**：`dsh`、`codex`、`gemini`、`opencode`、`droid` 等直接读 `~/.agents/skills`，零冗余软链（对 `dsh` 额外检测 `~/.dsh/skills` 同名遮蔽 `detectDshShadowedPaths`）。
3. **Managed Symlink 安全护栏**：
   - POSIX 使用相对目录软链（`path.relative(realParent, realCanonical)`），Windows 使用 `junction`，权限不足（`EPERM`/`EACCES`/`ENOTSUP`）自动退回原子目录拷贝；
   - 通过 `inspectSkillEntryKind` 严格区分 `managed-symlink`（真路径直指 `~/.agents/skills/<name>`）与 `unmanaged-symlink`（标记 `symlink-blocked` 永不覆写）；
   - 未修改旧实目录迁移时先 `fs.rename` 到 `.matt-deck-backups` 再建软链，失败自动回滚、遇到 `EXDEV` 拒绝破坏原目录；
   - 硬拒绝 11 个 `ORCA_RESERVED_SKILL_NAMES`；工作区目标（`workspace-agents`/`workspace-claude`）严禁跨目录软链。

#### `team-agent-router`（SkillOpt 采纳 / 孵化 / 自带技能）安全共存与复用约定

1. **共享真源、隔离元文件与备份根**：`team-agent-router` 同样以 `~/.agents/skills/` 为全局技能真源，但必须使用独立的清单/溯源文件名（沿用已有 `.tar-origin.json` 或新增 `.tar-skills.json`）与独立备份目录 `~/.agents/.tar-skill-backups/`，**绝不读写 `.matt-deck-skills.json`、`.matt-deck-backups/` 或 `.orca-skill-backups/`**。
2. **同源保护 11 个 Orca 保留技能名**：`team-agent-router` 的 SkillOpt 落盘层必须复用同一份 `ORCA_RESERVED_SKILL_NAMES` 禁写集（且随 Orca 版本从 `orca skills list --json` 动态校验）。
3. **SkillOpt 改写现有技能 vs 孵化新技能的联动行为**：
   - **改写 `mattpocock-deck` 托管的技能**：只要 SkillOpt 按 Overlay 策略落盘到 `~/.agents/skills/<name>`，由于 `claude`/`antigravity` 使用的是指向真源的 **Managed Symlink**，修改**自动即时同步到全部已投影 Agent**；同时 `mattpocock-deck` 下次扫描会识别为 `conflict`（树哈希漂移）并自动跳过覆写，天然防止双插件互相覆盖。
   - **孵化全新技能（`incubation`）或分发 TAR 自带技能**：写入 `~/.agents/skills/<new-skill>` 后，应复用 `mattpocock-deck` 同款 4 类投影矩阵（对本机已装的 `claude`/`antigravity` 等创建相对路径 Managed Symlink；若检测到 `cursor`/`grok` 等 `SKILL_INSTALL_PROVIDERS` 独立目录可扩展支持），否则 Claude Code 与 Antigravity 将无法自动发现新孵化的全局技能！

---

## 四、面向 SkillLens / SkillOpt 深化的一手观测数据源全量盘点

一手信源：`orca-host.d.ts`、`app.asar::out/main/chunks/{main-lazy-plugin-startup-C_WyGwHk,packed-backend-ready-DnFXRbwW,packed-backend-lazy-agent-session-CvncYTWL,main-lazy-plugins-DITSKV-m,node-cli-workers-B5kBvFMg}.js`、`orca search --help / --index-status --json`、`orca agent hooks status --json`、`orca agent read --json`、`orca orchestration worker-read --json`、`plugins/team-agent-router/src/core/skillopt/harvester.js`、`~/.claude/settings.json`、`~/.gemini/config/hooks.json`。

### 4.1 Orca 1.4.314 全量观测数据面对比矩阵

| # | 数据源与获取通道 | 覆盖范围（Surface × Agent × 主机） | 信息粒度 | 权限/运行成本 | 已知盲区与硬约束 |
| --- | --- | --- | --- | --- | --- |
| **1** | **`agent.status.changed`**<br>（Host Event；`orca.events.on`） | **Chat + Terminal 双覆盖**（`AgentStatusService` 统一快照）；支持全部上报状态的本机/配对 Agent（含 Claude、Antigravity、Codex、DSH、Hermes 等） | 会话/轮次级：`workspaceId`、`paneKey`（Chat 为 `structured-agent-session-<id>:<conv>`）、`terminalId?`（**Chat 缺省**）、`state`（`working\|blocked\|waiting\|done`）、`mainAgent.outcome`（`success\|failure\|cancellation\|superseded\|interruption\|unconfirmed`）、`sessionId` | 需 `agent:read`；零轮询实时推送 | 无消息正文、无工具调用明细、无 token 统计；无法直接判断使用了哪个 Skill。 |
| **2** | **`agent.tool.after`**<br>（Plugin Hook；`orca.hooks.on`，observe-only） | **仅本地 HTTP Hook Listener 覆盖的 Agent**：Claude Code（`~/.claude/settings.json` 含 `PostToolUse`/`PostToolUseFailure`）、Antigravity（`~/.gemini/config/hooks.json` 含 `PostToolUse`）、Pi/OMP/Prime-Agent、Copilot、Amp 等 | 工具调用级：`agent`, `workspaceId`, `terminalId?`, `tool`（≤256）, `input`, `callId?`, `output?` | **零额外 capability**（仅需 `trusted-worker`）；fire-and-forget 不阻塞宿主 | 1. **原生 ACP/Chat 后端（`packed-backend-lazy-agent-session`）零直接派发**：仅当该 Agent 的本地 Hook 主动 POST HTTP Listener 时才会触发。<br>2. **SSH / WSL 远程主机完全不触发**。<br>3. 未装/未启用 managed hooks 的 Agent（如本机 `dsh` CLI 未装、标准未挂钩 Codex）完全盲区。<br>4. 当前 `team-agent-router` 仅过滤 `tar_*`，丢弃了 `Read`/`Bash`/`Skill` 等非 `tar_*` 技能使用与报错信号！ |
| **3** | **`agent.listSessions`**<br>（Host API 1.9+；`orca.host.call`） | 本机 + Windows WSL（全部 Orca 支持历史的编码 Agent，默认 50、上限 200 条） | 会话元数据级：`sessionId`, `agent`, `title`, `workspaceId`, `hostId`, `branch`, `createdAt`, `updatedAt`, **`messageCount`**, **`totalTokens`**, `running` | 需 `history:read`（已有） | **不含对话正文、不含文件路径、不含工具调用**；**明确排除 Antigravity IDE 对话、subagent 转录、SSH/远程主机**。注：`harvester.js` 当前收到 `orcaSessions` 仅计数 `scannedOrcaSessions`，尚未利用 `totalTokens`/`messageCount` 计算边际成本。 |
| **4** | **`orca orchestration worker-read`**<br>（CLI；`--dispatch <id> --json`） | **全部受监管 Worker（Chat + Terminal 统一覆盖，含 Antigravity、Claude、Codex、DSH、跨配对服务器）** | **极高（结构化全量）**：本机实测返回 `source: "transcript"`、`provider`、`transcript.messages[].blocks[]`，完整包含 **`tool-call`（`name`, `input`, `state`, `callId`, `exitCode`）** 与 **`tool-result`（`output`, `isError`, `callId`）** 及助手正文，且支持 `--cursor` 增量翻页 | 零额外 Host capability（`trusted-worker` 调 CLI）；按需拉取，worker 终端释放后仍可读 | **仅覆盖经 `orca orchestration` 派发的受监管 Worker**；不覆盖用户手工发起的自由 Chat / Terminal；部分超长 tool output 末尾会 `… (truncated)`。 |
| **5** | **`orca orchestration run-show / task-list / worker-list / inbox`**<br>（CLI；`--json`） | 本机及 `--include-remote` / `--on` 配对服务器的全部 Orchestration Run | 编排结构级：任务依赖 DAG（`deps`）、任务终态（`completed`/`failed`/`blocked`）、**精确 `agent/model` 组合**（本机实测 `antigravity/gemini-4-neon`）、`outcome`/`liveness`/`terminalState`、协调者与 Worker 间完整 `ask`/`escalation`/`worker_done` 邮件 | 零额外 Host capability；极低开销 | 仅覆盖 Orchestration Run 体系内任务。 |
| **6** | **`orca agent list / show / read`**<br>（CLI；`--json`） | **当前主机全部 Chat + Terminal**（含已睡且已知转录路径的终端；跨主机需 `--environment`） | 中等：`agent list` 给状态 + 200 字 `lastAssistantMessage`；`agent read` 返回最新 ≤100 条 `message`/`tool`/`error` | 零额外 Host capability；只读不唤醒进程 | **关键限制**：实测 `agent read` 中 `tool` 条目**仅含 `{ kind: "tool", name, state }`**，**不含 `input`、`output`、`exitCode`、`isError`**；长对话会被 `limited: true` 截断；单主机范围。 |
| **7** | **`orca search`**<br>（CLI；`search <query>` / `--index-status`） | 单主机 26 种 Agent（`claude`, `codex`, `antigravity`, `dsh`, `hermes`, `gemini`, `cursor`, `opencode`, `pi`, `omp` 等） | 全文检索级：跨历史会话关键词命中、按 `--agent`/`--path`/`--since`/`--sort` 过滤，返回命中片段与本机 `source` 路径 | 零额外 Host capability；依赖后台全文索引 | 1. **默认关闭！** 本机 `orca search --index-status --json` 实测 `enabled: false, filesIndexed: 0`。<br>2. **明确排除工具输出！** `orca search --help` 载明无论 `--scope conversation` 还是 `--scope all`，仅索引 user/assistant 轮次，**不索引 tool output**，因此无法直接靠 `orca search` 检索命令报错栈。 |
| **8** | **`automations`（`automation.list` + `orca automations runs`）** | 本机及配对服务器的定时自动化任务与运行历史 | 调度审计级：自动化定义（`agent`, `prompt`, `schedule`, `enabled`）与每次运行状态/时间（分页上限 100） | `automation:read`（已有）或 CLI | 仅记录定时任务运行记录本身，不含内部对话细节（需联动会话/日志）。 |
| **9** | **本地提供商转录与插件日志**<br>（`~/.claude/projects/*.jsonl`、`~/.codex/sessions/`、`~/Library/Application Support/orca/agy-sessions/.../transcript.jsonl`、`~/.orca/team-agent-router/logs/tar.ndjson`、`orca plugin logs`） | 本机直落盘文件（含 subagent 转录与完整工具入参/报错栈） | **最高（原始全量）**：精确到每步 `Read`/`view_file` 是否读过某 `SKILL.md`、完整 `token usage`、精确错误栈与重试轨迹 | 零 Host capability；本地离线只读（$0 LLM 成本） | 各 Agent 转录 schema 不统一且可能随 CLI 升级漂移；不覆盖 SSH/远端主机；**严禁直接读取 Orca 内部 SQLite（`profile-state.db` / `agent-model-catalog.db` 等私有状态库）**，以免锁库或版本升级崩溃。 |

### 4.2 面向 `#71` SkillLens / SkillOpt 深化的采集架构建议

对照当前 `plugins/team-agent-router/src/core/skillopt/harvester.js`（目前几乎只消费自有 `tar.ndjson`，且把 `agent.tool.after` 窄过滤到 `tar_*`），基于上述实测边界，建议将 SkillLens $0 采集升级为**三层互补管道**：

1. **实时轻量层（Zero-Cost Live Telemetry）**：
   - `agent.status.changed`：同时跟踪 **Chat（`paneKey` 匹配 `structured-agent-session-*`）与 Terminal（`terminalId`）** 的 `done` / `failure` / `cancellation` 终态与耗时；
   - `agent.tool.after`：放宽观测范围（仍保持 O(1) 轻量、仅写脱敏元数据），除 `tar_*` 外，增加对**技能触发信号**（如 `Read`/`view_file` 命中 `~/.agents/skills/<name>/SKILL.md` 或 `.claude/skills/<name>/SKILL.md`、以及 `Skill` 工具调用）与**工具失败信号**（`post_tool_use_failure` / `output` 错误标识）的轻量归因，补齐“自然会话中技能是否被触发、是否报错”的实时盲区。
2. **结构化增量收割层（Orchestration + Host API，主力 $0 证据源）**：
   - 对所有 Orchestration Run，通过 `orca orchestration worker-list`（拿精确 `agent/model` 与终态）+ `orca orchestration worker-read --dispatch <id> --cursor <c> --json` 拉取**包含 `tool-call.input`/`exitCode` 与 `tool-result.isError`/`output` 的完整结构化步骤**——这同时覆盖了 Antigravity/Claude/DSH 等 Chat Worker 与 Terminal Worker，彻底规避 `agent.tool.after` 的 Chat 盲区；
   - 将 `agent.listSessions` 提供的 `messageCount` 与 `totalTokens` 真正接入 `harvester.js`，用于计算各 `(targetKey, model)` 桶的 `avgMarginalTokens` 与模型错配分诊（`TARGET_MODEL_MISMATCH`）。
3. **非编排自由会话补充层（按需降级）**：
   - 对非 Orchestration 的自由 Chat/Terminal 会话：先用 `orca agent list --json` 识别近期结束会话，必要时用 `orca agent read --limit 50 --json` 抽取对话级结论与失败线索（注意其不含工具输入/输出）；仅当用户显式开启本机全文索引（先查 `orca search --index-status` 确认 `enabled === true`）时才按需调用 `orca search` 做历史主题回溯；需要精确 `SKILL.md` 读取归因且 `agent.tool.after` 未覆盖（如 DSH/Codex/Antigravity 历史）时，再按提供商只读适配器做有界增量扫描，绝不碰 Orca 内部 `.db` 文件。
