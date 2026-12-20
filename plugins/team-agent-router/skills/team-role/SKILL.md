---
name: team-role
description: "单角色快速咨询或单 Worker 轻量委派（/team-role）：调用 tar_catalog_search 匹配专业 Role Persona，按需直接在当前对话内以该角色视角回答，或通过单任务 tar_plan_team 编译 --spec-file 与预编译 --retry-of 备用模板后，遵循 5 步故障转移铁律由当前会话亲自执行 orca orchestration 派发单个受监管 Worker。"
---

# Team Agent Router for Orca — 单角色快调、轻量委派与容灾铁律（/team-role）

当任务只需要**一位专业角色**（例如代码评审、架构建议、调试定位、测试设计或文档润色），无需启动多角色 DAG 编排仪式时，使用本技能按最小路径完成协作。

## 规则 1：用 `tar_catalog_search` 快速定位角色
- 根据用户意图或显式角色名调用 `tar_catalog_search`（只读 CJK BM25F 检索），获取最匹配的 Role Persona 摘要与推荐四元组（`agent`, `model`, `effort`, `workspaceIsolation`）。
- 如需查看本机实时探测到的可用 Agent / Model / Effort，调用 `tar_config(action="discover")`；如需查看当前并发水位与冷却状态，调用 `tar_status(view="routing_health")`。

## 规则 2：二选一执行路径（会话内快咨 vs 单 Worker 委派）

### 路径 A：轻量会话内咨询（零额外 Worker 开销）
- 当用户只需要单轮评审、分析、方案对比或建议时：
  1. 调用 `tar_prompt_manage(action="read_persona", key="<roleKey>")` 读取完整角色提示词；
  2. 直接在当前对话中严格按照该角色的方法论、检查清单与输出约定完成回答。

### 路径 B：单任务受监管 Worker 委派（Coordinator 原生执行）
- 当用户需要独立执行代码改动、专项排查或跨模型/跨 Agent 复核时：
  1. 调用 **单任务模式** 的 `tar_plan_team(tasks=[{ ... }], workspace="<workspacePath>")`（或单任务参数），获取：
     - 原子物化的 `--spec-file` 路径（`<dataDir>/plans/<planId>/<taskId>.md`，首行干净标题 + 第 2 行 `<!-- TAR-META: {...} -->` v2 单行 ≤ 1 KiB）；
     - 本机只读任务按需生成的 `Readonly Workspace Manifest`（非本机工作区自动禁用）；
     - 经并发水位、双粒度冷却与 Surface 保真校验后的实际生效跳 `task.routing`、`fidelityAdjustments[]` 与紧凑 `task.failover`（含最多 3 条预编译 `fallbackCandidates[].retryCommand` / `retryRecreateWorktreeCommand`）；
     - 可直接执行的 `orca orchestration` 命令模板与顶层 5 行 `orchestrationRecipe.failoverPlaybook`。
  2. **由当前 Coordinator 会话亲自执行** `orca orchestration`（`run-create` / `task-create` / `worker-start --spec-file <path>`），绝不由插件代调受监管编排动词，确保 `worker_done` 正常唤醒原会话。
  3. 环境变量 `ORCA_CLI_COMMAND` 已设置时优先使用它作为 Orca CLI 命令；含特殊字符的模型 ID（如 `'glm-5.4[1m]'`）保留单引号。

## 规则 3：单 Worker 5 步故障转移铁律（遇失败/限流/额度耗尽必守）
1. **铁律 1 — 先双源取证，绝不盲判**：先执行 `orca orchestration worker-show --dispatch <id> --json --full` 与 `orca orchestration worker-read --dispatch <id> --json --limit 10`（或查 Run Mailbox `escalation`）提取结构化 `blocks[].failure` / `failureKind` / `resetsAt` / `detail.text`。
2. **铁律 2 — `uncertain` 禁重禁冷**：若命中 `starting` / `start_unknown` / `outcome_unknown` / `agent_session_operation_unknown` / `worktreeCreateOutcome: "unknown"` / `unverifiable` / `providerRetrying` / `modelWait`，**严禁执行 `--retry-of`，严禁调用 `tar_config(action="cooldown_set", ...)`**。
3. **铁律 3 — 业务失败不切不冷**：`worker_done --outcome failed`、`contextFull`、`providerSafetyStopped`、`cancelled` 与 `observation.agentWait` 属于正常业务或等待人工授权，不写冷却、不切备用链。
4. **铁律 4 — 先报冷却再 `--retry-of`，分清清理边界**：确认额度/429/模型不可用/认证余额异常后，先调 `tar_config(action="cooldown_set", agent, model?, failureKind, detailText?, httpStatus?, resetsAt?, dispatchId)`，再执行 `task.failover.fallbackCandidates[]` 中预编译的 `retryCommand`（同机省 `--worktree` 复用 `id:<worktree_id>`，配对机保留 `--on <server>`；仅当报 `worker_workspace_gone` 且 `effectsApplied: false` 时才改用 `retryRecreateWorktreeCommand`）。自然 `failed` 且 `owned` 终端由 Orca `U0`/`W0` 异步释放；若经 `worker-abandon`、放弃重试或回执提示残留，须显式执行 `orca orchestration worker-release --dispatch <id>`。
5. **铁律 5 — 尊重跨 Agent 3 次 `circuit_broken` 止损**：`failure_count >= 3` 按 Task 跨 Agent 累加（更换 `--agent` 不重置）；一旦触发 `circuit_broken`，**严禁**自动调用 `orca orchestration task-create` 新建替代 Task 绕过，须立即止损（按需 `worker-release`）并向用户升级或发起 Decision Gate；后续重试或切任务前可调用轻量 `tar_status(view="routing_health")` 核对健康水位。

## 规则 4：多角色升级与只读态势
- 若任务演变为需要多角色并行协作或存在跨文件写冲突，请切换至 `/team-router` 使用批量 `tar_plan_team(tasks[1..20])` 规划波次。
- 随时可调用 `tar_status`（`view="full"` 或轻量 `view="routing_health"`）查看当前工作区活跃 `Orchestration Run`、Worker 态势、并发水位与冷却状态。
