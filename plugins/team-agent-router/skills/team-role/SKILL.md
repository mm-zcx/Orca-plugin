---
name: team-role
description: "单角色快速咨询或单 Worker 轻量委派（/team-role）：调用 tar_catalog_search 匹配专业 Role Persona，按需直接在当前对话内以该角色视角回答，或通过单任务 tar_plan_team 编译 --spec-file 后由当前会话直接执行 orca orchestration 派发单个受监管 Worker。"
---

# Team Agent Router for Orca — 单角色快调与轻量委派（/team-role）

当任务只需要**一位专业角色**（例如代码评审、架构建议、调试定位、测试设计或文档润色），无需启动多角色 DAG 编排仪式时，使用本技能按最小路径完成协作。

## 规则 1：用 `tar_catalog_search` 快速定位角色
- 根据用户意图或显式角色名调用 `tar_catalog_search`（只读 CJK BM25F 检索，不计入执行触发次数），获取最匹配的 Role Persona 摘要与推荐四元组（`agent`, `model`, `effort`, `workspaceIsolation`）。
- 如需查看本机实时探测到的可用 Agent / Model / Effort，可只读调用 `tar_config(action="discover")`。

## 规则 2：二选一执行路径（会话内快咨 vs 单 Worker 委派）

### 路径 A：轻量会话内咨询（零额外 Worker 开销）
- 当用户只需要单轮评审、分析、方案对比或建议时：
  1. 调用 `tar_prompt_manage(action="read_persona", key="<roleKey>")` 读取完整角色提示词；
  2. 直接在当前对话中严格按照该角色的方法论、检查清单与输出约定完成回答。

### 路径 B：单任务受监管 Worker 委派（Coordinator 原生执行）
- 当用户需要独立执行代码改动、专项排查或跨模型/跨 Agent 复核时：
  1. 调用 **单任务模式** 的 `tar_plan_team(tasks=[{ ... }], workspace="<workspacePath>")`（`tasks` 仅包含 1 项），获取：
     - 原子物化的 `--spec-file` 路径（`<dataDir>/plans/<planId>/<taskId>.md`，首行干净标题 + 第 2 行 `<!-- TAR-META: {...} -->`）；
     - 本机只读任务按需生成的 `Readonly Workspace Manifest`（非本机工作区自动禁用）；
     - 经 Surface 保真校验后的推荐四元组与 `fidelityAdjustments[]`（如 `dsh` 剥离 `--model`/`--effort`、Claude `chatEfforts` 降档说明）；
     - 可直接执行的 `orca orchestration` 命令模板。
  2. **由当前 Coordinator 会话亲自执行** `orca orchestration`（`run-create` / `task-create` / `worker-start --spec-file <path>`），绝不由插件代调受监管编排动词，确保 `worker_done` 正常唤醒原会话。
  3. 环境变量 `ORCA_CLI_COMMAND` 已设置时优先使用它作为 Orca CLI 命令；含特殊字符的模型 ID（如 `'glm-5.4[1m]'`）保留单引号。

## 规则 3：多角色升级与只读态势
- 若任务演变为需要多角色并行协作或存在跨文件写冲突，请切换至 `/team-router` 使用批量 `tar_plan_team(tasks[1..20])` 规划波次。
- 随时可调用 `tar_status` 查看当前工作区活跃 `Orchestration Run` 与 Worker 只读态势。
