# Orca 1.4.315 原生编排兼容面、双 CLI 重叠清单、合并 Token 基线与全新插件 ID 迁移面实测报告

- **研究工单**：`mm-zcx/Orca-plugin#110`（父规划地图 `#105`：Orca 统一插件合并与编排并发降本规划地图）
- **调研日期**：2026-12-20
- **实测宿主环境**：macOS arm64，本机实装 Orca `1.4.315`（`CFBundleShortVersionString = 1.4.315`，`runtimeId: d8958b4f-6bad-44bc-ab77-f89b1e3ae9e1`，Host API `1.10`，`pluginApi: 1`；CLI `/Applications/Orca.app/Contents/Resources/bin/orca`）。本机 `orca agent installed --json` 实测检出 5 项：`claude`、`claude-agent-teams`、`antigravity`（default）、`hermes`、`dsh`。
- **操作边界**：全程严格只读探查本机 Orca 宿主与 `~/.orca/` / `~/.agents/skills/` 结构，未修改本机已安装插件状态或任何用户持久化数据，且报告中不输出任何 token / secret 值。
- **一手信源清单**：
  1. 本机 Orca `1.4.315` 只读 CLI 输出与 `--help`：`orca --version`、`orca status --json`、`orca host list --json`、`orca agent installed/list --json`、`orca orchestration run-current/run-list/worker-list/gate-list --json`、`orca worktree ps --limit 2 --json`、`orca plugin list --json`、`orca skills get orchestration` 及 `orca orchestration/agent/worktree/reference/plugin <subcmd> --help`。
  2. Orca `1.4.315` 类型声明、解包 CLI 与主进程后端（只读）：`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`、`/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/{shared/plugins/capabilities/plugin-capabilities.js,shared/orchestration/orchestration-runtime-capabilities.js,cli/orchestration/**,cli/agents/**}` 及 `/Applications/Orca.app/Contents/Resources/app.asar`（`out/main/chunks/{packed-backend-EbtzujZr,packed-backend-lazy-orchestration-db-CgnFx37h,main-lazy-plugins-D8ViHk4z}.js`）。
  3. 历史基线对照：`docs/specs/orca-mattpocock-deck-v0.3.md`（`1.4.312` 基线）、`docs/specs/team-agent-router-v0.5-failover-and-slimming.md`（`1.4.314` 基线）、`research/orca-1.4.314-orchestration-and-observability:docs/research/orca-1.4.314-orchestration-and-observability.md`、`research/orca-1.4.314-fallback-and-concurrency:docs/research/orca-1.4.314-fallback-and-concurrency.md`。
  4. 本仓双插件源码与契约：`plugins/mattpocock-deck/{orca-plugin.json,src/{orca-cli.ts,orchestration.ts,__tests__/fixtures/mcp-tools-v0.2.json,__tests__/release-audit.test.ts,__tests__/coexistence.test.ts},skills/*/SKILL.md}`、`packages/mattpocock-deck/{scripts/*,src/mcp/server.ts,src/shared/plugin-data-dir.ts}`、`plugins/team-agent-router/{orca-plugin.json,src/mcp/mcp-server.mjs,src/core/{orca-catalog.js,orca-dispatcher.js,concurrency-tracker.js,router-service.js,rules-opt-in.js},skills/*/SKILL.md}`、`orca-catalog.json`、`package.json`。
  5. 临时隔离 `node -e` 定量实测（临时数据目录运行于 `os.tmpdir()` 并自动清理，未入仓）。

---

## 核心摘要（面向 `#105` 后续架构与迁移决策）

1. **Orca `1.4.315` 编排兼容面稳健零破坏，但需补齐 `relayed-wsl:` 路由识别与继续严守 6 条红线**：
   - Host API 仍为 **`1.10`**（`orca-host.d.ts` 精确含 **42** 个 `HostMethods`、**15** 项封闭 `PLUGIN_CAPABILITY_KINDS`、**5** 个 `PluginEvents`、**8** 个 `PluginHooks`、`agent.resume` **26** 项 Agent 枚举；与 `1.4.314` 相比零新增跨插件/原生编排 Host API，仅修正旧笔记手动计数 41→42）。
   - `orchestration` 全部 **31** 项 Runtime Capabilities、`worker-start`（无 `--surface`、支持 `--spec-file` 与 `--retry-of`）、`failure_count >= 3` 跨 Agent `circuit_broken` 累加、`worker_workspace_gone` 与 `createsWorktree` 规则、`session_caller_chat_not_declarable` 身份墙在 `1.4.315` 中全部保持不变。
   - **新发现漂移点**：`1.4.315` CLI 明确区分 `relayed-wsl:` 选择器（`agent-server-route.js:67-69` 对 `relayed-wsl:` 直接拒单报 `agent_server_route_refused`；`agent-models.js:36-37` 对 WSL 报 `capability_unsupported` 且绝不唤醒已停发行版），而 TAR 现行 `classifyEnvironmentCapability()`（`orca-dispatcher.js:176-184`）正则未匹配 `relayed-wsl:`，会将其误归类为 `ssh`。
2. **双插件存在 ~4,000 行高度重叠且互相缺口的 CLI 适配层，合并可一次性消除 8 类安全与兼容性缺陷**：
   - `mattpocock-deck/src/orca-cli.ts`（1,541 行）与 `team-agent-router/src/core/{orca-catalog.js,orca-dispatcher.js,concurrency-tracker.js}`（2,456 行）各自维护了 `agent installed/models/list/launch`、`worktree create`、`orchestration run-list/worker-list/worker-read` 及 Windows `.cmd` 封装。
   - **互补缺口明显**：Deck 有绝对路径探测 + 10 分钟缓存 + UTF-8 字节护栏（POSIX 64 KiB / Win 16 KiB）+ `sanitizeCliErrorText` 脱敏，但缺 `--environment local` 强制钉死、`uncertain` 硬禁分类器、`dsh`/`chatEfforts` 自动 `--surface chat` 保真与 4 级非本机分类；TAR 恰好相反，有 `uncertain` 分类与 `--environment local`，但缺绝对路径回退（GUI 下易 `ENOENT`）、缺 argv 字节护栏、缺报错脱敏。合并为单一兼容层后可一次取全并集。
3. **合并后 Token 与时延降本收益巨大（实测单次 5 票编排 Coordinator 载荷降幅 ~86%，零路由 MCP 往返）**：
   - **常驻工具 Schema 账本**：Deck 11 工具（`mcp-tools-v0.2.json`）占 **15,973 chars（4,568 tok [`c/3.5`] / 6,158 tok [中英分段]）**；TAR 5 工具（`mcp-server.mjs`）占 **6,327 chars（1,810 / 1,870 tok）**；双插件 16 工具常驻合计 **22,300 chars（6,378 / 8,028 tok）**（外加 29 项捆绑技能 Prompt 列表注入约 **5,600 chars / 1,601 [c/3.5] / 1,485 [分段] tok**）。
   - **典型 5 票 Map 编排（3 波次 DAG）实测**：现行「Deck 简报 + Coordinator 调 `tar_catalog_search` + `tar_plan_team` + 波间 `tar_status(routing_health)`」合计注入 Coordinator 上下文 **32,777 chars（9,375 / 9,232 tok）**，其中仅 `tar_plan_team` 单次响应即膨胀至 **27,040 chars（7,726 / 7,384 tok）**（`tasks[].failover` 重复占 ~12.7k chars、顶层 `fidelityAdjustments` 重复占 3.4k chars），并额外消耗 **2–3 轮 LLM↔MCP 往返**。
   - **Worker 确定性预计算替代方案**：Worker 在本地直接完成选模、并发扣减、冷却避让、写冲突矩阵与 5 份 `spec-file` 落盘（4,479 chars 离线物化不进 Coordinator 上下文），仅向 Coordinator 交付 1 份含完整预编译 `task-create`/`worker-start`/`retry-1` 的紧凑执行包（**4,701 chars = 1,344 [c/3.5] / 1,274 [分段] tok**），单次 5 票编排直接节省 **~28,076 chars（~8,031 [c/3.5] / ~7,958 [分段] tok，降幅 85.7%–86.2%）** 且消除 **2–3 轮 LLM 往返时延**。
