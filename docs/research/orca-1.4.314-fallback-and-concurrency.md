# Orca 1.4.314 跨 Agent 重试、额度/并发失败信号与跨工作区活跃计数实测报告

- **研究工单**：`mm-zcx/Orca-plugin#94`（父规划地图 `#92`：Team Agent Router 备用路由容灾与架构瘦身规划地图（v0.5））
- **调研日期**：2026-12-19
- **实测宿主环境**：macOS arm64，本机实装 Orca `1.4.314`（`runtimeId: 364ae977-cf54-4b7e-b372-fe33e0408e30`，Host API `1.10`，`pluginApi: 1`；CLI `/Applications/Orca.app/Contents/Resources/bin/orca`）。
- **既有调研复用**（不重复粘贴，仅列路径与结论基线）：
  - `docs/research/orca-1.4.308-capabilities-and-hooks.md`：确认 Host API `1.10` 的 15 项封闭 capability、8 个 hooks、送达切焦与状态栏/面板联动边界。
  - `git show research/orca-1.4.314-orchestration-and-observability:docs/research/orca-1.4.314-orchestration-and-observability.md`：确认 Orca `1.4.314` 原生编排原语、`session_caller_chat_not_declarable` 身份墙、`worker-start` 无 `--surface` 参数以及 `dsh`/`opencode`/`claude` 的 `--model`/`--effort` 约束基线。
- **一手信源清单**：
  1. 本机 Orca `1.4.314` 只读 CLI 输出与 `--help`：`orca orchestration {worker-start,worker-show,worker-read,worker-list,worker-release} --help`、`orca agent {list,launch} --help`、`orca worktree create --help`；本机只读实测快照 `orca agent list --json`、`orca orchestration worker-list --json --include-remote --full`、`orca orchestration worker-show --dispatch ctx_e30da83be772 --json --full`、`orca orchestration worker-read --dispatch ctx_e30da83be772 --json --limit 2`。
  2. Orca `1.4.314` 类型声明与解包模块（只读）：`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`、`/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/{cli/orchestration/workers/{worker-launch-handler,worker-start-agent-view,worker-terminal-handlers,worker-observation-handlers,worker-agent-views,worker-list-run-scope}.js,cli/agents/{agent-conversations,agent-launch,agent-launch-request,agent-launch-recovery}.js,cli/workspaces/{worktree-create-agent-launch,worktree-create-idempotency}.js,shared/agent-launch/contracts/agent-launch-replay-refusal.js,shared/agent-session/failures/agent-session-failure.js,shared/agent-status/contracts/agent-status-types.js,main/plugin-host-entry.js,main/chunks/{node-worker-zodfree-CpCR1mAO,node-workers-zod-desktop-PHUp0RNT}.js}`。
  3. Orca `1.4.314` 宿主后端（只读解析 `/Applications/Orca.app/Contents/Resources/app.asar`）：`out/main/chunks/{packed-backend-BzwI6jRJ,packed-backend-lazy-orchestration-db-BNsZlyD4,packed-backend-lazy-bots-BL3y05XF,packed-backend-lazy-misc-CN23DqVg,packed-backend-lazy-agents-DiV5p55b,packed-backend-ready-DnFXRbwW,main-lazy-plugins-DITSKV-m,main-lazy-plugin-startup-C_WyGwHk,main-lazy-boot-CM5RlhMc}.js`。
  4. 本仓插件源码：`plugins/team-agent-router/{orca-plugin.json,src/worker.ts}`。
  5. 隔离沙箱实测：`/tmp/tar-v05-research-sandbox/` 内 6 组 `orca plugin validate --json` 实测（未修改 `~/.orca/` 或任何运行中的 Orchestration Run，测后已清理）。

---

## 核心摘要（面向 `#92` 备用容灾与架构瘦身决策）

1. **【纠偏 + 关键约束】`--retry-of` 在 1.4.314 同机默认自动继承旧 Worktree 且自动异步清理失败终端，但 3 次 `circuit_broken` 按 Task 跨 Agent 累加**：
   - 推翻旧口径“Placement is not inherited”：`packed-backend-lazy-orchestration-db-BNsZlyD4.js::_0` 证实，同机调用 `worker-start --task <id> --retry-of <dispatch_id> --agent <backup> --model <m> --effort <e>` 时，**省略 `--worktree` 与 `--terminal` 会自动继承失败 Dispatch 记录的 `worktree_id` 并编译为 `worktree: "id:<worktree_id>"`**（仅当原尝试在 `worktree_created` 之前即失败致 `worktree_id === null` 或目录已删除时，才会以 `worker_workspace_gone` + `effectsApplied: false` 拒单，此时才需重传 `--worktree new-child`）。
   - 跨 Agent 重试时（`S0 === false`），旧 `--model`/`--effort` **绝不跨 Agent 继承**；同时 `U0`/`W0` 会对 `state === 'failed'` 且 `ownership_state === 'owned'` 的旧终端**自动异步触发 `worker-release`**，并在新重试就绪后自动关闭残留失败 setup 终端。
   - **重用已建 `new-child` worktree 时 `createsWorktree === false`**，因此备用选 `opencode --model ...` 可合法绕过“禁止在新建 worktree 选模型”的限制；但备用选 `dsh --model ...` 若宿主为 Terminal 偏好，因 `inheritedLaunchPreferences === false` 会以 `capability_unsupported`（`effectsApplied: false`）硬拒。
   - **熔断计数陷阱**：`failure_count` 挂在 `dispatch_contexts` 上并沿 `--retry-of` 链向同 Task 继承，**不按 Agent 重置**。启动失败（`failWorkerStart`）、进程崩溃/消失（`failDispatch`）与非停止态 `worker-abandon` 均 `+1` 且在 `>= 3` 触发 `circuit_broken`（**跨 3 个不同 Agent 连续失败同样会熔断**）；而预检硬拒（`effectsApplied: false`）、`worker-stop` 与 `worker_done --outcome failed` 均 **`+0`**。
2. **结构化额度/并发失败信号存在“Structured Chat 富结构 vs Terminal 纯文本 vs `agent.status.changed` 剥离细节”三层断层**：
   - **Orca 1.4.314 无独立的 `concurrencyLimit` 错误码或全局并发限流器**；Provider 侧 429 / 并发超限 / 额度耗尽在 Structured Chat 路径下归一化写入 `status` 日志行 `blocks[].failure`（`worker-read --json` `source: "transcript"` 完整保留！）与 Run Mailbox `escalation` 消息 `payload`（`failureKind: "usageLimitReached" | "providerUnavailable" | "providerResponseFailed" | "notSignedIn" | "modelUnavailable"`，含 `usageLimit.resetsAt` / `retry.status: 429`）。
   - **`worker-show --json` 无 `failureKind` 或 HTTP 状态码字段**（仅字符串 `lastError` / `lastFailure` 与 `stage.modelWait`）；**`agent.status.changed` 显式剥离 `mainAgent.failure`**，仅暴露 `mainAgent.outcome: "failure"`，绝不可单凭该事件触发冷却或自动切备用。
   - **`orca agent launch --json` 与 `orca worktree create --json` 仅等待会话创建与首条 Prompt 提交，不等待模型首轮返回**，因此同步阶段只能识别 `pre-launch` 确定性拒单（如 `not_installed`/`capability_unsupported`/首次发送 `invalid_argument`）；所有 `agent_session_operation_unknown`、`worktreeCreateOutcome: "unknown"`、`state: "outcome_unknown"`（含 `turn_start_unobserved`）、`state: "starting"` 与回放态拒单（`replayed === true`）均属严格 **`uncertain` 禁自动重试边界**。
