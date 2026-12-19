# Team Agent Router v0.3.0 六大模块盘点、Orca 原生重叠断层与 SkillOpt 根因调研报告

- **研究工单**：`mm-zcx/Orca-plugin#73`（父规划地图 `#71`：Team Agent Router × Orca 深度融合优化规划地图）
- **调研日期**：2026-12-19
- **代码基线**：`mm-zcx/Orca-plugin` `1e76520`（`plugins/team-agent-router` `v0.3.0`）
- **一手信源清单**：
  1. `plugins/team-agent-router/` 全量 47 个文件（共计 20,330 行，含 `orca-plugin.json`、`src/worker.ts`、`src/panel.tsx`、`src/protocol.ts`、`src/mcp/mcp-server.mjs`、`src/core/**`、`prompts/default/*.md`、`rules/runbooks.json`、`skills/*/SKILL.md` 及测试文件）
  2. 仓内已实测的 Orca Host API 1.10 基线：`docs/research/orca-1.4.308-capabilities-and-hooks.md`
  3. 仓内已实测的 Orca 1.4.314 共享技能模式与多 Agent 目录规范：`docs/research/agent-skills/orca-shared-skills.md`
  4. 兄弟插件技能投影一手实现：`plugins/mattpocock-deck/src/skill-installer.ts`
  5. 仓库术语真源：`GLOSSARY.md`

---

## 核心摘要（面向父地图 #71 第一性原理裁决）

1. **体量重心严重偏向「旧宿主遗留逻辑 + 离线防护墙」，而非 Orca 原生闭环**：
   - `plugins/team-agent-router` 生产源码共 **16,790 行**（加清单/规则/提示词/技能共 17,285 行，含测试共 47 文件 20,330 行），其中 `prompt-registry.js`（2,430 行）、`panel.tsx`（1,643 行）、`overlay-manager.js`（1,527 行）、`router-service.js`（1,219 行）、`diagnostics.js`（1,208 行）五大文件合计 8,027 行，占生产源码的 **47.8%**。
   - 清单声明了 **9 项 capabilities**，但 `history:read`（仅取数组 `.length`）与 `automation:read`（`router.automations(list)` 无调用方）处于**纯闲置/浪费状态**；反而关键切焦能力 `workspace:write` 缺失，导致 `router.focusTerminal` 硬编码报错、面板活跃列表沦为静态只读表。
2. **存在 5 处源码级静默失效断层，直接拉垮日常体感**：
   - **人工输入永不触发门控**：`agent.prompt.before` 仅拦截程序化输入，永不拦截人类终端键入（`orca-1.4.308-capabilities-and-hooks.md` §3.1），“Team Mode ON” 对日常终端对话完全无效；
   - **派发默认脱管**：`dispatchMember` 默认 `supervised: false`（`router-service.js:645`）且面板未暴露开关，所有派发退化为裸 `agent launch / worktree create`，丢失 Orca 原生 Orchestration Run 结果回传与 Decision Gate；
   - **导入提示词源不落 `config.json`**：`prompt-registry.js:1215-1225` 误按旧 `{ config } / { ok, config }` 契约调用 `loadConfig` / `mergeConfigPatch`，导致 `saveConfig` 永不执行，面板“已接入外部源”列表恒为空；
   - **`rule-table` / `fixed-default` 选人完全死路径**：`router-service.js:371-379` 调 `selectMember` 时未将 `mode/fallback/defaultAgent` 包入 `selection` 对象，与 `rules.js:228-235` 契约错位，导致 `rules/runbooks.json` 永不生效；
   - **“全局默认开启”开关点击即弹回**：`panel.tsx:839` 绑定 `sessionStore.defaultEnabled`（恒为 `false`），而 `setSessionMode`（`session-store.js:322-327`）只写 `sessions.global`。
3. **SkillLens / SkillOpt「喂不饱且难用顺」的 4 个硬根因**：
   - **事件极度饥饿**：`agent.tool.after` 只记录含 `tar_` 的工具且不记 `output/error`；`skillName` 在全仓 **0 处发射**（`skill:*` 永远 0 触发）；`agent.listSessions` 仅取 `.length` 丢弃内容；内存 `dispatches[]`（限 50 条）重启即丢导致 `agent_status` 失联；
   - **1,208 行核心诊断引擎沦为死代码**：`harvester.js:244-273` 构造的合成会话字段（`conversationId` / `lastEventAtMs` / `activations`）与 `diagnostics.js:814-843` 期望字段（`sessionId` / `lastActivityMs` / `targetObservations`）完全错位，`runSkillLensDiagnostics` 永远返回空 `buckets: []`；
   - **与共享技能体系冲突**：Tier A 写入 `~/.agents/skills/<name>/.tar-origin.json` 或沿 Managed Symlink 覆写 `SKILL.md` 会直接破坏 `mattpocock-deck` 的 `hashTree` 校验并引发升级反覆盖；未避让 Orca 11 个保留技能名；新建全局 Overlay 不做 Skill Projection；
   - **审批与自动化链路断头**：`router.skilloptApprovalToken` 在 `panel.tsx` 中 **0 调用点**（MCP `tar_skillopt_apply` 日常不可达）；面板无自动化列表与待审提案红点提醒。
4. **破坏性重构数据迁移的关键警示**：
   - 由于 `persistSourcesToConfig` 失效，**`~/.orca/team-agent-router/prompts/registry.json` 才是用户已导入提示词源的真实真源**（迁移绝不能只读 `config.json` 的 `prompts.sources`！）；
   - 自定义 `orca.settings.dataDir` 时，`mcp-server.mjs` 与 `worker-ipc.json` 仍固定留在 `endpointDir`（默认 `~/.orca/team-agent-router`），迁移脚本需同时识别 `dataDir` 与 `endpointDir` 两套目录及工作区 L3 覆写 `<workspace>/.tar/prompts/`。

---

## 一、六大子系统代码体量、职责、权限成本与 MCP 工具面清单

### 1.1 总览体量（按文件实测 `wc -l`）

`plugins/team-agent-router/` 共 **47 个文件、20,330 行**：
- **核心生产源码**（`src/core/**` + `src/mcp/` + `src/{worker,panel,protocol}.ts(x)`）：**28 个文件、16,790 行**
- **清单、规则、内置提示词与技能**（`orca-plugin.json` 128、`rules/runbooks.json` 110、`prompts/default/*.md` 133、`skills/*/SKILL.md` 87、`LICENSE` 21、`tsconfig.json` 9、`package.json` 7）：**16 个文件、495 行**
- **测试与类型检查**（`worker.test.ts` 2,338 行、`panel.test.tsx` 637 行、`panel.check.ts` 70 行）：**3 个文件、3,045 行**
- 下表六大子系统合计 **17,248 行**（余下 37 行为 `LICENSE` / `package.json` / `tsconfig.json`）。

### 1.2 六大子系统精确清单

