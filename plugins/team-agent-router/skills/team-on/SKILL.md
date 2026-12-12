---
name: team-on
description: "开启当前工作区或全局的 Team Agent Router 团队模式（支持 /team-on 与 /team-on workspace）。"
---

# 开启团队模式（/team-on）

1. 调用 `tar_session_mode`：
   - `/team-on workspace`：传入 `action: "on"`、`scope: "workspace"` 与当前工作区路径 `workspace`。
   - `/team-on`：默认开启当前工作区（有路径时）或 `scope: "global"`。
2. 简短确认已开启的作用域，以及当前三轨 Orca Agent 路由配置。
3. 若本条消息附带了任务描述，立即按 `team-router` 技能开始规划并派发。