3. **跨工作区实时活跃并发计数应以 `orca agent list --json` 为唯一本地主源、以 `worker-list --terminal-state active` 补齐 `starting` 盲区、以 `agent.status.changed` 作事件刷新触发器**：
   - `orca agent list --json` 单次调用覆盖本机全部工作区（Git worktree + folder + 侧栏隐藏工作区，上限 10,000）、**同时涵盖 Chat 与 Terminal**、跨全部 Run 与手工会话，且仅读内存快照**绝不唤醒已停 WSL**；并发计数口径应统计 `state === "working"`（严格排除 `done` 含 2 分钟 `reclaimable` / `autoReleaseAt` 挂起态；`waiting`/`blocked` 为等人类交互态，不占实时推理并发）。
   - Host API `agents.list` **每次仅查单工作区（上限 50）且不返回 `paneKey` 和 `orcaSessionId`**（其 `sessionId` 为 `providerSession`，与 `agent list` 的 `orcaSessionId` 异构），不适合作为跨工作区并发主计数器；但 `agent.status.changed` 携带与 `agent list` 一致的 `paneKey`，适合作为低开销防抖刷新信号。
   - `orca orchestration worker-list --json` 在有绑定 Run 的 Coordinator 上下文省略 `--run` 时默认仅限当前 Run（插件 Worker 无绑定时为 `scope.source: "all"`），其 `resource.endpointIncarnation`（`"structured:<orcaSessionId>"`）与 `agentTerminalHandle` 提供精确去重键，用来补齐刚启动尚未首次上报的 `workerState === "starting"` 窗口及可选 `--include-remote` 远端视图。
4. **剥离 SkillLens / SkillOpt 后，5 项精简权限（去掉 `history:read` 与 `contributes.hooks`）通过全部 `orca plugin validate --json` 校验且无隐藏依赖，同时顺带根除 WSL 历史扫描唤醒面**：
   - 6 组隔离沙箱实测确认：移除 `history:read` 与 `agent.tool.after` 后，保留 `workspace:read`、`workspace:write`、`agent:read`、`notifications:show`、`settings:own` + 只读 CLI 完整覆盖实时并发计数、面板会话态展示与冷却观测；`contributes.statusBarItems` 足以维持 Worker 常驻保活（不依赖 `hooks`）。
   - **静态校验盲区提醒**：`orca plugin validate --json` 会强校验 `events` → `capabilities` 绑定（`workspace.changed` 必须配 `workspace:read`、`agent.status.changed` 必须配 `agent:read`），但**不会拦截**代码里遗留的 `orca.host.call("agent.listSessions")`（运行时报 `capability_denied`）或 `orca.hooks.on("agent.tool.after")`（运行时静默无触发），瘦身重构时必须通过代码审计与单测彻底清零。

---

## 一、跨 Agent `--retry-of` 源码语义、Worktree 复用与 `circuit_broken` 计数边界

一手信源：`app.asar::out/main/chunks/packed-backend-lazy-orchestration-db-BNsZlyD4.js`（`_0` @469246、`o0/n0/f0/p0/m0` @464500–469300、`U0/W0` @478438–479200、`Vv/Gv/cy` @497522–504500、`gy/jy` @506275–518500、`u4/N4/P4` @552811–568000、`Pr` @56500、`uo/po` @92900–96200、`zo` @109662、`Ts` @126500、`Sh` @368586、`Dh` @371530 & @385129）、`app.asar.unpacked/out/cli/orchestration/workers/{worker-launch-handler,worker-start-agent-view}.js`。

### 1.1 同机与跨机重试的 Worktree 继承与精确 `--worktree` 写法

`orca orchestration worker-start --task <id> --retry-of <dispatch_id> --agent <backup> --model <m> --effort <e>` 在后端 `P4` → `_0(runtime, db, taskId, params)` 中的真实执行链如下：

| 场景 | `--worktree` / `--terminal` 传入方式 | `_0` 源码实测行为（`packed-backend-lazy-orchestration-db-BNsZlyD4.js @469246`） | 失败/注意事项 |
| --- | --- | --- | --- |
| **同机复用失败尝试已建的 `new-child` worktree（推荐默认写法）** | **省略 `--worktree` 和 `--terminal`** | 读取 `worktreeId = workerDispatch.worktree_id ?? startOptions.resolvedWorktreeId`。因 `gy`（@506275）在 `createManagedWorktree` 返回后立即写入 `recordWorkerStage({ stage: 'worktree_created', worktreeId })`，凡在建仓后失败的尝试均已落库；`_0` 自动改写为 **`worktree: "id:<worktreeId>", inheritedWorktree: true`**，不重跑 setup。 | 若失败发生在 `worktree_creating` 阶段之前/之中（`worktree_id === null`）或目录已被删，抛 **`worker_workspace_gone`**（`effectsApplied: false`），此时必须显式补传 `--worktree new-child`（及 `--repo`/`--name`/`--base-branch`/`--setup`）。 |
| **同机显式指定复用该 worktree** | **`--worktree "id:<repo-id>::<path>"`**（或 `identity:<key>` / `path:<path>` / `branch:<branch>`） | 从失败回执 `effects` 中 `{ kind: "worktree", id }` 或 `worker-show` 的 `worker.worktreeId` 取值；同样走现有工作区路径（`createsWorktree = false`），不重跑 setup。 | **严禁同时携带建仓参数**（`--name`、`--repo`、`--base-branch`、`--setup`），否则 `j0`（@474021）直接抛 `invalid_argument`（`Creation and setup options apply only to new-child or new-top-level worktrees.`）。 |
| **旧尝试跑在配对远端服务器（`--on <server>`）** | 省略 `--on` 与 `--worktree` | `C0` 抛 `invalid_argument`（`p0`：`Dispatch <id> ran on '<server>'; retry with --on '<server>' or pass --worktree.`，`effectsApplied: false`）。 | 必须在同机重试时补 `--worktree <local-selector>`，或在原远端重试时重复原 `--on <server>`（此时会自动继承 `id:<remote_worktree_id>`）。 |
| **换不同 `--agent <backup>` 时参数继承** | `--agent <backup> [--model <m> --effort <e>]` | `_0` 计算 `l = r.agent ?? o.agent`，`S0` 比对新旧 agent（不同返回 `false`）。**换 Agent 时旧 `--model` / `--effort` 绝不继承**（`inheritedLaunchPreferences` 为 `false`）；未传 `--model` 则按 backup Agent 默认模型启动。 | 必须显式传入目标备用链三元组中的 `--model <m> --effort <e>`（若该 Agent 支持）。 |
| **不合法的 `--retry-of` 目标** | 指向非最新 Dispatch / 指向 `start_unknown` / 配合 `--spec` | 1. `--retry-of` 与 `--spec` 互斥（`p4.superRefine` 直接拒）；<br>2. 仅允许重试该 Task 的**最新一条 Dispatch**（`s?.id !== i.id` 拒 `task_not_startable`）；<br>3. 仅允许旧 worker 状态为 `failed` / `stopped` / `abandoned`（**`start_unknown` / `ready` / `starting` / `stopping` 均拒 `task_not_startable`**）。 | `outcome_unknown`（`start_unknown`）必须先 `worker-show` 核实，确认安全后 `worker-stop` 或 `worker-abandon` 才可 `--retry-of`。 |