| 子系统 | 包含文件与精确行数 | 核心职责 | 使用的 Orca Host / CLI 能力 | 对外暴露的 MCP / Panel 接口 |
| --- | --- | --- | --- | --- |
| **① 角色/提示词名录**（3,246 行） | `src/core/prompt-registry.js` (2,430)<br>`src/core/roster-index.js` (522)<br>`src/core/catalog.js` (161)<br>`prompts/default/{architect,debugger,implementer,researcher,reviewer,tester,writer}.md` (7×19 = 133) | L0 内置 7 角色 + L1 外部源（目录/MD/`.tar-pack.json`/ZIP 的 `link`/`snapshot` 导入导出）+ L2 全局单角色覆写 + L3 工作区覆写（`<ws>/.tar/prompts/`）；纯内存 BM25F + CJK bigram 倒排检索；Zip-Slip 与保留命名空间 `builtin` 校验 | 无 Host API；纯本地文件系统读写 | MCP: `tar_catalog_search`、`tar_prompt_manage`<br>Panel RPC: `router.catalogSearch`、`router.persona`、`router.promptManage`<br>Command: `team-router.reloadCatalog` |
| **② 三轨路由与模型探针**（1,537 行） | `src/core/routing.js` (419)<br>`src/core/orca-catalog.js` (412)<br>`src/core/rules.js` (312)<br>`src/core/config.js` (284)<br>`rules/runbooks.json` (110) | `deep / balanced / execution` 三轨与 `{agent, model, effort, worktreeMode}` 四元组解析；通过本机 CLI `orca agent installed --json` + `orca agent models --agent <id> --json` 探测实时模型与 `efforts`/`chatEfforts`（5 分钟 TTL 缓存）；按模型自动推荐三轨；`config.json`（v4）读写与补丁合并；关键词 runbook 规则表（**当前未接通**） | 本机子进程调用 Orca CLI（`orca agent installed` / `orca agent models`）；`workspace:read`（获取聚焦工作区路径传 `--worktree`） | MCP: `tar_config`<br>Panel RPC: `router.configGet`、`router.configSet`、`router.configAutoRecommend` |
| **③ 动态 DAG、写冲突矩阵与只读 File Manifest**（1,235 行） | `src/core/workspace-manifest.js` (503)<br>`src/core/dag-planner.js` (448)<br>`src/core/brief-builder.js` (284) | `tasks[1..20]` Kahn 拓扑分层波次规划、环/悬空依赖检测、同波并发写路径交集冲突矩阵（`high`/`medium`）与工作区隔离策略推导（`inherit`/`share`/`branch`）；只读角色工作区文件清单采集（`.gitignore` 解析、防 symlink 逃逸、80 文件 / 2 KiB / 深度 5 限额、15s LRU 缓存）；拼装系统提示词 + 任务简报 + `supervisedCommandHint` | 无 Host API；纯本地文件系统只读扫描与计算 | MCP: `tar_resolve_member`（单成员或批量 `tasks[]`） |
| **④ 派发执行器、团队模式门控与 MCP 工具面**（4,594 行） | `src/core/router-service.js` (1,219)<br>`src/worker.ts` (981，含全部编排/IPC/Hook 胶水)<br>`src/protocol.ts` (506)<br>`src/mcp/mcp-server.mjs` (503)<br>`src/core/orca-dispatcher.js` (400)<br>`src/core/session-store.js` (350)<br>`src/core/ipc-server.js` (342)<br>`src/core/atomic-fs.js` (126)<br>`src/core/prompt-gate.js` (80)<br>`skills/{team-router,team-on,team-off,skillopt-review}/SKILL.md` (38+12+9+28 = 87) | 本地优先经 Orca CLI 派发（`agent launch` / `worktree create` / `orchestration worker-start`），预启动拒绝时回落 Host API（`agent.launch` / `workspace.create`），不确定失败禁盲重试；工作区/全局/会话三级 Team Mode 状态管理（`sessions.json`）；`agent.prompt.before` 门控与 `@ns/slug` 单轮点名；Loopback HTTP IPC（`127.0.0.1` + Bearer token）+ Stdio MCP 9 工具代理；`agent.status.changed` 与 `agent.tool.after` 观测 | CLI: `orca agent launch`、`orca worktree create`、`orca orchestration worker-start`<br>Host API: `workspace.readContext`、`workspace.list`、`agents.list`、`agent.launch`、`workspace.create`、`notifications.show`、`settings.get`<br>Hooks: `agent.prompt.before`、`agent.tool.after`<br>Events: `workspace.changed`、`agent.status.changed` | MCP: 全 9 工具（见 1.4）<br>Panel RPC: `router.bootstrap`、`router.status`、`router.sessionMode`、`router.dispatch`、`router.focusTerminal` |
| **⑤ SkillLens $0 诊断、SkillOpt 审批/覆写/回滚与每周 Automation**（4,865 行） | `src/core/skillopt/overlay-manager.js` (1,527)<br>`src/core/skilllens/diagnostics.js` (1,208)<br>`src/core/skillopt/gate-evaluator.js` (720)<br>`src/core/skillopt/harvester.js` (565)<br>`src/core/skillopt/proposal-store.js` (392)<br>`src/core/tar-log.js` (300)<br>`src/core/skillopt/noise-filter.js` (100)<br>`src/core/skillopt/automation-template.js` (53) | `tar.ndjson` 滚动日志（2 MiB × 3 归档）；$0 增量观测采集与 P0–P3 四路分流（`no_op` / `POST_ADOPT_REGRESSION` / `TARGET_MODEL_MISMATCH` / `SKILL_CONTENT_DEFECT`）；三道硬门禁（契约防注入 / 行级 Diff ≤30% & 净增 ≤25% / 三维 AB-BA 双盲 Gate 3）；提案暂存与报告；A/B/C/D 四级写权限落盘、上游漂移检测、采纳后基线与无损回滚；每周停用态 Automation 模板 | Host API: `agent.listSessions`（`history:read`，**仅计长度**）、`automation.list`（`automation:read`，**无调用方**）、`automation.create`（`automation:write`）、`notifications.show` | MCP: `tar_skillopt`、`tar_skillopt_apply`<br>Panel RPC: `router.skillopt`、`router.skilloptApply`、`router.skilloptApprovalToken`、`router.automations`<br>Command: `team-router.runSkilloptHarvest` |
| **⑥ 右侧 `components` 面板、状态栏与命令**（1,771 行） | `src/panel.tsx` (1,643)<br>`orca-plugin.json` (128) | 右侧 `ui: "components"` 4 标签页（成员与派发 / 三轨路由 / SkillOpt 审批 / 状态与观测）；右侧状态栏 `team-mode`（`Team: ON/OFF` 或 `Team: 回归(N)`）；3 条命令面板命令；2 项插件设置（`dataDir`、`defaultDispatchMode`） | Host API: `statusBar.update`（零权限）；`orca.panels.handle` / `orca.panels.post`；`orca.commands.register` | Panel ID: `router`<br>StatusBar: `team-mode`<br>Commands: `toggleWorkspaceMode`、`reloadCatalog`、`runSkilloptHarvest` |

### 1.3 Manifest 权限成本审计（`orca-plugin.json:103-131`）

`orca-plugin.json` 共声明 **9 项 capabilities**，经源码逐行追踪其实际利用率如下：

