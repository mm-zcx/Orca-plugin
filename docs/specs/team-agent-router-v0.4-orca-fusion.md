# Team Agent Router × Orca v0.4.0 深度融合优化实施规格

> **文档状态**：已锁定、可移交实施（2026-12-19，维护者已逐项拍板 `#74`～`#77` 及面板形态/目标版本）
> **目标版本**：`0.4.0`（允许破坏性结构重构，确保 v0.3.0 提示词包、覆写、路由配置与 SkillOpt 活动基线平滑迁移；待日常 Experience Pass 验证稳定后再升 `1.0.0`）
> **目标宿主**：本机桌面 Orca `>=1.4.314`（Host API `1.10` + 本机 `orca` CLI `1.4.314`）
> **范围聚焦**：仅改造 `plugins/team-agent-router`（不改动兄弟插件 `plugins/mattpocock-deck`，严格遵守共存与共享真源边界）
> **上游依据**：
> - 规划地图：[#71 Team Agent Router × Orca 深度融合优化规划地图](https://github.com/mm-zcx/Orca-plugin/issues/71)
> - 一手实测调研：[#72 Orca 1.4.314 原生能力与观测边界](https://github.com/mm-zcx/Orca-plugin/issues/72)、[#73 TAR v0.3.0 六大模块盘点与断层矩阵](https://github.com/mm-zcx/Orca-plugin/issues/73)、[orca-1.4.308-capabilities-and-hooks.md](../research/orca-1.4.308-capabilities-and-hooks.md)
> - 架构决策记录：[ADR-0002](../adr/0002-team-agent-router-thin-enhancement-layer.md)（`#74`）、[ADR-0003](../adr/0003-tar-trigger-and-skill-projection.md)（`#75`）、[ADR-0004](../adr/0004-tar-orca-orchestration-contract.md)（`#76`）、[ADR-0005](../adr/0005-skilllens-skillopt-orca-native-fusion.md)（`#77`，含对 ADR-0003 §4.2 严格隔离修订）
> - 领域词汇表：根目录 [GLOSSARY.md](../../GLOSSARY.md)

---

## 0. 背景与已验证宿主红线

基于 `#72`、`#73` 与 `#4` 的一手实测，本规格直接针对 v0.3.0 的四大结构性断层做第一性原理重置，**严守以下不可违背的宿主事实**：

1. **Coordinator Chat 身份壁垒（`session_caller_chat_not_declarable`）**：独立插件进程（MCP → Worker IPC）代调 `orca orchestration worker-start --from orca_session_id:<chat>` 恒被 Orca 1.4.314 硬拒；省略 `--from` 会在多终端/无终端报错，在恰有 1 个无关终端时更会静默劫持该终端作为 Coordinator。**铁律**：受监管 `Orchestration Run` 一律由 **Coordinator Chat / Terminal** 在自身环境中直接调用 `orca orchestration`，插件永不代调受监管编排动词。
2. **`agent.prompt.before` 永不拦截人工输入**：该 Hook 严格限于 `inputSource === 'programmatic'`，且 `@a/b` 正则误伤 `mattpocock-deck` 派发中的 `@owner/repo`、`@types/node`。**铁律**：彻底退役 Team Mode 开关与 `agent.prompt.before`，改为诚实的显式入口（技能投影斜杠技能 + 面板 Quick/Confirm Dispatch + 用户显式一键 `AGENTS.md` Opt-in）。
3. **Surface 与模型/Effort 非对称约束**：`worker-start` 无 `--surface` 参数；`--effort` 必配 `--model`；`dsh` 仅 Chat 支持 `--model`/`--effort`；Claude `chatEfforts`（如 `ultracode`）在 CLI argv 路径被剥离；Host API 1.10 无 `panels.open` 与纯 Chat 聚焦 API，且 `agent.launch` 存在 4,096 字符截断上限。**铁律**：本机桌面 Quick Dispatch 走受控本机 `orca` CLI（`--focus` + `--surface`），`worker-start` 路径主动剥离/降档并显式上报 `fidelityAdjustments[]`，非本机工作区面板硬禁 Quick Dispatch。
4. **隐私与跨插件完整性红线**：严禁读取私有提供商转录文件（`~/.claude/projects/`、`~/.codex/sessions/`、`agy-sessions/`）或 Orca 私有 SQLite `.db`；严禁向 `~/.agents/skills/<name>/` 写入 `.tar-origin.json` 或改写 `.matt-deck-skills.json` 托管技能与 11 个 Orca 保留技能名；严禁沿符号链接（含 `Managed Symlink`）穿透写盘；状态栏点击禁用 `sidebar.right.toggle` 与 `orca plugin open`。

---

## 1. 第一性原理定位与六大模块重组清单（ADR-0002）

### 1.1 唯一不可替代的四大支柱

`team-agent-router` v0.4.0 严格收敛为 Orca 原生编排之上的 **Team Advisor（编排顾问层）** 与 **Skill Evolution Layer（技能进化层）**：

1. **Role Roster（分层角色名录与 CJK BM25F 检索）**：L0 内置角色 + L1 用户导入包（`link`/`snapshot`）+ L2 全局覆写 + L3 工作区覆写（`.tar/prompts/`）。
2. **Routing Track（三轨动态路由与实时能力探针）**：将角色与分工（`deep`/`balanced`/`execution`）映射到经 `orca agent installed` / `orca agent models` 实时校验的 `(agent, model, effort, Workspace Isolation)` 四元组，显式守住 Surface 边界。
3. **Pre-Dispatch 静态安全与上下文编译**：`Write Conflict Matrix`（写冲突矩阵与 `--deps`/`new-child` 建议）、`Readonly Workspace Manifest`（`.gitignore` 感知、防软链逃逸的只读目录摘要）、`Role Brief` 原子物化（`<dataDir>/plans/<planId>/<taskId>.md`）及可直接执行的 `orca orchestration` 命令模板。
4. **SkillLens + SkillOpt `$0` 进化闭环**：基于 L1 `worker-read` + L2 放宽纯观测 Hook + L3 `history:read` 的官方观测面，运行统一 `SkillLensSessionRecord` 与 `diagnostics.js` P0–P3 分诊，结合后台节流 `$0` 增量扫描、按需 `/skillopt-review` Gate 1–3（AB/BA 双盲评审）、面板人工一键采纳/无损回滚与 30 天 P1 回归看守。

### 1.2 六大模块留 / 融 / 改 / 砍与文件裁剪矩阵

| # | v0.3.0 模块 | 裁决 | v0.4.0 精确动作 |
| --- | --- | --- | --- |
| ① | 角色提示词名录（`prompt-registry.js`, `catalog.js`, `roster-index.js`, `prompts/default/`） | **留 + 修** | 修复 `persistSourcesToConfig` 与 `config.js` 返回结构错位；迁移合并 `prompts/registry.json` ∪ `config.json`；保留 L0–L3 与 CJK BM25F。 |
| ② | 三轨路由与探针（`routing.js`, `orca-catalog.js`, `config.js`, `rules.js`, `rules/runbooks.json`） | **留核 + 砍规则表** | **彻底删除** `rules.js`、`rules/runbooks.json`、`config.selection`；统一隔离字段为 `workspaceIsolation: "current" \| "new-child"`；补齐 `chatEfforts` / `dsh` / `opencode` / `pi` / `antigravity` 实时探针与保真校验。 |
| ③ | 动态 DAG 与上下文（`dag-planner.js`, `brief-builder.js`, `workspace-manifest.js`） | **融 + 改** | 保留写冲突矩阵、环/悬空依赖预检与只读 Manifest；`dag-planner.js` 转型为 Orca `Orchestration Run` 规划编译器；`brief-builder.js` 清除 `领队`/`tar_dispatch` 措辞，输出首行纯标题 + 第 2 行 `<!-- TAR-META: {...} -->` 的标准 `--spec-file`。 |
| ④ | 派发执行器、门控与 MCP（`orca-dispatcher.js`, `prompt-gate.js`, `session-store.js`, `mcp-server.mjs`, `worker.ts`, `skills/`） | **大砍 + 重构** | **彻底删除** `prompt-gate.js`、`session-store.js`、`agent.prompt.before`、`/team-on`、`/team-off`、`tar_dispatch`、`tar_session_mode`、`tar_skillopt_apply`、`approvalToken`、内存 `dispatches[]`；MCP 从 9 工具收敛为 **6 工具**；`orca-dispatcher.js` 瘦身为面板专用本机 Quick/Confirm Dispatch 与只读 `orca orchestration` 查询边界；新增 `skill-projection.js` 与 `/team-role` 技能。 |
| ⑤ | SkillLens & SkillOpt（`skilllens/`, `skillopt/`, `tar-log.js`） | **核心保留并深化** | **彻底删除** `automation-template.js` 与每周定时任务逻辑；重写 `harvester.js` 对齐 `diagnostics.js`（消灭死代码与旧 fallback 循环）；新增 `session-index.json` + `watermark.json` v2 + `coverageReport`；`overlay-manager.js` 严格收紧为 `Q1=B`（全局仅写 `.tar-skills.json` 归属技能、零 `.tar-origin.json` 污染、写后补齐投影）；新增 Worker 节流 `$0` 后台采集与 `SkillOptAttentionSnapshot`。 |
| ⑥ | 右侧面板与状态栏（`panel.tsx`, `orca-plugin.json`） | **升级重构** | 从 `ui: "components"` 升级为宿主贴合 `ui: "html"` 面板（`panel/index.html` + `panel/app.js` + `panel/app.css`，轻量 esbuild 构建）；状态栏替换为单条目 `tar-status`（5 级优先级 + 15s Navigation Intent 300ms ACK 握手）；权限由 9 项净减至 **6 项**。 |

---

## 2. Manifest、最小权限（9 → 6）与 6 工具 MCP 契约

### 2.1 `plugins/team-agent-router/orca-plugin.json` v0.4.0 规格

- **`version`**: `"0.4.0"`
- **`engines.orca`**: `">=1.4.314"`
- **`contributes.panels`**:
  ```json
  [{ "id": "router", "title": "Team Agent Router", "icon": "bot", "entry": "panel/index.html", "ui": "html" }]
  ```
- **`contributes.statusBarItems`**:
  ```json
  [{
    "id": "tar-status",
    "text": "TAR: 就绪",
    "icon": "bot",
    "tone": "neutral",
    "tooltip": "Team Agent Router — 点击定位当前最高优先级视图",
    "alignment": "right",
    "command": "team-router.openStatusTarget"
  }]
  ```
- **`contributes.commands`**:
  1. `team-router.openStatusTarget` — "Team Agent Router: Open Status Target"
  2. `team-router.syncSkills` — "Team Agent Router: Sync Bundled Skills"
  3. `team-router.reloadCatalog` — "Team Agent Router: Reload Role Roster"
  4. `team-router.runSkilloptHarvest` — "Team Agent Router: Run SkillLens $0 Diagnostics"
  *(删除 `team-router.toggleWorkspaceMode`)*
- **`contributes.events`**: `workspace.changed`, `agent.status.changed`（保持 2 项）
- **`contributes.hooks`**: 仅保留 `[{ "event": "agent.tool.after", "onError": "pass" }]`（删除 `agent.prompt.before`）
- **`contributes.settings`**:
  1. `dataDir`（`string`，默认 `""`，统一作为配置、计划物化、日志、SkillOpt 与 `endpointDir` 唯一真源根目录）
  2. `defaultWorkspaceIsolation`（`enum: ["current", "new-child"]`，默认 `"current"`；取代旧 `defaultDispatchMode`，激活迁移时自动将 `"launch" → "current"`、`"worktree" → "new-child"`）
- **`capabilities`（精确 6 项，净减 3 项）**:
  - **保留（5）**：`workspace:read`、`agent:read`、`history:read`（真正消费 `agent.listSessions`）、`notifications:show`、`settings:own`
  - **新增（1）**：`workspace:write`（支持 `terminal.focus` 与 `workspace.open` 切焦）
  - **裁撤（4）**：`workspace:create`、`agent:launch`、`automation:read`、`automation:write`

### 2.2 6 工具 MCP 契约（9 → 6）

| # | MCP 工具名 | 职责与核心约束 |
| --- | --- | --- |
| 1 | `tar_catalog_search` | 只读 CJK BM25F 角色检索，返回 Role Persona 摘要与推荐四元组（`agent`, `model`, `effort`, `workspaceIsolation`）。不计入 SkillLens 执行触发次数。 |
| 2 | `tar_plan_team` | 原 `tar_resolve_member` 重命名。单任务或批量 DAG（`tasks[1..20]`）纯顾问规划器：校验 DAG、计算 `writeConflictMatrix`、本机按需生成 `Readonly Workspace Manifest`、按 `Q3=B` 保真规则产出 `fidelityAdjustments[]`、在 `<dataDir>/plans/<planId>/<taskId>.md`（`0600`，7 天 TTL 懒回收）原子物化 `--spec-file` 并双写 `plan.json` 与 `tar.ndjson`，返回 `environmentCapability` 与可直接执行的 `orca orchestration` 命令模板。绝不调用受监管 `worker-start`。 |
| 3 | `tar_prompt_manage` | 管理 L1/L2/L3 提示词包与覆写（`import`/`list`/`enable`/`disable`/`remove`/`reload`/`read_persona`/`export_override`）；修复 `persistSourcesToConfig`。 |
| 4 | `tar_config` | 读写三轨路由（`deep`/`balanced`/`execution`）、分工/角色覆写、实时 `discover`（`installed` + `models` + `efforts`/`chatEfforts`）与 `auto_recommend`；删除 `config.selection`。 |
| 5 | `tar_status` | 只读健康与上下文快照：基于 Orca 原生 `run-list`/`worker-list`/`agents.list` + Role Roster 计数 + Skill Projection 就绪度 + `SkillOptAttentionSnapshot` + `coverageReport`；删除内存 `dispatches[]` 与废弃 Antigravity 计数。 |
| 6 | `tar_skillopt` | `harvest`（L1+L2+L3 `$0` 诊断并输出 `coverageReport`）、`list`/`get`、`stage_proposal`（校验 Gate 1–3 与所有权护栏）、`reject`、以及并入的只读 **`check_drift`**（检测上游源码漂移与目标文件手改漂移）。严禁写盘采纳或回滚。 |

*(彻底移除 `tar_dispatch`、`tar_session_mode`、`tar_skillopt_apply` 与 `approvalToken`。)*

---

## 3. 触发入口、技能投影与日常心智流（ADR-0003 + ADR-0005 修订）

### 3.1 `Canonical Skill Root` + 4 类 `Skill Projection`

- **共享真源**：`<realHome>/.agents/skills/`（复数 `.agents`）。
- **严格隔离元文件与备份**：
  - TAR 托管清单：`<realHome>/.agents/skills/.tar-skills.json`（`schemaVersion: 1`，记录 `treeSha256`、`pluginVersion`、`ownership: "bundled" | "incubated" | "user-opted-in"`、`evolved?: boolean`、`evolvedSha256?`、`originRef?`、`projections[]`）。
  - TAR 备份根：`<realHome>/.agents/.tar-skill-backups/<YYYYMMDD-HHmmss>/`（`0o700`，原子 `fs.rename`，`EXDEV` 拒绝删除）。
  - 只读识别 `.matt-deck-skills.json`；绝对禁碰 `.orca-skill-digests` / `.orca-skill-backups/`；维护 11 个静态 `ORCA_RESERVED_SKILL_NAMES` ∪ 动态 `orca skills list --json` 硬拒护栏。
- **3 个捆绑技能（全带 `team-*` / `skillopt-*` 前缀，零撞车）**：
  1. `/team-router` — 多角色 **Orchestration Run** 规划（调 `tar_catalog_search` + `tar_plan_team`，由 Coordinator 亲自执行 `orca orchestration`）。
  2. `/team-role` — 单角色轻量咨询或单 Worker 委派（调 `tar_catalog_search` + 单任务 `tar_plan_team`，避免多任务 DAG 仪式感）。
  3. `/skillopt-review` — SkillLens `$0` 诊断、P0–P3 分流、3 维受限改写与 AB/BA Gate 3 暂存提案（已清除所有 `tar_skillopt_apply`/`approvalToken`/Automation 引用）。
- **4 类 Agent 投影矩阵**（经 `orca agent installed --json` 发现）：
  - `claude` / `claude-agent-teams`（按 `groupKey: 'claude'` 去重）→ 相对软链 `../../.agents/skills/<name>`（`CLAUDE_CONFIG_DIR/skills` 或 `~/.claude/skills`）；
  - `antigravity` → 相对软链 `../../../.agents/skills/<name>`（`~/.gemini/config/skills`）；
  - `dsh` / `codex` / `gemini` / `opencode` / `droid` → `reads-canonical`（不建多余软链；对 `dsh` 做 `$DSH_HOME/skills` 只读遮蔽检测）；
  - `hermes` → `manual-config`（面板展示 `~/.hermes/config.yaml` 配置片段）。
- **激活期自动投影与旧技能退场（`Q1=B`）**：
  - `activate()` 异步执行 `syncBundledSkills({ trigger: 'activate', overwriteConflicts: false })`：自动写入缺失/未改动的 3 个捆绑技能并投影；对 `.tar-skills.json` 中标有 `evolved: true` 的技能跳过不回盖；对本地手工改动目录、非托管软链（`symlink-blocked`）及 `.matt-deck-skills.json` 技能一律跳过并上报 `P2` 状态；不发启动桌面通知。
  - 自动退场 `/team-on`、`/team-off`：命中已知 v0.3 哈希或 TAR 归属者原子迁至 `.tar-skill-backups/<ts>/retired-<name>` 并清理 `Managed Symlink`；用户手改版保留并标 `deprecated-modified`。

### 3.2 日常唤起与 `Explicit Rule Opt-in`（`Q2=B`）

- 对话内唤起：`/team-router`（多角色编排）、`/team-role`（单角色快调）、`/skillopt-review`（进化审阅）。
- 面板一键直达：**Quick Dispatch** / **Confirm Dispatch**（仅本机桌面有效，明确标示为独立非编排专业会话）。
- **Explicit Rule Opt-in（`AGENTS.md`）**：面板提供用户手动点击的「写入/更新项目 `AGENTS.md` 团队规则」与「移除规则区块」（RPC `router.rulesOptIn`），仅操作 `<!-- team-agent-router:rules:start v1 -->` … `<!-- team-agent-router:rules:end -->` 幂等标记块，保留周围字节；绝不在激活或切换工作区时静默写入；远端工作区降级为只读复制片段。

### 3.3 状态栏 `tar-status`、Navigation Intent 握手与通知预算（`Q3=A`）

- 单状态栏项 `tar-status` 严格按 5 级优先级渲染：
  - `P0 danger`：`TAR: 回归(N)` → 点击定位 `view: 'skillopt', filter: 'regressions'`
  - `P1 warning`：`TAR: 待审(N)` / `TAR: 漂移(N)` → 点击定位 `view: 'skillopt', filter: 'staged' | 'drift'`
  - `P2 warning`：`TAR: 技能待处理` → 点击定位 `view: 'skills'`
  - `P3 accent`：`TAR: 运行中(N)`（只读自 Orca 活跃 Run/Worker）→ 点击定位 `view: 'status'`
  - `P4 neutral`：`TAR: 就绪` → 点击定位 `view: 'roster'`
- 点击走 **15s `pendingNavigationIntent` + `orca.panels.post('router.navigate', intent)` + 300ms ACK 握手**：面板打开时零通知直达目标视图；未打开时 300ms 后状态栏进入 15s `accent` 引导态并发 1 条短引导通知，打开面板时由 `router.bootstrap` 一次性消费。
- 被动桌面通知严格限流去重：仅对「新增 P1 回归」与「新增 SkillOpt 待审提案」各发 1 次（持久化 `watermark.json.notifiedKeys`），常规刷新、激活同步与本机 Quick Dispatch 零通知打扰。

---

## 4. Orca 原生编排协作契约与 Surface 保真协议（ADR-0004）

### 4.1 标准 `--spec-file` 格式与 `TAR-META` 跨重启关联键

- **第 1 行**：干净单行标题 `# [<Role Name>] <Concise Task Title>`（遵循 Orca 首行作 Task 标题规则）。
- **第 2 行**：单行紧凑 JSON 注释（≤ 1 KiB）：
  `<!-- TAR-META: {"v":1,"planId":"...","planTaskId":"...","roleKey":"...","track":"...","personaSha256":"...","isolation":"current|new-child","writeTools":false,"plannedAgent":"...","plannedModel":"...","plannedEffort":"..."} -->`
- **正文**：Role Persona、Collaboration Guardrails（含只读护栏提示词声明与三句 `worker_done` 结构化汇报要求）、Task Scope、Acceptance Criteria、以及本机只读任务按需注入的 `Readonly Workspace Manifest`。
- **计划留痕双写**：`<dataDir>/plans/<planId>/plan.json`（`0600`）+ `tar.ndjson`（`event: "plan_created"`）。7 天 TTL 懒回收跳过任何仍被 `watermark.json.referencedPlanIds` 或活跃 `origin.json` 引用的计划。

### 4.2 三轨路由 × Surface 保真矩阵（`Q3=B`）

| 约束点 | Path A：`worker-start`（无 `--surface`） | Path B：面板本机 Quick/Confirm Dispatch（`orca agent launch` / `worktree create`） |
| --- | --- | --- |
| 通用 `--effort` | `effort !== 'auto'` 且 `model === 'auto'` 时补齐该 Agent 探针默认模型；`!supportsModel` 则双剥离并记 `fidelityAdjustments[]` | 一致 |
| Claude `chatEfforts`（如 `ultracode`） | **确定性降档**至 `efforts[]` 最高跨面档位（如 `max`/`xhigh`）并记 `fidelityAdjustments[]` | **全保真**：保留并自动补 `--surface chat` |
| `dsh` `--model`/`--effort` | **主动剥离（`Q3=B`）**：移除 `--model` 与 `--effort` 并通过 `fidelityAdjustments[]` 显式告知 | **全保真**：保留并自动补 `--surface chat` |
| `opencode` / `pi` / `antigravity` | `opencode` `new-child` 禁 model、`#variant` 禁 effort；`pi` 校验 `provider/id`；`antigravity` `effortsKnown: false` 省略 `--effort`；所有调整均显式进 `fidelityAdjustments[]` | 一致 |

### 4.3 本机聚焦与非本机硬禁策略（`Q4=B`）

- **本机桌面（`hostKind === 'local'`）**：
  - `current` 走 `orca agent launch --environment local --worktree path:<ws> --agent <id> [--model] [--effort] [--surface] --prompt <brief> --focus --json`（支持至 16 MiB 提示词且 `--focus` 原生聚焦 Chat 与 Terminal）；
  - `new-child` 校验 Git 仓后走 `orca worktree create --environment local --parent-worktree path:<ws> ...` + `terminal.focus` / `workspace.open`；
  - 移除 Host API 降级回退路径；保留 `classifyOrcaDispatchFailure` 绝不对不确定失败自动重试；点击面板活跃会话时 Terminal 调 `terminal.focus`、纯 Chat 调 `workspace.open` 并诚实提示。
- **非本机工作区（`paired-server` / `ssh` / 非原生 `wsl`）**：
  - `tar_plan_team` 禁用 `Readonly Workspace Manifest` 与 L3 本地扫描，`paired-server` 禁止 `--worktree current` 并提示 `--on <server> --repo id:<repoId>`，`ssh` 拒生成 `new-child`/`new-top-level`。
  - **面板 Quick/Confirm Dispatch 直接硬禁（`Q4=B`）**：展示显式降级横幅与本机 Coordinator `--on` 编排指引，不提供半残 Host API 启动。

---

## 5. SkillLens 与 SkillOpt 深度融合架构（ADR-0005）

### 5.1 三层官方 `$0` 观测管道与统一 `SkillLensSessionRecord`（`Q2=A`）

1. **L1 受监管编排主源（全保真）**：增量消费 `orca orchestration worker-list --json`、`run-show`/`task-list`、`worker-read --dispatch <id> --cursor <c> --json` 与 `brief --dispatch <id>`，解析完整 `tool-call`（入参/`exitCode`）与 `tool-result`（输出/`isError`），经第 2 行 `TAR-META` 关联 `plan.json` 并识别 `plannedModel` vs `actualModel` 漂移。
2. **L2 实时零成本 Hook 源**：`agent.status.changed` + 放宽后的只观测 `agent.tool.after`（O(1) 脱敏元数据：`tar_*`、`SKILL.md` 读取经 `classifySkillRead` 区分 `runtime_load` vs `repo_source_audit`、`Skill` 调用、工具报错头 ≤256 字符、重试突发）+ `tar.ndjson` + 持久化 `session-index.json`（500 条 LRU / 30 天 TTL，取代内存 `dispatches[]`）。`tar_plan_team`/`tar_catalog_search` 规划调用永不计入执行成功或触发次数。
3. **L3 会话成本补充源**：激活 `history:read` 消费 `agent.listSessions({ limit: 200 })` 的 `totalTokens`/`messageCount` 喂养 `avgMarginalTokens`、P1 `tokenGrowthRatio` 与 P2 分诊；按需只读 `orca agent list/read --json`（仅在 `orca search --index-status` 启用时可选 `orca search`）。
4. **根治字段断层**：`harvester.js` 输出标准 `SkillLensSessionRecord`（`sessionId`, `lastActivityMs`, `nonNoiseErrorCount`, `infraNoiseCount`, `terminalError`, `retryBurstCount`, `toolCallCount`, `targetObservations[]`）直喂 `diagnostics.js`，删除 `harvester.js:320-485` 残缺循环与硬编码 `'claude'`；`classifyModelTier` 优先按用户三轨配置与探针分级。
5. **诚实覆盖率报告**：所有 `harvest` 输出与面板必带 `coverageReport`（标明 `orchestrationWorkers: full`、`localHookedTools: partial`、`sessionTokenMetadata: partial`、`freeSessionsSummary: summary_only` 及 `explicitBlindSpots`）。

### 5.2 最严格 Skill Overlay 所有权边界（`Q1=B`）

| 资产类型 | 判定规则 | 允许动作 | 强制护栏 |
| --- | --- | --- | --- |
| Orca 保留技能（11+） | 命中静态+动态保留集 | **绝对禁写（连提案阶段即拒）** | 零触盘 |
| `mattpocock-deck` 托管技能 | 见于 `.matt-deck-skills.json` | **仅只读 `patch` 导出** | 绝不改写 `~/.agents/skills/<name>`，100% 保护 Deck `hashTree` |
| 任意软链 / `Managed Symlink` | `lstat` 路径任一段为 symlink | **绝对禁写（`SYMLINK_TRAVERSAL_FORBIDDEN`）** | 禁止穿透软链写盘 |
| `.tar-skills.json` 归属技能 | 声明归属且为实目录 | **全局真源覆写**（`<realHome>/.agents/skills/<name>/SKILL.md`） | 溯源存 `dataDir/skillopt/origins/`（零 `.tar-origin.json`）；`.tar-skills.json` 标 `evolved: true`；写后调 `SkillProjectionService.projectSkillToInstalledAgents` |
| 用户自建未纳管技能 | 非保留/非 Deck/未进 `.tar-skills.json` | **只读 `patch`** 或 **本机工作区实目录覆写**（`<ws>/.agents/skills/<name>`） | 禁止直接改全局，除非用户在面板显式点击「纳入 TAR 技能托管」（校验实目录非保留非 Deck 后写入 `.tar-skills.json`） |
| 角色提示词（L0/L1） | `prompt:<ns>/<slug>` | L2 全局覆写（`dataDir/prompts/overrides/`）或本机 L3 工作区覆写 | 永不修改 `prompts/default/`、`prompts/packs/` 或外部链接源；写后热重载 Role Roster |

### 5.3 去定时化 `$0` 后台监测与 P1 人工一键回滚（`Q3=B`, `Q4=A`）

- **Worker 后台节流 `$0` 采集**：`agent.status.changed` 终态触发（30s 静置延迟 + ≥15 分钟防抖冷却）+ 6 小时定时兜底（单飞锁、每轮上限 20 个新 dispatch 增量 cursor），0 LLM 成本实时捕获 P1 回归、P2 升轨建议与 P3 内容缺陷。
- **P3 按需审查**：发现 P3 缺陷时，面板展示失败证据摘要与 1-Click **「运行 `/skillopt-review` 生成提案」** 按钮（本机走 Quick Dispatch 拉起 `/skillopt-review` 并聚焦；远端提供可复制命令）。
- **审批与 P1 回归回滚（全由面板人工触发）**：
  - `adopt` / `rollback` 仅通过面板内部 RPC `router.skilloptApply` 触发（MCP 无写入口）。
  - 30 天观察窗内同模型有效会话 ≥3 且触发 P1 回归阈值时：立即置顶 `tar-status` `P0 danger` + 发 1 条去重高优通知 + 面板 SkillOpt 页置顶对比卡片（`pre` vs `post` `S_obs` / 失败率 / Token 增幅 / 样本量）与 **「一键无损回滚」** 按钮。
  - 绝不静默自动回滚；若回滚前校验发现目标文件 SHA-256 偏离 `origin.candidateSha256`（`TARGET_MODIFIED_SINCE_ADOPT`），阻断并展示 Diff，需二次确认 **「强制回滚（覆盖手工修改）」**（`force: true`）。

---

## 6. 宿主贴合 `ui: "html"` 面板架构与轻量构建规范

### 6.1 技术栈与构建边界

- **面板目录结构**（位于 `plugins/team-agent-router/` 内，不引入重型框架，复用仓内已安装的 `esbuild` 与 React/Preact 或原生轻量 Preact/React）：
  - 源码：`plugins/team-agent-router/src/panel-web/`（`index.tsx`、`styles.css`、`views/{RosterView,RoutingView,SkillOptView,SkillsView,StatusView}.tsx`、`components/{DiffViewer,ConfirmDispatchDrawer,CoverageBanner}.tsx`）
  - 构建脚本：`plugins/team-agent-router/scripts/build-panel.mjs`（esbuild 打包至 `plugins/team-agent-router/panel/index.html`、`panel/app.js`、`panel/app.css`，内含 `node --check` 与产物大小预算检查）
  - 根 `package.json` 新增脚本：`"build:tar": "node plugins/team-agent-router/scripts/build-panel.mjs"`，与 `test:tar` / `check` / `validate` 无缝串联。
- **宿主贴合（UI Fit）规范**：
  - 全量消费 Orca 宿主注入的语义 CSS 变量（背景、面板层、边框、文字层级、accent/warning/danger/success 语义色、字体与 4px 栅格间距），自动适配明/暗主题与 320px～480px 窄右侧栏，无硬编码浅色/深色背景或外部 CDN 资源。
  - 状态区诚实区分「加载中 / 空态 / 远端降级态 / 报错态」（信得过原则），绝不把失败显示为空态。

### 6.2 五大核心视图与内部 Worker RPC 契约

| 视图 Key（对齐 `router.navigate`） | 核心功能 | 关键交互与护栏 |
| --- | --- | --- |
| `roster`（默认） | **Role Roster & Quick/Confirm Dispatch** | CJK 实时搜索、按分层（L0/L1/L2/L3）与命名空间筛选、角色详情预览、L1 提示词源导入/启停/移除；本机 1-Click **Quick Dispatch** 与 **Confirm Dispatch** 抽屉（可改提示词/Agent/Model/Effort/Surface/Isolation）；非本机显示 `Q4=B` 显式降级横幅并硬禁派发按钮。 |
| `routing` | **三轨路由与实时能力探针** | `deep` / `balanced` / `execution` 三轨配置、分工与角色级覆写、一键探测 `orca agent installed/models`、标注 `chatEfforts` 与 `dsh` Chat-only 限制、一键「智能推荐三轨」。 |
| `skillopt` | **SkillOpt 审批、Diff 与 P1 回归工作台** | ① 顶部置顶 **P1 回归对比卡片**（一键回滚 / `TARGET_MODIFIED_SINCE_ADOPT` 二次强制回滚）；② **待审提案列表**（彩色 Unified Diff、Gate 1–3 三维分与 AB/BA 评审详情、所有权落盘目标标签、一键采纳 / 驳回）；③ **P2 升轨建议与 P3 缺陷卡片**（1-Click 拉起 `/skillopt-review`）；④ **观测覆盖率与盲区徽章**（`coverageReport`）+ 立即 `$0` 诊断按钮 + 一次性旧版 `skillopt-weekly` 清理提示条。 |
| `skills` | **技能投影与 `AGENTS.md` Opt-in** | 展示 3 个捆绑技能与已纳管技能在 4 类 Agent 的投影状态（`synced` / `reads-canonical` / `manual-config` / `conflict` / `symlink-blocked`）、一键重新同步与冲突备份覆写、显式「纳入 TAR 技能托管」入口、退场旧技能 `/team-on`\|`/team-off` 提示、以及当前本机工作区 `AGENTS.md` 团队规则「一键写入/更新 / 移除 / 复制片段」卡片。 |
| `status` | **只读编排态势与设置** | 基于 Orca 原生 `run-list`/`worker-list`/`agents.list` 展示当前工作区活跃 `Orchestration Run`、Workers 与独立会话（点击 Terminal 调 `terminal.focus`，点击纯 Chat 调 `workspace.open` 并附诚实提示）；查看 `dataDir`、迁移状态与插件健康诊断。 |

**面板 ↔ Worker 内部 RPC 列表（严禁暴露给 MCP）**：
- `router.bootstrap`（返回全量初始快照 + 消费 15s `pendingNavigationIntent`）
- `router.intent.ack`（300ms 导航握手回执）
- `router.roster.*`（搜索、详情、源导入/启停/删除、重载）
- `router.routing.*`（读写三轨/覆写、实时探针、自动推荐）
- `router.quickDispatch`（本机 CLI `--focus` 启动单会话 + 写 `tar.ndjson` + `session-index.json`）
- `router.focusSession`（`terminal.focus` / `workspace.open`）
- `router.skilloptHarvest` / `router.skilloptApply`（`adopt` / `rollback` / `reject` / `adoptOwnership`）
- `router.skillsSync` / `router.rulesOptIn`（`status` / `write` / `remove`）
- `router.statusRefresh` / `router.dismissMigrationNotice`

---

## 7. v0.3.0 → v0.4.0 平滑数据迁移运行手册

升级至 `0.4.0` 后，在 `activate()` 幂等执行一次性版本迁移（写入 `<dataDir>/migration-state.json`，记录 `schemaVersion: 4` 与迁移审计日志，失败不丢源数据）：

| 优先级 | 迁移对象 | v0.3.0 现状问题 | v0.4.0 确定性迁移步骤 |
| --- | --- | --- | --- |
| **P0** | 已导入提示词源（`prompts/registry.json` + `config.json`） | `persistSourcesToConfig` Bug 致导入源仅在 `registry.json` 不在 `config.json` | 取 `prompts/registry.json` ∪ `config.json` 并集回写 `config.json`；保留 `prompts/packs/`、`prompts/overrides/` 与 `<ws>/.tar/prompts/` 原样不动；若自定义 `dataDir` 发生路径变迁则同步重写 `snapshotDir`。 |
| **P0** | 遗留 `.tar-origin.json` 伴生文件 | v0.3 落在 `~/.agents/skills/<name>/.tar-origin.json` 破坏 `mattpocock-deck` `hashTree` | 扫描 `~/.agents/skills/*/.tar-origin.json` 与当前工作区 `.agents/skills/*/.tar-origin.json`：核验并复制规范副本至 `<dataDir>/skillopt/origins/<runId>/<proposalId>/origin.json`（清空 `metadataPath`），随后原子移除技能目录内残余 `.tar-origin.json`。 |
| **P0** | 活跃 `skillopt/origins/` 与 `skillopt/backups/` | 需保障已采纳覆盖可继续 30 天回归监测与无损回滚 | 完整保留；若存在活跃 `origin.json` 指向 TAR 捆绑技能，在 `.tar-skills.json` 自动标记 `evolved: true` 防止激活投影覆盖用户已进化版本。 |
| **P1** | 旧版捆绑技能 `/team-on`、`/team-off` | 已退役，残留会误导用户 | 匹配已知 v0.3 哈希或 TAR 归属时原子备份至 `~/.agents/.tar-skill-backups/<ts>/retired-<name>` 并移除 `Managed Symlink`；用户手改版保留并提示。 |
| **P1** | `config.json` 与 Settings 升级 | 含已删除的 `selection`、`defaultDispatchMode` | 删除废弃 `selection` 字段；映射 `defaultDispatchMode`: `"launch" → "current"`, `"worktree" → "new-child"` 到 `defaultWorkspaceIsolation`；统一自定义 `dataDir` 与 `endpointDir` 指针。 |
| **P2** | `sessions.json`、`watermark.json`、`tar.ndjson` | `sessions.json` 已废弃；`watermark.json` 缺新字段 | `sessions.json` 重命名归档为 `sessions.v03.bak.json`；`watermark.json` 升级至 `schemaVersion: 2`；`tar.ndjson` 读取器向后兼容 v0.3 行并忽略废弃 Antigravity 事件。 |
| **P2** | 既有 `team-agent-router:skillopt-weekly:*` 定时任务 | 裁撤 `automation:read/write` 后插件无法自删 | 在面板 SkillOpt 页顶部展示一次性可关闭升级横幅，指引老用户前往 Orca Settings → Automations 停用或删除旧每周任务。 |

---

## 8. 实施票拆分与 DAG 波次规划

本规格拆分为 **6 张独立、可验证的垂直切片实施票**（分 3 个 DAG 波次，可直接以 Orca 原生编排并行推进）：

### Wave 1（基础契约、配置迁移与技能投影 — 2 路并发）
- **T1：Manifest 权限收敛（9→6）、v0.3→v0.4 数据迁移与基础清理**
  - 更新 `orca-plugin.json`（`0.4.0`、6 权限、1 Hook、`tar-status`、`ui: "html"`、`engines.orca >= 1.4.314`）；删除 `prompt-gate.js`、`session-store.js`、`rules.js`、`rules/runbooks.json`、`automation-template.js`；修复 `persistSourcesToConfig`；实现 `migration.js` 全量 P0–P2 迁移与单元测试。
- **T2：共享技能投影服务、3 个捆绑技能与 `AGENTS.md` Opt-in 引擎**
  - 实现 `skill-projection.js`（`~/.agents/skills/`、`.tar-skills.json`、`.tar-skill-backups/`、11 保留名硬拒、4 类投影、激活自动投影与 `/team-on`/`/team-off` 备份退场）；新增 `/team-role`、重写 `/team-router` 与 `/skillopt-review`；实现 `rules-opt-in.js` 幂等标记区块读写与单测。

### Wave 2（纯顾问编排协议 + SkillLens/SkillOpt 深度融合 — 2 路并发，依赖 T1 + T2）
- **T3：`tar_plan_team` 纯顾问契约、6 工具 MCP 重构与本机 Quick Dispatch / 保真校验**
  - 重构 `mcp-server.mjs`（9→6 工具，移除 `tar_dispatch`/`tar_session_mode`/`tar_skillopt_apply`）；升级 `routing.js`、`orca-catalog.js`、`dag-planner.js`、`brief-builder.js` 实现 `<dataDir>/plans/` `0600` 物化、第 2 行 `TAR-META`、`Q3=B` 保真剥离/降档、`environmentCapability` 4 级分类、本机 CLI `--focus` Quick Dispatch 与 `Q4=B` 非本机硬禁，补齐单测。
- **T4：SkillLens 三层 `$0` 官方观测管道、统一 Schema、严格 `Q1=B` Overlay 与后台节流扫描**
  - 重写 `harvester.js` 对齐 `diagnostics.js`（L1 `worker-read` + L2 放宽 `agent.tool.after`/`agent.status.changed` + L3 `agent.listSessions`/`orca agent read`、`SkillLensSessionRecord`、`watermark.json` v2、`session-index.json`、`coverageReport`）；重构 `overlay-manager.js` 实现 `Q1=B` 严格隔离、零 `.tar-origin.json`、写后调 `SkillProjectionService`、P1 30 天回归检测与无损/强制回滚；在 `worker.ts` 接入节流 `$0` 后台采集与 `SkillOptAttentionSnapshot` + `tar-status` 5 级状态机 + 300ms Navigation Intent 握手。

### Wave 3（宿主贴合 HTML 面板 + 端到端集成验收与编译安装 — 依赖 T3 + T4）
- **T5：宿主贴合 `ui: "html"` 面板与 esbuild 轻量构建管线**
  - 搭建 `plugins/team-agent-router/scripts/build-panel.mjs` 与 `src/panel-web/` 五大视图（`roster` / `routing` / `skillopt` / `skills` / `status`），实现彩色 Unified Diff、P1 回归对比与一键/二次回滚、Confirm Dispatch 抽屉、技能托管与 `AGENTS.md` Opt-in 卡片、`router.navigate` 300ms ACK 握手与明暗主题宿主贴合；在根 `package.json` 接入 `build:tar`。
- **T6：端到端验收测试、静态校验、本机编译安装与 Experience Pass 冒烟**
  - 全量跑通 `npm run build:tar`、`npm run test:tar`、`npm run check`、`npm run validate`；验证 `mattpocock-deck` 共存与 `skills:verify` 零冲突；更新本机 Orca dev 插件安装并完成 §9 核心场景冒烟核验。

---

## 9. 核心场景验收矩阵与发布门槛

### 9.1 自动化硬门槛（全绿方可结单）

- `npm run build:tar`：零错误产出 `plugins/team-agent-router/panel/{index.html,app.js,app.css}` 并通过 `node --check`。
- `npm run test:tar`（`orca plugin test plugins/team-agent-router`）：全部新增与迁移单测全绿（覆盖迁移合并、`skill-projection`、`rules-opt-in`、`tar_plan_team` 物化与 `Q3=B`/`Q4=B`、`harvester`↔`diagnostics` 1:1 联调、`overlay-manager` `Q1=B` 隔离与回滚、状态栏 5 级优先级与 300ms ACK）。
- `npm run check`（`orca plugin check plugins/team-agent-router`）与 `npm run validate` 全绿。
- `npm run skills:verify`（验证 `mattpocock-deck` 托管技能哈希树在 TAR 激活自动投影与 SkillOpt 演进后 100% 完好）。

### 9.2 核心体验验收场景（8 项必测）

| # | 验收场景 | 通过标准 |
| --- | --- | --- |
| A1 | **开箱即用技能发现** | 重启/重载插件后，无需手工拷贝，Claude 与 Antigravity 自动出现指向 `~/.agents/skills/` 的 `/team-router`、`/team-role`、`/skillopt-review` `Managed Symlink`，旧 `/team-on`/`/team-off` 原子退场备份，且 `mattpocock-deck` 27 个技能 `hashTree` 零变动。 |
| A2 | **Coordinator 原生编排闭环** | 在 Coordinator Chat 中执行 `/team-router` → 调 `tar_plan_team` → 获得 `<dataDir>/plans/.../*.md` 与 `orca orchestration` 命令 → Coordinator 自行 `run-create`/`task-create`/`worker-start` → Worker 完成后 `worker_done` 正常自动唤醒原 Coordinator Chat（零 `session_caller_chat_not_declarable` 与终端劫持）。 |
| A3 | **三轨 × Surface 保真（`Q3=B`）** | `tar_plan_team` 对 `dsh` 自动剥离 `--model`/`--effort`、对 Claude `ultracode` 降档并均在 `fidelityAdjustments[]` 显式告知；本机面板 Quick Dispatch 选 `dsh` 或 Claude `ultracode` 时自动补 `--surface chat --focus` 全保真启动并切焦。 |
| A4 | **非本机工作区诚实降级（`Q4=B`）** | 切换到 SSH / 配对服务器工作区时，面板硬禁 Quick/Confirm Dispatch 并展示显式降级横幅与 `--on` 指引；`tar_plan_team` 不注入 Readonly Manifest、不生成非法远端参数。 |
| A5 | **SkillLens `$0` 真实观测闭环** | 跑完 1 次受监管 Worker 后，无需人工干预，后台 `$0` harvest 通过 `worker-read --json` + `TAR-META` 准确关联角色与工具失败证据（非空 `targetObservations`），且 UI 清晰展示 `coverageReport` 与显式盲区。 |
| A6 | **SkillOpt 严格隔离与一键采纳/回滚（`Q1=B`, `Q4=A`）** | 对 `.matt-deck-skills.json` 技能或未纳管全局技能仅允许只读 `patch`；对 `.tar-skills.json` 归属技能在面板审阅 Unified Diff 一键采纳后自动标 `evolved`、无 `.tar-origin.json` 残留、自动补齐投影；模拟 P1 回归后 `tar-status` 置顶 `P0 danger` + 1 条去重通知，点击面板「一键无损回滚」原子恢复（手改后触发二次强制确认）。 |
| A7 | **状态栏与 `AGENTS.md` Opt-in** | `tar-status` 按 P0–P4 诚实展示；面板开启时点击 300ms 内无通知直达目标视图；面板关闭时点击进入 15s 引导态并发 1 条提示，打开面板即刻落到目标视图；面板一键写入/移除项目 `AGENTS.md` 幂等不伤用户原内容。 |
| A8 | **v0.3.0 平滑升级迁移** | 预置含 `registry.json` 孤儿导入源、残留 `.tar-origin.json`、`sessions.json` 与 `defaultDispatchMode: "worktree"` 的 v0.3 数据目录，激活 v0.4.0 后零报错完成全部 P0–P2 迁移并保留用户全部提示词包与回滚能力。 |
