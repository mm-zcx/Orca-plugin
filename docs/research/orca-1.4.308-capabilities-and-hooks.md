# Orca 1.4.308+（Host API 1.10）原生能力、权限矩阵与 Hooks 真实语义实测报告

- **研究工单**：`mm-zcx/Orca-plugin#4`（父规划地图 `#2`：Orca MattPocock Deck v0.2 体验升级规划地图）
- **调研日期**：2026-12-14
- **实测宿主环境**：macOS arm64，本机实装 Orca `1.4.309`（`buildId: 1.4.309-6da7ce58c1a07a0b6b65ea38e04ed086bf46fa68-arm64`，`daemonProtocolVersion: 74`，Host API `1.10`，`pluginApi: 1`）。经 `diff -u` 比对 `/Users/mm-kzl/orca/workspaces/Orca-plugin/perch/plugins/mattpocock-deck/.orca/types/orca-host/index.d.ts` 与 `/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`，二者 Host API `1.10` 类型声明完全一致（仅差首行生成注释），与 v0.2 目标基线 `1.4.308+` 同契约。
- **一手信源清单**：
  1. Orca Host API 1.10 类型声明：`/Users/mm-kzl/orca/workspaces/Orca-plugin/perch/plugins/mattpocock-deck/.orca/types/{orca-host,orca-worker,orca-frame,orca-testing,orca,orca-services}/index.d.ts` 及 `/Applications/Orca.app/Contents/Resources/plugins/types/*.d.ts`
  2. Orca 1.4.309 解包共享校验模块：`/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/shared/plugins/{capabilities,contributions,manifest,workers}/*.js`、`/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/plugins/artifacts/plugin-host-call-validation.js`、`/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/chunks/node-cli-startup-DKdsgZw7.js`
  3. Orca 1.4.309 宿主与渲染层实现（只读解析 `/Applications/Orca.app/Contents/Resources/app.asar`）：`out/main/chunks/main-lazy-plugins-C_-y8LL_.js`、`out/main/chunks/packed-backend-BuEdMvgI.js`、`out/main/chunks/packed-backend-startup-0mweemKv.js`、`out/main/main-runtime.js`、`out/main/plugin-host-entry.js`、`out/shared/agent-launch/catalog/tui-agent-config.js`、`out/cli/terminals/terminal-send.js`、`out/renderer/assets/{StatusBar-SQj83sH2,App-Dpj2Eqnf,WorktreeJumpPalette-CSFNdUwt,PluginsSettingsSection-BexmgvNk,plugin-view-request-handler-DEIl-OtL}.js`
  4. 本机共存插件一手代码：`/Users/mm-kzl/orca/workspaces/Orca-plugin/perch/plugins/team-agent-router/{orca-plugin.json,src/worker.ts,src/core/prompt-gate.js}` 与 `/Users/mm-kzl/orca/workspaces/Orca-plugin/perch/plugins/mattpocock-deck/orca-plugin.json`
  5. 隔离沙箱实测：在 `/tmp/mpd-research-orca-api/` 下执行的 9 组 `orca plugin validate --json` 与 4 组 `orca plugin test`（真实 `orca/testing` `mockHost`）

---

## 核心摘要（面向 v0.2 规格拍板）

1. **权限矩阵比预期更紧凑，且存在两处关键隐藏规则**：
   - `workspace.create` 具备**条件权限（`paramCapabilities`）**：仅建工作区需 `workspace:create`，带 `agent` 参数时动态额外要求 `agent:launch`；但带 `open: true` **不需要** `workspace:write`。
   - `shell.openExternal` 与 `files.saveAs` **不需要任何 manifest capability（`capability: null`）**，但**仅限 `panel` / `editor` 沙箱框架调用**（worker 调用报 `not_permitted`）且强制要求框架内 `navigator.userActivation.isActive` 用户手势。
   - 全部 8 个 `contributes.hooks` 均**不需要额外 capability**（仅需 `main` + `trusted-worker` + 安装/更新审批）；`statusBar.update` 同样 `capability: null`。
2. **`terminal.sendText` 不是“智能提示词投递器”，对多行 Prompt 给 Claude Code / Codex 不可靠**：
   - 实查 `main-lazy-plugins` 与 `packed-backend`：`terminal.sendText` 强制要求目标 `terminalId` 位于**当前聚焦工作区**（跨工作区直接报错），硬顶 **4,096 字符**，且底层走 `sendTerminal`（触发 `terminal.send` hook，**不触发 `agent.prompt.before`**），通过 `RuntimeTerminalWriter.writeAction` **裸写文本**并在延迟后追加 `\r`，**不包裹括号粘贴（`\x1b[200~...\x1b[201~`）**，也**不走** Claude Code / Codex 的 Render Gate 与提交重试保护。
   - 因此 **Quick Dispatch** 应优先走 `agent.launch`（argv `--` 传参，零 PTY 粘贴竞态，≤4,096 字符）或 `workspace.create({ projectId, agent, prompt, open: true })`（用于 **Ticket Worktree**）；向已有 Agent 终端送多行/长提示词必须避免裸调 `terminal.sendText`，应改为走 `orca terminal send --text ... --enter`（启用 `agentPrompt: true` → 括号粘贴 + Render Gate + 回执）或退回 **Confirm Dispatch** / 新建终端。
3. **`agent.launch` 恒定后台且提前返回；`workspace.create(..., { open: true })` 可一步切焦**：
   - `agent.launch` 硬编码 `presentation: "background"`，且在拿到 `terminalId` 时经 `Promise.race` 立即返回（prompt 在后台异步投递，失败仅写 plugin log，不 reject）。若要自动切焦，必须追加 `terminal.focus({ terminalId })`（需 `workspace:write`）。
   - `workspace.create({ projectId, agent, prompt, open: true })` 一步执行建 worktree + 切到该工作区 + 聚焦新终端，但仅支持 Git 项目且受未决 setup 脚本门禁约束（未决时需 `setup: "skip"` 或由用户在 Orca 内确认）。
4. **Hooks 触发边界与 `local.team-agent-router` 并存规则明确**：
   - 人类在终端（桌面、移动端、配对端）手工输入**永不触发** `agent.prompt.before` 或 `terminal.send`（`inputSource === 'programmatic'` 门禁），因此“手工对话也遵循规范”只能靠 **Explicit Rule Opt-in**。
   - 多插件 hook 链执行顺序：已安装插件优先按 `pluginKey` 字典序升序执行，dev 插件排在后面按加载顺序执行（不保证字典序）。每插件独立 **2,000ms** 超时，默认 `onError: "pass"` fail-open。
   - 为避免与 `team-agent-router` 的 `agent.prompt.before` 提示词注入叠加或被其 `@a/b` 点名正则误伤，`mattpocock-deck` 的 **Runtime Coordination** 在 `agent.prompt.before` 应坚持“纯内存只观测（原样 `return next()`）、不改写 prompt、`<5ms` 返回、`onError: "pass"`”；`agent.tool.after` 为 observe-only 且 `team-agent-router` 仅过滤 `tar_*`，二者天然零冲突（但需注意 `agent.tool.after` 不覆盖 SSH/WSL 远程主机）。