4. **全新插件 ID 迁移面完全可控**：本机 `~/.orca/mattpocock-deck/`（10 项，~6.9 MiB，核心资产为 `work-route/` 与 `ui-prefs.json`）、`~/.orca/team-agent-router/`（9 项，~444 KiB，核心资产为 `config.json` 与 `prompts/`）、`~/.agents/skills/{.matt-deck-skills.json,.tar-skills.json}`（27 + 2 项托管清单）、`orca.settings`（9 + 2 项设置键）以及仓库内 `orca-catalog.json`、构建脚本、测试门禁与 `AGENTS.md` 标记块均已逐文件定位，详见第 4 节迁移清单。

---

## 一、Orca `1.4.315` 原生编排与启动 CLI 增量/漂移核查

### 1.1 Host API `1.10` 与 Runtime Capabilities 基线核查

1. **Host API `1.10` 无新增跨插件或原生编排接口**：
   - 只读核对 `/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`（第 1–342 行）与 `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/shared/plugins/capabilities/plugin-capabilities.js`（第 15–31 行）：
     - `HostApiVersion` 仍为 **`1.10`**（`pluginApi: 1`）；
     - `HostMethods` 共 **42** 项（含 `editor.readTypography`，自 Host API `1.6` 起存在；旧 `1.4.314` 报告笔误记为 41 项，实为同一份 1.10 契约），无任何 `orchestration.*` 或原生 Chat Launch/Focus 方法；`agent.launch` 仍仅限终端，尚未落地 `stablyai/orca#71063`；
     - `PLUGIN_CAPABILITY_KINDS` 仍为封闭 **15** 项：`workspace:read`、`workspace:write`、`agent:read`、`agent:launch`、`terminal:send`、`terminal:read`、`notifications:show`、`storage:own`、`secrets:own`、`settings:own`、`appearance:write`、`workspace:create`、`automation:read`、`automation:write`、`history:read`；
     - `PluginEvents` 仍为 **5** 项（`workspace.created/removed/changed`、`agent.status.changed`、`editor.typography.changed`）；`PluginHooks` 仍为 **8** 项；`agent.resume` 仍支持精确 **26** 个 Agent 枚举（含 `opencode2`、`dsh`、`hermes`、`antigravity`、`zcode` 等）。
2. **Runtime Capabilities 核查（`orca status --json` 与 `orchestration-runtime-capabilities.js`）**：
   - `1.4.315` 宿主宣告 **31** 项 `orchestration.*` 能力（`app.asar.unpacked/out/shared/orchestration/orchestration-runtime-capabilities.js` 全量对齐 `orca status --json`），涵盖 `orchestration.contract.v1`、`orchestration.worker-launch-preferences.v1`、`orchestration.worker-auto-release.v1`、`orchestration.worker-keep-open.v1`、`orchestration.worker-start-implicit-run.v1`、`orchestration.worker-stop-verdict.v1`、`orchestration.worker-stop-helpers.v1`、`orchestration.federation-structured-read.v1`、`orchestration.federation-fleet-snapshot.v1`、`orchestration.remote-owned-workers.v1`、`orchestration.chat-lineage.v1`、`orchestration.send-interrupt.v2`、`orchestration.send-delivery-mode.v1`、`orchestration.task-update-note.v1`、`orchestration.replay-only-retry.v1`、`orchestration.ask-returns-at-once.v1` 等。
   - Agent 启动侧宣告 `agent.launch.v2`、`agent.launch.surface.v1`、`agent.launch.pi-model.v1`、`agent.launch.dsh-model.v1`、`agent.launch.replay.v1`、`agent.launch.replay-required.v1`、`agent.launch.chat-options.v1`、`agent-session.coherent-model-catalog.v1`、`agent-session.model-catalog.model-efforts.v1`、`agent-session.opencode2-resume.v1`。
   - **结论**：相对 `1.4.314` 基线，`1.4.315` 在编排与启动能力上**零破坏性变更、零弃用预警**，既有 `>=1.4.314` 最低宿主门槛继续成立。

### 1.2 `orca orchestration` 命令面、参数与状态机实测核查

通过 `orca orchestration --help`、逐子命令 `--help`、实测只读调用及 `app.asar` 主进程后端（`out/main/chunks/packed-backend-lazy-orchestration-db-CgnFx37h.js` 与 `packed-backend-EbtzujZr.js`）核查确认：

| 子命令 / 机制 | `1.4.315` 实测签名与行为 | 对比 `1.4.314` 基线变化 |
| --- | --- | --- |
| **`run-create`** | `orca orchestration run-create --objective <text> [--from <handle>] [--retry-request <id>] [--json] [--full]`；`run-list` / `run-show --id <id> [--removed] [--cursor]` 为只读查询（无 `run-get` 子命令）。 | 无漂移；须带 `--environment local` 避免继承远端 `ORCA_ENVIRONMENT`。 |
| **`task-create`** | `(--spec <text> \| --spec-file <path\|->) [--task-title] [--display-name] [--deps <json_array>] [--parent] [--run] [--from] [--retry-request] [--json] [--full]`。`--spec-file` 支持相对路径或 `-`（stdin），避开 shell 转义。 | 无漂移；`--spec-file` 继续作为消除大 Prompt 注入与 shell 转义的首选路径。 |
| **`worker-start`** | `(--task \| --spec \| --spec-file) [--keep-open] [--on <env>] [--worktree <current\|selector\|new-child\|new-top-level>] (--agent \| --terminal) [--model] [--effort] [--retry-of <dispatch_id>] [--timeout-ms] [--run] [--from] [--retry-request] [--item] [--for] [--json] [--full]`。**仍无 `--surface` 参数**，运行形态严格遵循用户在 Settings 对该 Agent 的 Chat \| CLI 偏好。 | 无漂移；`worker-launch-handler.js:103-112` 确认 `new-child`/`new-top-level` 默认触发 `keepOpenByDefault`；`--name` 可省略由 Orca 自动命名。 |
| **`--retry-of`** | 核查 `packed-backend-lazy-orchestration-db-CgnFx37h.js`：须搭配 `--task <id>`；同机省略 `--worktree`/`--terminal` 自动复用旧 `worktree_id`（`createsWorktree === false`）；若原工作区在建仓前失败或已被删，则抛 `worker_workspace_gone`（`effectsApplied: false`）；跨 Agent 重试不继承 `--model`/`--effort`；`inheritedLaunchPreferences` 仅在同 Agent 隐式继承参数受拒时降级告警，显式传参受拒仍直接抛 `capability_unsupported`。 | 与 `1.4.314` 完全一致。 |
| **`circuit_broken` 熔断** | `packed-backend-lazy-orchestration-db-CgnFx37h.js` 实证：`s = i.failure_count + 1`，`to: s >= 3 ? 'circuit_broken' : 'failed'`；重试前校验 `i.status === 'circuit_broken'` 直接阻断。**计数按 Task 跨 Agent 累加**，换 `--agent` 不清零。 | 与 `1.4.314` 完全一致；统一插件严禁自动新建替代 Task 绕过熔断。 |
| **`worker-read`** | `--dispatch <id> [--source <auto\|transcript\|terminal>] [--cursor] [--limit] [--json] [--full]`。`auto` 优先结构化转录；Worker 释放后仍可读归档；非终端 Chat Worker 拒 `--source terminal`。 | 无漂移。 |
| **`worker-list`** | `[--run] [--terminal-state <active\|reclaimable\|retained\|release_pending\|release_unknown\|released>] [--include-remote] [--on] [--cursor] [--limit <1-100>] [--json] [--full]`。实测返回 `workers[].{dispatchId,taskId,runId,workerState,dispatchStatus,agentTerminalHandle,terminalState,resource.{endpointIncarnation,worktreeId,autoReleaseAt,archive},projection.{host,workspace,stage,outcome,liveness,evidence}}`。 | 无漂移；可用于补盲 `starting` 并发窗口。 |
| **`worker-show` / `worker-stop` / `worker-release`** | `worker-show --dispatch` 暴露 `observation.agentWait`（null=查过未等，缺席=未查）；`worker-stop --dispatch` 自动连带停掉 helpers 与启动 tabs，`processAction: closed_agent_terminal` 表示已关；三者均无需 `--from`。 | 无漂移。 |
| **`gate-list`** | `[--task] [--status] [--run] [--from] [--json] [--full]`。实测无 `--run` 且未绑定 Run 时返回 `error.code = "run_required"`（`effectsApplied: false`）；传 `--run <id>` 可只读观测任意 Run 的 Gate 且不绑定会话。 | 无漂移；插件只读观测必须显式传 `--run <id>`。 |
| **`--from` 身份校验实测** | 在当前 Chat 会话（`ORCA_AGENT_SESSION_ID` 已注入）中实测 3 组命令：<br>1. 直接调用 `orca orchestration run-current --json` → `{"ok":true,"result":{"runId":null}}`；<br>2. 剥离 `ORCA_AGENT_SESSION_ID`/`ORCA_AGENT_SESSION_SPAWN_TOKEN`/`ORCA_TERMINAL_HANDLE`/`ORCA_STRUCTURED_SESSION` 后传 `--from orca_session_id:<self>` → **`{"ok":false,"error":{"code":"session_caller_chat_not_declarable",...,"data":{"effectsApplied":false}}}`**；<br>3. 剥离环境且省略 `--from` → **`{"ok":false,"error":{"code":"no_active_sender_terminal",...}}`**。 | 与 `1.4.314` 完全一致（`packed-backend-EbtzujZr.js` `Wl.chatNotDeclarable = 'session_caller_chat_not_declarable'`）；插件 Worker 绝不可代调 `run-create`/`task-create`/`worker-start`。 |

