---
name: team-off
description: "关闭当前工作区或全局的 Team Agent Router 团队模式。"
---

# 关闭团队模式（/team-off）

1. 调用 `tar_session_mode(action="off", scope="workspace", workspace=...)`（或 `scope="global"`）。
2. 简短确认已退出团队模式，恢复常规单 Agent 对话（仍可随时用 `@builtin/<slug>` 单轮点名）。