5. **Host API 1.10 无法由状态栏或 worker 原生唤醒指定插件侧栏面板，且状态栏点击不显示 command 返回值**：
   - `contributes.statusBarItems` 严格 schema 禁止 `panel` 字段，`commands.run` 仅含 15 个封闭内置动作（`sidebar.right.toggle` 仅盲切换右侧栏显隐），`plugins.open` RPC 为 `host-admin` 权限（仅 CLI `orca plugin open` 可调）。
   - 更正 `.d.ts` 注释误解：只有 `Settings → Plugins` 里的 Run 按钮会把 command 返回值弹成 toast；**状态栏点击、命令面板、快捷键均丢弃 command 成功返回值**，状态栏点击反馈必须依赖 `statusBar.update`、`notifications.show` 或 `orca.panels.post`（仅送达当前已打开的面板，无缓冲队列）。

---

## 一、精确权限矩阵与 Manifest Schema 校验规则

### 1.1 封闭 Capability 全集（共 15 项）

一手信源：`app.asar.unpacked/out/shared/plugins/capabilities/plugin-capabilities.js:15-49`、`plugin-capability-reach.js:6-24`。

Orca 1.4.309（Host API 1.10）采用严格封闭枚举 `PLUGIN_CAPABILITY_KINDS`（manifest 最多声明 32 项，任何未在集合内的字符串在 `orca plugin validate` 阶段直接拒绝）：

| Capability `kind` | 引入版本 Floor | 可用运行面（Reach） | 宿主审批文案摘要（`PLUGIN_CAPABILITY_DESCRIPTIONS`） |
| --- | --- | --- | --- |
| `workspace:read` | `1.4.160` | worker + panel + editor | 读取项目/工作区（名称、分支、路径、Agent 状态）、终端列表及工作区变更事件 |
| `workspace:write` | `1.4.248` | **仅 `trusted-worker`** | 打开/重命名工作区、隐藏/显示项目、聚焦终端、在 Orca 编辑器打开文件、运行内置命令 |
| `workspace:create` | `1.4.259` | **仅 `trusted-worker`** | 在本地或 SSH Git 项目中创建新分支与 worktree（遵循项目 setup 脚本策略） |
| `agent:read` | `1.4.245` | worker + panel + editor | 列出工作区 Agent 状态与订阅 `agent.status.changed` |
| `agent:launch` | `1.4.248` | **仅 `trusted-worker`** | 在本地与 SSH 工作区启动或恢复 Agent 会话 |
| `terminal:send` | `1.4.160` | **仅 `trusted-worker`** | 新建终端、关闭自有或当前工作区终端、向终端输入文本和命令 |
| `terminal:read` | `1.4.248` | **仅 `trusted-worker`** | 读取本地与 SSH 终端最新输出（最多 2,000 行） |
| `history:read` | `1.4.259` | **仅 `trusted-worker`** | 读取本机（含 WSL）历史 Agent 会话列表元数据（不含对话正文，不含 SSH/远程） |
| `notifications:show` | `1.4.160` | worker + panel + editor | 显示带插件名称标签的桌面通知 |
| `storage:own` | `1.4.245` | worker + panel + editor | 读写插件私有 JSON 存储（单值 ≤256 KiB，总文件 ≤5 MiB，≤1024 keys） |
| `settings:own` | `1.4.160` | worker + panel + editor | 读写插件自身设置（声明 `contributes.settings` 时 manifest 强要求此权限） |
| `secrets:own` | `1.4.245` | worker + panel + editor | 读写插件加密密钥库（依赖 OS Keyring，单值 ≤64 KiB） |
| `appearance:write` | `1.4.251` | **仅 `trusted-worker`** | 发布并应用桌面/编辑器/终端主题配色 |
| `automation:read` | `1.4.259` | **仅 `trusted-worker`** | 列出 Orca 定时自动化任务 |
| `automation:write` | `1.4.259` | **仅 `trusted-worker`** | 创建/修改/删除自动化任务（修改/删除非本插件创建的任务需弹窗确认） |

### 1.2 v0.2 目标能力逐项权限、运行面与参数硬边界

一手信源：`app.asar.unpacked/out/main/chunks/node-cli-startup-DKdsgZw7.js`（`G3` / `S4` / `r4` / `N4` / `B4` / `T3` / `C4` 表）、`app.asar.unpacked/out/shared/plugins/contributions/*.js`、`app.asar::out/main/chunks/main-lazy-plugins-C_-y8LL_.js:204000-210500`。