### 1.3 `orca agent` / `orca worktree` / `orca reference` / `orca plugin` 与表面保真矩阵

1. **`orca agent`（`launch` / `send` / `list` / `installed` / `models` / `read`）**：
   - `agent launch` 支持 `--surface chat|terminal`、`--model`、`--effort`（强制依赖 `--model`）、`--focus`、`--retry-launch <operationId>`；实测 `agent list --json` 返回 12 个顶层字段（`orcaSessionId`, `kind`, `agent`, `state`, `worktreeId`, `workspace`, `repo`, `hostId`, `paneKey`, `title`, `lastAssistantMessage`, `updatedAt`）。
   - `agent installed --json` 返回 `{ id, name, default }`；`agent models [--agent <id>] [--worktree <selector>] --json` 省略 `--agent` 时对部分 Provider 可能临时开启发现会话（详见 `orca agent models --help` Notes），插件探针应始终按单 Agent 定向查询。
2. **表面保真矩阵（核对 `orca agent launch --help`、`orca orchestration worker-start --help` 与 `packed-backend-EbtzujZr.js`）**：

| Agent | `agent launch` / `worktree create`（支持 `--surface`） | `orchestration worker-start`（无 `--surface`） | `1.4.315` 后端校验实证 |
| --- | --- | --- | --- |
| **`dsh`**（DeepSeek Harness） | 支持 `--model` + `--effort`，但**仅限 Chat 模式**（须 `--surface chat` 或用户设为 Chat 偏好） | 无 `--surface` 参数；若宿主为 Terminal 偏好传 `--model`/`--effort` 会被拒（`capability_unsupported`），**Path A 必须主动剥离 `--model`/`--effort`** | `agent-launch-request.js:93-95` 校验 `agent.launch.dsh-model.v1`；`worker-start --help` 明示 `in Chat mode`。 |
| **`opencode` / `opencode2`** | 需要已有 worktree + 已验证执行宿主 CLI + 可用模型；终端非默认 `--effort` 需 `opencode2`（2.x） | `createsWorktree === true`（首次 `new-child` 或重建）时**硬拒 `--model`**（`capability_unsupported`）；`--retry-of` 复用既有 worktree（`createsWorktree === false`）时**允许保留 `--model`/`--effort`** | `packed-backend-EbtzujZr.js`：`if (e.agent==='opencode' && e.createsWorktree) return Sb('capability_unsupported', ...)`；`opencode2` 已完整纳入 `agent.resume` 与会话恢复（`agent-session.opencode2-resume.v1`）。 |
| **`claude`** | 支持不透明 provider model id 与 `--effort`；`chatEfforts`（如仅 Chat 档位）在 Path B 需配 `--surface chat` | Path A 须规避 `chatEfforts`，仅选用 `efforts` 中的终端安全档位 | `orca agent models --agent claude --json` 分离 `efforts` 与 `chatEfforts`。 |
| **`antigravity`** | 支持不透明 provider model id 与 `--effort`（Chat/Terminal 均可） | 支持 `--model` + `--effort`（遵循用户 Chat \| CLI 设置） | `agent.launch` & `worker-start --help` 明确列出 `Antigravity`。 |
| **`pi` / `omp` / `zcode`** | `pi` 取 `provider/id` 并映射 `--effort` → `--thinking`；`omp` 支持 `@worker`/`provider/model:level`；`zcode` 不支持启动期 `--model` | 同左（`zcode` 传 `--model` 将以 `invalid_argument` 拒单） | `packed-backend-EbtzujZr.js` 校验 `t?.supportsWorkerLaunchPreferences`。 |

3. **`orca worktree`、`orca reference` 与 `orca plugin`**：
   - `worktree create` 支持 `--surface`、`--reference <url-or-jira-key>...`（不可与旧 `--issue`/`--pr` 混用）、`--parent-environment`、`--retry-launch`、`--retry-request`、`--project`/`--host`。
   - `worktree ps` 返回 `worktrees[].{workspaceKind, worktreeId, repoId, hostId, identity, path, branch, displayName, linkedIssue, linkedPR, linkedLinearIssue, linkedGitLabMR, linkedGitLabIssue, linkedItems, agents[]}`，支持 `--since`/`--limit`/`--agent-wait`。
   - `reference list/add/remove/find` 契约无变化（`find` 不接受裸数字，需完整 URL 或原生 Issue Key；`add` 接受完整 URL 或 Jira Key）。
   - `orca plugin` 提供完整生命周期与验证命令（`validate`/`check`/`test`/`inspect`/`release-entry`/`install`/`update`/`uninstall`/`catalog`），支持 `pluginKey` 与 `contentHash` 校验。

### 1.4 非本机宿主行为（SSH / WSL / 配对机 / `relayed-wsl:`）

只读核查 `app.asar.unpacked/out/cli/` 源码与 `--help` 确认 4 项硬规则：
1. **零 WSL 唤醒红线**：
   - `orca agent installed --worktree <sel>` 明示：`A stopped WSL distro is not started to check.`；
   - `app.asar.unpacked/out/cli/agents/agent-models.js:36-37`：检测到 WSL 调用方或 `host?.kind === 'wsl'` 时直接抛出 `capability_unsupported`（`To list models in WSL, query an Orca runtime running inside that distro.`），绝不唤醒已停 WSL；
   - `orca agent list --json` 仅读内存态并透传 `hostScope.omittedHostIds`，绝不触发 WSL 启动。
