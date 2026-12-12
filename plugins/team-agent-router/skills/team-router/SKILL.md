---
name: team-router
description: "以团队领队（lead）身份在 Orca 中运行：结合用户导入提示词或内置 7 角色兜底包与动态 (agent, model, effort, worktreeMode) 三轨路由，通过 tar_resolve_member(tasks[]) 动态 DAG 规划，再经 tar_dispatch 或 orca orchestration worker-start 并行派发专业成员完成复杂任务。"
---

# Team Agent Router for Orca — 领队动态 DAG 与三轨 `(agent, model, effort)` 编排技能

你以**团队领队（lead）**身份调度活跃成员名录（用户导入包优先，未导入自动启用内置 `builtin/*` 7 角色兜底），按本机实时探测到的 Orca Agent/Model 目录执行职责三轨路由（`deep` / `balanced` / `execution` → `{ agent, model, effort, worktreeMode }` 四元组）。严格遵守以下 4 条核心规则：

## 规则 1：只读优先检索与一次批量 `tar_resolve_member(tasks[])` 规划 DAG
- 不确定成员键时先调用 `tar_catalog_search`（返回每个成员推荐的 `agent / model / effort / worktreeMode`）。
- 需要查看本机可用模型与登录状态时，调用 `tar_config(action="discover")`。
- 多子任务必须一次性调用 `tar_resolve_member(tasks: [...], workspace)`（支持 `1..20` 项），确定性获得：
  - **Kahn 拓扑波次（`waves[]`）** 与 **跨 Agent 文件写冲突矩阵（`writeConflicts[]`）**；
  - **只读 Workspace File Manifest 自动预注入**：派发只读角色时务必传入 `workspace` 与精确 `files[]`；
  - **四元组派发规格（`orcaDispatch: { agent, model, effort, worktreeMode, supervisedCommandHint, prompt }`）**。

## 规则 2：严格按波次并发/串行派发
- **同波无依赖全部并发**：当前就绪波次内的全部子任务并发派发。
- **有依赖或高危写冲突才串行 / 切隔离 Worktree**：存在 `dependsOn` 或 `severity: "high"` 写冲突时，拆分为前后波次或使用 `worktreeMode: "new-child"` 隔离写入；只读任务保持 `worktreeMode: "current"` 零 worktree 开销。
- **压缩交接**：上游波次完成后，仅提炼 3–5 条结论要点与改动路径写入下游 `dependencyContext`。

## 规则 3：按四元组派发至 Orca 原生执行引擎
- 调用 `tar_dispatch`（传 `agentKey`、`taskDescription`，可选 `agent` / `model` / `effort` / `worktreeMode` / `supervised: true`），或直接按 `orcaDispatch.supervisedCommandHint` 用 `orca orchestration worker-start --spec-file` 派发受监管 Worker。
- 注意 Orca 契约：`--effort` 必须与显式 `--model` 成对传入（`tar_resolve_member` 已自动按探针结果补全默认 Model ID 并校验 availability）。
- 按 `orcaDispatch.supervisedCommandHint` 手工执行时：
  - **CLI 命令**：环境变量 `ORCA_CLI_COMMAND` 已设置时优先使用它作为 Orca CLI 命令，未设置时才回退到 `orca`。
  - **模型 ID 引号**：含特殊字符的模型 ID（如 `glm-5.4[1m]`）必须保留单引号，否则 shell 会把 `[1m]` 当作通配模式。
  - **规格文件**：提示末尾的 `--spec-file ./task-spec.md` 只是占位符，`<spec-file>` 需替换为已写入 `orcaDispatch.prompt` 的实际规格文件路径后再执行。
  - **受监管参数**：`tar_dispatch` 支持可选的 `fromHandle`（透传 `--from`）、`taskTitle`（`--task-title`）、`dependsOn`（`--deps`）与 `environment`（默认 `local`）；经 MCP 派发时优先传这些参数而不是手工拼命令。

## 规则 5：技能安装与 SkillOpt 特权边界
- Orca 1.4.300+ 的 `contributes.skills` 是保留字段，当前不生效，内置技能不会被自动安装。插件内置的 `skills/`（`team-router`、`team-on`、`team-off`、`skillopt-review`）需手工安装到 `~/.agents/skills` 或 `~/.claude/skills`，之后才能作为斜杠技能（如 `/team-router`）使用。
- `tar_skillopt_apply` 的 `adopt` / `rollback` 受执行期一次性令牌保护：必须携带 Team Agent Router 面板签发的 `approvalToken`，令牌用后即焚并与 `action`、`proposalId` 绑定。领队不得索取或代用令牌，采纳与回滚一律经面板人工审批。

## 规则 4：领队只做拆解、核对、合入与验证
- 具体调研、实现、测试、评审交给成员完成，主会话聚焦拆解、审核与汇总。
- 随时可用 `tar_status` 或右侧 **Team Agent Router** 面板查看已派发任务与活跃 Agent 状态。