| 目标能力 / 贡献点 | 精确 `capabilities[].kind` | 可调用面（`surfaces`） | Host API 版本 | 关键 Schema / 运行时硬规则 |
| --- | --- | --- | --- | --- |
| `workspace.readContext` | `workspace:read` | `worker`, `panel`, `editor` | `1.0` | 返回聚焦工作区及最多 50 个终端；**注意**：`panel`/`editor` 调用时经 `xZ` 过滤，若 `workspaceId` 非 `identity:` 且非 `folder` 类型则会被剥离（`main-startup-CXYBxxXL.js:836050`），worker 获取完整 `workspaceId` |
| `workspace.list` / `project.list` / `terminal.list` | `workspace:read` | `worker` | `1.3` / `1.7` / `1.7` | `workspace.list({ includeStatus: true })` 自 `1.7` 支持；`terminal.list` 最多返回 50 个终端 |
| `agents.list` | **`agent:read`** | `worker`, `panel`, `editor` | `1.2`（`workspaceId` 参数自 **`1.10`**） | 传 `workspaceId` 可查非聚焦工作区，不存在时拒错；`state` 为 `working \| blocked \| waiting \| done`，含 `sessionId` 与 `task.title` |
| `agent.status.changed`（事件） | **`agent:read`** | `worker`（`contributes.events`）+ `panel`/`editor`（`events.subscribe`） | `1.0`（`sessionId` 自 `1.8`） | manifest 声明 `contributes.events: [{ on: "agent.status.changed" }]` 但缺 `agent:read` 时 `orca plugin validate` **硬报错** |
| `agent.resume` | **`agent:launch`**（无需 `history:read`） | `worker` | `1.8`（本机历史准备自 `1.9`） | 仅支持 26 种可按 `sessionId` 恢复的 Agent（含 `claude`, `codex`, `dsh`, `opencode`, `gemini` 等）；已有终端在跑时返回 `{ terminalId, started: false }` |
| `agent.listSessions` | **`history:read`** | `worker` | `1.9` | 仅本机 + Windows WSL（不含 SSH/远程、Antigravity IDE 对话、subagent 转录），`limit` 1..200（默认 50），仅返回元数据不含对话正文 |
| `agent.launch` | **`agent:launch`** | `worker` | `1.3` | `prompt` 上限 **4,096 字符**（`T2 = 4096`）；`agent` 必须命中 `TUI_AGENT_CONFIG` |
| `terminal.sendText` | **`terminal:send`** | `worker` | `1.0` | `text` 必非空且 **≤ 4,096 字符**（`k3 = 4096`）；**目标终端必须在当前聚焦工作区**，否则抛 `action_failed` |
| `terminal.focus` | **`workspace:write`** | `worker` | `1.7` | **仅桌面端**（headless 报 `unavailable`）；可跨工作区切焦；被新请求覆盖时返回 `{ focused: false }` |
| `workspace.open` | **`workspace:write`** | `worker` | `1.3` | Git worktree 走 `worktree.activate`；folder 工作区仅桌面端可用 |
| `workspace.create` | **`workspace:create`**；传 `agent` 时额外动态校验 **`agent:launch`**（`paramCapabilities`）；传 `open: true` **不需要** `workspace:write` | `worker` | `1.8` | 传 `prompt` 必须同时传 `agent`；`prompt` 上限 **4,096 字符**（`w2 = 4096`）；仅支持 Git 项目（folder 项目报错）；`baseBranch` 不能以 `-` 开头或含空白 |
| `editor.open` | **`workspace:write`** | `worker` | `1.3` | **仅桌面端**；`path` 必须是工作区内相对路径（禁前导 `/`、Windows 盘符、`..`，最长 1,024 字符） |
| `commands.run` | **`workspace:write`** | `worker` | `1.3` | **仅桌面端**；仅接受 15 个封闭内置动作，永不触发插件 `replaces` 替换 |
| `shell.openExternal` | **`null`（无需任何 capability）** | **`panel`, `editor`（worker 禁调！）** | `1.1` | **仅桌面端隔离框架**；强制 `userActivation: true`（必须在点击/按键事件中调用，否则 `not_permitted`）；仅允许 `http:/https:/mailto:`（≤8,192 字符）；未知 `http(s)` 域名 Orca 自动弹窗征询用户确认 |
| `files.saveAs` | **`null`（无需任何 capability）** | **`panel`, `editor`（worker 禁调！）** | `1.1` | **仅桌面端隔离框架**；强制 `userActivation: true`；`data` 为 `string \| ArrayBuffer \| ArrayBufferView`，上限 **64 MiB**；插件不可见保存路径 |
| `contributes.commands` | 无独立 capability | manifest + `worker`（无 `action` 时） | `1.4.160`（`replaces` 自 `1.4.248`） | 上限 256 项；严格字段 `{ id, title, when?: "global"\|"workspace", action?, replaces? }`；无 `action` 必须声明 `main` + `trusted-worker`；worker 启动时注册未声明命令会立即停掉 worker |
| `contributes.statusBarItems` + `statusBar.update` | **`null`（无需任何 capability）** | manifest + `worker`（`statusBar.update`） | `1.4.248`（`alignment` 自 **`1.4.300`**） | 上限 8 项；严格字段 `{ id, text?(≤64), icon?, tone?, tooltip?(≤256), alignment?("left"\|"right"), command? }`；**严禁 `panel` / `action` 字段**；`command` 必为本插件 `contributes.commands` 中的 id；有 `main` + `statusBarItems` 时插件启用即常驻启动 worker |
| `contributes.hooks`（全部 8 项） | **无额外 capability**（仅需 `main` + `trusted-worker`） | `worker` | `1.4.248` | 封闭集合：`terminal.send`, `workspace.create.before`, `workspace.create.after`, `agent.launch.before`, `agent.prompt.before`, `agent.tool.before`, `agent.tool.after`, `editor.save.before`；严格字段 `{ event, onError?: "pass"\|"deny" }`，禁止重复 event |

### 1.3 隔离沙箱 CLI 实测证据（`orca plugin validate` 与 `orca plugin test`）

所有测试均在临时目录 `/tmp/mpd-research-orca-api/` 执行，未接触 `~/.orca/` 或 live dev 插件。

#### A. 9 组 `orca plugin validate --json` 实测结果

| 用例 | 构造条件 | 实测结果（节选） | 验证结论 |
| --- | --- | --- | --- |
| `case1-valid-full` | v0.2 全量候选 capabilities（10 项）+ events + 5 个 hooks + commands + statusBarItems + `engines.orca: ">=1.4.308"` | `[PASS] valid: true, errors: []` | 全量组合完全通过 Orca 1.4.309 校验 |
| `case2-missing-agent-read` | 订阅 `agent.status.changed` 但移除 `agent:read` | `[FAIL exit=2] contributes.events[1].on: agent.status.changed requires the agent:read capability` | 事件与读权限存在强编译期绑定 |
| `case3-invalid-capability-names` | 填写臆造权限 `terminal:focus`, `editor:open`, `shell:openExternal` | `[FAIL exit=2] capabilities[0..2].kind: must be one of "workspace:read", "workspace:write", ...` | 证实封闭 15 项枚举不可自造 |
| `case4-statusbar-panel-field` | `statusBarItems[0]` 增加 `"panel": "deck"` | `[FAIL exit=2] contributes.statusBarItems[0]: unknown key "panel"` | 证实状态栏不能直接绑定 panel |
| `case5-statusbar-unknown-cmd` | `statusBarItems[0].command = "nonexistent.cmd"` | `[FAIL exit=2] contributes.statusBarItems[0].command: unknown contributed command: nonexistent.cmd` | 证实 `command` 只能指向本插件自身声明的命令 |
| `case6-engine-floor-alignment` | 使用 `alignment: "left"` 但 `engines.orca: ">=1.4.259"` | `[FAIL exit=2] engines.orca: must be at least >=1.4.300, because contributes.statusBarItems[0].alignment needs Orca 1.4.300` | 证实字段级 `engines.orca` 最低版本门禁 |
| `case7-cmd-invalid-action` | `commands[0].action = "panel.open"` | `[FAIL exit=2] contributes.commands[0].action: unknown built-in action: panel.open` | 证实内置 action 列表不含打开插件面板 |
| `case8-surface-mismatch` | worker 调 `shell.openExternal` + panel 调 `terminal.focus` | `[PASS with 2 warnings]` 静态扫描精准告警：`calls host method "shell.openExternal" from the worker, which cannot call it (surfaces: panel, editor)` 与 `calls host method "terminal.focus" from panels, which cannot call it (surfaces: worker)` | 证实 `plugin-host-call-validation.js` 静态检查运行面错配 |
| `case9-hooks-zero-caps` | 声明全部 5 个候选 hooks 且 `capabilities: []` | `[PASS] valid: true, errors: []` | 证实 `contributes.hooks` 不依赖任何额外 capability |

#### B. 4 组 `orca plugin test`（真实 `orca/testing` `mockHost`）实测结果

在 `/tmp/mpd-research-orca-api/probe-test-matrix` 中使用 `mockHost` + `mountWorker` 实测所有 22 个 host 方法在零权限下的拒绝码、`workspace.create` 条件权限及 hook 不可变字段剥离（4/4 passed）：

- 零权限精确拒绝码验证：
  - `agents.list` → `capability_denied: "agents.list needs the agent:read capability"`
  - `agent.listSessions` → `capability_denied: "agent.listSessions needs the history:read capability"`
  - `agent.resume` → `capability_denied: "agent.resume needs the agent:launch capability"`
  - `terminal.focus` / `workspace.open` / `editor.open` / `commands.run` → `capability_denied: "... needs the workspace:write capability"`
  - `statusBar.update` → **`OK`**（零权限即可调用）
  - `shell.openExternal` / `files.saveAs`（在 worker 调用）→ **`not_permitted`**（`"... is not available to workers"`）