| 声明的 Capability | 实际调用位置 | 真实利用率与问题判定 |
| --- | --- | --- |
| `workspace:read` | `worker.ts:144,158,283`（`workspace.readContext` / `workspace.list`） | **必需且正常使用**：解析聚焦工作区路径、分支、`projectId` 与 `hostId`（判定是否远程主机）。 |
| `workspace:create` | `worker.ts:446`（Host API fallback 调 `workspace.create`） | **仅回落使用**：本机主力走 CLI `orca worktree create`；仅在远程主机或 CLI 预启动拒绝时经 Host API 触发。 |
| `agent:read` | `worker.ts:177,940`（`agents.list` + 订阅 `agent.status.changed`） | **必需且正常使用**：展示当前工作区活跃 Agent 与更新内存派发态。 |
| `agent:launch` | `worker.ts:475`（Host API fallback 调 `agent.launch`）+ `workspace.create({ agent })` 条件权限 | **仅回落使用**：同 `workspace:create`，本机主力走 CLI。 |
| `history:read` | `worker.ts:185-192` → `router-service.js:944-946`（`agent.listSessions({ limit: 100 })`） | **⚠️ 实质闲置（高隐私权限浪费）**：获取的 `orcaSessions` 仅在 `harvester.js:547` 用于输出 `scannedOrcaSessions: orcaSessions.length`，**从未参与任何会话分析、故障归因或面板展示**。 |
| `automation:read` | `worker.ts:814-829`（`router.automations` `action: 'list'` → `automation.list`） | **⚠️ 死代码（零调用方）**：`panel.tsx` 与 `mcp-server.mjs` 均从未调用 `action: 'list'`。 |
| `automation:write` | `worker.ts:831-853`（`router.automations` `action: 'create_weekly'` → `automation.create`） | **低频使用**：仅面板折叠区“创建停用态每周体检任务”按钮触发一次。 |
| `notifications:show` | `worker.ts:726-735,776-782`（派发成功 / SkillOpt 采纳回滚通知） | **正常使用**，但未用于状态栏点击反馈或新提案待审提醒。 |
| `settings:own` | `worker.ts:112,265,273`（读取 `dataDir` / `defaultDispatchMode`） | **必需且正常使用**（manifest 声明 `contributes.settings` 时强要求）。 |
| **缺失**：`workspace:write` | `worker.ts:858-865`（`router.focusTerminal` 硬编码报错） | **关键缺口**：因未申此权限，无法调用 `terminal.focus` / `workspace.open` / `editor.open`。 |

### 1.4 9 工具 MCP 暴露面盘点（`src/mcp/mcp-server.mjs:33-224`）

MCP 入口通过 `orca-plugin.json:93-101` 的内联 `node -e` 启动，从 `endpointDir/mcp-server.mjs` 加载 Stdio JSON-RPC 服务，读取 `endpointDir/worker-ipc.json` 经 `http://127.0.0.1:<port>/ipc/v1/tar.exec` 转发至 Worker。

| MCP 工具名 | 写副作用分级（`NON_IDEMPOTENT_WRITES`） | 核心功能 | 现状评估 |
| --- | --- | --- | --- |
| `tar_session_mode` | 写（`status` 只读） | 开关/查工作区、全局、会话 Team Mode | 依赖 `agent.prompt.before`（人工输入不触发），存在体感落空。 |
| `tar_catalog_search` | 只读 | CJK/英文倒排搜成员，返四元组建议 | 高价值核心能力（角色名录 + BM25F）。 |
| `tar_resolve_member` | 只读（写日志） | 单成员或 `tasks[1..20]` DAG 波次 + 写冲突 + 只读 File Manifest | 高价值核心能力，但与 Orca 原生 Orchestration DAG 存在定位重叠。 |
| `tar_dispatch` | 写 | 调用 `orca-dispatcher.js` 派发成员 | 默认 `supervised: false`，脱管派发导致结果无法回传领队。 |
| `tar_prompt_manage` | 写（`list`/`preview`/`read_persona` 只读） | 提示词源导入/启停/删/重载/人设读取/L2 导出 | IPC 层会剥离 `export_override` 的 `content`/`workspace`（`worker.ts:624-628`）；存在 `persistSourcesToConfig` 不写 `config.json` 缺陷。 |
| `tar_config` | 写（`get`/`discover` 只读） | 读写三轨路由、`discover` 本机模型、`auto_recommend` | 高价值，但 `config.selection.mode`（`rule-table`/`fixed-default`）已失效。 |
| `tar_status` | 只读 | 返回运行态、模式、活跃 Agent、内存派发记录与 SkillOpt 摘要 | 内存 `dispatches[]` 重启即失；`recentStats` 统计多项废弃事件名。 |
| `tar_skillopt` | 写（`list`/`get`/`automation_template` 只读） | `$0` `harvest`、提案列表/详情/暂存/拒绝、定时模板 | 诊断管线喂不饱且与 `diagnostics.js` 断链（见第三节）。 |
| `tar_skillopt_apply` | 特权写（`check_drift` 只读） | `adopt` / `rollback` / `check_drift`（强制校验内存 `approvalToken`） | **日常不可达**：面板从未提供签发 `approvalToken` 的 UI 入口。 |

---

## 二、与 Orca 1.4.314 原生能力的重叠、断层与冲突矩阵

对照 `docs/research/orca-1.4.308-capabilities-and-hooks.md`、`docs/research/agent-skills/orca-shared-skills.md`、`plugins/mattpocock-deck/src/skill-installer.ts` 及 `GLOSSARY.md`，逐项拆解重叠、已知失效与体验摩擦：

### 2.1 原生能力重叠与断层总表

