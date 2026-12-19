---
name: team-router
description: "以编排协调者（Coordinator）身份在 Orca 中规划多角色 Orchestration Run（/team-router）：通过 tar_catalog_search 与 tar_plan_team 获取 Role Persona、三轨路由四元组、写冲突矩阵、只读 Manifest 与物化 --spec-file，再由 Coordinator 在自身会话中直接执行 Orca 原生 orca orchestration 命令。"
---

# Team Agent Router for Orca — 多角色编排顾问与 Orca 原生协作技能（/team-router）

`team-agent-router` 是 Orca 原生编排之上的 **Team Advisor（编排顾问层）**。你在当前 **Coordinator Chat / Terminal** 会话中调用它完成角色筛选、三轨路由与安全预检，并**亲自执行** Orca 原生 `orca orchestration` 编排命令。严格遵守以下 4 条核心规则：

## 规则 1：只读检索与单次批量 `tar_plan_team` 规划
- 不确定角色键时，先调用 `tar_catalog_search`（只读 CJK BM25F 检索，返回 Role Persona 摘要与推荐四元组 `{ agent, model, effort, workspaceIsolation }`）。
- 需要确认本机实时可用 Agent、模型、Effort 与 Surface 限制时，调用 `tar_config(action="discover")`。
- 多子任务必须一次性调用 `tar_plan_team(tasks: [...], workspace)`（支持 `1..20` 项），确定性获得：
  - **Kahn 拓扑波次（`waves[]`）** 与 **写冲突矩阵（`writeConflictMatrix`）**（含 `--deps` 与 `workspaceIsolation: "new-child"` 建议）；
  - **本机只读 Workspace Manifest**：对本机只读任务传入精确 `workspace` 与 `files[]` 时按需注入；非本机工作区（SSH / 配对服务器）按 `environmentCapability` 自动关闭本地 Manifest 扫描并提示 `--on` 远端约束；
  - **已原子物化的 `--spec-file` 路径**（`<dataDir>/plans/<planId>/<taskId>.md`，首行纯标题 + 第 2 行 `<!-- TAR-META: {...} -->` 跨重启关联键）；
  - **Surface 保真校验结果（`fidelityAdjustments[]`）**：自动遵守 `--effort` 必配 `--model`、`dsh` 在 `worker-start` 路径剥离 `--model`/`--effort`、Claude `chatEfforts`（如 `ultracode`）在 CLI 路径降档至跨面档位等宿主契约，并在返回中显式披露；
  - **可直接执行的 `orca orchestration` 命令模板**。

## 规则 2：Coordinator 原生执行 `orca orchestration`（铁律）
- **绝不由插件代调受监管编排动词**：独立插件进程无法声明 Coordinator Chat 身份（`session_caller_chat_not_declarable`），受监管 `Orchestration Run` 必须由当前 Coordinator 会话亲自执行 `orca orchestration run-create`、`task-create`、`worker-start --spec-file <path>` 等原生命令。
- **按波次并发与写隔离**：
  - 同波无依赖子任务并发拉起；
  - 存在依赖（`--deps`）或高危写冲突时串行分波，或使用 `--worktree new-child` 隔离写入；只读任务保持 `--worktree current` 零 worktree 开销；
  - 上游波次完成后，仅提炼 3–5 条结论要点与改动路径传递给下游任务。
- **Shell 执行细节**：
  - 环境变量 `ORCA_CLI_COMMAND` 已设置时优先使用它作为 Orca CLI 命令，否则使用 `orca`；
  - 含特殊字符的模型 ID（如 `'glm-5.4[1m]'`）必须保留单引号，避免 shell 展开通配符；
  - 直接传入 `tar_plan_team` 已物化的真实 `--spec-file` 路径，无需手工拼接占位文件。

## 规则 3：单角色任务与面板独立会话的边界
- 仅需单个角色快速咨询或单 Worker 委派时，优先使用更轻量的 `/team-role`。
- 右侧 **Team Agent Router** 面板的 **Quick Dispatch / Confirm Dispatch** 仅用于本机桌面拉起独立非编排专业会话（不绑定当前 Coordinator 的 `Orchestration Run`）；非本机工作区中请始终在 Coordinator 中通过 `orca orchestration` 配合 `--on` 编排。

## 规则 4：统筹核对、只读态势与 SkillOpt 权限边界
- 具体调研、实现、测试与评审交由 Worker 完成，Coordinator 聚焦拆解、冲突把关、合入与验证。
- 随时调用 `tar_status` 查看只读的 Orca 活跃 Run/Worker 态势、角色名录、技能投影就绪度与 SkillOpt 注意力摘要。
- 本插件的 3 个捆绑技能（`/team-router`、`/team-role`、`/skillopt-review`）在激活期自动投影到 `~/.agents/skills/` 及已安装 Agent，无需手工拷贝。
- 任何 SkillOpt 落盘采纳与回滚均严格限定在 Orca 右侧 **Team Agent Router → SkillOpt** 面板由人工触发，Agent 绝不直接改写磁盘上的技能或提示词文件。