- `workspace.create` 条件权限验证：
  - 仅授予 `["workspace:create"]` 时：`workspace.create({ projectId: "p1", name: "x", open: true })` → **`OK`**（证实 `open: true` 不需 `workspace:write`）；而传 `agent: "claude", prompt: "hi", open: true` → **`capability_denied: "workspace.create with agent needs the agent:launch capability"`**。
  - 授予 `["workspace:create", "agent:launch"]` 后带 `agent` + `prompt` + `open: true` → **`OK`**。
- Hook 可变字段过滤与 observe-only 验证：
  - `agent.prompt.before` 返回 `next({ ...event, prompt: "[deck] " + event.prompt, terminalId: "hacked-should-be-ignored" })` → 宿主决策保留 `prompt: "[deck] hello"`，静默丢弃 `terminalId` 篡改（保持 `"t1"`）。
  - `agent.tool.after` 返回 `{ deny: "should-be-ignored-observe-only" }` → 宿主忽略拒绝，返回 `{ kind: "continue", event }`。

### 1.4 面向 v0.2 的权限增量预算建议（对比 v0.1 基线）

v0.1 已申 4 项：`workspace:read`、`agent:launch`、`terminal:send`、`settings:own`。按 v0.2 规划目标（**Quick Dispatch** + 自动切焦 + **WorkRoute** + **Ticket Worktree** + 原生桌面联动）拆解增量：

| 权限 | 状态 | 支撑的 v0.2 核心体验 | 预算评估 |
| --- | --- | --- | --- |
| `workspace:read`, `agent:launch`, `terminal:send`, `settings:own` | v0.1 已有 | 工作区/终端读取、新终端启动、已有终端输入、设置 | 保留（`agent:launch` 同时覆盖 `agent.resume` 与 `workspace.create({ agent })`） |
| `workspace:write` | **v0.2 必增** | **Quick Dispatch** 自动切焦（`terminal.focus`）、**WorkRoute** 跨工作区跳终端（`terminal.focus` / `workspace.open`）、直接用 Orca 编辑器打开本地工单/规则文件（`editor.open`） | 高收益必选 |
| `agent:read` | **v0.2 必增** | **WorkRoute** 实时聚合与状态推送（`agents.list` 含 `workspaceId` 跨工作区查询 + `agent.status.changed` 事件） | 高收益必选 |
| `workspace:create` | **v0.2 必增** | **Ticket Worktree** 并发工作区创建（`workspace.create({ projectId, name, agent, prompt, open: true })`） | 高收益必选 |
| `notifications:show` | **v0.2 推荐** | 状态栏点击结果反馈（因状态栏丢弃 command 返回值）、后台派发/阻塞提醒 | 收益清晰、面窄 |
| `history:read` | **v0.2 按需可选** | **WorkRoute** 展示历史可恢复会话列表（`agent.listSessions`）；若仅恢复本次插件记录过的 `sessionId`，`agent.resume` 无需此权限 | 涉及本机全量历史会话标题，建议经权限预算门禁审查后再决定是否纳入 v0.2 |
| `storage:own` | **v0.2 按需可选** | 若将 **WorkRoute** 绑定表、Onboarding 状态或 pending 视图跳转意图写入 Orca 共享存储（panel 与 worker 双向 `onDidChange` 同步） | 私有目录存储，风险极低 |
| `terminal:read` / `automation:*` / `secrets:own` / `appearance:write` | **v0.2 不申请** | v0.2 无读取终端原始屏内容、定时任务、密钥托管或改主题需求 | 严格排除，杜绝滥申 |

---

## 二、送达与切焦实测语义

### 2.1 `terminal.sendText` 源码级真实路径（重大差异！）

一手信源：`app.asar::out/main/chunks/main-lazy-plugins-C_-y8LL_.js:204735-205150,214926`、`app.asar::out/main/chunks/packed-backend-BuEdMvgI.js:3935742,4078116-4083600,10482500-10486000,10589629-10591500`、`app.asar::out/cli/terminals/terminal-send.js`、`app.asar::out/shared/agent-launch/catalog/tui-agent-config.js`。

对比 **Host API `terminal.sendText`** 与 **CLI `orca terminal send --text ... --enter`** 两条完全不同的后端链路：

| 维度 | Host API `orca.host.call('terminal.sendText', { terminalId, text, enter })` | CLI `orca terminal send --terminal <id> --text <prompt> --enter` |
| --- | --- | --- |
| 后端入口函数 | `main-lazy-plugins` → `r.sendTerminal(id, { text, enter }, { inputKind: 'driving' })` | `terminal.send` RPC 携带 `agentPrompt: true`；若目标终端运行已就绪 Agent（`isTerminalRunningSettledPromptAgent`），走 **`t.sendTerminalAgentPrompt(...)`** |
| 作用域限制 | **强制校验当前聚焦工作区**：`resolveActiveWorktreeContext()` 查不到该 `terminalId` 即抛 `action_failed: "terminal is outside the active worktree"` | 可指向任意工作区的显式 terminal handle |
| 字符/字节上限 | **`text.length <= 4,096` 字符**（`k3 = 4096`，`min(1)`） | `Vy = 16,777,216` 字节（16 MiB） |
| 括号粘贴（`\x1b[200~...\x1b[201~`） | **不包裹！** 直接通过 `RuntimeTerminalWriter.writeAction` 将 `text` 按 `By = 16,384` 字节分片原样写入 PTY | **自动包裹！** 通过 `KSn` / `SAn` 包裹 `\x1b[200~${hx(text)}\x1b[201~` 并清洗内部 ESC（`hx` 将 `\x1b` 替换为 `<ESC>` 防逃逸） |
| 回车提交与时序控制 | `writeChunks` 写完原始文本后，若 `enter: true`：仅当单行且 `claimIdleShellPrompt` 命中时立即写 `\r`；否则等待 `GSn(platform, text, agent)`（`500ms + ceil(bytes/4096)ms` + 特定 agent 每行 settle，封顶 20s）后写单个 `\r` | 走 `writeTerminalAgentPrompt` + `YSn`：对 `claude` 与 `codex` 启用 `createAgentPromptRenderGate` 等待 TUI 渲染就绪、权限门控（`permissionGuard`）、Codex `submitRetryDelayMs: 1200` 等 Agent 专属提交重试，并返回持久化 prompt receipt |
| 触发的 Plugin Hook | 触发 **`terminal.send`**，**绝不触发 `agent.prompt.before`** | 触发 **`agent.prompt.before`**，不触发 `terminal.send` |

#### 对正在等待输入的 Claude Code / Codex CLI 终端的具体表现结论

1. **单行短提示词（不含 `\n`/`\r`，≤4,096 字符）+ `enter: true`**：
   - `terminal.sendText` 会先写纯文本，再等待 ≥500ms（`wSn = 500`）后单独写入 `\r`。在 Claude Code / Codex 处于空闲输入提示符状态时，单行文本通常能够稳定提交。