| 维度 | Team Agent Router v0.3.0 现存做法 | Orca 1.4.314 原生能力 / 兄弟插件基准 | 重叠 / 断层 / 冲突定性与一手代码证据 |
| --- | --- | --- | --- |
| **1. 团队模式触发门控** | 在 `agent.prompt.before` 中检查 Team Mode 并向 prompt 头部注入 `LEAD_ACTIVATION_MESSAGE`，或按 `MENTION_RE` 检测 `@ns/slug` 注入单轮点名头（`worker.ts:899-921`, `prompt-gate.js:4-78`） | `agent.prompt.before` 严格有 `inputSource === 'programmatic'` 门禁，**人类在桌面/移动端终端手工打字永不触发**（`orca-1.4.308-capabilities-and-hooks.md` §3.1）；原生引导靠 Skill / 明确入口触发 | **严重体感错位 + 共存误伤**：<br>① 用户在面板打开“本仓库常开团队模式”或点状态栏 `Team: ON` 后，自己在终端发消息完全不会触发领队模式（`panel.tsx:848` 虽有小字免责说明，但状态栏 `Team: ON` 仍制造强误导）。<br>② `MENTION_RE`（`prompt-gate.js:7`）会匹配任意代码块外的 `@a/b`（如 `@mm-zcx/Orca-plugin`、`@types/node`），即使 Team Mode 关闭也会对 `mattpocock-deck` 或其他工具的程序化派发误注入角色调度头（`orca-1.4.308-capabilities-and-hooks.md` §3.3）。 |
| **2. 多 Agent 编排与结果回传** | `dag-planner.js` 自建 Kahn DAG 波次规划；`router-service.js:645` 默认 `supervised: false`；`panel.tsx:314-322` 派发不传 `supervised`；`dispatches[]` 仅存进程内存（限 50 条，`router-service.js:196`） | Orca 原生 `orchestration` 体系提供完整 **Orchestration Run**（任务图 `--deps`、**Coordinator Chat** `--from`、**Worker** 生命周期管理、`worker-done` 结果回传与 **Decision Gate** 人工裁决） | **重复造轮子 + 闭环断裂**：<br>① 默认 `supervised: false` 走裸 `orca agent launch` / `orca worktree create`，子 Agent 跑完后**结果无法自动回传领队会话**，领队只能手工轮询或让用户复制粘贴。<br>② `dag-planner.js` 的拓扑波次与 Orca 原生 `worker-start --deps` 任务依赖图重叠（但 `dag-planner.js` 独有的**文件写冲突矩阵**与**只读 File Manifest**仍具差异化价值）。<br>③ 内存 `dispatches[]` 在 Orca 重启或插件重载后全部归零，Tab 4 “已派发任务”清空且 `agent.status.changed` 无法关联 `memberKey`。 |
| **3. 终端切焦与派发降级** | `router.focusTerminal` 硬编码返回 `{ ok: false, focused: false, error: '...需要 workspace:write...' }`（`worker.ts:858-865`），且 `panel.tsx` 根本未调用；Host API 降级调 `workspace.create({ open: false })` 与 `agent.launch`（`worker.ts:446-475`） | `terminal.focus`（需 `workspace:write`）可跨工作区切焦并高亮窗格；`workspace.create({ open: true })` 一步建仓切焦且无需 `workspace:write`；Host API `agent.launch` / `workspace.create` 对 `prompt` 有 **4,096 字符硬顶**（`orca-1.4.308-capabilities-and-hooks.md` §1.2, §2.2） | **交互断头 + 隐藏越界报错**：<br>① 面板 Tab 4 的活跃 Agent 与已派发任务表无法点击跳转，用户必须去左侧工作区/终端树手动找刚派发的窗格。<br>② `buildOrcaDispatchSpec` 拼接完整人设 + 守则 + 任务 + 2 KiB File Manifest，极易超过 4,096 字符；一旦触发 Host API 回落（远程主机或 CLI 失败），`agent.launch` / `workspace.create` 会直接报长度超限。<br>③ `routing.js:412` 算出的 `effortSurface` **从未传入** `hostBridge.dispatch` 或 `dispatchViaCli`（`router-service.js:650-669`, `worker.ts:302-317`），导致非 `dsh` 模型的 `chatEfforts`（如 `ultracode`）无法自动补 `--surface chat`；`protocol.ts:14` 与 `panel.tsx:161-178` 亦完全遗漏 `chatEfforts`。 |
| **4. 技能分发与多 Agent 发现** | `skills/` 下 4 个技能仅随仓库存放，`SKILL.md:33` 要求用户手工拷贝到 `~/.agents/skills` 或 `~/.claude/skills`；`orca-plugin.json` 未内置同步器 | Orca 1.4.314 的 `contributes.skills` 仍为保留字段未生效；`mattpocock-deck` 已验证 **Canonical Skill Root**（`~/.agents/skills/`）+ **Managed Symlink**（`~/.claude/skills`、`~/.gemini/config/skills`）+ `reads-canonical`（`dsh`/`codex`/`gemini`）的 **Skill Projection** 模式（`plugins/mattpocock-deck/src/skill-installer.ts:232-315`） | **开箱即用断层**：用户安装 `team-agent-router` 插件后，`/team-router`、`/team-on`、`/team-off`、`/skillopt-review` **全部不可用**，连 SkillOpt 依赖的 `/skillopt-review` 都需手工复制；且若手工各拷一份实体目录到 `~/.agents/skills` 与 `~/.claude/skills`，会导致 `orca skills installed --json` 出现重复记录（`orca-shared-skills.md` §1.5）。 |
| **5. 状态栏与命令反馈** | `statusBarItems[0]` 绑定 `team-router.toggleWorkspaceMode`（`orca-plugin.json:53-62`）；3 条命令均 `return "提示字符串"`（`worker.ts:868-896`） | 状态栏/命令面板/快捷键**全部静默丢弃** command 成功返回值（仅 Settings → Plugins 页的 Run 按钮会弹 toast，`orca-1.4.308-capabilities-and-hooks.md` §4.1）；状态栏无法直接唤醒指定插件侧栏面板 | **反馈失声**：从命令面板执行 `Reload Prompt Roster` 或 `Run SkillLens $0 Diagnostics` 后，界面**没有任何 toast 或通知反馈**（`worker.ts:886-896` 未调 `notifications.show`），用户无法知道是否执行成功或诊断出什么结果。 |
| **6. 面板形态与 Narrow-Pane UX** | 采用 `ui: "components"` 声明式面板（`orca-plugin.json:20`, `panel.tsx` 1,643 行） | Orca `components` 面板不支持 `whenHidden: "keep"`（`orca-1.4.308-capabilities-and-hooks.md` §4.2）；`mattpocock-deck` 通过 `ui: "html"` + `贴合 (UI fit)` 解决窄栏密度与自定义交互 | **信息过载与控件错配**：<br>① Tab 2“三轨路由”垂直堆叠 **16 个输入/下拉控件**（3 轨 × 4 Select + 成员覆写 1 Input + 4 Select，`panel.tsx:1058-1240`），在窄侧栏内极难浏览与比对；<br>② Tab 1 成员列表与派发卡片串联在同一滚动流，选中成员后需滚动到底部才能填任务并派发；<br>③ 无行点击跳转、无 Diff 折叠/展开微调、无自动化任务启停状态展示、无 `approvalToken` 签发入口。 |
| **7. 术语体系（对照 `GLOSSARY.md`）** | 混用「领队 (`lead`)」「动态 DAG」「成员 / subagent」「工作区策略 (`inherit`/`share`/`branch` vs `current`/`new-child`)」「已派发任务」「体检」 | `GLOSSARY.md` 已定型：**Coordinator Chat**（忌领队 Chat）、**Orchestration Run**（忌 DAG）、**Worker**（忌 sub-agent）、**Ticket Worktree**、**Surface**（Chat Session / Terminal Session）、**WorkRoute**、**Canonical Skill Root** / **Managed Symlink** / **Skill Projection** | **跨插件心智割裂**：同一 Orca 宿主内，`team-agent-router` 与 `mattpocock-deck` 对同一宿主概念使用两套冲突命名（如 `workspaceMode` / `dispatchMode` / `worktreeMode` / `workspaceStrategy` 在 TAR 内部本身就存在 **4 种同义字段名**，见 `protocol.ts:44-45` 与 `router-service.js:419`）。 |

### 2.2 源码实证的 4 处静默失效 Bug 清单（独立于宿主限制）

本次全量代码审计在 `plugins/team-agent-router/src/` 中发现以下 **4 处已确认的运行时断链 Bug**（均在单测 mock 中被绕过，但真实运行必现）：

1. **导入提示词源永不写入 `config.json` → 面板外部源列表恒为空**：
   - `prompt-registry.js:1215-1225`（`persistSourcesToConfig`）写法：
     ```js
     const loaded = await loadConfig(dataDir);
     const merged = mergeConfigPatch(loaded.config, { ... });
     if (merged.ok) {
       const saved = await saveConfig(dataDir, merged.config);
     ```
   - 实际契约（`config.js:269-283`）：`loadConfig(dataDir)` 直接返回 `config` 对象（**无 `.config` 属性**），`mergeConfigPatch(base, patch)` 直接返回 `next` 对象（**无 `.ok` 属性**）。
   - 后果：`merged.ok` 恒为 `undefined`，`saveConfig` **永不执行**。虽然 `prompts/registry.json` 写入成功使成员出现在搜索结果中，但 `panel.tsx:1007` 与 `router-service.js:1154` 读取的是 `config.prompts.sources`，导致界面始终显示“已接入 0 个外部源”，用户**无法在面板中看到、停用或删除已导入的提示词源**。
2. **`rule-table` 与 `fixed-default` 选人模式 100% 失效**：
   - `router-service.js:371-382` 调用 `selectMember({ catalog: roster, rules: rulesTable?.rules || [], mode: ..., fallback: ..., defaultAgent: ..., taskDescription, prompt })` 并读取 `selected.source`。
   - 实际签名（`rules.js:228-236`）：`selectMember({ catalog, rules = [], selection = {}, agent = '', taskDescription = '' })`，从 `selection?.mode` / `selection?.fallback` / `selection?.defaultAgent` 取值并返回 `selectionSource`。
   - 后果：调用时 `selection` 恒为空对象 `{}`，`mode` 恒为 `'self-judge'`、`fallback` 恒为 `'reject'`，导致内置 `rules/runbooks.json`（4 条中文/英文关键词编排规则）以及 `config.selection` 配置**从未生效**，缺省 `agentKey` 时永远静默回退到 `builtin/implementer`（`router-service.js:385`）。