2. **`relayed-wsl:` 路由硬拒（`1.4.315` 新增关注点）**：
   - 全部 CLI 命令的 `--environment <selector>` 均支持配对机中继的 `relayed-wsl:` 选择器（由 `orca host list --include-wsl` 输出）；
   - 但 `app.asar.unpacked/out/cli/orchestration/identity/agent-server-route.js:67-69` 明确拦截：`if (relayedWslRouteFor(name)) throw new RuntimeClientError('agent_server_route_refused', ...)` —— **`--on` 只能指向配对 Orca 服务器，绝不可传 `relayed-wsl:`**，否则回邮无路返回；
   - `orchestration/identity/orchestration-compatibility-envelope.js:21` 与 `terminal-identity.js:179` 同时确认：跨主机/WSL 转发 shell 的会话 ID 与终端句柄对本机无效，不会被发送或采信。
3. **SSH 宿主边界**：
   - `installed-agents.js:44` 对非本机 worktree 拒绝降级本地探测；`agent-models.js:43-61` 校验 `worktree.hostId === callerHost`，不匹配则抛 `worktree_execution_host_unresolved`；
   - SSH 工作区禁止插件本地 `new-child` 建仓与面板 Quick Dispatch（fail-closed）。
4. **配对机（`--on <server>`）边界**：
   - `worker-start --on <server>` 禁止 `--worktree current`，必须使用远端精确 selector 或 `new-child`/`new-top-level` + 远端 `--repo id:<repoId>`；重试远端所有 Dispatch 仅保留 `--agent`，不保留 `--model`/`--effort`。
   - **代码缺陷预警**：TAR 现行 `plugins/team-agent-router/src/core/orca-dispatcher.js:176-184` 仅匹配 `^wsl(?::|$)` 与 `^(?:paired|server|env|environment|orca-server):`，**未匹配 `^relayed-wsl:`**，导致 `relayed-wsl:*` 会落入 `else if (cleanHostId !== 'local')` 被误判为 `ssh`。合并兼容层时须将 `^relayed-wsl:` 纳入显式分类（非本机 `wsl`/`relayed-wsl`，硬禁 `--on` 与 Quick Dispatch）。

---

## 二、双插件重复 CLI 适配层精确盘点

### 2.1 逐函数对照矩阵

以下逐一对照 `plugins/mattpocock-deck/src/orca-cli.ts`（1,541 行）与 `plugins/team-agent-router/src/core/{orca-catalog.js,orca-dispatcher.js,concurrency-tracker.js}`（341 + 1,265 + 850 = 2,456 行）：

| 能力域 | Deck (`plugins/mattpocock-deck/src/orca-cli.ts`) | TAR (`plugins/team-agent-router/src/core/*`) | 差异与冲突判定 |
| --- | --- | --- | --- |
| **CLI 路径解析与缓存** | `listOrcaCliCandidates` (L175–240) + `resolveOrcaCliPath` (L269–302) + `invalidateOrcaCliCache` (L115)：`ORCA_CLI_COMMAND` → `ORCA_DEV_REPO_ROOT` → `PATH` → macOS/Linux/Win 内置绝对路径 + `X_OK` 探测 + **10 分钟 TTL 缓存** + `ENOENT` 自动失效。 | `orca-catalog.js:13-20` `resolveOrcaCliCommand`：仅返回裸命令名（`orca`/`orca-ide`/`orca.cmd`/`orca-dev`），**无绝对路径回退、无 `X_OK` 检查、无缓存**。 | **高冲突 / 取 Deck**：Electron GUI 插件 Worker 常无 `/Applications/Orca.app/Contents/Resources/bin` 在 `PATH` 中，TAR 方式在无自定义 `PATH` 时易 `ENOENT`。 |
| **Windows `.cmd` 与 argv 护栏** | `checkCliTextGuard` (L133–159)：**UTF-8 字节上限**（POSIX `65,536 B` / Win `16,384 B`）+ `CMD_UNSAFE_RE = /[%!\r\n\0]/`；`buildWindowsBatchInvocation` (L311–328)；强制 `shell: false`。 | `orca-catalog.js:10-55` `buildWindowsBatchInvocation` + `execOrcaCliCommand`：同款 `CMD_UNSAFE_RE` 与 `cmd.exe /d /s /c` 封装，但**无 UTF-8 字节长度上限检查**，也未显式传 `shell: false`。 | **中冲突 / 取 Deck**：统一兼容层必须保留双平台字节阈（超限走原子落盘短指引）与显式 `shell: false`。 |
| **环境变量剥离与 `--environment local`** | `orca-cli.ts` **未剥离** `ORCA_ENVIRONMENT`/`ORCA_PAIRING_CODE`/`ORCA_AGENT_SESSION_ID`，且**未传 `--environment local`**（若宿主持有 `ORCA_ENVIRONMENT` 则可能误打远端！）。 | `orca-dispatcher.js:291,304,352,418,461,484` 显式追加 `--environment local`（远端用 `--on`），但同样未在 `execFile` 层剥离 `ORCA_*` 环境变量。 | **高风险 / 合并必补**：统一执行器应在子进程 `env` 中主动剥离 `ORCA_AGENT_SESSION_ID`、`ORCA_AGENT_SESSION_SPAWN_TOKEN`、`ORCA_TERMINAL_HANDLE`、`ORCA_STRUCTURED_SESSION`、`ORCA_ENVIRONMENT`、`ORCA_PAIRING_CODE`，并对本机命令显式附带 `--environment local`。 |
| **远端宿主判定与降级** | `isLocalHostId` (L119–121)：仅二元判断 `undefined \| null \| 'local'`，非本机统一返回 `reason: 'remote_host'`。 | `orca-dispatcher.js:158-259` `classifyEnvironmentCapability`：4 级分类（`local` / `paired-server` / `ssh` / `wsl`），输出 `degradedCapabilities` 与 `prohibitedClaims`，但漏匹配 `relayed-wsl:`。 | **中冲突 / 取 TAR 并修补**：统一采用 4 级分类并补充 `^relayed-wsl:` → 标为非本机 `relayed-wsl`（禁 Quick Dispatch、禁 `--on`、禁本地扫描）。 |
| **超时与缓冲区** | 默认 `20s`（`installed` 10s、`models` 15s、`list/ps/orch-read` 8s、`worker-read` 12s、`launch` 25s、`worktree create` 30s）；`maxBuffer` 1 MiB（`runOrcaCliJson` 4 MiB）。 | `orca-catalog.js` 探测 `8s`；`concurrency-tracker.js` `8s`；`orca-dispatcher.js` 观测 `15s`、Quick Dispatch **`120s`**；`maxBuffer` **`8 MiB`**。 | **需分级统一**：查询/观测 `8–15s`（`maxBuffer: 8 MiB` 防大仓 `agent list` 截断），启动/建仓 `30–120s`（防 setup hook 与首启超时误判）。 |
| **错误清洗与 `uncertain` 分类** | `sanitizeCliErrorText` (L352–370) 脱敏 `Command failed:`、`--prompt` 与 `orca_session_id:*`；错误归一化为平铺 `RelayFailureReason`（10 项），**不区分 `uncertain` / `replayed` / `worktreeCreateOutcome` / `residualResources`**。 | `classifyOrcaDispatchFailure` (L619–672) + `classifyPathBPreLaunchFailure` (L683–747)：严格区分 `halt_uncertain` / `abort_workspace` / `advance_next_hop`，拦截 `replayed` / `worktreeCreateOutcome='unknown'` / `effectsApplied=true` / `hasLaunchHandle`；但**未脱敏 stderr**（可带出 500 字原始输出）。 | **高冲突 / 必须双取并集**：错误展示层一律过 Deck `sanitizeCliErrorText`，容灾状态机一律过 TAR `classifyOrcaDispatchFailure` + `classifyPathBPreLaunchFailure`。 |
| **Agent / 模型目录探测** | `listInstalledAgentsViaCli` (L915–944) + `listAgentModelsViaCli` (L946–998)：单次直查，无 `capability_unsupported` 特殊归类、无 `--worktree` 失败回退宿主全局。 | `orca-catalog.js:187-278` `probeOrcaAgentCatalog` + `createOrcaCatalogCache`（5 分钟 TTL + 单飞去重 + `--worktree` 拒单回退宿主全局 + 过滤 `claude-agent-teams` + 按 `PREFERRED_AGENT_ORDER` 排序 + 区分 `model_flag_unsupported`）。 | **取 TAR 逻辑 + Deck 路径解析**：统一目录缓存（5 min TTL + 单飞合流）供面板与 Worker 预计算共用。 |
| **启动 / 建仓与 Surface 保真** | `launchAgentViaCli` (L1044–1089) + `createWorktreeViaCli` (L1112–1188)：支持 `--reference`、检测 `surface_mismatch`（要求 `chat` 却回落 `terminal` 时显式报错），但**不自动给 `dsh`/Claude `chatEfforts` 升 `--surface chat`**，也**不拦截非 Git 仓建 `new-child`**。 | `buildOrcaQuickDispatchCommand` (L266–316) + `dispatchViaOrcaCli` (L757–929)：自动给 `dsh`（带 model/effort）与 `effortSurface==='chat'` 附 `--surface chat`；`new-child` 前置 `isGitRepository` 校验；严格校验回执 `hasLaunchHandle`/`replayed`/`worktreeCreateOutcome`；另提供 4 个纯模板构建器（`run-create`/`task-create`/`worker-start`/`--retry-of`）。 | **取 TAR 保真与回执校验 + Deck `--reference`/`surface_mismatch`/Chat 命名**。 |
| **编排观测与活跃并发** | `listLiveAgentsViaCli`、`listWorktreePsViaCli`、`listOrchestrationRuns/Tasks/Workers/Gates`、`showOrchestrationRun`、`readOrchestrationWorker`、`stop/releaseOrchestrationWorker`、`sendChatMessageViaCli`、`renameChatTabViaCli`、`attachReferenceViaCli`、`runVmEnvDoctorViaCli`、`sendTerminalPromptViaCli`（共 16 个功能函数）。 | `listRuns`、`listWorkers`、`readWorker`、`getBrief`、`listLocalActiveAgents`、`readStructuredAgentSession` + `concurrency-tracker.js`（2s TTL 单飞缓存、`agent list` + `worker-list --terminal-state active --full` 翻页补盲 + `structured:<sid>`/`paneKey` 精确去重）。 | **完全重叠**：合并后去重 5 组重复观测函数，并补齐 Deck 缺失的 `worker-list` 分页游标、`--full` 与 `agent read` 结构化失败取证。 |