2. **多行提示词（含 `\n`）+ `enter: true`**：
   - **不可靠！** 因为 `terminal.sendText` **不包裹括号粘贴**，直接向 PTY 发送包含裸 `\n` 的多行字符串。对于处于 TUI Raw 模式的 Claude Code / Codex，裸 `\n` 可能被当作回车提前触发分段提交、破坏草稿或在首个换行处即启动模型推理，后续行沦为堆积输入或被截断。
3. **插件能否自行手工包裹 `\x1b[200~...\x1b[201~` 再调 `terminal.sendText`？**
   - 经查 `j3` 参数校验（`t.Y().min(1).max(4096)`）及 `sendTerminal` 路径，Orca 并未禁止 `text` 含 `\x1b`。但**不建议作为主路径**：
     - 若目标终端实际是普通 shell 或尚未开启 DEC mode 2004（bracketed paste）的进程，会打出原始转义序列乱码；
     - 若 prompt 自身包含 `\x1b[201~`，未清洗会提前闭合粘贴块引发命令注入；
     - 即使手工包裹，仍缺少 `agentPrompt` 链路的 Render Gate（`claude` 的 `pasteNeedsTypedRequest: true`、渲染完成确认）和权限冲突检测（目标 Agent 正在弹工具审批对话框时盲写会导致审批误确认或输入丢失），且依然受限于 4,096 字符与当前聚焦工作区约束。
4. **v0.2 推荐的送达分层策略**：
   - **Quick Dispatch（新建会话，首选）**：调用 `agent.launch({ workspaceId, agent, prompt })`（≤4,096 字符）。查 `tui-agent-config.js:17-66`，`claude` 与 `codex` 均配置为 `promptInjectionMode: 'argv'`、`argvPromptSeparator: '--'`（`claude` 还支持 `--prefill`），Orca 会直接通过 CLI 位置参数而非 PTY 键入投递初始提示词，**彻底规避多行换行与粘贴竞态**。
   - **Quick Dispatch（Ticket Worktree）**：调用 `workspace.create({ projectId, name, agent, prompt, open: true })`（同样走 `argv` 启动投递，≤4,096 字符）。
   - **向已有 Agent 终端送达多行/长提示词（或 >4,096 字符）**：
     - 若目标为本机工作区，优先经 `trusted-worker` 调用 `orca terminal send --terminal <id> --text <prompt> --enter`（利用 Orca 原生 `agentPrompt: true` 括号粘贴 + Render Gate + 权限保护 + 16 MiB 上限，参考 `team-agent-router/src/core/orca-dispatcher.js` 的 CLI 优先模式）；
     - 若仅用 Host API `terminal.sendText`（如远程/SSH 或纯 Host API 回退），仅对单行/折叠为单行的短提示词使用 `enter: true`，对多行提示词强制降级为 **Confirm Dispatch**（或 `agent.launch` 新开终端 / 写临时任务文件由 Agent 读取）。

### 2.2 `agent.launch`、`workspace.create`、`terminal.focus`、`workspace.open`、`agent.resume` 切焦与边界行为

一手信源：`app.asar::out/main/chunks/main-lazy-plugins-C_-y8LL_.js:183480-187100,193330-197500`、`app.asar::out/main/chunks/packed-backend-BuEdMvgI.js:4377758-4379900`、`app.asar::out/main/chunks/main-startup-CXYBxxXL.js:856624`。

1. **`agent.launch({ workspaceId, agent, prompt? })`**：
   - **后台启动，绝不自动切焦**：内部硬编码 `presentation: "background"`、`launchSource: "plugin"`。
   - **提前返回（Early Resolve）**：通过 `Promise.race([onAgentLaunchPublished, rpcPromise])` 在终端 handle 一创建即返回 `{ terminalId }`，此时 `prompt` 可能尚未送达 Agent；若后台送达失败（包括被 `agent.prompt.before` hook 拒绝），调用方不会收到异常，Orca 仅在插件日志写入 `agent.launch: the prompt did not reach <terminalId>`。
   - **切焦衔接**：收到 `{ terminalId }` 后紧接调用 `orca.host.call('terminal.focus', { terminalId })`（需 `workspace:write`）即可完成 **Quick Dispatch** 自动切焦。
   - **终端归属记录**：Orca 内部 `Ol(pluginId, terminalId)` 记录该插件打开的最近 128 个终端（允许后续 `terminal.close` 关闭）。
2. **`workspace.create({ projectId, hostId?, name?, baseBranch?, agent?, prompt?, setup?, open? })`**：
   - **一步建仓 + 切焦**：当 `open: true` 时，内部同时向 `worktree.create` / `agent.launch` 传入 `activate: true, navigation: "host", presentation: "focused"`，**无需再单独调 `workspace.open` 或 `terminal.focus`**，且**不需要 `workspace:write` 权限**。
   - **未决 Setup 脚本硬约束**：若项目配置了未审批的 setup 脚本且未传 `setup: "skip"`，调用直接抛 `action_failed: "this project's setup script needs a decision; pass setup: 'skip' or create it in Orca"`。v0.2 建 **Ticket Worktree** 失败时应识别该报错并引导用户确认或重试 `setup: "skip"`。
   - **仅支持 Git 项目**：对 folder 项目调用直接抛 `action_failed: "folder projects have no worktrees"`。
   - **部分成功恢复信息**：若 worktree 已创建成功但随后的 `agent` 启动失败，`Qf` 会查找新创建的 worktree 并在报错中附带其 id，避免静默产生孤儿 worktree。
3. **`terminal.focus({ terminalId })`**：
   - **跨工作区切焦 + 窗格高亮**：桌面端经 `main-startup` 向渲染层发送 `ui:activateWorktree` 与 `ui:focusTerminal`（附带 `flashFocusedPane: true, scrollToBottomIfOutputSinceLastView: true`），会把目标工作区切到前台并高亮聚焦目标窗格。
   - **非异常失败返回 `{ focused: false }`**：内部走 `terminalFocusNavigationCoalescer` 合并并发焦点请求——若另一个更新的切焦请求覆盖了它、或桌面渲染层未执行导航，返回 `{ focused: false }` 而非抛错。
   - **常见错误码**：
     - `unavailable`：非桌面端（headless `orca serve`）或渲染窗口不可用（`renderer_unavailable`）；
     - `action_failed`：终端已退出、句柄过期或找不到（`terminal_exited` / `terminal_handle_stale` / `terminal_not_found` → `"no live terminal has this id"`）；
     - `capability_denied`：缺少 `workspace:write`。
4. **`workspace.open({ workspaceId })`**：
   - Git worktree 走 `worktree.activate`（本地与配对主机均可用），folder 工作区走 `renderer.openFolderWorkspace`（仅桌面端可用）。
   - 多主机同名歧义时抛 `action_failed: "two hosts have a workspace with this id; use the id workspace.list gives"`（应始终优先使用 `workspace.list` 返回的 `identity:...` 规范 id）。
5. **`agent.resume({ workspaceId, agent, sessionId })`**：
   - 恒定 `presentation: "background"`，**不自动切焦**。
   - 若 Orca 已有终端正在运行该会话，不新开窗格，直接返回 `{ terminalId, started: false }`（`disposition: "adopted"`）；若不在运行，本机工作区会自动调用 `aiVault.prepareSessionResume` 准备账号与转录路径后在后台新开终端恢复，返回 `{ terminalId, started: true }`。
   - 配合 `terminal.focus({ terminalId })` 即可实现 **WorkRoute** 点击会话卡片“在跑直跳、已停恢复并聚焦”的统一体验。