3. **面板「全局默认开启」开关点击后立即弹回 OFF**：
   - `panel.tsx:839` 渲染 `<Switch label="全局默认开启" checked={Boolean(snap?.globalDefaultEnabled)} onChange={(checked) => void toggleTeamMode('global', checked)} />`。
   - `toggleTeamMode('global', true)` 调用 `setSessionMode({ enabled: true, scope: 'global' })`，只更新 `sessions.json` 中的 `sessions["global"]`，而 `session-store.js:325` 原样保留 `defaultEnabled: store.defaultEnabled === true`（恒为 `false`）。
   - 刷新后 `router-service.js:1150` 将 `globalDefaultEnabled` 映射为 `Boolean(sessionStore.defaultEnabled)`，导致开关视觉状态**永远停在关闭态**。
4. **`tar-log.js` 统计大量 Antigravity 时代废弃事件名**：
   - `tar-log.js:265-280`（`summarizeTarStats`）仍在统计 `tar/member-resolved`、`tar/complexity-missing`、`tar/host-model-drift`、`tar/subagent-observed`、`tar/swarm-observed`；全仓 grep 证实这些事件名在 Orca 版代码中 **0 处发射**。

---

## 三、SkillLens / SkillOpt「喂不饱 / 难用顺」全链路根因诊断

### 3.1 实际运行数据流与断层全景

```mermaid
flowchart TD
    W1["worker.ts:900 agent.prompt.before"] -->|"仅记 prompt_gate (无 error/skillName)"| LOG["tar.ndjson (最多读 2000 条)"]
    W2["worker.ts:923 agent.tool.after"] -->|"只过滤 tool.includes('tar_'), 丢弃非 tar 工具及 output/error"| LOG
    W3["worker.ts:940 agent.status.changed"] -->|"仅记 state/outcome; 依赖内存 dispatches[] 归因 memberKey; 无 error/agent/model"| LOG
    RS["router-service.js dispatch / resolve"] -->|"记 memberKey/agent/model; dispatch_failed 用 reason 而非 error"| LOG
    HIST["agent.listSessions (history:read)"] -->|"harvester.js:547 仅取 .length, 内容完全丢弃!"| HARV["harvester.js"]
    LOG --> HARV
    HARV -->|"传 conversationId / lastEventAtMs / activations"| DIAG["diagnostics.js (1208 行)"]
    DIAG -.->|"Schema 错位: 期望 sessionId / lastActivityMs / targetObservations -> 恒返 buckets: []"| HARV
    HARV -->|"退化为 harvester.js:320-485 简陋计数; P2 硬编码推荐 claude"| SUM["harvest-summary.json + watermark.json"]
    SUM -->|"仅当有 >=3 次触发且 outcome=failure"| SKILL["/skillopt-review (需手工拷贝技能) 或每周 Automation (默认 enabled:false)"]
    SKILL -->|"stage_proposal 经 Gate 1/2/3"| PROP["skillopt/proposals/<runId>/<proposalId>/"]
    PROP -->|"面板人工审批 (无红点/无通知; 无 approvalToken UI)"| APPLY["overlay-manager.js adopt/rollback"]
    APPLY -->|"写 ~/.agents/skills/<name>/{SKILL.md,.tar-origin.json}"| CONFLICT["冲突: 破坏 mattpocock-deck hashTree / 无 Orca 保留名护栏 / 不做 Skill Projection"]
```

### 3.2 根因一：事件采集面严重饥饿——「到底采到了什么 vs 漏采了什么」

全仓仅 **15 处**调用 `appendTarEvent` / `recordToolEvent`（`router-service.js` 12 处 + `worker.ts` 3 处）：

| 事件类型 | 写入位置 | 实际携带字段 | 能否喂养 SkillLens / SkillOpt？ |
| --- | --- | --- | --- |
| `dispatch` | `router-service.js:735` | `dispatchId`, `memberKey`, `track`, `agent`, `model`, `effort`, `mode`, `terminalId`, `workspaceId`, `taskSummary`, `orcaDispatchId`, `sessionId` | **仅能计数触发**（`prompt:<memberKey>`）；注意 `harvester.js:184` 优先取 `ev.agent`（如 `claude`），把同一 Agent 下不同模型（如 `glm-5.4` 与 `glm-5.3-flash`）混入同一 `claude` 桶。 |
| `dispatch_failed` | `router-service.js:719` | 同上 + `code`, **`reason`**（刻意不用 `error`）, `uncertain` | **刻意不计入缺陷**（注释：`router-service.js:716` 避免将启动失败归罪提示词）。 |
| `agent_status` | `worker.ts:960-969` | `state`, `terminalId`, `workspaceId`, `sessionId`, `outcome`（`success`/`failure`/`cancellation`）, 仅当内存命中时附 `memberKey`/`dispatchId` | **唯一真实失败来源，但信息极度残缺**：<br>① **无 `error` 文本、无失败工具名、无重试次数、无上下文摘录**；<br>② **无 `agent` 与 `model` 字段**（若脱离 `dispatch` 关联则默认归到 `claude`）；<br>③ 依赖内存 `dispatches[]`（`router-service.js:196`，限 50 条），**Orca 重启或插件重载即断链**，后续 `agent_status` 彻底失去 `memberKey`。 |
| `tool_after` | `worker.ts:923-933` | `tool`（仅当含 `tar_`）, `agent`, `workspaceId`, `terminalId` | **几乎无诊断价值**：不含 `input`、`output`、`ok`、`error`、`memberKey` 或 `skillName`。 |
| `prompt_gate` | `worker.ts:914-920` | `reason`, `mentions`, `agent` | 无 `memberKey`/`skillName`/结果，不参与分流。 |
| `resolve_member` / `resolve_batch` / `session_mode` / `config_*` / `skillopt_*` | `router-service.js` 其余 9 处 | 操作审计字段 | 仅 `resolve_member` 含 `memberKey`，且无 `outcome`/失败态，甚至在 `harvester.js:167` 会按 10 分钟时间桶被误算作一条 `clean_success` 触发，**虚增成功分母、稀释失败率**！ |

**完全漏采的关键运行信号（6 大盲区）**：
1. **`skill:*` 目标 100% 漏采（永久 0 触发）**：`harvester.js:104-113` 期待 `ev.skillName` 或 `ev.targetKey`（`skill:<name>`），但全仓 `plugins/team-agent-router/src/` **没有任何一处代码发射 `skillName` 或 `skill:` 事件**！也不解析 `Read` 工具读取 `SKILL.md` 的路径。结果：SkillLens / SkillOpt 在 Orca 中**永远不可能诊断出任何一条 Skill 缺陷**，只能看到 `prompt:<memberKey>`。
2. **全部业务工具执行错误漏采**：`worker.ts:924` 用 `event.tool.includes('tar_')` 过滤掉了所有 `Bash` / `Edit` / `Write` / `Read` / `Grep` / `Glob` / `deck_*` 工具调用，导致命令失败、单测报错、`ENOENT` 盲猜路径、编译失败、重试风暴（retry burst）**全部不可见**。
3. **归因证据（`failureExcerpts`）完全空洞**：即使某次派发罕见地凑齐 ≥3 次且 `outcome === 'failure'`，`harvester.js:228-239` 能拼进 `<untrusted_transcript_excerpt>` 的也只有 `[dispatch] target=prompt:builtin/implementer task=...` 和 `[agent_status] target=prompt:builtin/implementer outcome=failure`——**没有任何失败原因与错误栈**，大模型在 Step 1–2 反思改写时只能“凭空盲改”，极难通过 Gate 3 的 `addressedFailureIds` 核验。
4. **`orcaSessions`（`history:read`）形同虚设**：`router-service.js:944-946` 专门调用 `agent.listSessions({ limit: 100 })` 传入 `harvestOrcaObservations`，但 `harvester.js` 除在返回值第 547 行报告 `scannedOrcaSessions: orcaSessions.length` 外**零处读取**该数组。
5. **非 `tar_dispatch` 触发的会话零观测**：用户在 Orca 终端或 Chat Session 中手工调用技能、由 `mattpocock-deck` 派发的会话、或经 `orca orchestration` 启动的 Worker，均无 `memberKey` 登记，全部落入黑洞。
6. **SSH / WSL 远程主机工具钩子盲区**：按 `orca-1.4.308-capabilities-and-hooks.md` §3.1，Orca 的 `agent.tool.after` 仅覆盖本机接入 HTTP Hook 的 Agent，不覆盖 SSH/WSL 远程主机及未挂钩子的标准 Codex CLI 会话。

