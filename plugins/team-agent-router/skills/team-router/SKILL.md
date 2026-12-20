---
name: team-router
description: "以编排协调者（Coordinator）身份在 Orca 中规划多角色 Orchestration Run（/team-router）：通过 tar_catalog_search 与 tar_plan_team 获取 Role Persona、三轨与备用链路由、同波并发溢出/串行边、写冲突矩阵、只读 Manifest、物化 --spec-file 与预编译 --retry-of 模板，并遵循 5 步故障转移铁律亲自执行 Orca 原生 orca orchestration 命令。"
---

# Team Agent Router for Orca — 多角色编排顾问与容灾协作技能（/team-router）

`team-agent-router` 是 Orca 原生编排之上的 **Team Advisor（编排顾问层）**。你在当前 **Coordinator Chat / Terminal** 会话中调用它完成角色筛选、三轨/备用链选路、并发配额扣减与安全预检，并**亲自执行** Orca 原生 `orca orchestration` 编排命令。严格遵守以下核心规则：

## 规则 1：只读检索与单次批量 `tar_plan_team` 规划
- 不确定角色键时，先调用 `tar_catalog_search`（只读 CJK BM25F 检索，返回 Role Persona 摘要与推荐四元组 `{ agent, model, effort, workspaceIsolation }`）。
- 需要确认本机实时可用 Agent、模型、Effort 与 Surface 限制时，调用 `tar_config(action="discover")`；需要快速查看实时并发水位与冷却态时，调用 `tar_status(view="routing_health")`。
- 多子任务必须一次性调用 `tar_plan_team(tasks: [...], workspace)`（支持 `1..20` 项），确定性获得：
  - **Kahn 拓扑波次（`waves[]`）**、**写冲突矩阵（`writeConflictMatrix`）** 与 **并发串行边（`concurrencySerializationEdges[]`）**（合成 `--deps` 已写入命令模板，且与用户依赖、写冲突矩阵严格区分）；
  - **每任务生效跳与容灾包（`task.routing` + `task.failover`）**：`task.routing` 与 `orchestrationCommands` 指向实际生效跳（已自动跳过不可用/冷却中/满并发溢出跳），`task.failover` 附带 `routingDecision`、`skipReasons[]`、`concurrencyDeduction` 与最多 3 条预编译 `fallbackCandidates[]`（含 `retryCommand` 与 `new-child` 非 SSH 专用的 `retryRecreateWorktreeCommand`）；
  - **本机只读 Workspace Manifest**：对本机只读任务传入精确 `workspace` 与 `files[]` 时按需注入；非本机工作区（SSH / 配对服务器）按 `environmentCapability` 自动关闭本地 Manifest 扫描并提示 `--on` 远端约束；
  - **已原子物化的 `--spec-file` 路径**（`<dataDir>/plans/<planId>/<taskId>.md`，首行纯标题 + 第 2 行 `<!-- TAR-META: {...} -->` v2 单行 ≤ 1 KiB）；
  - **Surface 保真校验结果（`fidelityAdjustments[]`）** 与顶层 5 行精简 **`orchestrationRecipe.failoverPlaybook`**。

## 规则 2：Coordinator 原生执行 `orca orchestration`（铁律）
- **绝不由插件代调受监管编排动词**：独立插件进程无法声明 Coordinator Chat 身份（`session_caller_chat_not_declarable`），受监管 `Orchestration Run` 必须由当前 Coordinator 会话亲自执行 `orca orchestration run-create`、`task-create`、`worker-start --spec-file <path>` 与 `--retry-of` 等原生命令。
- **按波次并发与写隔离**：
  - 同波无依赖子任务并发拉起；存在用户 `--deps`、高危写冲突或 `concurrencySerializationEdges` 合成 `--deps` 时按顺序分波；只读任务保持 `--worktree current` 零 worktree 开销；
  - 上游波次完成后，仅提炼 3–5 条结论要点与改动路径传递给下游任务。
- **Shell 执行细节**：
  - 环境变量 `ORCA_CLI_COMMAND` 已设置时优先使用它作为 Orca CLI 命令，否则使用 `orca`；
  - 含特殊字符的模型 ID（如 `'glm-5.4[1m]'`）必须保留单引号，避免 shell 展开通配符；
  - 直接传入 `tar_plan_team` 已物化的真实 `--spec-file` 路径，无需手工拼接占位文件。

## 规则 3：Path A 5 步故障转移铁律（Worker 失败/限流/额度耗尽必守）
1. **铁律 1 — 先双源取证，绝不盲判**：
   - 收到 Worker 失败、异常退出或 `escalation` 后，先执行 `orca orchestration worker-show --dispatch <id> --json --full` 核验 `worker.state`、`dispatch.failureCount`、`projection.liveness.verdict` 与 `projection.stage`；
   - 再读取 `orca orchestration worker-read --dispatch <id> --json --limit 10`（或检查 Run Mailbox `escalation` 载荷）提取结构化 `blocks[].failure` / `failureKind` / `resetsAt` / `detail.text`。绝不凭单句错误摘要盲断为 429 或额度耗尽。