---

## 三、运行时 Hooks 与多插件共存（含 `local.team-agent-router`）

### 3.1 Hooks 精确载荷、可变字段与拦截能力

一手信源：`app.asar.unpacked/out/main/chunks/node-cli-startup-DKdsgZw7.js:51572-51900,329000-335000`、`app.asar::out/main/chunks/packed-backend-BuEdMvgI.js:4081200-4084000,6991523-6994500`、`app.asar::out/main/chunks/packed-backend-startup-0mweemKv.js:1135412,5536989`。

| Hook 名称 | 精确 Event 载荷字段 | `next(event)` 可变白名单 | 拦截能力（`result`） | 触发边界与盲区 |
| --- | --- | --- | --- | --- |
| `agent.prompt.before` | `{ agent: string \| null, terminalId: string, prompt: string (≤16MiB), inputKind: "driving" \| "orchestration" \| "launch" }` | `["prompt"]` | `{ deny: string (1..500) }` | **触发**：`agent.launch` prompt、`workspace.create({ agent, prompt })`、Orchestration 派发、issue/task prompt、`orca terminal send --text ... --enter`（运行中 Agent）。<br>**不触发**：**人类手工键盘输入（桌面/手机/配对端）绝不触发**；插件 `terminal.sendText` 绝不触发（走 `terminal.send`）。同终端写入按 `AAn` 串行保序。 |
| `terminal.send` | `{ terminalId: string, text: string (≤16MiB), enter: boolean, inputKind: "driving" \| "orchestration" \| "launch" }` | `["text", "enter"]` | `{ deny: string (1..500) }` | **触发**：插件 `terminal.sendText`、非 Agent 终端的 CLI `orca terminal send`、launch draft。<br>**不触发**：人类手工打字、`query-reply`、`bypassPluginHooks: true`、空文本、以及已分流至 `agent.prompt.before` 的 Agent prompt。 |
| `agent.launch.before` | `{ agent: string, workspaceId: string \| null, workspaceKind: "worktree" \| "folder" \| null, terminalId?: string, command: string, env: Record<string, string> }` | `["command", "env"]`（`env` 禁 `ORCA_*` 前缀，≤64 项，单值 ≤32KiB） | `{ deny: string (1..500) }` | **触发**：新 tab、workspace create、CLI、automation、orchestration 启动 Agent CLI。<br>**不触发**：**恢复已保存会话**（`resumeOrigin !== undefined \|\| resumeProviderSession !== undefined` 或 `spawnIntent` 为恢复类）不触发（`packed-backend-startup:5536989`）。 |
| `agent.tool.after` | `{ agent: string, workspaceId: string \| null, terminalId?: string, tool: string (≤256), input: JsonValue, callId?: string (≤256), output?: JsonValue }` | `[]`（只读不可改） | `null`（**Observe-only**，不等待、结果与 `onError: "deny"` 均忽略） | **触发**：经 Orca 本地 Agent Hook HTTP Listener（`U6` / `B6` / `F6`）归一化 `post_tool_use`、`post_tool_use_failure`、`after_tool`、`post_tool`、`post_tool_call`、`tool.result`、`tool_execution_end`。<br>**不触发 / 盲区**：**SSH / WSL 远程主机上的 Agent 不触发**；仅对向 Orca 上报上述工具结束钩子的本机 Agent 生效（如 Claude Code、Copilot、Antigravity、Pi/OMP/Prime-Agent、Amp 等），未挂工具钩子的 Agent（如标准 Codex CLI 会话）不触发。 |
| `agent.tool.before` | `{ agent: string, workspaceId: string \| null, terminalId?: string, tool: string, input: JsonValue, callId?: string }` | `["input"]` | `{ deny: string }`（**仅 Claude Code 阻塞等待并生效**，总 HTTP 预算 `L6 = 6000ms`；其余 Agent 退化为 observe-only） | 同上，不支持 SSH / WSL。 |
| `workspace.create.after` | `{ workspaceId: string, kind: "worktree" \| "folder", path: string, branch: string }` | `[]`（只读） | `null`（**Observe-only**，不等待） | 创建 Git worktree 或 folder workspace 后异步触发。 |
| `workspace.create.before` | `{ kind: "worktree" \| "folder", projectId: string, name: string, branch?: string, base?: string }` | `["name", "branch", "base"]` | `{ deny: string }` | 创建前同步拦截/改名。 |

### 3.2 2 秒超时、错误处理与安全过滤（源码实证 `yji` / `_ji`）

一手信源：`app.asar::out/main/chunks/packed-backend-BuEdMvgI.js:6991800-6993400`、`app.asar::out/main/chunks/main-lazy-plugins-C_-y8LL_.js:146467-147200`。

1. **按参与者独立计时（`deadlineMs = 2000`）**：
   - `yji` 遍历 `participants` 数组，对**每个插件单独**套用 `gji(invoke(...), 2000)`，而非整条链共享 2 秒；如果该插件 worker 尚未启动，会先执行 `gji(start(plugin), startTimeoutMs)`（冷启动另计超时）。
   - 注意：`bl()` 规定凡声明了 `main` + `contributes.hooks`（或 `statusBarItems`）的已批准插件，在启用期间 worker 会自动保活（`main-lazy-plugins:145000`），正常不会每次冷启动。
2. **Fail-Open 默认与 `onError: "deny"` 规则**：
   - 当插件超时（>2,000ms）、抛异常、worker 崩溃或返回非合法决策对象时：
     - 若 manifest 未设 `onError` 或为 `"pass"`（默认）：写入插件告警日志 `hook <event> skipped after <ms>ms: <reason>`，**跳过本插件并保持当前最新 payload 继续执行下一个插件**（fail-open）。
     - 若 manifest 设为 `"onError": "deny"` 且该 hook 支持拒绝（`r.result !== null`）：直接中止链条并返回 `{ kind: "deny", pluginKey, reason }`，上层抛 `PluginHookDeniedError`（RPC code `denied_by_plugin`）。
     - **例外**：如果插件在 hook 执行途中被禁用、重载或审批失效（抛出 `vji` 内部错误），即使配置了 `onError: "deny"` 也会被强制降级为 pass，防止已禁用插件锁死宿主。
   - **Observe-only hooks**（`agent.tool.after`、`workspace.create.after`）：底层走 `T6` fire-and-forget，宿主不等待其完成，`onError: "deny"` 被显式忽略（`r.result === null`）。
3. **修改白名单与二次合法性校验（`_ji` + `assertRewrittenTerminalTextAllowed`）**：
   - 宿主只从 `next(payload)` 中拷贝 `i.mutable` 白名单字段，其余字段改动一律丢弃；合并后再经 Zod `payload.safeParse` 校验（不合法则忽略本插件变更并记日志）。
   - 若 `agent.prompt.before` 或 `terminal.send` 修改了文本，宿主还会额外跑 `assertRewrittenTerminalTextAllowed` 检查（`packed-backend:4082679`）。