### 1.2 失败残留终端的 `worker-release` 自动清理时机与边界

源码定位：`u4`（@552811）在 `Vv` 预占新 Dispatch 后立即调用 `U0(runtime, db, params)`（@478438），并在新启动回执到达后由 `F(receipt)` 调用 `W0(runtime, db, retryOf, receipt)`（@479091）：

1. **自动异步释放（`U0`）**：当 `retryOf` 存在且**未传 `--terminal`** 时，若旧 Dispatch 同时满足 `worker_dispatches.state === 'failed'`、`resource.ownership_state === 'owned'`、`resource.release_state === 'not_requested'`，Orca 会自动调用 `requestWorkerTerminalRelease(retryOf)` 并在后台触发 `C.pv(...)` 关闭旧失败终端/Chat。
2. **自动关闭残留失败 setup 终端（`W0`）**：当新重试到达 `state === 'ready'` 时，自动调用 `C.Hv(runtime, db, retryOf)` 关闭旧失败尝试遗留的 setup 终端。
3. **仍需显式调用 `worker-release` 或留意的 3 种边界**：
   - **异步竞态窗口**：`U0` 是 fire-and-forget（未 `await`），若释放尚未完成期间立即读取本机活跃会话，旧失败会话一般已处于 `done`/`exited` 或正在关闭中，不会与新 `working` 会话冲突，但 `terminalState` 会短暂呈现 `release_pending`。
   - **非 `failed` 状态不触发 `U0`**：如果协调者是通过 `worker-abandon`（`state === 'abandoned'`）而非自然失败退出后再重试，`U0` 条件 `state !== 'failed'` 会直接跳过，旧终端保持 `retained` 不会被自动关掉。
   - **放弃重试时**：若失败回执带 `recovery: "This start left a worker session open. Close it with: orca orchestration worker-release --dispatch <id>"`（`a2` @524005）且最终决定不再 `--retry-of`（或已熔断），需显式执行 `worker-release`（否则会等到约 2 分钟 `autoReleaseAt`，或在 `new-child` `keepOpenByDefault` 场景下持续保留）。

### 1.3 与 `opencode` / `dsh` 约束的叠加实测

- **`opencode` + 复用已建 `new-child` worktree**：
  - `u4` 中 `createsWorktree` 判定为 `f = (d === 'new-child' || d === 'new-top-level')`。当 `--retry-of` 自动继承 `id:<worktree_id>` 或显式传 `--worktree id:<worktree_id>` 时，`createsWorktree === false`。
  - `Gv`（@500092）与 `o0`（@465500）据此允许 `opencode` 携带 `--model` / `--effort`（前提是执行主机上的 OpenCode CLI 已通过 `Wv` 校验且模型可用；非默认 `--effort` 在 Terminal 下需 OpenCode 2.x）。
  - 若原尝试在 `worktree_creating` 阶段就失败而不得不重传 `--worktree new-child`，则 `createsWorktree === true`，此时对 `opencode` 传 `--model` 会被 `C.m0` **预检硬拒（`effectsApplied: false`）**，必须省略 `--model` 或改走其他备用 Agent。
- **`dsh` + 无 `--surface` 限制**：
  - `cy`（@502946）→ `n0`（@464700）检查 `C.h0('dsh') === true`：当 `worker-start` 按用户设置解析出 `mode === 'terminal'` 且显式传入 `--model` 或 `--effort` 时，因为跨 Agent 重试时 `inheritedLaunchPreferences === false`，**`n0` 直接抛 `capability_unsupported`（`effectsApplied: false`）**（不会静默降级省略模型）。
  - 注意：`ny`（@502300）会将 `chat_lineage === 1` 沿 `--retry-of` 链继承，但对普通 CLI/Terminal 协调者不会自动强制 `dsh` 走 Chat；因此把 `dsh` 放入 Path A 备用链并指定 `--model`/`--effort` 前，应确保宿主 `dsh` 偏好为 Chat，或在降级配方中省略 `--model`/`--effort`。

### 1.4 3 次失败 `circuit_broken` 精确计数矩阵（含跨 Agent 累加实证）

源码定位：`uo`（@93700）、`Pr`（`failWorkerStart` @56700）、`zo`（`failDispatch` @109662）、`Sh`（`settleWorkerStop` @368586）、`Dh`（`abandonWorkerDispatch` @371530 / @385129）、`Ts`（`settleWorkerReportInTransaction` @126500）。

- **核心结论**：`failure_count` 记录在 `dispatch_contexts.failure_count`，`uo` 在 `--retry-of` 时无条件将 `priorFailures = prevDispatch.failure_count` 写入新 Dispatch（**完全不区分 `--agent` 是否切换**）。一旦 `failure_count + 1 >= 3`，Dispatch 状态转为 `circuit_broken`，回执带 `circuitBroken: true`，Task 转为 `failed`，后续任何 `--retry-of` 均被 `po` 拒绝（`code: "task_not_startable"`，文案 `Task <id> failed 3 times, so Orca will not retry it again...`）。