### 3.3 根因二：`harvester.js` 与 `diagnostics.js` 彻底的 Schema 断层（1,208 行核心引擎变死代码）

对比 `harvester.js:244-273`（`buildSyntheticSessionsFromEvents` 返回的合成会话对象）与 `diagnostics.js:249-330, 814-843`（`classifySessionOutcome` 与 `runSkillLensDiagnostics` 消费的字段）：

| 语义 | `harvester.js:244-273` 实际产出字段 | `diagnostics.js:249-843` 期望读取字段 | 实测后果 |
| --- | --- | --- | --- |
| 会话主键 | `conversationId` | `session.sessionId`（`L821, L873`） | 全部写入 `sessionOutcomes.set(undefined, ...)` 互相覆盖 |
| 活动时间戳 | `lastEventAtMs` | `session.lastActivityMs`（`L263, L662, L886`） | `in_flight` (<90s) 过滤与 `postAdopt` 30 天时间窗**永久失效** |
| 错误与重试计数 | `outcomeTier`、`failures[]`、`steps[]` | `nonNoiseErrorCount`、`infraNoiseCount`、`terminalError`、`retryBurstCount`、`toolCallCount`（`L283-312`） | `classifySessionOutcome` 读到全部为 `0`/`false`，**把每一个合成会话（含失败会话）全判为 `clean_success`！** |
| 目标观测明细 | `activations: [{ targetKey, stepIndex, readKind, assetSha256 }]` | `session.targetObservations: [{ targetKey, targetType, targetName, assetSha256, triggerCount, defectCount, defectSignalScore, readonlyReadFileEnoentCount, retryBurstCount }]`（`L840-883`） | `Array.isArray(session.targetObservations)` 恒为 `false` → **`buckets`、`triageDecisions`、`regressionAlerts`、`reflectionTargetKeys` 永远为空数组 `[]`！** |
| 模型分层 | `model` 写入的是 Agent ID（如 `claude`、`dsh`） | `classifyModelTier` 匹配 `carbon/pro/opus/neon/sonnet/flash/haiku`（`L348-364`） | 即使传通，`'claude'` / `'dsh'` 也会被判为 `rank: 0 (unknown)`，无法触发 P2 错配检测 |

因此，真正产出报告的其实是 `harvester.js:320-485` 的简陋兜底循环，它完全丢弃了 `diagnostics.js` 的 15 步线性衰减、`S_obs` 三轴健康分、`readonly_read_file_enoent >= 80%` 降级、token 增长率检测与行为代理指标（`readBeforeEditRatio` / `verifyAfterEditRatio` / `bundledAssetDepth`），且其 P2 模型错配逻辑（`harvester.js:433-446`）直接**硬编码**推荐 `recommendedTrack: 'balanced', recommendedAgent: 'claude'`，不辨别实际表现健康的模型是什么。

### 3.4 根因三：Overlay 落盘位置与 Canonical Skill Root / Managed Symlink / `mattpocock-deck` 冲突

`overlay-manager.js:227-526`（`resolveApplyTarget`）定义了 A/B/C/D 四级落盘路径：

| 资产分层 | 目标类型 | 实际落盘路径 | 元数据 / 备份路径 |
| --- | --- | --- | --- |
| **Tier A**（第三方只读技能） | `skill` | workspace: `<ws>/.agents/skills/<skillName>/SKILL.md`<br>global: `<globalSkillsDir\|~/.agents/skills>/<skillName>/SKILL.md` | `<targetDir>/.tar-origin.json` + `<dataDir>/skillopt/origins/<runId>/<proposalId>/origin.json` + `<dataDir>/skillopt/backups/...` |
| **Tier B**（用户自写技能） | `skill` | 原地覆写 `sourcePath`（白名单限 `globalSkillsDir`、`~/.agents/skills`、`~/.claude/skills`、`<ws>/.agents/skills`、`<ws>/.claude/skills` 下的 `<name>/SKILL.md`） | `<dataDir>/skillopt/origins/...` + `<dataDir>/skillopt/backups/...` |
| **Tier C**（内置资产） | `prompt` (`builtin/*`)<br>`skill` | `prompt`: `<dataDir>/prompts/overrides/builtin/<slug>.md`<br>`skill`: 默认 `<dataDir>/skillopt/patches/<runId>-<proposalId>.patch`（可选 `workspace`/`global` overlay） | `<dataDir>/skillopt/origins/...` |
| **Tier D**（用户导入提示词） | `prompt` | global (L2): `<dataDir>/prompts/overrides/<ns>/<slug>.md`<br>workspace (L3): `<ws>/.tar/prompts/<ns>/<slug>.md` | `<dataDir>/skillopt/origins/...` |

**与共享技能规范及兄弟插件的 4 项具体冲突**：
1. **直接破坏 `mattpocock-deck` 的树哈希清单（`.matt-deck-skills.json`）**：
   - `plugins/mattpocock-deck/src/skill-installer.ts:456-496` 的 `hashTree` 递归哈希 `<canonicalRoot>/<name>/` 下**每一个普通文件**。
   - 若 SkillOpt Tier A 对 `~/.agents/skills/<name>` 落盘，会同时改写 `SKILL.md` 并写入 `.tar-origin.json`（`overlay-manager.js:1143-1145, 1192-1194`）；若 Tier B 命中 `~/.claude/skills/<name>/SKILL.md`（它是指向 `~/.agents/skills/<name>` 的 **Managed Symlink**），`validateTierBSkillPath`（`overlay-manager.js:134-138`）解析 `realpath` 命中 `~/.agents/skills` 放行后，`atomicWriteText` 沿软链覆写 Canonical Skill Root 真源。
   - 结果：`mattpocock-deck` 立即将该技能判为 `conflict`（含 `.tar-origin.json` 差异文件），下次用户升级/覆盖同步 `mattpocock-deck` 技能时会直接将 SkillOpt 采纳结果与 `.tar-origin.json` 一并覆盖清除，回滚时再触发 `TARGET_MODIFIED_SINCE_ADOPT`！
2. **缺失 Orca 11 个内置保留技能名护栏**：
   - 对比 `mattpocock-deck` 显式维护 `ORCA_RESERVED_SKILL_NAMES`（`skill-installer.ts:39-51`），`overlay-manager.js` 没有任何保留技能名检查。一旦对 `orca-cli`、`orchestration` 等目录写入 `.tar-origin.json` 或修改 `SKILL.md`，Orca 自带升级器会将其标为 `edited` 停止更新，或 `--force` 移入 `.orca-skill-backups`。
3. **全局 Overlay 只写 `~/.agents/skills`，不做 Skill Projection**：
   - Tier A/C 全局 Overlay 仅写 `~/.agents/skills/<skillName>/SKILL.md`（`overlay-manager.js:338-340, 464-466`），不向 `~/.claude/skills` 或 `~/.gemini/config/skills` 建立 Managed Symlink。对于不直读 `~/.agents/skills` 的 `claude`、`claude-agent-teams`、`antigravity`（`orca-shared-skills.md` §2.1），新生成的全局 Overlay 根本不可见。