### 3.3 多插件链式执行与 `local.team-agent-router` 共存边界

一手信源：`app.asar::out/main/chunks/main-lazy-plugins-C_-y8LL_.js:146150-146500`、`/Users/mm-kzl/orca/workspaces/Orca-plugin/perch/plugins/team-agent-router/{orca-plugin.json,src/worker.ts:898-934,src/core/prompt-gate.js}`。

#### 1. 精确执行顺序（`wl(event, state)`）

```js
// app.asar::out/main/chunks/main-lazy-plugins-C_-y8LL_.js:146150
function wl(e, t) {
  let n = t.plugins().filter(n => !a.Eh(n) && n.manifest.main !== void 0 &&
    n.manifest.contributes.hooks.some(t => t.event === e) && t.isRuntimeApproved(n));
  return [
    ...n.filter(e => !e.isDev).sort((e, t) => e.pluginKey < t.pluginKey ? -1 : +(e.pluginKey > t.pluginKey)),
    ...n.filter(e => e.isDev)
  ];
}
```

- **顺序规则**：
  1. 所有**非 dev 已安装插件**排在前面，按 `pluginKey`（`<publisher>.<id>`）**字典序升序**串行执行。未来通过 catalog 安装后：`mm-zcx.mattpocock-deck` **必然先于** `mm-zcx.team-agent-router` 执行。
  2. 所有 **dev 加载插件**（`isDev === true`）排在已安装插件之后，**按发现/加载数组原序**执行（未做字典排序）。因此当前本机同为 dev 加载的 `local.mattpocock-deck` 与 `local.team-agent-router` **不能假设谁先谁后**。
- **链式传递**：插件 A 返回 `next(modifiedEvent)` 后，经 `_ji` 过滤的 `modifiedEvent` 直接作为插件 B 的 `event` 入参；任一插件返回 `{ deny }` 即短路中止，后续插件不会执行。

#### 2. 与 `team-agent-router` 的具体交互风险与规避方案

对照 `team-agent-router/src/worker.ts:899-933` 与 `src/core/prompt-gate.js:1-81`：

| Hook | `team-agent-router` 当前行为 | 与 `mattpocock-deck` 并存时的冲突点 | v0.2 设计护栏 |
| --- | --- | --- | --- |
| `agent.prompt.before`（`onError: "pass"`） | 1. 跳过条件：prompt 含 `[Team Agent Router]` 或 `# 团队成员身份：`，或 `inputKind === 'orchestration'`。<br>2. 若工作区开启 Team Mode：在 prompt 头部注入 `LEAD_ACTIVATION_MESSAGE + "\n\n"`。<br>3. 若 Team Mode 关闭但 prompt 含裸 `@namespace/role`（命中 `MENTION_RE`，代码块外）：在头部注入单轮点名引导语。<br>4. 异步记录 `prompt_gate` 日志。 | **冲突 1（双前置注入叠加）**：若 `mattpocock-deck` 也改写 `prompt` 加头，Team Mode 开启时会叠出两段系统头，挤占提示词上下文。<br>**冲突 2（`@owner/repo` 误触发单轮点名！）**：`MENTION_RE` 为 `/(?<![\w.+/@:-])@([a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*)/gi`。若 `mattpocock-deck` 派发的 prompt 在代码块外写出 `@mm-zcx/Orca-plugin` 这类带 `@` 的仓库/组织引用，即使 Team Mode 关闭也会触发 `team-agent-router` 误注入角色调度头！<br>**冲突 3（延迟叠加）**：`team-agent-router` 内部在未命中 bypass 时会 `await resolveFocusedWorkspace()` + `await service.sessionMode()`；若 `mattpocock-deck` 也做慢异步调用，两次串行耗时累加将拖慢每次 **Quick Dispatch**。 | 1. **Runtime Coordination** 在 `agent.prompt.before` 中默认**纯观测（原样 `return next()`），不改写 prompt**，仅在内存中解析工单号/关联 `terminalId ↔ ticketId`（<5ms，零磁盘/进程 IO，显式 `onError: "pass"`）。<br>2. `mattpocock-deck` 构造派发 prompt 时，引用仓库一律写作 `` `mm-zcx/Orca-plugin` ``（不加裸 `@` 前缀，或置于反引号代码块内），彻底避免误触发 `team-agent-router` 的 `MENTION_RE`。<br>3. 不做对执行先后顺序的假设。 |
| `agent.tool.after`（`onError: "pass"`） | 仅过滤 `event.tool.includes('tar_')`，fire-and-forget 记录遥测，无返回值。 | **零写冲突**（Observe-only 且工具前缀正交）。需注意两个插件都会收到所有工具调用事件，应保持过滤逻辑 O(1) 轻量。 | `mattpocock-deck` 仅关注 `deck_*` MCP 工具及关心的完成信号（如 git/gh/test 工具完成），纯内存更新 **WorkRoute** 活动时间戳并节流（≥500ms）推送面板，绝不阻塞。 |
| `agent.launch.before` | `team-agent-router` 未注册此 hook。 | 无冲突。若 `mattpocock-deck` v0.2 仅需在启动新 Agent 时注入少量环境变量（如 `ORCA_MPD_TICKET_ID`，禁止 `ORCA_*` 前缀！须用 `MPD_*` 等非 `ORCA_` 名称），须避开 `ORCA_` 保留前缀校验！ | **重要硬限制**：`agent.launch.before` 的 `env` 校验规则 `a6` 明确拒绝所有以 `ORCA_`（不区分大小写）开头的变量名（`ORCA_* variables are reserved`），自定义环境变量必须用 `MPD_*` 等前缀。 |

---

## 四、状态栏、命令面板与侧栏面板联动能力实测

一手信源：`app.asar.unpacked/out/shared/plugins/contributions/{plugin-status-bar-item-contribution,plugin-command-contribution,plugin-command-actions}.js`、`app.asar::out/renderer/assets/{StatusBar-SQj83sH2,App-Dpj2Eqnf,WorktreeJumpPalette-CSFNdUwt,PluginsSettingsSection-BexmgvNk,plugin-view-request-handler-DEIl-OtL}.js`、`app.asar::out/main/chunks/{main-lazy-plugins-C_-y8LL_,packed-backend-BuEdMvgI}.js`。

### 4.1 状态栏点击能做什么、不能做什么