| 事件 / 失败路径 | 是否计入 `failure_count` | 到达 `>= 3` 是否触发 `circuit_broken` | 备注 |
| --- | --- | --- | --- |
| **预检硬拒**（发生在 `Vv` 建 Dispatch 前：`not_installed`、`capability_unsupported`、`opencode` 新仓拒模型、`worker_workspace_gone`、`invalid_argument`、`worker_prompt_too_large`） | **`+0`**（未建 Dispatch 行） | **否** | `effectsApplied: false`，可安全无损切下一跳备用 Agent |
| **启动期失败 `failWorkerStart`**（`worktree_create`、`terminal_create`、`setup_start`、`setup_wait`、`agent_readiness`、`dispatch_preamble_undelivered`） | **`+1`** | **是** | 跨 Agent 重试累加 |
| **运行期进程异常退出 / 崩溃 / 消失 `failDispatch`**（未发 `worker_done` 即退出，或 `escalation` 故障结算） | **`+1`** | **是** | 跨 Agent 重试累加 |
| **`worker-abandon`**（从 `starting` / `start_unknown` / `ready` 放弃） | **`+1`** | **是** | `@385129`: `n.failure_count + +!a` |
| **`worker-abandon`**（从 `stopping` / `stop_unknown` 放弃） | **`+0`** | **否** | `@385129`: `a === true` 时不自增 |
| **`worker-stop`**（`settleWorkerStop`） | **`+0`** | **否** | `@368586`: 仅设 `last_failure = 'stopped'`、`worker.state = 'stopped'` |
| **`worker_done --outcome failed`**（Worker 主动汇报业务失败） | **`+0`** | **否** | `@126500`: 正常结单为 `failed`，不计入运维熔断计数 |
| **新建独立 Task**（`task-create` 或 `worker-start --spec`） | **归零（新 Task `0`）** | 独立计数 | 仅当同 Task 已 `circuit_broken` 且需人工/新策略重新派发时，换新 Task 可重置计数 |

**对 TAR v0.5 备用链长度的直接工程推论**：单 Task 内通过 `--retry-of` 自动故障转移的**最大启动/运行期故障总预算硬顶为 2 次重试（共 3 次尝试，第 3 次失败即 `circuit_broken`）**；因此备用链若长于 2 跳，必须在预检阶段通过本地冷却表 + 活跃并发计数 + 安装态探针提前跳过不可用跳（预检不耗 `failure_count`），把宝贵的 3 次 `dispatch_contexts` 额度留给真正进入启动/执行后的故障。

---

## 二、额度耗尽与并发上限的结构化失败信号与 `uncertain` 边界

一手信源：`app.asar.unpacked/out/shared/{agent-session/failures/agent-session-failure.js,agent-status/contracts/agent-status-types.js,agent-launch/contracts/agent-launch-replay-refusal.js}`、`app.asar.unpacked/out/cli/{orchestration/workers/worker-agent-views.js,agents/agent-launch-recovery.js,workspaces/{worktree-create-agent-launch,worktree-create-idempotency}.js}`、`app.asar.unpacked/out/main/chunks/node-workers-zod-desktop-PHUp0RNT.js`（`Dh/Ia` @68439）、`app.asar::out/main/chunks/{packed-backend-BzwI6jRJ,packed-backend-lazy-agents-DiV5p55b,packed-backend-ready-DnFXRbwW,main-lazy-plugin-startup-C_WyGwHk}.js`。

### 2.1 Orca 1.4.314 内部规范化失败分类（含 Claude / Antigravity / DSH / Codex 实测差异）

Orca `1.4.314` 在 `agent-session-failure.js` 中定义了 59 项封闭 `AGENT_SESSION_FAILURE_KINDS`，**但没有任何独立的 `concurrencyLimit` 枚举值，也无内置跨会话并发上限控制**。各 Agent 触发 429 / usage limit / rate limit / 并发上限时，宿主后端的精确映射如下：

| Agent / 路径 | 触发信号来源（源码位置） | Orca 内部归一化结果 | 关键工程注意点 |
| --- | --- | --- | --- |
| **Claude Code（Structured Chat）** | `packed-backend-lazy-agents-DiV5p55b.js @1778893–1781200`（`m8e`, `hK`, `yK`, `rate_limit_event`, `system:api_retry`） | 1. 订阅配额耗尽（`usageLimitEvidence.refusal`）→ **`failure.kind: "usageLimitReached"`**（附 `usageLimit.resetsAt`）；<br>2. API 瞬时 429 重试中（`api_retry`）→ **`failure.kind: "providerRetrying"`**（`tone: "warning"`，**非终态失败**）；<br>3. API 终态 `429` / `rate_limit_error` / `overloaded_error`（非订阅额度事件）→ `yK` 因 `status !== 401` 映射为 **`failure.kind: "providerResponseFailed"`**（原文存于 `detail.text`）！<br>4. 凭据失效（`401`/`token_revoked`/`not logged in`）→ **`notSignedIn`**。 | **关键陷阱**：Claude API 密钥/并发 429 若未命中订阅 `usageLimitEvidence`，其 `failure.kind` 会落在宽泛的 **`providerResponseFailed`**，必须联合检查 `detail.text` 中的 `429` / `rate_limit_error` / `overloaded_error` / `too many requests` 才可判定为限流！ |
| **Antigravity（ACP Structured Chat）** | `packed-backend-BzwI6jRJ.js @649631–652900`（`BLe`, `VLe`, `iRe`, `aRe`）、`@7845241`（`uwo`）、`lazy-agents @2062200–2064500`（`wTe`） | 1. 匹配 `iRe`/`aRe`（`RESOURCE_EXHAUSTED`、`quota reached`、`exhausted your quota/capacity on this model`、`5-hour/weekly/usage/quota limit reached`、`prepaid balance is insufficient`）→ **`failure.kind: "usageLimitReached"`**（附 `usageLimit.resetsAt`/`window`）；<br>2. 其它 gRPC `⚠ <STATUS> (code 429/5xx)` 未命中 `iRe` → `tone: "error"` + `providerFrame`（含原始文本）；<br>3. 认证断连 → `notSignedIn` / `antigravityAuthUnreachable`。 | Antigravity 的并发/模型容量耗尽（`RESOURCE_EXHAUSTED` / `exhausted your capacity on this model`）会稳定落入 `usageLimitReached`，且 Orca 内部还会触发 `usageLimitAutoContinue`（单账号等待 `resetsAt` 或账号切换）；若 Orchestration 开启了 `orcaContinues: true`，Coordinator 邮箱会收到带 `continuesAt` 的通知。 |
| **DSH（DeepSeek Harness）与通用 ACP/OMP** | `packed-backend-BzwI6jRJ.js @611000–613500`（`KNe`, `rPe`, `nPe`, `lPe`, `fPe`, `cPe`） | 1. 匹配 `rPe`（`usage limit`、`usage_limit_reached`、`rate_limit_exceeded`、`rate limit exceeded`、`quota exceeded/reached/exhausted`、`too many requests`、`RESOURCE_EXHAUSTED`）或 `429` 行 → **`stopReason: "rate_limit"`** + `usageLimit: { window?, resetsAt? }`（并解析 `retry-after-ms=` 或 `resets in ...`），在 `wTe` 写为 **`usageLimitReached`**；<br>2. **账单/余额耗尽例外（`KNe`）**：匹配 `insufficient balance/quota/credits`、`credit limit exceeded`、`payment required`、`billing_error`、`x-ratelimit-limit-*: 0` → 显式降级为 **`stopReason: "error"`**（非 `rate_limit`，因为不会随时间窗口自动复位）。 | 对 TAR 备用路由而言，`KNe`（余额不足/停服）同样属于 **Agent 级不可用**，应触发切备用 + 较长冷却（而非仅靠 `usageLimitReached` 识别）。 |
| **Codex（参考对照）** | `packed-backend-ready-DnFXRbwW.js @140222`（`Fd`）、`lazy-agents @1508604–1510100` | `usage_limit_exceeded` → **`usageLimitReached`**；`rateLimitExceeded` / `serverOverloaded` / `flexUnavailable` / `policyCapacityUnavailable` / `responseTooManyFailedAttempts(status=429)` → **`providerUnavailable`**；429 重试中 → `providerRetrying`（`retry.status: 429`）。 | Codex 清晰区分了 `usageLimitReached` 与瞬态过载 `providerUnavailable`。 |