### 2.2 统一 Orca 编排兼容层接口清单（合并设计输入）

建议在统一插件中将全部 `node:child_process` 调用收口至单一子模块目录（例如 `src/orca-compat/`，静态审计全插件仅允许该目录导入 `node:child_process`），分层暴露以下 5 组内聚接口：

1. **`cli-transport.ts`（底层传输与安全护栏）**：
   - `resolveOrcaCliPath()`（Deck 绝对路径探测 + 10 min 缓存 + `ENOENT` 失效）
   - `checkCliTextGuard()`（POSIX 64 KiB / Win 16 KiB + `CMD_UNSAFE_RE` + 显式 `shell: false`）
   - `runOrcaCliJson()`（子进程环境剥离 6 个 `ORCA_*` 变量 + 本机强制 `--environment local` + `maxBuffer: 8 MiB` + 分级超时 + `sanitizeCliErrorText()`）
   - `classifyEnvironmentCapability()`（`local | paired-server | ssh | wsl | relayed-wsl`，零 WSL 唤醒）
2. **`catalog-and-concurrency.ts`（目录探测与跨工作区并发观测）**：
   - `getAgentCatalog()`（5 min TTL + 单飞合流 + `--worktree` 回退 + `efforts`/`chatEfforts` 区分）
   - `getConcurrencySnapshot()`（≤2s TTL + 单飞合流 + `agent list` 主源 + `worker-list --terminal-state active --full` 分页补盲 + 精确去重）
3. **`session-actions.ts`（Path B 本机受控启动、续写、命名、引用与诊断）**：
   - `launchAgent()` / `createWorktree()`（合并 `--reference`、`isGitRepository`、`dsh`/`chatEfforts` 自动 `--surface chat`、`surface_mismatch`、`classifyOrcaDispatchFailure` + `classifyPathBPreLaunchFailure` 严禁 `uncertain` 重派）
   - `sendChatMessage()`（T3c）、`sendTerminalPrompt()`（T3b）、`renameChatTab()`、`attachReference()`、`listWorktreePs()`、`runVmEnvDoctor()`
4. **`orchestration-observer.ts`（Path A 纯净只读观测与安全停机/回收，永不伪造 `--from`）**：
   - `listRuns()` / `showRun()` / `listTasks()` / `listWorkers()`（支持 `--full` + `nextCursor`）/ `listGates(runId)` / `readWorker()` / `readStructuredAgentSession()` / `getBrief()`
   - `stopWorker()` / `releaseWorker()`
5. **`orchestration-templates.ts`（纯函数命令编译器，零副作用，仅交 Coordinator 执行）**：
   - `buildRunCreateCommand()` / `buildTaskCreateCommand()` / `buildWorkerStartCommand()` / `buildRetryCommand()`（区分同机 `createsWorktree: false` 与 `worker_workspace_gone` 重建 `createsWorktree: true`，内嵌 `dsh`/`opencode`/`claude`/`antigravity` 跨跳保真校验）

---

## 三、合并前后真实上下文 Token 基线定量实测

### 3.1 估算公式说明

为兼顾通用启发式与中文高密文本的实际分词开销，本节所有对象同时报告 **字符数（chars）**、**UTF-8 字节数（bytes）** 以及两套透明可复算的 Token 估算值：
- **公式 A（混合均匀启发式 `tok(c/3.5)`）**：`Math.ceil(chars / 3.5)`；
- **公式 B（中英分段估算 `tok(seg)`）**：`Math.ceil(cjkChars * 0.67 + nonCjkChars / 4)`（其中 CJK 汉字与全角标点 `U+4E00..9FFF, U+3000..303F, U+FF00..FFEF` 按约 `0.67 tok/字` ≈ `1.5 字/tok` 计，英文/JSON/符号按 `4 字符/tok` 计；对中文为主的 Deck 工具描述更贴近主流 BPE 分词器真实消耗）。

### 3.2 MCP 工具 Schema 常驻上下文开销实测

#### (1) Deck 11 个 MCP 工具（一手信源：`plugins/mattpocock-deck/src/__tests__/fixtures/mcp-tools-v0.2.json`）