| 交互目标 | Host API 1.10 原生支持？ | 源码实证与硬限制 |
| --- | --- | --- |
| 点击状态栏触发本插件 worker `command` | **支持** | `contributes.statusBarItems[].command` 绑定本插件 `contributes.commands[].id`；若 `when: "workspace"` 且当前不在工作区页，按钮自动置灰（`aria-disabled`, tooltip 追加不可用说明）。 |
| 点击状态栏直接打开/唤醒本插件侧栏面板（如 Deck 面板） | **原生 Host API 不支持** | 1. `statusBarItems` 严格 schema 禁止 `panel` 字段（`case4` 实测报错 `unknown key "panel"`）。<br>2. `HostMethods` 中不存在 `panels.open` / `panels.reveal` 方法。<br>3. `commands.run` 的 15 个封闭内置动作仅含 `sidebar.right.toggle`（**盲切换开关**，无法指定切到哪个插件 tab；若右侧栏已打开，调用反而会关闭它！）。<br>4. 唯一能打开指定插件面板的 `plugins.open` RPC 在 `packed-backend-BuEdMvgI.js:10255802` 标注 `permission: "host-admin"`，仅暴露给 `orca plugin open <plugin-key> [panel-id]` CLI，未向插件 Host API 开放。 |
| 点击状态栏后自动把命令返回值（字符串/JSON）弹成快捷结果 Toast | **状态栏/命令面板/快捷键均不支持！**（仅 Settings 页 Run 按钮支持） | **纠正 `orca/worker/index.d.ts:85` 注释偏差**：实查渲染层 4 处调用点：<br>- `StatusBar-SQj83sH2.js:15431`：`Oe(e.command, "plugin-palette").catch(() => M.error(...))`——**完全丢弃成功返回值**；<br>- `WorktreeJumpPalette-CSFNdUwt.js:127644`：`await cn(e, "plugin-palette"), { status: "ok" }`——**完全丢弃成功返回值**；<br>- `App-Dpj2Eqnf.js:2544938`（快捷键）：`Zon(t, "plugin-keybinding").catch(Bsn)`——**完全丢弃成功返回值**；<br>- 仅 `PluginsSettingsSection-BexmgvNk.js:144021`（Settings → Plugins 页面的 Run 按钮）会格式化返回值（≤200 字）并弹出 `T.success` toast。 |
| 点击状态栏后动态刷新状态栏文本/图标/颜色/Tooltip | **支持（零额外权限）** | `orca.host.call('statusBar.update', { id, text?, icon?, tone?, tooltip?, visible? })` 无需 capability，桌面端即时生效（持续到 Orca 重启或插件禁用）。 |
| 点击状态栏后弹出系统桌面通知 | **支持（需 `notifications:show`）** | `orca.host.call('notifications.show', { title, body })` 弹出带插件名标签的桌面通知。 |
| 点击状态栏后让**已打开/后台存活**的面板切换到指定视图（如新建需求弹窗、**WorkRoute** 抽屉） | **支持（通过 `orca.panels.post`）** | `main-lazy-plugins:154646`：`onWorkerPost` 向当前所有属于本插件的打开 `channels` 广播 `{ kind: 'message', event, payload }`（上限 **256 KiB**、**200 条/10 秒**，超限丢弃并写日志）。**但若面板未打开或已关闭，`panels.post` 会静默丢弃、无缓冲队列、也不会拉起面板。** |

### 4.2 `whenHidden: "keep"` 的真实边界

一手信源：`app.asar.unpacked/out/shared/plugins/contributions/plugin-panel-contribution.js:105-108`。

- 仅 `ui: "html"` 面板支持 `whenHidden: "keep"`（`mattpocock-deck` 当前正是 `ui: "html", whenHidden: "keep"`）；`components` 面板会忽略并告警。
- `keep` 是 **best-effort 提示而非保证**：Orca 仅保活少量隐藏页面，当空间不足、隐藏过久、插件重载或页面崩溃时仍会无通知关闭页面。
- 因此，如果状态栏命令要“切换到新建需求弹窗或 **WorkRoute** 视图”，正确工程模式是**双写组合**：
  1. 立即调用 `orca.panels.post('deck.navigate', { view: 'workroute' | 'new-issue', ts })`——若面板当前可见或 `keep` 存活，立即切视图；
  2. 同时在 worker 内存中保存一份带短 TTL（如 15s）的 `pendingNavigationIntent`（或写入 `storage:own`），面板每次冷启动/首次挂载向 worker `plugin.request('deck.bootstrap')` 时一并取回并消费该意图；
  3. 同步通过 `statusBar.update`（及按需 `notifications.show`）提供明确反馈；
  4. **关于唤起右侧栏面板的边界决策项（供规格评审拍板）**：
     - **纯 Host API 方案（最合规、跨本机/远程一致）**：状态栏点击负责轻量动作（如直接刷新计数、触发环境检查、通知提示、对已开面板切视图），不试图强行弹出未打开的右侧栏；同时向 Orca 上游提 Host API 诉求（增加 `panels.open` 或 `statusBarItems[].panel`）。
     - **桌面本机 CLI 逃生舱方案（需规格评审显式权衡）**：`trusted-worker` 在本机桌面端技术上可调用 `orca plugin open <pluginKey> deck`（触发 `host-admin` 的 `plugins.open` RPC 打开右侧栏并切到 `deck` tab），但该方式属于非 Host API 契约的外部进程调用，仅限本机桌面端且依赖本机 `orca` CLI 可达，远程/headless 环境不可用，必须带静默降级（失败时回退为 `notifications.show` 引导用户点击右侧栏图标）。

---

## 五、对 Orca MattPocock Deck v0.2 架构设计的关键硬约束清单

1. **所有 Host API 文本投递均受 4,096 字符硬顶**：`terminal.sendText`、`agent.launch`、`workspace.create` 三个接口的 `text`/`prompt` 均被 Zod 硬限制在 `1..4096` 字符；超过该长度（如长 Skill 模板 + 完整工单上下文）必须改走（a）写工作区外/临时上下文文件让 Agent 读取，或（b）本机 `orca terminal send` CLI（上限 16 MiB）。
2. **`terminal.sendText` 双重陷阱**：（a）只能发给**当前聚焦工作区**的终端（跨工作区须先 `terminal.focus` / `workspace.open`）；（b）**不包裹括号粘贴**，多行 prompt 裸发给 Claude Code / Codex 终端不可靠。
3. **`shell.openExternal` 与 `files.saveAs` 必须放在面板侧点击回调中调用**：不能放进 worker RPC 链路，因为二者均为 `panel`/`editor` 专属且强校验 `navigator.userActivation.isActive`，同时二者**不消耗任何 manifest capability**。
4. **`agent.launch.before` 环境变量禁 `ORCA_*`**：若通过 `agent.launch.before` 注入上下文环境变量，键名严禁 `ORCA_` 前缀（须用 `MPD_` 等前缀），且最多 64 个变量。
5. **与 `team-agent-router` 零冲突共存准则**：
   - `mattpocock-deck` 在 `agent.prompt.before` 坚持纯内存观测（`return next()`）、不改写 prompt、`onError: "pass"`；
   - 派发 prompt 中避免在代码块外出现裸 `@owner/repo` 字样，防止误触发 `team-agent-router` 的单轮点名注入正则；
   - `agent.tool.after` 仅在本地托管 Agent 生效且不覆盖 SSH/WSL，**WorkRoute** 必须以 `agents.list` + `agent.status.changed` 为主状态源，以 `agent.tool.after` 为增强型辅助活动信号。
6. **状态栏交互预期对齐**：不依赖 `orca.commands.register` 返回字符串弹出 toast（状态栏与命令面板均不渲染它）；用 `statusBar.update` + `notifications.show` + `panels.post`（配 worker pending intent）闭环交互，并将“是否允许桌面端用 `orca plugin open` CLI 唤起面板”列为明确设计取舍项。
