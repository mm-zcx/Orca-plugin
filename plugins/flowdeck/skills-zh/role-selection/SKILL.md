---
name: role-selection
description: 部门角色与轨道默认 Agent 的成员 skill 选择入口：按当前任务从本部门成员或「其他」里挑出 0 到几个要加载的成员 skill，每项附一句理由；没有合适的则返回空并照常开工。
disable-model-invocation: true
---

在正式开工前，决定本次任务要加载哪些成员 skill（0 到几个）。

本流程是纯 Markdown 加读取索引，不要求引擎有原生 skill 机制，也不需要额外工具；直接按以下步骤执行即可。

## 按调用方确定候选池

1. **部门角色（`dept/<id>`）**：只看本部门的成员名单（任务说明里的「成员名单」或 `<数据目录>/prompts/departments.json` 中对应部门的 `members`）。
2. **默认 Agent（`builtin/architect`、`builtin/researcher`、`builtin/implementer`）**：只看 `<数据目录>/prompts/departments.json` 里的 `other`（「其他」），且只在任务**明确点名或确实涉及该专长领域**时才选取（例如任务明确涉及飞书集成时加载飞书成员 skill）。
3. 若 `<数据目录>/prompts/departments.json` 不存在或候选池为空，直接返回空列表（`[]`），照常开工。

## 执行步骤

1. 通读当前任务的标题、正文、范围与验收要求。
2. 逐条对照候选成员的 `name` 与 `scope`。
3. 挑出 **0 到几个**真正对当前任务有帮助的成员 skill：
   - 每个选中的成员给出 `key`、`path` 和**一句理由**。
   - 没有合适的就返回空（`[]`），不硬凑，照常开工。
4. 按 `path` 读取（加载）所选成员 skill 的 Markdown 文件，再开始执行任务。
5. **单 Worker 纪律**：你本人就是一个 Worker，不要为了成员 skill 向下派发子 Agent。
6. **回报写明**：最终回报（`worker_done` 或结单摘要）里必须写明本次用了哪些成员 skill；未加载任何成员时也请明确写明。