### 2.2 五大观测接口的精确返回字段与结构化可见性对照

| 观测接口 | 返回的精确错误码 / 状态字段 | 能否确定性识别额度/并发失败？ | 关键盲区与源码出处 |
| --- | --- | --- | --- |
| **1. `orca orchestration worker-show --json`（含 `--full`）** | `worker.{state, stage, lastError}`、`dispatch.{status, failureCount, lastFailure, terminationReason}`、`projection.{liveness.verdict, stage.{activity, modelWait}, attention.categories}`、`observation.agentWait`、`autoReleaseAt` | **弱（无结构化 `failureKind` 或 HTTP 码）**。仅当启动失败/进程退出时在 `worker.lastError` / `dispatch.lastFailure` 留下字符串；运行中卡住仅现 `projection.stage.modelWait: { since, toolReturnedAt? }`。 | `packed-backend-lazy-misc @1172471`、`worker-agent-views.js`：无 `failureKind` 字段。`modelWait` 只能说明“模型久无输出”，无法证明是 429 还是慢思考；`observation.agentWait` 表示等人类确认（健康非失败）。 |
| **2. `orca orchestration worker-read --json`（及 Run Mailbox `escalation`）** | **Structured Chat（`source: "transcript"`）**：`transcript.messages[]` 中 `role === "system"` 的 `blocks[]` **完整保留结构化 `failure` 对象**：`{ kind, usageLimit?: { window?, resetsAt? }, retry?: { status?, error?, attempt?, maxRetries? }, detail?: { text, audience } }` 及 `tone`、`providerFrame`！<br>**Run Mailbox `escalation`**：`payload` 含 `{ failureKind, error, detail?, resetsAt?, continuesAt?, orcaContinues?, turnOutcome: "failure", agent, sessionId }`。<br>**Terminal（`source: "terminal"`）**：仅 `lines[]` 纯文本。 | **Chat：强（100% 确定性结构化事实）！**<br>**Terminal：弱（仅原始终端文本，易受代码/讨论中出现“429”字样误报）**。 | `node-workers-zod-desktop-PHUp0RNT.js::Dh/Ia`（@68439）；`packed-backend-BzwI6jRJ.js::RIn/q7`（@2589282 / @2626500）。对 Terminal 仅可在 `worker.state === 'failed'` / 进程已退出时结合尾部匹配辅助归因，不得在活体运行中仅凭文本判定。 |
| **3. `orca agent launch --json`** | 成功：`{ outcome: { kind, handle, sessionId? }, worktreeId, operationId?, receipt: { detail }, prompt?: { outcome }, warning? }`。<br>失败：顶层 `{ ok: false, error: { code, message, data? } }`。常见预检码：`invalid_argument`、`capability_unsupported`、`incompatible_runtime`、`agent_launch_pane_already_live`、`agent_launch_session_already_exists`。<br>失联/未知：`agent_session_operation_unknown`（`data: { launchOutcome: "unknown", retrySafe, operationId, recoveryCommand }`）、`agent_session_operation_expired`。 | **仅覆盖 Pre-Launch 与启动前失败；无法同步捕获首轮 LLM 429**（命令在会话创建并提交 prompt 后即返回）。 | `agent-launch-request.js`、`agent-launch-recovery.js`、`agent-launch-replay-refusal.js`：明确区分首次发送拒单（`failed`，可安全切备用）与 `unknown`（禁自动重派）。 |
| **4. `orca worktree create --json`** | 带 `--agent` 时底层复用 `callAgentLaunch`（同上，成功返 `{ worktree, launch }`，未知返 `agent_session_operation_unknown` + `--retry-launch`）；不带 `--agent` 时超时/断链返 `runtime_timeout` / `runtime_unavailable` / `remote_runtime_unavailable` / `invalid_runtime_response`（`data: { worktreeCreateOutcome: "unknown", requestId, recovery: { disposition: "outcome_unknown", replayOnly: true } }`），预检拒单含 `LINEAGE_PARENT_AMBIGUOUS`、`Setup decision required for this repository`。 | 同上：**同步阶段仅捕获建仓与 Pre-Launch 失败，不捕获 LLM 429**。 | `worktree-create-agent-launch.js`、`worktree-create-idempotency.js`。注意带 `--agent` 时禁止混用 `--retry-request`，必须用 `--retry-launch <operationId>`。 |
| **5. Host API `agent.status.changed` 事件** | `{ workspaceId, workspaceListId?, paneKey, terminalId?, title?, state, receivedAt, mainAgent?: { state, outcome?: "success" \| "failure" \| "cancellation" \| "superseded" \| "interruption" \| "unconfirmed", stateStartedAt }, sessionId? }` | **不能！** 尽管 Orca 内部 `agent-status-types.js:75` 存在 `mainAgent.failure: { error: "rate_limit", resetsAt?, usageLimit? }`，但插件网关 `main-lazy-plugin-startup-C_WyGwHk.js::ta`（@97006）**显式剥离了 `failure` 与 `agentType`**！ | 只能作为“某 `paneKey` 发生 `outcome === 'failure'` 的轻量提醒触发器”，必须再读 `worker-read --json` / `orca agent read --json` / Run Mailbox 才能拿到 `failureKind`。 |

### 2.3 三分裁决边界（可自动故障转移 vs 普通业务失败 vs 严禁自动重试 `uncertain`）