4. **Tier B 白名单遗漏 Antigravity 全局技能目录**：
   - `collectSkillRoots`（`overlay-manager.js:104-116`）仅包含 `globalSkillsDir`、`~/.agents/skills`、`~/.claude/skills`、`<ws>/.agents/skills`、`<ws>/.claude/skills`，未包含 `~/.gemini/config/skills`，若用户把自写技能放在 Antigravity 目录会报 `FORBIDDEN_TARGET_PATH`。

### 3.5 根因四：审批流与每周 Automation 在日常使用中的 4 处卡点

1. **「面板 Token + `tar_skillopt_apply`」审批桥处于半成品死锁态**：
   - `worker.ts:563-594, 786-811` 完整实现了 120 秒过期、与 `action + proposalId + runId + candidateSha256` 强绑定的内存一次性 `approvalToken` 机制，要求 MCP 调用 `tar_skillopt_apply(adopt|rollback)` 必传该令牌；
   - 然而全量检索 `panel.tsx` 证实：**`panel.tsx` 从未调用 `router.skilloptApprovalToken`**（0 处引用），面板自身按钮是直接调 `router.skilloptApply` 绕过令牌的。因此用户/Agent 既无法从面板获取 `approvalToken`，也无法在对话中完成带令牌授权调用，整套 MCP 令牌接口形同虚设。
2. **每周 Automation 创建后“隐身失联”**：
   - `automation-template.js:39` 与 `worker.ts:843` 按安全原则以 `enabled: false` 创建定时任务，但面板折叠区（`panel.tsx:1540-1565`）只提供一个“创建”按钮，**从未调用 `router.automations({ action: 'list' })`** 展示已有任务、启用状态或上次运行结果；用户必须自行跳去 Orca 全局 Automations 设置页寻找并开启。
3. **待审提案无主动触达入口**：
   - `worker.ts:519-530` 中状态栏只对 `regCount > 0`（P1 回归）变红显示 `Team: 回归(N)`，对 `stagedCount > 0`（待审提案）**既不更新状态栏、也不发桌面通知**；即使每周定时任务成功暂存了提案，用户若不主动点开右侧面板并切到第 3 个 Tab，完全无从知晓。
4. **触发 `/skillopt-review` 前置门槛高**：
   - 反思改写与 Gate 3 评审高度依赖 `/skillopt-review` 技能提示词（`skills/skillopt-review/SKILL.md`）来驱动 Agent 多次调用 LLM 并传入严格的 `evalJudge` JSON 结构（`gate-evaluator.js:500-660` 强制 8 项约束：rubricVersion、3 维 0–5 零退化、总分严格提升、independentJudge=true、AB/BA 双胜、addressedFailureIds、preservedSuccessIds、regressionRisk="low"）。但该技能本身需要手工复制安装，且一旦 `harvester` 给不出真实失败摘录，整个反思流程就卡死在 Gate 3 之前。

---

## 四、用户持久化数据与迁移盘点（`~/.orca/team-agent-router` 及外部写入面）

为后续破坏性重构（v0.4.0 / v1.0.0）平滑迁移用户资产，下表逐一列出 v0.3.0 代码实际读写的所有持久化文件与目录。

### 4.1 关键路径解析差异（迁移前置必知）

- **`dataDir`**：解析顺序为 `process.env.ORCA_TAR_DATA_DIR` → `orca.settings.get('dataDir')` → `~/.orca/team-agent-router`（`worker.ts:107-121`）。
- **`endpointDir`**：解析顺序为 `process.env.ORCA_TAR_ENDPOINT_DIR` → `process.env.ORCA_TAR_DATA_DIR` → `~/.orca/team-agent-router`（`ipc-server.js:29-31`, `mcp-server.mjs:226-234`）。
  - **注意**：当用户仅在 Orca 插件设置中自定义了 `settings.dataDir` 时，`dataDir` 指向自定义目录，但 `endpointDir` 仍留在 `~/.orca/team-agent-router/`（因 `mcp-server.mjs` 无法读取 `orca.settings`）。

### 4.2 `~/.orca/team-agent-router`（及 `dataDir`）完整文件清单与迁移分级