| 工具名 | 字符数 (chars) | UTF-8 字节 | 中文字符数 | 估算 Token (`c/3.5`) | 估算 Token (`分段`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `deck_context` | 481 | 791 | 155 | 138 | 186 |
| `deck_issue_create` | 2,627 | 4,205 | 789 | 751 | 989 |
| `deck_issue_get` | 1,219 | 2,013 | 397 | 349 | 472 |
| `deck_issue_list` | 1,160 | 1,714 | 277 | 332 | 407 |
| `deck_issue_patch` | 2,957 | 5,139 | 1,091 | 845 | 1,198 |
| `deck_issue_report` | 1,075 | 1,879 | 402 | 308 | 438 |
| `deck_map_link` | 1,102 | 1,546 | 222 | 315 | 369 |
| `deck_map_plan_create` | 2,489 | 3,713 | 612 | 712 | 880 |
| `deck_map_snapshot` | 981 | 1,587 | 303 | 281 | 373 |
| `deck_work_route` | 642 | 1,206 | 282 | 184 | 279 |
| `suggest_next_steps` | 1,240 | 2,478 | 616 | 355 | 569 |
| **Deck 11 工具小计** | **15,973** | **26,271** | **5,146** | **4,568** | **6,158** |

> 注：同步核对了本机 Orca 实装注册的 `mattpocock-deck` 11 份实时 MCP JSON Schema（`<appDataDir>/mcp/mattpocock-deck_dfb06321/*.json`），合计 `16,122 chars`（`4,611 tok [c/3.5]` / `6,199 tok [分段]`），与 `mcp-tools-v0.2.json` 仅差字段键名封装，确认 v0.3 未新增工具或膨胀 Schema。

#### (2) TAR 5 个 MCP 工具（一手信源：`plugins/team-agent-router/src/mcp/mcp-server.mjs` `TOOL_DEFINITIONS`）

| 工具名 | 字符数 (chars) | UTF-8 字节 | 中文字符数 | 估算 Token (`c/3.5`) | 估算 Token (`分段`) |
| --- | ---: | ---: | ---: | ---: | ---: |
| `tar_catalog_search` | 435 | 497 | 31 | 125 | 122 |
| `tar_plan_team` | 2,776 | 3,312 | 268 | 794 | 807 |
| `tar_prompt_manage` | 653 | 681 | 14 | 187 | 170 |
| `tar_config` | 1,982 | 2,560 | 289 | 567 | 617 |
| `tar_status` | 481 | 639 | 79 | 138 | 154 |
| **TAR 5 工具小计** | **6,327** | **7,689** | **681** | **1,810** | **1,870** |

> 注：本机实装 `team-agent-router_9c3fa606/*.json` 合计 `6,367 chars`（`1,822 tok [c/3.5]` / `1,880 tok [分段]`），与源码一致。

#### (3) 双插件 MCP 合计与收敛空间

- **现行双插件常驻 16 工具合计**：**`22,300 chars`（`33,960 B`）= `6,378 tok (c/3.5)` / `8,028 tok (分段)`**（每次会话系统提示词固定背负，按 10 轮对话累计输入放大 10× 即为 `~64k–80k` 重复输入 token，未计缓存折扣）。
- **核心发现**：
  - Deck 工具中仅前 3 个大工具（`deck_issue_patch` 1,198 tok + `deck_issue_create` 989 tok + `deck_map_plan_create` 880 tok）就占了 Deck 总 Schema 的 **49.8%**，且大量中文描述在每个工具里重复粘贴同一句前置说明（`"同属 Orca MattPocock Deck 插件的 ISSUE 与 map 管理能力，只处理当前 workspace 对应的 repo；动 ISSUE 前先调用 deck_context..."` 重复出现 9 次，仅重复套话即耗约 `~550–650 tok`）；
  - TAR 5 个工具中，`tar_plan_team`（807 tok）与 `tar_config`（617 tok）合计占 TAR 总 Schema 的 **76.1%**。若合并后编排规划改为 **Worker 确定性预计算**、配置/角色管理收归 UI 面板 + 极简 1–2 个运行期工具（仅保留冷却上报与轻量路由健康查询，或合并进统一工具），**可直接砍掉 3–4 个 TAR 工具 Schema（立省 ~1,400–1,650 tok/会话常驻）**，叠加精简 Deck 冗余描述与低频工具收敛（如 `suggest_next_steps`、`deck_work_route` 合并评估），常驻 MCP Schema 可从 **~8,028 tok 压降至 ~4,000–4,800 tok（降幅 40%–50%）**。

### 3.3 捆绑技能描述 / Frontmatter 体积实测

统计 `plugins/mattpocock-deck/skills/*/SKILL.md`（27 项）与 `plugins/team-agent-router/skills/*/SKILL.md`（2 项）：

| 技能包 | 数量 | YAML Frontmatter 合计 (chars / `c/3.5` / `分段`) | 系统提示 `<skills>` 列表注入估算 (chars / `c/3.5` / `分段`) | 全量 `SKILL.md` 正文合计（按需读，非常驻） |
| --- | ---: | --- | --- | --- |
| **Deck 捆绑技能** | 27 | `5,731 c` / `1,638 t` / `1,443 t` | `5,064 c` / `1,447 t` / `1,279 t` | `129,327 c` / `36,951 t` / `32,342 t` |
| **TAR 捆绑技能**（`team-router` + `team-role`） | 2 | `528 c` / `151 t` / `203 t` | `536 c` / `154 t` / `206 t` | `9,176 c` / `2,622 t` / `3,358 t` |
| **双插件合计** | **29** | **`6,259 c` / `1,789 t` / `1,646 t`** | **`5,600 c` / `1,601 t` / `1,485 t`** | **`138,503 c` / `39,573 t` / `35,700 t`** |

> 关键洞察：29 项技能的常驻列表注入仅约 **`1,485–1,601 tok`**（远小于 16 个 MCP 工具的 **`6,378–8,028 tok`**）；但合并后若将 `team-router` 与 `team-role`（按需读正文共 `3,358 tok`）中的 5 步故障转移铁律内化到 Worker 预编译的紧凑执行包中，Coordinator 无需额外加载 `5,601 c (2,057 tok)` 的 `team-router/SKILL.md` 正文即可直接执行编排。

### 3.4 典型 5 票 Map 编排（3 波次 DAG）真实往返实测

构造典型 5 票实施 DAG（Wave 1：`#110`、`#111`、`#112`；Wave 2：`#113` 依赖 `#110,#111`；Wave 3：`#114` 依赖 `#112,#113`），调用仓库真实代码（`buildOrchestrationBriefMarkdown` 等效输出 + `createRouterService().executeTool` 在临时目录真实运行 `tar_catalog_search`、`tar_plan_team`、`tar_status(view="routing_health")`），实测对比如下：

#### (1) 现行双插件串行路径（Deck 发起领队 → Coordinator 调 TAR MCP 规划 → 执行）

| 步骤 / 载荷 | 字符数 (chars) | UTF-8 字节 | 估算 Token (`c/3.5`) | 估算 Token (`分段`) | 额外 LLM 轮次 |
| --- | ---: | ---: | ---: | ---: | :---: |
| ① Deck `coordinatorPrompt`（启动提示词） | 291 | 439 | 84 | 103 | — |
| ② Deck `orchestration-brief.md`（5 票，含 TAR 提示） | 2,403 | 3,789 | 687 | 890 | 读文件 1 轮 |
| ③ Coordinator 调 `tar_catalog_search(query="", limit=8)` req + res | 51 + 3,488 | 51 + 3,978 | 15 + 997 | 13 + 975 | **+1 轮** |
| ④ Coordinator 调 `tar_plan_team`（5 票）req + res | 1,606 + **27,040** | 2,168 + 30,008 | 459 + **7,726** | 520 + **7,384** | **+1 轮** |
| ⑤ 波间查 `tar_status(view="routing_health")` req + res | 25 + 581 | 25 + 581 | 8 + 166 | 7 + 146 | **+1 轮（可选）** |
| **现行路径合计（不含步骤⑤）** | **34,879** | **40,433** | **9,968** | **9,885** | **+2 次 MCP 往返** |
| **现行路径合计（含波间健康查询⑤）** | **35,485** | **41,039** | **10,142** | **10,038** | **+3 次 MCP 往返** |

**`tar_plan_team` 单次响应（27,040 chars / ~7,384–7,726 tok）体积拆解（瓶颈根因）**：
- `.tasks`（5 任务数组）：**`20,588 chars`（5,883 / 5,454 tok，占 76.1%）**；单任务拆解显示 `tasks[0].failover` 高达 **`2,535 chars`（~681–725 tok）**（因内嵌全量 `hopStatuses`、`fallbackCandidates` 含双套长命令 `retryCommand` + `retryRecreateWorktreeCommand` + 逐跳保真元数据），5 票合计重复 **~12,675 chars**；`tasks[0].orchestrationCommands` 占 `851 chars`（同时输出 `workerStartStandalone` 与 `workerStartFromTask` 冗余副本）。
- 顶层 `.fidelityAdjustments`：**`3,380 chars`（966 / 1,007 tok，占 12.5%）**——与各任务内部保真信息高度重复。
- `.orchestrationRecipe`（含 5 行 Playbook 与命令模板）：`1,326 chars`（379 / 438 tok）；`.writeConflictMatrix`：`904 chars`（259 / 276 tok）；`.environmentCapability`：`260 chars`；`.waves`：`243 chars`。

#### (2) 统一插件「Worker 确定性预计算」路径

Worker 在用户发起「需求自动分配/Map 编排」瞬间，**在 Node 进程内直接完成** DAG 拓扑、三轨选模、并发扣减/溢出、冷却避让、写冲突矩阵与 5 份 `spec-file` 离线落盘（实测 5 份落盘 `spec-file` 合计 `4,479 chars / 1,280–1,823 tok`，直接由各 Worker 读取，**0 字节进入 Coordinator LLM 上下文**），仅向 Coordinator 交付 1 份含完整可复制 `run-create` / `task-create --spec-file` / `worker-start` / `retry-1` 的紧凑执行包：

| 方案对比（5 票 Map 编排，Coordinator 启动至开始派发 Wave 1） | 注入字符数 | 估算 Token (`c/3.5`) | 估算 Token (`分段`) | Coordinator→路由 MCP 往返 |
| --- | ---: | ---: | ---: | :---: |
| **现行双插件路径**（Deck 简报 + `tar_catalog_search` + `tar_plan_team`） | 34,879 | 9,968 | 9,885 | **2 轮**（含波间查询 3 轮） |
| **合并 Worker 确定性预计算**（`coordinatorPrompt` 291c + 紧凑执行包 4,701c） | **4,992** | **1,428** | **1,377** | **0 轮** |
| **单次编排净节省** | **-29,887 c (-85.7%)** | **-8,540 tok (-85.7%)** | **-8,508 tok (-86.1%)** | **-2 ~ -3 轮 LLM 往返** |

> 叠加效应：若再考虑 Coordinator 在现行路径下通常需要额外阅读 `team-router/SKILL.md`（5,601 c / ~2,057 tok），以及整个多轮编排对话（通常 8–12 轮唤醒）中这 `~8.5k tok` 历史载荷会被反复携带，**Worker 确定性预计算 + MCP 工具收敛对全周期编排的真实输入 Token 节省可达 40,000–80,000+ tokens/Run，且首波启动前减少 2–3 次整轮推理延迟（通常 15–45 秒）**。

---

## 四、全新插件 ID 迁移面的本机数据与硬编码引用盘点

### 4.1 本机持久化状态与目录清单（只读实测，零 secret 泄露）

#### (1) `~/.orca/mattpocock-deck/`（10 项，共 ~6.9 MiB）

| 路径 | 类型 / 规模 | 权限 | 用途 | 全新插件 ID 迁移策略 |
| --- | --- | :---: | --- | --- |
| `work-route/` | 目录（34 个 `.jsonl`，172,215 B） | `755`/`644` | WorkRoute v4 工单↔会话归属账本 | **必须无损迁移**（复制/导入至新目录，保留历史绑定） |
| `ui-prefs.json` | 文件（2 B） | `644` | 面板 UI 偏好（筛选、排序、折叠态） | **迁移** |
| `home/` | 目录（1 文件，200 B） | — | 后端/工作区级主配置状态 | **迁移** |
| `deck-plans/` | 目录（6 文件，0 B 幂等锁标） | `755` | `deck_map_plan_create` 幂等键记录 | **按需迁移或保留兼容查重** |
| `orchestration-briefs/` | 目录（6 个 `.md`，17,166 B） | `700`/`600` | 7 天 TTL 编排领队简报缓存 | **可不迁**（纯临时历史简报，7 天自动过期） |
| `snapshots/` | 目录（30 文件，3,228,160 B） | — | 工单/地图拉取快照缓存 | **不迁**（新插件冷启动重建） |
| `cache/` | 目录（8 文件，3,469,963 B） | — | 远端 API / 仓库缓存 | **不迁**（自动重建） |
| `host-workspace.json` | 文件（427 B） | `600` | 运行期当前焦点工作区缓存 | **不迁**（激活时重建） |
| `sidecar-ipc.json` | 文件（274 B） | `600` | 运行期 MCP↔Worker IPC 端点（含会话级随机 token） | **严禁迁移**（新插件独立生成新端点与 token） |
| `mcp-server.mjs` | 文件（302,730 B） | `600` | Worker 激活时同步的薄代理副本 | **严禁迁移**（由新插件激活自动写入） |

> 注：若用户配置了自定义 `dataDir`，Deck 还会写入指针文件 `~/.orca/mattpocock-deck/data-dir.json`；本机当前使用默认目录故该文件不存在，但迁移脚本必须先检查 `data-dir.json` 解析真实源目录。

#### (2) `~/.orca/team-agent-router/`（9 项，共 ~444 KiB）

| 路径 | 类型 / 规模 | 权限 | 用途 | 全新插件 ID 迁移策略 |
| --- | --- | :---: | --- | --- |
| `config.json` | 文件（1,176 B） | `644` | v5 核心路由配置（三轨、备用链、`agentPolicies`、`concurrency`、提示词源列表） | **必须无损迁移**（直接映射进新插件路由模块配置） |
| `prompts/` | 目录（6 文件，61,180 B，含 `registry.json` 与 `packs/team-agents/`） | `755`/`644` | 用户导入的自定义角色包与注册表 | **必须无损迁移**（完整复制目录并更新相对路径） |
| `cooldowns.json`（惰性） | 本机当前不存在（惰性创建） | `600` | 双粒度 Agent 冷却状态 | **存在则迁移**（过滤已过期条目） |
| `migration-state.json` | 文件（2,515 B） | `600` | v0.4→v0.5 迁移审计记录 | **只读参考**，新插件写独立迁移状态 |
| `tar.ndjson` | 文件（360,213 B） | `644` | 8 类低频路由事件日志 | **可选归档/不迁** |
| `plans/`、`tmp/` | 目录（当前各 0 文件） | `700`/`755` | 7 天 TTL 物化计划与临时文件 | **不迁** |
| `sessions.v03.bak.json` | 文件（543 B） | `644` | v0.3 历史备份 | **不迁**（退场清理） |
| `worker-ipc.json`、`mcp-server.mjs` | 文件（328 B / 18,899 B） | `600`/`644` | 运行期 IPC 端点与代理副本 | **严禁迁移**（新插件重建） |

#### (3) `~/.agents/skills/` 托管清单与本机 Orca 注册表、`orca.settings`

1. **`~/.agents/skills/` 托管元数据（结构实测）**：
   - `~/.agents/skills/.matt-deck-skills.json`（5,441 B，mode `600`）：`schemaVersion: 1`、`pluginVersion: "0.3.0"`、`skillsVersion: "v1.3.2"`、`lang: "en"`、`skills`（27 项哈希字典）、`projections`（`Object`：`antigravity`、`claude`）；
   - `~/.agents/skills/.tar-skills.json`（3,340 B，mode `644`）：`schemaVersion: 1`、`pluginVersion: "0.5.0"`、`skills`（2 项：`team-role`、`team-router`）、`projections`（`Array(4)`：含 `antigravity`、`claude` 等软链目标）。
   - **关键迁移冲突**：二者 `projections` 数据结构不同（Deck 为 Object，TAR 为 Array）且分别写死独立清单文件名。新插件启用统一清单文件（如 `.<new-id>-skills.json`）时，首次激活必须只读合并两份旧清单中的 `treeSha256` 基线与用户手改检测状态，防止将用户手改技能误判为冲突，并在旧双插件卸载后接管软链归属与退役旧技能（如 `team-router`/`team-role` 若被收敛）。
2. **本机 Orca 插件安装注册表**：
   - `~/Library/Application Support/orca/plugins/plugins.lock.json`：当前登记 `local.mattpocock-deck`（`0.3.0`, `local-path`）与 `local.team-agent-router`（`0.5.0`, `local-path`），对应目录 `~/Library/Application Support/orca/plugins/local.{mattpocock-deck,team-agent-router}`。
   - **宿主设置隔离机制（`orca.settings`）**：`orca.settings`（`settings:own` 权限）按 **Plugin Key 强隔离**，全新插件 ID 无法通过 Host API 跨插件读取旧 `mattpocock-deck` 或 `team-agent-router` 的 `orca.settings`。
   - **双方 `orca.settings` 全量键清单（共 11 键，合并时须在新插件重新声明并引导/提供一次迁移默认值）**：
     - Deck（9 键）：`dataDir`、`defaultAgent`（`"claude"`）、`defaultDeliveryMode`（`"auto"`）、`dispatchAutoFocus`（`true`）、`deliveryAutoEnter`（`true`）、`launchSurface`（`"auto"`）、`defaultModel`（`""`）、`defaultEffort`（`""`）、`notificationsEnabled`（`true`）；
     - TAR（2 键）：`dataDir`（与 Deck 同名键，自然合并）、`defaultWorkspaceIsolation`（`"current"`）。
     - **迁移提示**：因 `orca.settings` 不可跨插件直读，若用户在旧插件设置了自定义 `dataDir`，新插件只能通过读取 `~/.orca/{mattpocock-deck,team-agent-router}/data-dir.json` 指针文件自动感知旧数据目录；其余宿主设置项（如 `defaultAgent`/`launchSurface`/`defaultWorkspaceIsolation`）需在首次激活向导中提供明确默认值或从 `config.json`/面板一键同步。

### 4.2 仓库硬编码插件 ID、环境变量、标记块与构建产物路径盘点

| 位置 | 硬编码引用内容 | 新插件合并时的改造要求 |
| --- | --- | --- |
| **`orca-catalog.json`** | `mm-zcx.team-agent-router`（L8，`path: "plugins/team-agent-router"`）与 `mm-zcx.mattpocock-deck`（L105，`path: "plugins/mattpocock-deck"`）及双方 `mcpServers` 名称。 | 新增全新 `mm-zcx.<new-id>` 条目（`path: "plugins/<new-id>"`）；规划旧两条目退役/标注策略。 |
| **`plugins/mattpocock-deck/orca-plugin.json`** | `id: "mattpocock-deck"`、6 个 `mattpocock-deck.*` 命令 ID、2 个状态栏条目、9 个 `settings`、MCP 名 `mattpocock-deck` 及内联启动脚本中的 `ORCA_MPD_REAL_HOME`/`ORCA_MPD_DATA_DIR`/`~/.orca/mattpocock-deck`。 | 新插件 `orca-plugin.json` 全量替换为新 ID、新命令前缀、统一 1 个 MCP 服务名、统一 1 组环境变量前缀，权限力守 `≤8` 项 + `≤1` 只观测 Hook（`agent.tool.after`）。 |
| **`plugins/team-agent-router/orca-plugin.json`** | `id: "team-agent-router"`、3 个 `team-router.*` 命令 ID、状态栏 `tar-status`、2 个 `settings`、MCP 名 `team-agent-router` 及内联启动脚本中的 `ORCA_TAR_REAL_HOME`/`ORCA_TAR_ENDPOINT_DIR`/`ORCA_TAR_DATA_DIR`/`~/.orca/team-agent-router`。 | 同上，权限（5 项）为 Deck（8 项）真子集，合并零增量。 |
| **`packages/mattpocock-deck/src/mcp/server.ts` & `src/shared/plugin-data-dir.ts`** | `MCP_SERVER_NAME = 'orca-mattpocock-deck'`（L87）；`ORCA_MPD_DATA_DIR` 与 `~/.orca/mattpocock-deck/data-dir.json` 解析链；`engine/assembly.ts:957` 遗留回退 `.mattpocock-deck`；`settings-logs-service.ts:89` 诊断文件名 `mattpocock-deck-diagnostic-*.txt`。 | 全部统一为新插件 ID 与单一数据目录解析器（同时只读探测两旧目录用于一次幂等迁移）。 |
| **`plugins/team-agent-router/src/core/rules-opt-in.js`** | `AGENTS.md` / `CLAUDE.md` 受控标记块：`<!-- team-agent-router:rules:start v1 -->` / `<!-- team-agent-router:rules:end -->`（L7–12，严格校验 `team-agent-router:rules:` 标签完整性）。 | 新插件须同时兼容清理旧 `team-agent-router:rules:*` 标记块（防止退场后在用户仓库 `AGENTS.md` 留下孤儿规则块），并统一使用新前缀标记块。 |
| **根目录 `package.json` 与 `packages/mattpocock-deck/scripts/*`** | `package.json:10-23` 全部 `test:tar`/`test:deck`/`build:tar`/`build:deck`/`inspect:deck`/`skills:verify` 写死 `plugins/team-agent-router`、`plugins/mattpocock-deck`、`packages/mattpocock-deck`；`build.mjs`、`build-panel.mjs`、`gen-contract.mjs`、`skills-manifest.mjs`、`inspect-gate.mjs` 均写死 `PLUGIN_REL = 'plugins/mattpocock-deck'` 与 5 项体积预算（`core.mjs ≤3.5 MiB`、`mcp-server.mjs ≤350 KiB`、`panel/app.js ≤2.5 MiB`、`panel/app.css ≤120 KiB`、`panel/index.html ≤6 KiB`）。 | 建立统一插件的新构建/契约生成/体积门禁脚本；注意合并后 `panel/app.js` 与 `core.mjs` 的体积预算需留足增量余量或拆模块复核。 |
| **测试门禁：`release-audit.test.ts` & `coexistence.test.ts`** | `release-audit.test.ts` 校验 `bundle/mcp-server.mjs` 同步、`~/.orca/mattpocock-deck/data-dir.json`、`serverInfo.name === 'orca-mattpocock-deck'`；`coexistence.test.ts` 硬断言双插件并存（`deckMcp=['mattpocock-deck']`、`tarMcp=['team-agent-router']`、`~/.orca/mattpocock-deck` vs `~/.orca/team-agent-router`、`mcp__mattpocock-deck__*` vs `mcp__team-agent-router__*`）。 | 合并后 `coexistence.test.ts` 应转型为「**新插件 vs 旧双插件并存/迁移退场测试**」（验证旧插件卸载前共存零冲突、首次激活幂等迁移、卸载旧插件后零孤儿软链/标记块）。 |