| 裁决类别 | 精确命中条件（一手信号） | TAR 容灾动作 |
| --- | --- | --- |
| **A. 可确定性识别的额度/并发/可用性失败**（允许触发冷却 + 自动切备用） | 1. **Pre-Launch 确定性拒单（`effectsApplied === false` 或首次发送 `classifyAgentLaunchReplayRefusal === 'failed'`）**：`worker_agent_unavailable`（`not_installed`）、`capability_unsupported`、`incompatible_runtime`、首次 `invalid_argument`（如模型/effort 不支持）；<br>2. **Structured Chat / Run Mailbox 结构化失败事实**：`failure.kind` / `failureKind` ∈ `{ "usageLimitReached", "providerUnavailable", "notSignedIn", "modelUnavailable", "cliMissing", "antigravityAuthUnreachable" }`；<br>3. **Claude/ACP 宽泛响应失败 + 强特征佐证**：`failure.kind === "providerResponseFailed"` 或 `providerFrame`（且非 `providerRetrying`）且 `detail.text` 命中 `429` / `rate_limit_error` / `overloaded_error` / `RESOURCE_EXHAUSTED` / `insufficient balance|credits` / `too many requests|concurrent`；<br>4. **已结算 `worker-start` 启动失败（`state === "failed"`，非 `outcome_unknown`）**：`failedStage` ∈ `{ "terminal_create", "agent_readiness" }` 且无业务副作用，可由 Path A Coordinator 按 `--retry-of` 切备用。 | 写入对应粒度冷却（若有 `resetsAt` 则直接采用，否则按默认冷却窗）；Path B Pre-Launch 失败直接自动切下一跳并明示；Path A Coordinator 经 `--retry-of` 切下一跳（仍受 3 次 `circuit_broken` 总预算约束）。 |
| **B. 普通业务/任务失败**（不触发 Agent 冷却，不自动切备用） | 1. `worker_done --outcome failed`（测试失败、代码报错、审查不通过等）；<br>2. `failure.kind` ∈ `{ "contextFull", "providerSafetyStopped", "cancelled", "attachmentInvalid", "commandRefused" }`；<br>3. `agent.status.changed` 的 `mainAgent.outcome` ∈ `{ "cancellation", "interruption", "superseded" }`；<br>4. `observation.agentWait !== null`（等人类交互授权，属健康等待）。 | 保持主 Agent 健康状态，交给 Coordinator 或人工按业务语义处理。 |
| **C. `uncertain` 不确定态**（**严禁自动重派 / 自动切备用**，防止双跑与重复写副作用） | 1. `orca agent launch` / `worktree create --agent` 抛出 `agent_session_operation_unknown`（`launchOutcome: "unknown"`）、`agent_session_operation_expired`、`runtime_error` 或任何 `--retry-launch` 回放拒单（`replayed === true`）；<br>2. `orca worktree create` 抛出 `worktreeCreateOutcome: "unknown"`（`runtime_timeout` / `runtime_unavailable` / `remote_runtime_unavailable` / `invalid_runtime_response`）或 `retry_not_replayable`；<br>3. `worker-start` 返回 `state === "outcome_unknown"`（含 `stage === "turn_start_unobserved"`）或 `state === "starting"`（`agent_not_ready`）；<br>4. `failure.kind === "providerRetrying"`（提供商仍在自动重试，尚未终结）或 `projection.stage.modelWait`（仅静默超时、未证实退出）；<br>5. 仅观测到 `agent.status.changed` 的 `mainAgent.outcome === "failure"` 或 `"unconfirmed"` 而未读取到结构化 `failure` 事实，或 Terminal Worker 仍存活仅凭屏幕文本匹配。 | **硬禁自动重派**；仅能只读巡检（`worker-show` / `worker-read` / `worktree ps`）或用原 `operationId` / `requestId` 做幂等回放，并向用户/Coordinator 呈报需人工确认。 |

---

## 三、本机跨工作区实时活跃并发计数口径、去重键与防 WSL 唤醒边界

一手信源：`app.asar.unpacked/out/cli/{agents/agent-conversations.js,orchestration/workers/{worker-terminal-handlers,worker-list-run-scope}.js}`、`app.asar.unpacked/out/main/chunks/node-worker-zodfree-CpCR1mAO.js`（`Kd/Gd/Wd` @143800–144700）、`app.asar::out/main/chunks/{packed-backend-lazy-misc-CN23DqVg,packed-backend-BzwI6jRJ,packed-backend-lazy-bots-BL3y05XF,main-lazy-plugins-DITSKV-m,main-lazy-boot-CM5RlhMc,main-lazy-plugin-startup-C_WyGwHk}.js`；本机实时快照 `orca agent list --json` 与 `orca orchestration worker-list --json --include-remote --full`。

### 3.1 三大数据源覆盖面、字段与限制全景对比

| 维度 | `orca agent list --json`（`agent.list` RPC） | `orca orchestration worker-list --json`（含 `--include-remote`） | Host API `agents.list`（+ `agent.status.changed`） |
| --- | --- | --- | --- |
| **后端实现** | `packed-backend-lazy-misc @806549` → `getWorktreePs(10000, true, false, worktreeId, { includeSidebarHidden: true })` → `Pb` | `packed-backend-lazy-bots @830955`（分页默认 100，最大 100/页）+ `D.Dv` / `D.mJ` | `main-lazy-plugins @158950` → `main-lazy-boot::Qh`（@203701） |
| **跨工作区范围** | **单次调用全覆盖本机**（Git worktree + folder + 侧栏隐藏工作区，上限 **10,000**） | 跨本机全部工作区（受 `--run` 作用域约束）；加 `--include-remote` 可附带已连配对服务器观察 | **每次仅查 1 个工作区（上限 50 条/工作区）**；跨工作区需先 `workspace.list({ includeStatus: true })` 再逐个扇出 |
| **Chat vs Terminal** | **全覆盖**（`kind: "chat" \| "terminal"`） | **全覆盖**（`structworker_*` Chat Worker 与 PTY Terminal Worker 均纳入） | **全覆盖**（`getStatusSnapshot()` 含 `structuredHost` Chat 与 Terminal；Chat 时 `terminalId: null`） |
| **多 Run & 非编排手工会话** | **全覆盖**（包含所有 Run 的 Worker + 面板 Quick Dispatch + 用户手工开的 Chat/Terminal） | **仅编排 Worker（漏掉手工会话与 Quick Dispatch！）**；且在已绑定 Run 的 Coordinator 进程内省略 `--run` 时默认仅限当前 Run（`scope.source: "bound"`），**仅在无绑定环境（如插件 Worker）才默认 `scope.source: "all"`** | 全覆盖（单工作区内所有 Agent） |
| **唯一去重标识键** | `paneKey`（**恒非空**）+ `orcaSessionId`（Chat 恒非空；Terminal 首次上报后非空） | `dispatchId` + `agentTerminalHandle`（Chat 为 `structworker_<uuid>`）+ `resource.endpointIncarnation`（Chat 为 **`"structured:<orcaSessionId>"`**） | `agents.list` **无 `paneKey` 也无 `orcaSessionId`！**（`sessionId` 为 **`providerSession`**，`terminalId` 对 Chat 为 `null`）；仅 `agent.status.changed` 含 **`paneKey`** |
| **Agent 标识字段** | `agent`（如 `"antigravity"`, `"claude"`, `"dsh"`） | `projection.provider.id`（实测已释放 Worker 上为 **`null`**；活跃 Worker 才填充；`worker-show` 的 `startOptions.agent` 恒有） | `agents.list` 含 `agent`；**`agent.status.changed` 不含 `agent`！** |
| **状态字段与过滤** | `state`: `working \| blocked \| waiting \| done`（支持 `--state working` 服务端直滤） | `workerState`（`starting \| ready \| start_unknown \| succeeded \| failed \| stopping \| stop_unknown \| stopped \| abandoned`）、`terminalState`（6 态）、`projection.stage.activity`、`resource.autoReleaseAt` | `state`: `working \| blocked \| waiting \| done` |
| **是否唤醒已停 WSL** | **否（安全）** — 仅读内存态 `resolvedWorktrees`、活跃 PTY/Tab、`paneAgentStatuses` 与 `structuredAgentSessionHost.readStatusSummary` | **否（安全）** — 仅读本地 SQLite 编排库与内存活跃投影（`--include-remote` 仅查询已连通对端，失联记入 `partialHostErrors`） | **否（安全）** — 仅读内存 `getStatusSnapshot()` 与单工作区终端列表 |