2. **铁律 2 — 严守 `uncertain` 禁重禁冷硬边界**：
   - 若命中任何 `uncertain` 态（`worker.state` 为 `starting` / `start_unknown`、回执 `state: "outcome_unknown"`、`agent_session_operation_unknown` / `expired`、`worktreeCreateOutcome: "unknown"`、`liveness.verdict === "unverifiable"`、`failure.kind === "providerRetrying"` 或活体仅现 `stage.modelWait`），**严禁执行 `--retry-of`，严禁调用 `tar_config(action="cooldown_set", ...)`**。须先人工核实或明确 `worker-stop` / `worker-abandon` 确认终结后再决策。
3. **铁律 3 — 区分业务失败与基础设施/额度故障**：
   - `worker_done --outcome failed`（测试未过、代码报错、评审不通过）、`contextFull`、`providerSafetyStopped`、`cancelled` 与 `observation.agentWait`（等待人工授权）属于正常业务或交互结果：**不触发 Agent 冷却，不切备用链**。
4. **铁律 4 — 先上报冷却，再按备用链 `--retry-of`，分清终端清理边界**：
   - 确认为额度耗尽 / 429 / 过载 / 认证或余额异常 / 模型不可用后：
     1. **先上报冷却**：调用 `tar_config(action="cooldown_set", agent, model?, failureKind, detailText?, httpStatus?, resetsAt?, dispatchId, planId?)`，由服务端分类器确定冷却粒度（整 Agent 或单模型）与 TTL 并按 `dispatchId` 幂等去重（若误判为 `uncertain` 或业务失败，服务端将返 `applied: false` 拒收）；
     2. **再按序重试**：选取 `task.failover.fallbackCandidates[]` 中下一健康候选，直接执行预编译的 **`retryCommand`**（同机省略 `--worktree`/`--terminal`/`--spec*` 自动复用 `id:<worktree_id>`，配对机保留 `--on <server>`）；**仅当**收到 `worker_workspace_gone`（`effectsApplied: false`）时，才改用 **`retryRecreateWorktreeCommand`**（`--worktree new-child`，按 `createsWorktree: true` 评估保真）；
     3. **终端清理边界**：自然 `failed` 且 `owned` 的旧终端由 Orca `U0`/`W0` 在 `--retry-of` 时自动异步释放，无需手工抢跑；但若前置执行过 `worker-abandon`、决定放弃继续重试、或失败回执明确提示残留释放，必须显式执行 `orca orchestration worker-release --dispatch <id>`。
5. **铁律 5 — 尊重跨 Agent 3 次 `circuit_broken` 止损与多波次轻量复用**：
   - Orca 的 `failure_count >= 3`（`circuit_broken`）按 **Task 跨 Agent 累加**（更换 `--agent` 不重置；启动失败/崩溃/非停止态 `worker-abandon` 各 `+1`，预检拒单 `effectsApplied: false`、`worker-stop`、`worker_done --outcome failed` 为 `+0`）；
   - 一旦 Task 触发 `circuit_broken`，**严禁**自动调用 `orca orchestration task-create` 新建替代 Task 绕过宿主 3 次熔断保护！Coordinator 必须立即止损、按需执行 `worker-release` 清理残留终端，并向用户汇报已尝试的 Agent 与失败证据（或发起 Decision Gate 等待人工拍板）；
   - 多波次 Run 中，若波次 `k` 触发了新冷却，拉起波次 `k+1` 前先调用轻量 `tar_status(view="routing_health")` 核对实时并发水位与冷却态，直接复用 `tar_plan_team` 已预编译的 `fallbackCandidates[]` 切至健康跳；仅当某任务所有预编译候选全部耗尽时，才重新调用 `tar_plan_team` 重算。

## 规则 4：单角色边界、面板独立会话与只读态势
- 仅需单个角色快速咨询或单 Worker 委派时，优先使用更轻量的 `/team-role`。
- 右侧 **Team Agent Router** 面板的 **Quick Dispatch / Confirm Dispatch** 仅用于本机桌面拉起独立非编排专业会话（非本机工作区硬禁，请始终通过 Coordinator 原生 `orca orchestration` 配合 `--on` 编排）。
- 具体调研、实现、测试与评审交由 Worker 完成，Coordinator 聚焦拆解、冲突把关、故障转移决策、合入与验证；随时调用 `tar_status`（默认 `view="full"` 或轻量 `view="routing_health"`）核对只读态势，必要时可通过 `tar_config(action="cooldown_clear", ...)` 解除已恢复的冷却。
- 本插件的 2 个捆绑技能（`/team-router`、`/team-role`）在激活期自动投影到 `~/.agents/skills/` 及已安装 Agent，无需手工拷贝。