| 路径（相对 `dataDir`） | 写入模块与行号 | 文件 Schema / 内容摘要 | 重构迁移级别 | 迁移注意事项 |
| --- | --- | --- | --- | --- |
| `config.json` | `config.js:265-283` | `version: 4`：`prompts.{fallbackMode, sources[]}`、`selection.{mode, fallback, defaultAgent, rulesFile}`、`routing.{autoInitialized, defaultAgent, tracks.{deep,balanced,execution}, divisions{}, agents{}}` | **P0 必迁移** | ⚠️ **受 `prompt-registry.js:1215-1225` Bug 影响，`config.json` 的 `prompts.sources` 可能为空或落后于 `prompts/registry.json`，迁移时必须以 `prompts/registry.json` 与 `config.json` 并集合并！** |
| `prompts/registry.json` | `prompt-registry.js:1174, 1279-1285` | `{ schemaVersion: 1, generation, updatedAt, sources: [{ id, mode, enabled, path?, snapshotDir?, originalPath?, label, namespace?, agentCount, updatedAt }], snapshotIndex: { [sourceId]: { agents[], errors[], warnings[] } } }` | **P0 必迁移（用户源真源）** | **必须作为已导入提示词源（`link` 与 `snapshot`）的一级真源迁移**；`snapshotIndex` 可随新索引重建，但 `sources[]` 与 `snapshotDir` 映射必保留。 |
| `prompts/packs/<sourceId>/<ns>/<slug>.md` | `prompt-registry.js:1175, 1762-1778` | 用户以 `mode: "snapshot"` 导入的提示词包实体 Markdown 文件（含 YAML frontmatter） | **P0 必迁移** | 若目录结构或 `dataDir` 变更，需同步重写 `sources[].snapshotDir` 绝对路径（原记录存绝对路径 `prompt-registry.js:1794`）。 |
| `prompts/overrides/<ns>/<slug>.md` | `prompt-registry.js:1176, 2380-2416`; `overlay-manager.js:420, 513` | L2 全局单角色覆写 Markdown（含 `builtin/<slug>.md` 与 `<user-ns>/<slug>.md`，可能由手工 `export_override` 或 SkillOpt Tier C/D `adopt` 写入） | **P0 必迁移** | 属于用户核心定制资产；若同时存在 SkillOpt `origin.json`，须同步保持路径映射以便可回滚。 |
| `sessions.json` | `session-store.js:130-131, 329` | `{ version: 1, defaultEnabled: boolean, sessions: { [scopeKey]: { enabled, updatedAt, updatedBy, workspace? } } }`（`scopeKey` 为 `global` / `ws:<path>` / `host:<id>\|ws:<path>` / `<convId>`，30 天 TTL） | **P1 按需迁移** | 若新版保留工作区模式开关，仅迁移有效未过期的 `ws:*` / `global` 条目即可；修复 `defaultEnabled` 与 `sessions.global` 语义分裂。 |
| `skillopt/proposals/<runId>/<proposalId>/{meta.json, candidate.md, diff.patch, gate.json}` 及 `<runId>/report.{json,md}` | `proposal-store.js:27-29, 172-215` | 已暂存/已采纳/已拒绝/已回滚的 SkillOpt 提案快照、Unified Diff、Gate 1–3 评审记录（`evalJudge` / `boundedEdit`） | **P1 必保留（尤其 `staged` 与 `adopted`）** | `adopted` 提案与 `origins/` 强绑定，缺失将导致无法回滚或查看历史决策。 |
| `skillopt/origins/<runId>/<proposalId>/origin.json` | `overlay-manager.js:901, 1188` | `{ schemaVersion: 1, active, targetKey, sourcePath, baseSha256, sourceSha256, candidateSha256, targetPath, targetDir, targetExisted, copiedSubdirs, createdSubdirs, subdirBackups?, subdirBackupRoot?, backupPath, metadataPath, assetClass, targetType, scope, mode, memberKey, targetName, workspace, adoptedAt, rolledBackAt?, postAdoptBaseline? }` | **P0 必迁移（回滚与回归基线真源）** | **任何 `active: true` 的 `origin.json` 都是无损回滚与 P1 回归检测的唯一依据**；若 `dataDir` 路径迁移，需重写其中绝对路径字段（`backupPath`、`subdirBackupRoot`、指向 `overrides/` 的 `targetPath`）。 |
| `skillopt/backups/<runId>/<proposalId>/original.md` 及 `subdirs/**` | `overlay-manager.js:799, 905, 1111` | 采纳覆写前目标文件与子目录的逐字节原始备份 | **P0 必迁移（与活跃 `origin.json` 成对）** | 删除将永久丧失 `rollback` 能力。 |
| `skillopt/patches/<runId>-<proposalId>.patch` | `overlay-manager.js:458-459` | Tier C 内置技能默认生成的只读 patch 文件 | **P2 按需保留** | 纯输出物，不影响运行时。 |
| `skillopt/watermark.json` | `harvester.js:24-25, 495` | `{ schemaVersion: 1, lastRunAt, lastEventCount, windowDays }` | **P3 可安全重建** | 升级采集器后可重置重新扫描。 |
| `skillopt/harvest-summary.json` | `harvester.js:28-29, 534` | `{ schemaVersion: 1, recordedAt, status, windowDays, scannedEvents, validSessions, byTarget, diagnostics }`（权限 `0600`） | **P3 可安全重建** | 下次 `harvest` 自动覆盖，但升级瞬间若立即 `adopt` 会读取其中 `byTarget` 生成 `postAdoptBaseline`。 |
| `tar.ndjson` 及 `tar.archive.<epochMs>[-seq].ndjson`（最多 3 份，单份 ≤2 MiB） | `tar-log.js:27-29, 63-70, 129-143` | 历史运行事件流 NDJSON | **P2 只读保留 / 兼容解析** | 新版若升级事件 Schema，保持向后兼容读取历史记录或归档即可。 |
| `exports/*` | `prompt-registry.js:2113-2116` | `export_pack(saveToDownloads: true)` 当 `~/Downloads` 不可用时的导出兜底目录 | **P2 保持原样不删** | 用户显式导出的包文件，迁移不可误清。 |
| `tmp/spec-*.md` | `orca-dispatcher.js:304-309, 396` | `supervised` 派发临时规格文件（`finally` 中自动删除） | **P3 可安全清理** | 仅异常崩溃时可能残留。 |
| `mcp-server.mjs`（位于 `endpointDir`） | `worker.ts:123-134` | 从插件源码同步拷贝的 Stdio MCP 入口脚本 | **P3 可安全重建** | 插件激活时自动比对内容覆写。 |
| `worker-ipc.json`（位于 `endpointDir`，权限 `0600`） | `ipc-server.js:14-18, 52-68` | `{ schemaVersion: 1, pid, instanceId, startedAt, host, port, token, pluginVersion, dataDir }` | **P3 运行态文件** | Worker 启停自动创建/清理，升级破坏 IPC 协议时应递增 `IPC_DISCOVERY_SCHEMA_VERSION`。 |

### 4.3 `dataDir` 之外的持久化写入面（重构清理/兼容必查）

1. **工作区级 L3 提示词覆写**：`<workspace>/.tar/prompts/<ns>/<slug>.md`（`prompt-registry.js:1466`，亦可由 SkillOpt Tier D `scope: "workspace"` 写入，`overlay-manager.js:512`）——属于用户仓库内资产，新版须继续兼容读取或提供显式迁移指引。
2. **外部技能目录写入**：
   - `~/.agents/skills/<name>/SKILL.md` 及 `.tar-origin.json`（Tier A/B/C global）
   - `<workspace>/.agents/skills/<name>/SKILL.md` 及 `.tar-origin.json`（Tier A/B/C workspace）
   - `~/.claude/skills/<name>/SKILL.md`、`<workspace>/.claude/skills/<name>/SKILL.md`（Tier B inplace）
   - 迁移时建议提供诊断工具扫描残留 `.tar-origin.json`，将其元数据收归 `dataDir/skillopt/origins/`，彻底停止污染 Canonical Skill Root 目录树。
3. **Orca 宿主托管状态**：
   - `orca.settings`：`dataDir`、`defaultDispatchMode`（`orca-plugin.json:72-91`）
   - Orca Automations：`creationKey` 形如 `team-agent-router:skillopt-weekly:<projectId|workspaceId|global>`（`worker.ts:844`）——若新版调整每周体检 Prompt 或移除 MCP 工具，需识别该 `creationKey` 提示用户更新既有定时任务。

---

## 五、面向父地图 #71 后续决策票的关键输入

结合上述一级源码证据，提炼 5 条最直接影响后续架构裁决的事实输入：

1. **保留真正差异化的 3 块核心资产，剥离或重构与 Orca 撞车的薄层**：
   - **高价值独有资产**：① 角色提示词分层名录 + CJK BM25F 索引（修复 `persistSourcesToConfig` 后）；② 实时 `orca agent models` 探针 + 职责三轨 `(agent, model, effort)` 路由（补齐 `chatEfforts` 与 `effortSurface`）；③ 写冲突矩阵 + 只读 Workspace File Manifest + SkillLens/SkillOpt 进化闭环。
   - **高摩擦/撞车层**：脱离人工输入的 `agent.prompt.before` 门控、默认脱管（`supervised: false`）派发、与 `orca orchestration` 割裂的纯内存派发台账、以及 1,643 行拥挤的 `components` 面板。
2. **SkillLens / SkillOpt 翻身的前提是「补齐真实信号源 + 接通 `diagnostics.js` + 融入共享技能投影」**：
   - 必须打通真实会话/工具失败/技能加载观测（而不是只看 `tar_*` 和仅取 `.length` 的 `listSessions`），修复 `harvester.js` → `diagnostics.js` 的字段断层，并将 SkillOpt Overlay 与 Canonical Skill Root / Skill Projection 及 Orca/Deck 清单边界对齐。
3. **最小权限重算已具备清晰基线**：
   - 若引入点击切焦，新增 `workspace:write`（解锁 `terminal.focus` / `workspace.open` / `editor.open`）；若 `history:read` 与 `automation:read` 真正接入 SkillLens 会话诊断与面板自动化管理，则名正言顺保留，否则应在重算时裁撤。
4. **修复 4 个现存静默 Bug 可避免迁移期隐性数据丢失**：
   - 尤其是迁移脚本必须同时合并 `prompts/registry.json` 与 `config.json`，不能信赖 `config.json` 中的 `prompts.sources`。
5. **全插件术语对齐 `GLOSSARY.md`**：
   - 统一采用 **Coordinator Chat / Orchestration Run / Worker / Surface / Ticket Worktree / WorkRoute / Canonical Skill Root / Managed Symlink / Skill Projection**，并收敛 TAR 内部 `workspaceMode / worktreeMode / dispatchMode / workspaceStrategy` 四名混用问题。