### 3.2 状态过滤与 `auto-release` 挂起态精确口径

源码定位：`node-worker-zodfree-CpCR1mAO.js::Kd`（@144300）与 `orca agent list --help`：

1. **为什么不能用 `worker-list` 的 `terminalState` 直接算并发？**
   - `reclaimable`：`ownership_state === 'owned' && release_state === 'not_requested' && workerState ∈ ['succeeded', 'failed']` — 这正是 **`worker_done` 结算后等待约 2 分钟 `autoReleaseAt` 自动关闭的挂起态**！此时进程/Chat 虽仍存活，但早已结束推理、处于 `done`，**绝对不能计入活跃并发**。
   - `retained`：`--keep-open`、`new-child`/`new-top-level` 的 `keepOpenByDefault`、用户接管、`unsupervised` 或 `stopped`/`abandoned` 均为 `retained` — 既可能是已完结闲置标签，也可能是正在跑的 Worker，不能按 `terminalState` 一刀切。
   - `active`：仅表示 `owned` 且未请求释放且 `workerState ∈ ['starting', 'start_unknown', 'ready', 'stopping', 'stop_unknown']`。其中 `ready` 但 `stage.activity === 'done'`（或 `waiting`/`blocked`）的 Worker 当前并未占 Provider API 并发，而 `starting` 的 Worker 正处于启动窗口（可能尚未出现在 `orca agent list` 中）。
2. **推荐的本机跨工作区实时并发计数算法（精确去重、零双计、零 WSL 唤醒）**：
   - **主源（权威基盘）**：在插件 Worker 中执行 `orca agent list --json`（或 `--state working --json` 进一步瘦身）。
     - 计入并发：**`state === "working"`**（正在执行模型推理/工具链，实际消耗 Provider 并发配额）；
     - 默认不计入并发（面板可单列为“待确认”）：`state === "waiting" || state === "blocked"`（文档明示二者均表示等待人工交互，未在打模型 API；若用户配置了保守会话数上限可按需纳计）；
     - 严格排除：`state === "done"`（自动排除所有 `reclaimable` 2 分钟 `autoReleaseAt` 挂起态、已保留的完结 Chat 与休眠 Terminal）。
     - 本源内去重键：**`paneKey`**（`hostId === "local"`）。
   - **补盲源（极窄窗口补齐）**：合并 `orca orchestration worker-list --terminal-state active --json --full`（在无绑定 Run 的插件 Worker 进程中自动 `scope.source === "all"`；若返回 `nextCursor` 则翻页）。
     - **仅补计**满足 `workerState === "starting"`（或 `projection.liveness.verdict === "live" && projection.stage.activity === "working"`）且未在主源命中的本地行，解决“刚启动 Terminal Worker 尚未首次上报给 Orca 导致 `agent list` 暂未出现”的竞态窗口。
     - **精确去重键**：
       1. Structured Chat Worker：提取 `resource.endpointIncarnation` 去掉 `"structured:"` 前缀得到 `<orcaSessionId>`，与 `orca agent list` 的 `orcaSessionId`（或 `paneKey.startsWith("structured-agent-session-" + orcaSessionId + ":")`）精确匹配去重；
       2. Terminal Worker：若 `agentTerminalHandle` 在当前活跃集合中已有同 `worktreeId + agent` 处于 `working` 且已通过 `worker-show` / `agent.status.changed` 映射出 `paneKey`，按 `paneKey` 去重；未映射出 `paneKey` 的 `starting` 新终端按 `dispatchId` 独立计 `1`（避免同波连发瞬间漏计并发）。
   - **事件驱动防抖**：订阅 Host API `agent.status.changed`（`agent:read`），收到事件后防抖（如 `250–500ms`）刷新上述 `orca agent list --json` 快照，既获得秒级实时性，又避免对 20+ 工作区轮询扇出 `agents.list({ workspaceId })`。
   - **严禁触碰的 WSL 唤醒源**：绝不可在并发计数或后台轮询路径调用 Host API **`agent.listSessions`**（`history:read` → `aiVault.listSessions` 会扫描 Windows WSL 发行版历史目录）或 `orca agent read <sleeping-wsl-id>`；上述主源 + 补盲源均已源码验证**零 WSL 唤醒**。
   - **远端配对服务器说明**：`orca agent list --json` 的 `hostScope.omittedHostIds` 会列出未纳入的远端主机；若未来需要跨配对节点计数，需按 `omittedHostIds` 分别走 `--environment <id>` 或结合 `worker-list --include-remote`（并处理 `partialHostErrors` 不可达退化，这与 `#92` 迷雾区已规划一致）。

---

## 四、剥离 SkillLens / SkillOpt 后的最小权限与观测面实测校验

一手信源：`plugins/team-agent-router/{orca-plugin.json,src/worker.ts}`、`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`、`app.asar.unpacked/out/main/plugin-host-entry.js`、`app.asar::out/main/chunks/main-lazy-plugins-DITSKV-m.js`、`/tmp/tar-v05-research-sandbox/` 6 组隔离实测。

### 4.1 现状权限逐项审计（v0.4 → v0.5 瘦身对照）

经核对 `plugins/team-agent-router/src/worker.ts` 全部 21 处 `orca.host.call` / `events.on` / `hooks.on` 调用：

| 声明项 | v0.4 现状 | v0.5 剥离 SkillLens/SkillOpt 后 | 对应实际用途与去留依据 |
| --- | --- | --- | --- |
| `history:read` | 有 | **移除** | 仅 `worker.ts:387` `agent.listSessions` 供 SkillLens/SkillOpt Harvester 使用；移除后不仅缩小审批面，也彻底切断 `aiVault.listSessions` 潜在的 WSL 扫描路径。 |
| `contributes.hooks: [{ event: "agent.tool.after" }]` | 有 | **移除** | 仅 `worker.ts:1430` 供 SkillLens 采集 `tar_*` 工具遥测；移除后零 hook 开销、彻底消除与同机其他插件的 hook 链耦合。 |
| `commands: team-router.runSkilloptHarvest` | 有 | **移除** | 仅 SkillLens 诊断入口。 |
| `agent:read` | 有 | **保留（核心必选）** | 绑定 `contributes.events: [{ on: "agent.status.changed" }]` 与 `agents.list`；实时状态变更推送（并发刷新触发 + 面板会话态更新）强依赖。 |
| `workspace:read` | 有 | **保留（必选）** | 绑定 `contributes.events: [{ on: "workspace.changed" }]`（`plugin-host-entry.js @1600` 注册时自动调 `workspace.readContext`）与 `workspace.list`。 |
| `workspace:write` | 有 | **保留（推荐）** | 支撑面板一键跳终端（`terminal.focus`）与切工作区（`workspace.open`）；纯观测不需要，但 TAR 面板焦点跳转依赖它。 |
| `notifications:show` | 有 | **保留（推荐）** | 支撑状态栏点击反馈、备用切换/熔断桌面提醒（状态栏点击丢弃 command 返回值，详见 `orca-1.4.308` 基线）。 |
| `settings:own` | 有 | **保留（必选）** | 声明 `contributes.settings`（`dataDir`、`defaultWorkspaceIsolation`）时 manifest 强制要求。 |
| `execution: "trusted-worker"` | 有 | **保留（必选）** | 支撑 `workspace:write`、无 `action` 自定义命令，以及插件 Worker 内执行只读 CLI（`orca agent list --json`、`orca orchestration worker-list/worker-show/worker-read --json`）与本机面板 Quick Dispatch CLI（`orca agent launch` / `orca worktree create`）。 |
| `agent:launch` / `workspace:create` | 无 | **继续不申请** | 沙箱 `case6` 实测确认：`trusted-worker` 通过子进程调用 `orca` CLI（只读查询与带 `--surface/--model/--effort` 的 Quick Dispatch）**不要求**在 manifest 声明 Host API 的 `agent:launch` 或 `workspace:create`（且 Host API `agent.launch` 本身不支持 `--surface/--model/--effort`）。 |

### 4.2 `/tmp/tar-v05-research-sandbox/` 6 组 `orca plugin validate --json` 实测证据

所有测试均在隔离目录 `/tmp/tar-v05-research-sandbox/` 中对 Orca `1.4.314` 原生 CLI 执行，未触碰 `~/.orca/` 或任何运行中插件/Run：

| 用例名 | 构造条件 | 实测 `exit` 与结果 | 验证结论 |
| --- | --- | --- | --- |
| `case1-slim-v05-minimal` | 移除 `history:read`、`contributes.hooks` 与 SkillOpt 命令；保留 5 项权限（`workspace:read`, `workspace:write`, `agent:read`, `notifications:show`, `settings:own`）+ `events` + `statusBarItems` + `panels` + `mcpServers` + `engines.orca: ">=1.4.314"` | **`exit=0`, `valid: true, errors: []`** | v0.5 瘦身目标 manifest 零报错通过校验，无任何隐藏权限依赖 |
| `case2-dangling-listSessions` | 同 `case1`（无 `history:read`），但 `worker.js` 故意残留 `orca.host.call("agent.listSessions", { limit: 50 })` | **`exit=0`, `valid: true, errors: []`**（无静态报错/告警！） | **重要静态盲区**：`orca plugin validate` **不校验** worker 中对未声明 capability 的 Host API 调用（仅校验 surface 错配）；遗留调用会在运行时抛 `capability_denied` |
| `case3-dangling-hook` | 同 `case1`（无 `contributes.hooks`），但 `worker.js` 故意残留 `orca.hooks.on("agent.tool.after", ...)` | **`exit=0`, `valid: true, errors: []`**（无静态报错/告警！） | **重要静态盲区**：`plugin-host-entry.js @1328` 仅校验 hook 名是否在封闭枚举内，不崩溃也不报错，而是运行时静默不触发；瘦身时须靠单测/静态扫描清零 |
| `case4-agent-read-only-with-ws-event` | 仅保留 `agent:read` + `settings:own`，但 `contributes.events` 仍保留 `workspace.changed` | **`exit=2`, `plugin_invalid`**：`contributes.events[0].on: workspace.changed requires the workspace:read capability` | 实证事件与权限强绑定；若保留 `workspace.changed`，则 `workspace:read` 不可省略 |
| `case5-pure-agent-read-observability` | 仅保留 `agent:read` + `settings:own`，`contributes.events` 仅保留 `agent.status.changed`，panel 内调用 `agents.list({ workspaceId })` 与 `events.subscribe("agent.status.changed")` | **`exit=0`, `valid: true, errors: []`** | 实证纯最小观测面仅需 `agent:read`（+ `settings:own`）即可通过校验并覆盖 panel/worker 实时 Agent 态读取与订阅 |
| `case6-cli-only-dispatch-no-launch-cap` | 同 `case1`（无 `agent:launch`/`workspace:create`），worker 使用 `node:child_process` 调用 `orca agent list --json` 与 `orca orchestration worker-list --json` | **`exit=0`, `valid: true, errors: []`** | 实证 `trusted-worker` 调用只读/受控 CLI 无任何额外 manifest capability 依赖 |

### 4.3 去掉 `contributes.hooks` 后的 Worker 常驻保活与观测完备性确认

1. **Worker 常驻保活不受影响**：`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts:127` 明确契约：*"A plugin with `main` and status bar items has its worker started when it is enabled and kept running while it stays enabled, so a worker can poll and update its items without an event or a hook."* 因 TAR 保留 `main` + `contributes.statusBarItems`（`tar-status`），剥离 `agent.tool.after` 后 Worker 依然在插件启用期常驻保活，持续接收 `agent.status.changed` 事件、维护内存/落盘冷却状态并定时刷新状态栏与面板推送。
2. **三项观测目标完备性结论**：
   - **实时并发计数**：`agent:read`（`agent.status.changed` 触发防抖刷新）+ `trusted-worker` 只读 CLI `orca agent list --json`（主源）+ `orca orchestration worker-list --terminal-state active --json`（补盲源）→ **100% 覆盖且零 WSL 唤醒**。
   - **面板会话态展示**：`agent:read`（`agents.list` / `agent.status.changed`）+ `workspace:read` + `orca agent list --json`（带 `kind`/`agent`/`state`/`worktreeId`/`title`）+ `workspace:write`（`terminal.focus`/`workspace.open` 跳转）→ **100% 覆盖**。
   - **冷却观测与恢复**：`agent.status.changed` 捕获 `outcome === "failure"` 触发按需读取 `orca orchestration worker-read --json` / `orca agent read --json`（提取 Structured Chat `blocks[].failure` 的 `kind` 与 `usageLimit.resetsAt`），再叠加 TAR 自身记录的 Pre-Launch 拒单与本地冷却状态表 → **100% 覆盖，完全不依赖 `history:read` 或 `agent.tool.after`**。
