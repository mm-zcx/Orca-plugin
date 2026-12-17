# 跨工单设计一致性与对抗审校报告（Audit & Reconciled v0.2 Baseline）

- **审校对象**：`mm-zcx/Orca-plugin` 已关闭设计决策票 `#5`、`#6`、`#7`、`#8`、`#9`（父地图 `#2`）
- **核验真源**：
  - 一手调研：`#3`（`/tmp/orca-mattpocock-research/wayfinder/featherhunter-ux-mechanisms.md`）、`#4`（`/tmp/orca-mattpocock-research/wayfinder/orca-1.4.308-capabilities-and-hooks.md`）
  - 规范与架构：`perch/GLOSSARY.md`、`perch/docs/adr/0001-detach-from-upstream-orca-native.md`、`perch/AGENTS.md`
  - Host API 1.10 官方类型：`perch/plugins/mattpocock-deck/.orca/types/{orca-host,orca-worker,orca-frame,orca}/index.d.ts`
  - 真实插件与包源码：`perch/plugins/mattpocock-deck/{orca-plugin.json,src/*.ts,skills/setup-matt-pocock-skills/SKILL.md}`、`perch/packages/mattpocock-deck/{scripts/*.mjs,src/*,vendor/upstream/src/**,vendor/upstream/config/**}`
  - 共存插件源码：`perch/plugins/team-agent-router/{orca-plugin.json,src/worker.ts,src/core/{prompt-gate.js,orca-dispatcher.js,orca-catalog.js}}`
  - 本机实测：Orca `1.4.309`（`orca --version`、`orca terminal send --help`、`orca plugin inspect --json`、`orca plugin validate --json`、`app.asar` 环境变量注入检查、macOS `ARG_MAX` / `E2BIG` 实测）
- **审校日期**：2026-12-14

---

## 一、审校发现总览

共检出 **18 项发现**：**6 项 Blocker**、**9 项 Important**、**3 项 Nit**。所有 Blocker 与 Important 均已形成唯一裁决，并同步追加 `## 审校勘误（Audit Errata 2026-12-14）` 至受影响的 `decision-5`～`decision-9` 及对应 GitHub Issue 评论。

| 严重级别 | 数量 | 编号 |
| --- | --- | --- |
| **Blocker** | 6 | `AUD-01`, `AUD-02`, `AUD-03`, `AUD-04`, `AUD-05`, `AUD-06` |
| **Important** | 9 | `AUD-07`, `AUD-08`, `AUD-09`, `AUD-10`, `AUD-11`, `AUD-12`, `AUD-13`, `AUD-14`, `AUD-15` |
| **Nit** | 3 | `AUD-16`, `AUD-17`, `AUD-18` |

---

## 二、逐项对抗审校表（Audit Findings Table）

| ID | 严重级别 | 涉及工单 | 冲突/错误原文（文件与节/行号） | 一手实证事实（路径/行号或命令输出） | 最终裁决（Resolution） |
| --- | --- | --- | --- | --- | --- |
| **AUD-01** | **Blocker** | `#6`, `#8`, `#9` | **#6 §3.4 (`decision-6-dispatch-worktree.md:243`)**：`"仅注册轻量只读 workspace.create.after（纯观测、< 5 ms、onError: 'pass'）"`；**#6 §5 (`:319`)**：`"`workspace.create.after` 观测事件由 #8 的运行时协调器统一接入 WorkRoute"`。<br>**#9 §4.2 (`decision-9-desktop-and-budget.md:139`)**：`"`workspace.create.before` / `.after` ｜ **拒绝**"`；**#8 §1.1 (`decision-8-runtime-workroute.md:34`)**：`"不注册 `workspace.create.after`，统一通过 `workspace.created` / `workspace.removed` 事件"`。 | `.orca/types/orca-host/index.d.ts:311`：`PluginEvents["workspace.created"]` 携带 `{ workspaceId, workspaceListId?, kind, path, branch }`（比 `PluginHooks["workspace.create.after"]` `:330` 多出规范 `workspaceListId`），且已由已批准的 `workspace:read` 覆盖，零额外 Hook 审批成本。 | **支持 #8 与 #9，撤销 #6 §3.4 / §5 的 `workspace.create.after` Hook**。Manifest `contributes.hooks` 严格锁定为 **2 项**（`agent.tool.after` + `agent.prompt.before`）；Ticket Worktree 生命周期统一由 `workspace.created` / `workspace.removed` 事件承载。 |
| **AUD-02** | **Blocker** | `#6`, `#9` | **#6 §1.1–1.2 (`decision-6-dispatch-worktree.md:35,62`)**：T3b 在 worker 内 `execFile('orca', ['terminal', 'send', '--terminal', terminalId, '--text', text, '--enter'], { shell: false, timeout: 20_000 })`，称字数上限 `"16 MiB (Vy)"`。<br>**#9 §1.1 (`decision-9-desktop-and-budget.md:15`)** 与 **§2.1 (`:35`)**：`"不从 worker 私自拉起 orca plugin open CLI"` / `"不采用在 worker 中通过子进程调用 orca plugin open 的非契约逃生舱"`（宽泛措辞易被误读为禁止一切 worker CLI 调用）。 | 1. 核查 `.orca/types/orca-host/index.d.ts:45-49,189-241`：Host API 1.10 **不存在**原生 bracketed-paste / `agentPrompt` 接口；`terminal.sendText` 仅接受 `{ terminalId, text, enter? }`，原始写 PTY、硬限 4,096 字、仅限聚焦工作区（`#4 §2.1`）。<br>2. 实测 `orca terminal send --help` 证实 `--terminal <handle> --text <text> --enter --json` 走 `sendTerminalAgentPrompt` 括号粘贴 + ESC 转义。<br>3. 共存插件 `plugins/team-agent-router/src/core/orca-dispatcher.js:1-6,335-341` 与 `orca-catalog.js:12-55` 已有成熟的 worker CLI 解析与 Windows `.cmd` 护栏先例。<br>4. **重要实测纠偏**：`getconf ARG_MAX = 1048576`（macOS 1 MiB）；实测 Node `execFile('/usr/bin/true', ['a'.repeat(n)])` 在 `n = 1,048,576` 时抛 `spawn E2BIG`（`921,600 B` 通过，Linux/Windows 上限更低：Windows `CreateProcess` 命令行上限 32,767 字）。因此 CLI `--text` argv **绝不能**承载 16 MiB！ | **保留 T3b 并加 argv 护栏，同时收窄 #9 的 CLI 禁令口径**：<br>1. **#9 禁令明确收窄为**：禁止在 worker 中调用 `host-admin` / 越权 CLI 绕过面板契约（如 `orca plugin open`、`commands.run`），**不禁止**受控的 T3b `orca terminal send --terminal <id> --text <prompt> --enter --json`；<br>2. **T3b 强制护栏**：仅限本地宿主（`hostId == null \|\| hostId === 'local'`）、独立复用 `resolveOrcaCliCommand` 语义（绝不从 `team-agent-router` 跨插件导入，遵循 ADR-0001）、加 `--json` 校验退出码与 JSON 回执、**强制 argv 安全阈值 `≤ 64 KiB`（Windows `≤ 16 KiB` 且校验 `CMD_UNSAFE_RE`）**——超出该阈值时改为写入 `<dataDir>/prompts/<ts>-<rand8>.md`（`0600`）并经 T3b 发送短读取指引，彻底杜绝 `E2BIG`；任何失败 fail-closed 返回 `relay_failed` 转 Confirm Dispatch，绝不回退裸 `terminal.sendText`。 |
| **AUD-03** | **Blocker** | `#6`, `#8`, `#9` | **#6 §1.4 (`decision-6-dispatch-worktree.md:139-141`)**：全局 `contributes.settings` 定义 `defaultDeliveryMode`（`'auto'\|'new-terminal'\|'ticket-worktree'`）、`dispatchAutoFocus`（boolean 默认 `true`）、`deliveryAutoEnter`（默认 `true`）；但 **#6 §1.3 Step 4 (`:114`)** 写成 `"全局设置 dispatch.autoFocus"`，**#6 §3.2 (`:223`)** 写成 `"工作区覆写中配置了 worktree.baseBranch"`（与 **#6 §1.4 (`:144`)** 结构字段 `baseBranch` 不一致）。<br>**#9 §4.1 行 7 (`decision-9-desktop-and-budget.md:105`)**：`settings:own` 漏列 `dispatchAutoFocus`；**#9 §4.3 (`:146-211`)** Manifest 快照完整省略了 `contributes.settings` 与 `contributes.mcpServers`。 | `plugins/mattpocock-deck/orca-plugin.json:63-96` 现行 4 个 setting 键均为 camelCase（`dataDir`、`defaultAgent`、`defaultDeliveryMode`、`deliveryAutoEnter`）；已在 Orca 1.4.309 用 `orca plugin validate --json` 实测完整 6 键 Manifest（含 `dispatchAutoFocus` + `notificationsEnabled` + `mcpServers`）通过 `valid: true, errors: []`。 | **统一锁定 6 项 camelCase `contributes.settings` 与工作区覆写字段**：<br>1. `contributes.settings` 精确 6 键：`dataDir`、`defaultAgent`、`defaultDeliveryMode`（enum `['auto','new-terminal','ticket-worktree']`, default `'auto'`，读旧值迁移 `'launch'→'new-terminal'`, `'type'→'auto'`）、`dispatchAutoFocus`（default `true`）、`deliveryAutoEnter`（default `true`）、`notificationsEnabled`（default `true`）；<br>2. #6 §1.3 Step 4 的 `dispatch.autoFocus` 更正为 `dispatchAutoFocus`；#6 §3.2 的 `worktree.baseBranch` 更正为工作区覆写对象的 `baseBranch`；<br>3. #9 §4.1 行 7 与 §4.3 快照补齐 `dispatchAutoFocus`、完整 `contributes.settings` 及 `contributes.mcpServers`。 |
| **AUD-04** | **Blocker** | `#5`, `#8` | **#5 §2.3 (`decision-5-architecture.md:133`)**：将 `'antigravity-session'` `"替换为 Orca 会话/终端 ID 透传（缺省 'orca-mcp-session'）"`。<br>**#8 §2.2 (`decision-8-runtime-workroute.md:164-165`)**：要求禁止固定字面量缺省值，必须为每 MCP 进程生成唯一 `processSessionId = "orca-mcp:" + process.pid + "-" + crypto.randomBytes(4).toString("hex")`，否则同仓多终端撞单检测（30 分钟）仍失效。 | `packages/mattpocock-deck/vendor/upstream/src/mcp/server.ts:643` 与 `packages/mattpocock-deck/src/core-entry.ts:165` 现行固定 `'antigravity-session'`；`work-path-readout.ts:117-281` 按 `session` 分组检测 30 分钟跨会话撞单——任何固定默认字面量（包括 `'orca-mcp-session'`）都会把多会话折叠为同一 `session`，令撞单检测失效。 | **以 #8 §2.2 为唯一真源，废止 #5 §2.3 中的 `'orca-mcp-session'` 字面量**。`mcp-server.mjs` 启动时必生成进程唯一 `orca-mcp:<pid>-<hex8>`；`engine` 侧收到缺省 `sessionId` 时若未带 `callerMeta.processSessionId`，生成单次兜底键 `orca-worker:<pid>-<hex8>`（绝不使用跨会话共享常量）。 |
| **AUD-05** | **Blocker** | `#8`, `#9` | **#8 §1.2(c) (`decision-8-runtime-workroute.md:44`)** 在 `agent.prompt.before` 回调内要求：`"① 立即清掉该 terminalId 过期的 suggest_next_steps 缓存并推送空态"`；在 `agent.tool.after` 内要求 `"节流 ≥500 ms 推面板"`，同时同一句写 `"严禁磁盘/网络/Host RPC"`，未显式规定异步延后（`queueMicrotask` / `setImmediate` / 定时器）出队。<br>**#9 §4.2 (`decision-9-desktop-and-budget.md:135`)**：要求 `agent.prompt.before` `"严禁任何磁盘、网络或 Host RPC 调用"`、`"<5 ms 目标 / <50 ms 硬上限"`。 | `.orca/types/orca-worker/index.d.ts:58-69,98-103`：`orca.panels.post` 为向宿主发 IPC 消息的 worker→host 桥接调用，虽为 fire-and-forget 但会序列化 JSON 写 IPC 通道；若在 hook `return next()` 前同步执行，或未来演进中误塞同步写盘/RPC，会直接计入每插件 2,000 ms hook 阻塞窗口并拖慢与 `team-agent-router` 的串行链。 | **在 #8 与 #9 中锁定严格的 Hook 纯度与出队延后契约**：<br>1. `agent.prompt.before` 回调体内**仅允许纯同步内存读写**（更新 `terminalPromptHints`、标记建议缓存待清空），**立即 `return next()`**；所有 `orca.panels.post`、日志写盘或状态栏更新**必须**通过 `queueMicrotask` / `setTimeout(0)` 或防抖调度器在 hook 返回**之后**执行；<br>2. `agent.tool.after` 同理：回调内仅 O(1) 过滤与入内存队列并立即返回，面板推送（`≥500 ms` 节流）与任何异步账本 `bind` 持久化均由回调外调度器异步完成。 |
| **AUD-06** | **Blocker** | `#8`, `#9` | **#9 §2.2 (`decision-9-desktop-and-budget.md:41,178`)**：状态栏项 `deck-workroute` 绑定命令 `mattpocock-deck.open-workroute`（点击打开面板 WorkRoute 视图 / 15s 导航意图 + 通知兜底）。<br>**#8 §1.5 (`decision-8-runtime-workroute.md:124`)**：`"驱动底部状态栏 deck-workroute（见 #9 §2.2）...并与命令 mattpocock-deck.focus-active-ticket 共用同一高优目标挑选算法"`（容易被误解为 `deck-workroute` 绑定 `focus-active-ticket`，且 #8 未区分二者的绑定边界）。<br>同时，**#9 §4.1 行 7 (`:105`)** 漏掉 `dispatchAutoFocus` 已记入 AUD-03，而 **#9 §2.2 (`:41`)** 与 **v0.1 源码 `plugins/mattpocock-deck/src/status-bar.ts:7`** 的原状态栏 ID `deck-counts` 发生改名（`deck-counts` → `deck-workroute`），但无迁移与单测更新说明。 | `plugins/mattpocock-deck/orca-plugin.json:40,46` 现行 ID 为 `deck-counts`（绑定 `mattpocock-deck.refreshStatus`）、`deck-env`（绑定 `mattpocock-deck.runChecks`）；`status-bar.ts:7` 硬编码 `StatusBarItemId = 'deck-counts' \| 'deck-env'`。按 #9 §2.2–2.3：`deck-workroute` 绑定 `mattpocock-deck.open-workroute`；`deck-env` 改绑 `mattpocock-deck.refreshStatus`；`mattpocock-deck.focus-active-ticket` 与 `mattpocock-deck.runChecks` 通过命令面板/快捷键调用。 | **明确锁定状态栏绑定与共享选择器边界**：<br>1. `deck-workroute`（替换 v0.1 `deck-counts`）绑定命令 **`mattpocock-deck.open-workroute`**；`deck-env` 绑定命令 **`mattpocock-deck.refreshStatus`**；<br>2. `deck-workroute` 的展示摘要与独立命令 `mattpocock-deck.focus-active-ticket` **共用同一个高优票挑选纯函数**（`blocked > waiting > working`，优先当前聚焦工作区），但点击状态栏走 `open-workroute`，命令面板/快捷键直跳终端走 `focus-active-ticket`；<br>3. v0.2 实施需同步更新 `status-bar.ts` 与相关单测中的 ID 枚举（`deck-counts` → `deck-workroute`）。 |
| **AUD-07** | **Important** | `#8` | **#8 §2.2 (`decision-8-runtime-workroute.md:155-158`)** 声称：`"`ORCA_TERMINAL_HANDLE`、`ORCA_PANE_KEY`、`ORCA_AGENT_SESSION_ID`、`CLAUDE_CODE_SESSION_ID`（经 Orca 1.4.309 实测确认存在）"`。 | 本机 Orca 1.4.309 实测（查当前 Claude Code 进程 `env` 与 `app.asar`）：<br>1. `ORCA_AGENT_SESSION_ID` 与 `CLAUDE_CODE_SESSION_ID` 在当前 Orca 结构化会话中**存在且值不相等**（均为 36 位 UUID，前者为 Orca 会话 ID，后者为 Claude Code 自身会话 ID）；<br>2. `ORCA_TERMINAL_HANDLE` 与 `ORCA_PANE_KEY` 在结构化会话中**不存在**（仅在 PTY 终端启动路径注入，且 `app.asar` 内 `Dce`/`kce` 对子进程存在选择性剥离；`CLAUDE_CODE_SESSION_ID` 由 Claude Code 自身注入而非 Orca 宿主）；<br>3. `app.asar` 还存在 `ORCA_WORKSPACE_ID` / `ORCA_WORKTREE_ID`。 | **修正 #8 §2.2 的事实陈述与匹配语义**：<br>1. 四个环境变量均为**尽力而为的可选只读信号**，因运行模式（PTY 终端 vs 结构化会话 vs SSH/WSL vs 非 Claude Agent）不同而各自独立出现或缺失，绝不能假设四者同时存在；<br>2. 明确 `ORCA_AGENT_SESSION_ID` 与 `CLAUDE_CODE_SESSION_ID` **可能不同**：优先用 `ORCA_AGENT_SESSION_ID` 匹配 `agents.list`/`agent.status.changed` 的 `sessionId`，`CLAUDE_CODE_SESSION_ID` 仅作第二候选且须对照 `agents.list` 校验命中后再作为 `orcaSessionId` 供 `agent.resume` 使用（否则仍保留第三级 `processSessionId` 分桶，不盲存未校验 ID）。 |
| **AUD-08** | **Important** | `#6`, `#7` | **#6 §1.4 (`decision-6-dispatch-worktree.md:143`)**：工作区覆写键 `matt-deck:dispatch:<canonicalWorkspaceKey>` 写入 `settingsLogs.setPrefs`。<br>**#7 §3.1 (`decision-7-onboarding-skills.md:133`)**：忽略键 `matt-deck:onboarding:<projectOrWorkspaceKey>` 写入 `settingsLogs.setPrefs`（且 `:131` 仍写 `"具体是否迁往 Orca storage:own 由 #2 统一持久化拍板"`，但 #9 §4.1.B 已拒绝 `storage:own`）。 | 1. `packages/mattpocock-deck/vendor/upstream/src/server/services/settings-logs-service.ts:175,194` 硬校验：`req.key.length > 256` 立即返回 `apiErr('invalid_input', 'prefs.key 必须是非空且不超过 256 字符的字符串')`！深层目录或 Ticket Worktree 绝对路径拼接前缀极易超过 256 字符导致写入失败。<br>2. `SharedUiPrefsStore`（`shared.ts:233-306`）将所有值存为 `string`，因此结构化对象须 `JSON.stringify`。<br>3. #9 §4.1.B 已终局裁定 **拒绝 `storage:own`**。 | **统一规范 Scope Key 哈希化并关闭 #7 的 `storage:own` 悬而未决措辞**：<br>1. **确认双作用域为刻意且合理的设计**：Onboarding 忽略按项目级共享（Git 用 `projectId`，同仓多个 Ticket Worktree 共享已初始化态；非 Git 文件夹按工作区独立）；Dispatch 覆写按单个工作区独立（允许主仓与特定 Worktree 使用不同策略）；<br>2. **键名统一定长哈希以防越过 256 字符硬限**：<br>   - Dispatch 覆写：`matt-deck:dispatch:ws:<sha256(canonicalWorkspaceKey).slice(0,16)>`（值 JSON 序列化内可附 `workspacePath` 便于排错）；<br>   - Onboarding 忽略：Git 项目用 `matt-deck:onboarding:proj:<sha256(projectId).slice(0,16)>`，非 Git 用 `matt-deck:onboarding:ws:<sha256(canonicalWorkspaceKey).slice(0,16)>`；<br>3. **#7 §3.1 勘误**：明确持久化固定为 `<dataDir>/ui-prefs.json`（`settingsLogs.setPrefs`），不再待定 `storage:own`。 |
| **AUD-09** | **Important** | `#5`, `#8` | **#5 §2.2 (`decision-5-architecture.md:80`)** 与 **§2.3 (`:137`)** 称 `api-contract` 仅移除 `shell.pickDirectory / shell.openExternal / shell.startConversation` 3 条 Web 路由，未提及 #8 裁定移除的 2 条 IPC 路由（`/ipc/v1/statusBar.read`、`/ipc/v1/prefs.mutate`）与 3 个 MCP 工具（`deck_status_bar`、`deck_status_refresh`、`deck_status_prefs`）。<br>**#5 §2.2 (`:58`)**、**#9 §3 (`decision-9-desktop-and-budget.md:84`)** 与现行代码：`deck.shell.openPath` 仍在 `rpc-router.ts:403` 与 `sidecar-api.ts:96` 调 OS `open` 打开文件，而 #9 §3 要求 `"绝不静默调用 OS open"` 并新增 `deck.desktop.openFile`；`deck.logs.export` 在 `api-contract/index.ts:675-678` 仅返回 `{ exportPath, sizeBytes }`，而 #9 §3 要求返回脱敏 UTF-8 文本供 `files.saveAs` 消费。 | 1. `packages/mattpocock-deck/vendor/upstream/src/shared/api-contract/index.ts:218-223` 现行 `IPC_ROUTES` 为 4 条；`WEB_ROUTES` 为 38 条；`gen-contract.mjs:19-29` 当前生成 `36 + 8 = 44` RPC（`rpc-router.ts:55` 断言 `DECK_RPC_HANDLER_COUNT = 44`）。<br>2. 现行单测 `plugins/mattpocock-deck/src/__tests__/worker.smoke.test.ts:451` 与 `workspace-sync.test.ts:1021` 显式引用 `deck_status_bar`；`LogsSection.tsx:201-235` 读取 `exportPath`；`AppShell.tsx:197-217` 与 `PrefsSection.tsx:95-149` 仍读写 `matt-deck:antigravity-send-mode`、`matt-deck:auto-inline-bar`、`matt-deck:pane-bar-pos`。 | **同步对齐契约删减与现有依赖迁移清单**：<br>1. #5 `api-contract` 与 `gen-contract.mjs` 同步裁撤：Web 路由删 `shell.pickDirectory` / `shell.openExternal` / `shell.startConversation`（38→35），IPC 路由删 `statusBar.read` / `prefs.mutate`（4→2），并登记 v0.2 新增 Orca RPC（`deck.deliver.focus`、`deck.worktree.{create,open}`、`deck.onboarding.{state,dismiss}`、`deck.workroute.{snapshot,focus,resume,reopen,dismiss,release}`、`deck.rules.{status,preview,apply,remove}`、`deck.suggestions.dismiss`、`deck.intent.ack`、`deck.desktop.openFile`）；<br>2. `deck.shell.openPath` 在 v0.2 降级/收口为受 `deck.desktop.openFile`（`editor.open` 白名单 + 面板内预览）替代，禁止静默 OS `open`；`LogsExportData` 扩展可选字段 `content?: string`（脱敏 UTF-8、≤8 MiB、超 48 KiB 走 `rpc-chunk.ts`）同时保留 `exportPath` 供 headless 降级；<br>3. v0.2 实施同步清理 `AppShell`/`PrefsSection` 对已废弃内联条偏好键 `matt-deck:auto-inline-bar` 与 `matt-deck:pane-bar-pos` 的依赖，并更新 `worker.smoke.test.ts` / `workspace-sync.test.ts` / `rpc-router.test.ts` 断言。 |
| **AUD-10** | **Important** | `#6`, `#8` | **#6 §3.1 (`decision-6-dispatch-worktree.md:212,217`)**：`<number>` 允许本地 Markdown 非纯数字 key 规范化为 `[a-z0-9-]` ≤12 字（例 `ticket-md04-auth-flow`），但紧接着同一节 `:217` 与 **§3.4 (`:243`)** 识别正则写成 `^ticket-(\d+)-`（会漏匹配本地 Markdown 票！）。<br>**#8 §1.2(d) (`decision-8-runtime-workroute.md:45`)** 写成 `^ticket-(\d+)-` / `^ticket-([a-z0-9]+)-`（仍不支持 `<number>` 内含连字符 `-`，若 `<number>` 含 `-` 会与 `<slug>` 分隔符产生二义性！）。 | 若 `<number>` 允许包含 `-`（如 `md-04`），`ticket-md-04-auth-flow` 无法从字面无歧义切分 `<number>` 与 `<slug>`；而不含 `-` 的 `[a-z0-9]+`（如 `md04`、`6`）则可被 `^ticket-([a-z0-9]+)-` 100% 确定性提取，且与 #6 自身示例 `ticket-md04-auth-flow` 一致。 | **统一冻结 Ticket Worktree `<number>` 字符集与唯一识别正则**：<br>1. `<number>` 字符集收紧为 **`[a-z0-9]{1,12}`（严禁连字符 `-`）**：远程后端为正整数（如 `42`），本地 Markdown 非纯数字 key 移除所有非 `[a-z0-9]` 字符后小写截断至 ≤12 字（如 `md-04` → `md04` → `ticket-md04-auth-flow`）；<br>2. #6 与 #8 统一使用同一识别正则：**`^ticket-([a-z0-9]{1,12})-`**（检查 `name` 与 `branch`，捕获组 1 经 `chainTicketKey` 归一并与账本对照；统计同仓 Ticket Worktree 并发数 `N` 也使用此同一正则）。 |
| **AUD-11** | **Important** | `#7`, `#5` | **#7 §1.2 (`decision-7-onboarding-skills.md:58`)**：阶段 ① 通过条件要求 27 个内置技能全部 `ready`（无 `missing`、无 `outdated`）；**#7 §2.3 (`:115`)** 称 `"用户切换语言后，所有干净托管技能自动标记为 outdated 并可一键原子切换"`。<br>存在两处未闭合边界：① 切换语言后（尚未点击安装更新前），27 个已就绪技能全部瞬间变成 `outdated` → 若按 §1.2 直接判定阶段 ① 失败，已毕业用户的状态会突然回退（与 §3.1 “回退仅亮顶栏琥珀点、不强弹卡片” 交互需要明确）；② `skills/`（EN）共 83 文件、`skills-zh/`（ZH）共 52 文件（ZH 树不含 `agents/openai.yaml` 等英文元文件），且 **5 级探测（`locateInstalledSkill`）** 包含只读遗留级 `<cwd>/.agent/skills`（非 4 个写入目标之一），`skill-installer.ts:147-148` 把 `<cwd>/.claude/skills` 错标为 `source: 'workspace-agents'`。 | 1. 实测 `plugins/mattpocock-deck/skills/` = 83 文件 / 27 目录，`skills-zh/` = 52 文件 / 27 目录（目录名集合 `diff` 为空）；`skills/ask-matt/` 等含额外文件而 `skills-zh/` 无，因此 EN 与 ZH 的 `treeSha256` 必然不同。<br>2. `plugins/mattpocock-deck/src/skill-installer.ts:19-24` 写目标为 4 个；`:144-155` 探测 5 级且第 1 级 `<cwd>/.claude/skills` 标记 `source: 'workspace-agents'`（与第 2 级混淆）。 | **闭合语言切换与 4 目标 / 5 级探测的语义契约**：<br>1. **语言偏好分离**：区分「面板界面语言 `matt-deck:locale`」与「托管技能安装语言 `manifest.lang`（目标目录 `.matt-deck-skills.json` 记录）」。切换面板 UI 语言**绝不**自动把已装英文技能标为 `outdated`；仅当用户在技能安装控件中显式切换「目标技能语言（`en`/`zh`）」时，将该次安装/管理视图下的差异项标为 `outdated` 供一键原子切换；若目标目录版本已是 `v1.3.2` 且 27 个技能完整对应其 `manifest.lang`（`en` 或 `zh` 任一），阶段 ① `skills:installed` 即判为 **`passed`**（不因用户只切 UI 语言而破坏毕业态）；<br>2. **5 级探测 vs 4 写入目标**：`<cwd>/.agent/skills` 仅作只读兼容探测（若命中则汇报只读来源 `workspace-agent`，不作为写入目标，更新/安装落在所选 4 目标之一并提示遮蔽优先级）；同时在 v0.2 修正 `locateInstalledSkill` 的 `source` 区分（补齐 `workspace-claude` / `global-claude` / `global-agents` 以便精确匹配目标目录的 `.matt-deck-skills.json`）。 |
| **AUD-12** | **Important** | `#8`, `#7` | **#8 §3.2 (`decision-8-runtime-workroute.md:181-183`)**：Explicit Rule Opt-in **唯一写入 `<workspaceRoot>/AGENTS.md`**，若项目已有 `CLAUDE.md` 但无 `AGENTS.md`，仍创建并写入 `AGENTS.md`（仅在 Diff 预览页温和提示）。<br>但随包分发的 `plugins/mattpocock-deck/skills/setup-matt-pocock-skills/SKILL.md:76-84`（以及 `skills-zh/` `:75-83`）明确规定：**`"If CLAUDE.md exists, edit it. Else if AGENTS.md exists, edit it... Never create AGENTS.md when CLAUDE.md already exists"`**！<br>此外，**#8 §3.3 (`:196`)** 的第 1 条铁律写 `"Use deck_* MCP tools instead of raw gh/glab/tea CLI"`，而 `perch/AGENTS.md:5`（由 `/setup-matt-pocock-skills` 生成的 `## Agent skills` 块）写 `"tracked in GitHub Issues ... via the gh CLI"`——两块并存于同一文件时需明确无冲突层级关系。 | 1. `plugins/mattpocock-deck/skills/setup-matt-pocock-skills/SKILL.md:76-102` 写入的是 `## Agent skills`（含 `### Issue tracker`、`### Triage labels`、`### Domain docs`），绝不写 `<!-- orca-mattpocock-deck:rules:start v1 -->` 注释标记；<br>2. 实查 `perch/AGENTS.md:1-14` 确认其内容即为 `## Agent skills` 三小节。 | **消除双块冲突与 `CLAUDE.md` 仓的规则盲区**：<br>1. **标记零重叠确认**：`/setup-matt-pocock-skills` 管理 `## Agent skills`（仓库元数据真源），**Explicit Rule Opt-in** 管理 `<!-- orca-mattpocock-deck:rules:start v1 -->` … `<!-- orca-mattpocock-deck:rules:end -->`（Orca Deck 工具协同铁律），定界符完全正交、绝不互覆；<br>2. **第 1 条铁律措辞对齐**：在 #8 §3.3 第 1 条补充 `"when deck_* MCP tools are available; fall back to the tracker CLI described in docs/agents/issue-tracker.md if unavailable"`，与 `## Agent skills` / `docs/agents/issue-tracker.md` 形成清晰优先级而非自相矛盾；<br>3. **`CLAUDE.md`-only 仓库的明确提示**：维持 v0.2 单一托管点 `<workspaceRoot>/AGENTS.md`（避免多点散写），但当仓内存在 `CLAUDE.md` 且不存在 `AGENTS.md` 时，Diff 预览页必须醒目提示：**“检测到本仓使用 `CLAUDE.md`，Claude Code 默认不自动读取新建的 `AGENTS.md`；启用后建议在 `CLAUDE.md` 中添加 `@AGENTS.md` 引用，或仅点击 [复制规则片段] 手动贴入 `CLAUDE.md`”**，不静默假设 Claude Code 会读到新建的 `AGENTS.md`。 |
| **AUD-13** | **Important** | `#5`, `#8`, `#9` | **#5 §3.3 (`decision-5-architecture.md:173-177`)** 预算表与现行构建脚本硬门禁不一致：<br>- `core.mjs`：#5 写 `≤ 3.5 MiB`，`build.mjs:19` 为 `4.0 MiB`；<br>- `app.js`：#5 写 `≤ 2.5 MiB`，`build-panel.mjs:19` 为 `3.0 MiB`；<br>- `app.css`：#5 写 `≤ 120 KiB`，`build-panel.mjs:20` 为 `100 KiB`；<br>- `index.html`：#5 写 `≤ 6 KiB`，`build-panel.mjs:18` 为 `5 KiB`。<br>同时，**`engines.orca`** 在现行 `plugins/mattpocock-deck/orca-plugin.json:10` 为 `">=1.4.300"`，#9 要求升级至 `">=1.4.308"`（因 `agents.list({ workspaceId })` 自 Host API 1.10 / 1.4.308 引入），但 #5 迁移/校验清单位未列出同步升级 `engines.orca` 与更新构建预算常数。 | `packages/mattpocock-deck/scripts/build.mjs:19-20`、`build-panel.mjs:18-20`、`plugins/mattpocock-deck/orca-plugin.json:10`、`orca plugin inspect --json`（实测 `171` files / `6,031,275 B`；`core.mjs` 3.04 MiB、`mcp-server.mjs` 301.7 KiB、`app.js` 1.44 MiB、`app.css` 69.2 KiB、`index.html` 4.3 KiB、`skills` 83 files 456 KiB + `skills-zh` 52 files 352 KiB = 135 files ~808 KiB）。v0.2 新增模块（`work-route-runtime.ts`、`desktop-actions.ts` 等约 +5 文件，CSS/JS 增量远低于上限）完全满足 ≤300 files / ≤10 MiB。 | **以 #5 §3.3 与 #9 §4.3 为 v0.2 权威预算并同步回写构建脚本**：<br>1. `plugins/mattpocock-deck/orca-plugin.json` 的 `engines.orca` 在 v0.2 统一升级为 **`">=1.4.308"`**（同步纳入 #5 Slice 1 校验门禁）；<br>2. v0.2 同步将 `build.mjs` / `build-panel.mjs` 硬门禁常数统一到 #5 §3.3 预算：`core.mjs ≤ 3.5 MiB`、`mcp-server.mjs ≤ 350 KiB`、`app.js ≤ 2.5 MiB`、`app.css ≤ 120 KiB`、`index.html ≤ 6 KiB`，并在 `inspect:deck` 门禁脚本强校验 `≤ 300 files` 与 `≤ 10.0 MiB`。 |
| **AUD-14** | **Important** | `#6`, `#8` | **#6 §2.2 (`decision-6-dispatch-worktree.md:200`)**：`"若为 T1 新建终端，10s 内额外提供 [撤销关闭] 调 terminal.close"`，但 **#9 §4.1 行 6 (`decision-9-desktop-and-budget.md:104`)** 在 `terminal:send` 支撑方法列仅列出 `terminal.sendText`，漏列 `terminal.close`。<br>同时，**#8 §1.2(a) (`decision-8-runtime-workroute.md:42`)** 写 `"5 个 MCP 写工具（deck_issue_report、deck_issue_create、deck_issue_patch、deck_map_plan_create、deck_map_link）"`，而 `packages/mattpocock-deck/src/core-entry.ts:168` 与 `api-contract/index.ts:201-206` 的 `IPC_WRITE_DECK_TOOLS` **仅含 4 个工具（不含 `deck_issue_report`）**——导致 `deck_issue_report` 成功后不会触发 `onDeckToolMutated` 刷新快照与状态栏！ | 1. `.orca/types/orca-host/index.d.ts:237` 与 `orca plugin validate` 审批描述证实 `terminal.close` 由已批准的 `terminal:send` 覆盖（可关闭本插件 `agent.launch` 打开的终端，见 `#4 §2.2` `Ol(pluginId, terminalId)`）。<br>2. `packages/mattpocock-deck/vendor/upstream/src/deck/shell/work-path-record.ts:9-10` 确认 5 写工具入 WorkRoute 账本；`api-contract/index.ts:201-206` 的 `IPC_WRITE_DECK_TOOLS` 仅 4 项（因为 `deck_issue_report` 不改远端票面，但确实修改本机 WorkRoute 账本！）。 | **补齐两处契约缺口**：<br>1. #9 §4.1 行 6 `terminal:send` 支撑方法补齐 **`terminal.close`**（限定仅用于 T1 10s `[撤销关闭]` 本插件新建终端）；<br>2. #8 §1.2(a) 显式区分：**4 个远端票面写工具**（`IPC_WRITE_DECK_TOOLS`：禁断连重发 + 触发远端快照刷新）vs **5 个 WorkRoute 记账工具**（再加 `deck_issue_report`：触发 `onWorkRouteMutated` 刷新实时 WorkRoute 与 `deck-workroute` 状态栏，不触发远端快照刷新）。 |
| **AUD-15** | **Important** | `#5`, `#6`, `#8`, `#9` | **#5 §2.3 (`decision-5-architecture.md:133`)** 与 **#8 §2.1 (`decision-8-runtime-workroute.md:139`)** 称把旧偏好键 `matt-deck:antigravity-send-mode` 迁移到 `matt-deck:dispatch-mode`（值域 `'send' \| 'context'`），但 **#6 §1.4 (`decision-6-dispatch-worktree.md:139-144`)** 已完全改用 `contributes.settings.defaultDeliveryMode`（`'auto'\|'new-terminal'\|'ticket-worktree'`）+ 按工作区覆写 `matt-deck:dispatch:ws:<wsHash>`，两套派发模式偏好并存将产生双真源冲突！ | `packages/mattpocock-deck/vendor/upstream/src/web/inline/shared-prefs.ts:10,21` 中 `matt-deck:antigravity-send-mode` 仅为 Antigravity 对话内联状态条区分「发消息 vs 附上下文」（`'send' \| 'context'`），在 Orca v0.2 已无语义对应物。 | **废弃 `matt-deck:dispatch-mode` 冗余键，收敛为单一派发偏好真源**：<br>彻底移除 `matt-deck:antigravity-send-mode`、`matt-deck:auto-inline-bar`、`matt-deck:pane-bar-pos` 三个 Antigravity 内联条遗留偏好键，**不新增 `matt-deck:dispatch-mode`**；全部派发模式统一由 `contributes.settings.defaultDeliveryMode`（全局）+ `matt-deck:dispatch:ws:<wsHash>`（按工作区覆写）单一承载；升级时静默忽略旧 `ui-prefs.json` 中的遗留键即可（零报错）。 |
| **AUD-16** | **Nit** | `#6`, `#7`, `#8`, `#9` | **术语与代号漂移（对照 `GLOSSARY.md` 7 项规范词）**：<br>1. **#6 §2.1 (`:171`)**、**#7 摘要/§2.1/§2.3/§4 (`:15,19,75,112,160`)**、**#8 §3.4 (`:217`)** 将内联确认条写作 `"T3 alertdialog"`，与 #6 §1.1 的传输层级 `T1 / T2 / T3a / T3b` 撞名；<br>2. **#6 §5 (`:319`)** 写作 `"运行时协调器"`、**#7 §1.1/§3.1/§3.2 (`:47,133,146`)** 混用 `"新手引导"`、**#8 §4.1 (`:239`)** 与 **#7 §1.2 (`:61`)** 仍称 Worker 进程内引擎为 `"Sidecar"`。 | `perch/GLOSSARY.md` 定义 7 项规范术语：`Quick Dispatch`、`Confirm Dispatch`、`Ticket Worktree`、`WorkRoute`、`Onboarding Card`、`Runtime Coordination`、`Explicit Rule Opt-in`（明确列 Avoid 词）。 | 后续最终 v0.2 Spec 统一约束：<br>1. 内联破坏性确认条改称 **`inline alertdialog`（内联确认条）**，不再用 `T3` 以免与传输层 `T3a`/`T3b` 混淆；<br>2. 统一使用 `GLOSSARY.md` 7 个规范术语（`Onboarding Card`、`Runtime Coordination` 等），不再称 Orca 进程内引擎为 `Sidecar`（仅在提及历史兼容文件名 `sidecar-ipc.json` 时加注历史前缀）。 |
| **AUD-17** | **Nit** | `#4`, `#8` | **#4 §3.3 (`orca-1.4.308-capabilities-and-hooks.md:269`)** 引用的 `team-agent-router` `MENTION_RE` 遗漏了尾部负向前瞻 `(?![\w/:@-]\|\.\w)`。 | `plugins/team-agent-router/src/core/prompt-gate.js:7` 真实源码：`const MENTION_RE = /(?<![\w.+/@:-])@([a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*)(?![\w/:@-]|\.\w)/gi`。尾部排除 `.ext`（如 `@foo/bar.ts` 不触发），但 `@mm-zcx/Orca-plugin` 仍会命中（因 `gi` 忽略大小写且无后缀扩展名），因此 #6/#8 的反引号护栏结论完全正确。 | 在审校基线中记录真实完整 `MENTION_RE`；对设计护栏结论无影响（所有 repo slug / handle 仍一律加反引号）。 |
| **AUD-18** | **Nit** | `#8` | **#8 §2.1 行 2 (`decision-8-runtime-workroute.md:138`)** 称 MCP `Server` 实例名改为 `'orca-mattpocock-deck'`，而 **#8 §5 (`:272`)** 与 `orca-plugin.json:99` 的 `contributes.mcpServers[0].name` 为 `'mattpocock-deck'`。 | `plugins/mattpocock-deck/orca-plugin.json:99`：`mcpServers[0].name = "mattpocock-deck"`；`vendor/upstream/src/mcp/server.ts:330`：`new Server({ name: 'mattpocock-skills-deck', ... })`。前者是 Orca 侧 MCP server 注册 key（决定工具名前缀 `mcp__mattpocock-deck__*`），后者是 MCP `initialize` 协议握手中的 `serverInfo.name`。 | 明确区分并保持稳定：**`contributes.mcpServers[0].name` 保持 `"mattpocock-deck"` 不变**（保证 `mcp__mattpocock-deck__deck_*` 兼容与 #8 §1.2(c) 过滤一致）；MCP 握手 `serverInfo.name` 清洗为 `"orca-mattpocock-deck"`。 |

---

## 三、已核验通过、无冲突的关键设计项（Confirmation Record）

以下检查清单项经对照一手类型定义与源码确认一致、无需修改：

- **IconName 与 Tone 合法性**：`#9 §2.2` 使用的全部状态栏图标（`layers`、`error`、`warning`、`activity`、`check`、`refresh`）均存在于 `.orca/types/orca-host/index.d.ts:148` 与 `.orca/types/orca/index.d.ts:198-253` 的 54 项 `IconName` 枚举；全部 `tone` 仅使用 `neutral`、`accent`、`success`、`warning`、`danger`（无 `"info"`）；全部中英文 `text` 样例长度均 `≤ 30` 字符（远低于 `64` 字符硬限）。
- **零权限桌面面板 API**：`shell.openExternal` 与 `files.saveAs` 在 `.orca/types/orca-host/index.d.ts:117-127` 确认仅 `panel | editor` 可用、`capability: null`、需 `userActivation`，与 `#9 §3` 完全吻合。
- **`agent.resume` 真实签名与权限**：`.orca/types/orca-host/index.d.ts:249-253` 证实 `params: { workspaceId: string; agent: <26 项字面量联合>; sessionId: string }`、`result: { terminalId: string; started: boolean }`，仅需 `agent:launch`，无需 `history:read`。
- **`agents.list` 与 `agent.status.changed` 字段名**：`.orca/types/orca-host/index.d.ts:135-139,315` 证实 `sessionId`、`terminalId`、`title`、`task?.title`、`state`、`stateStartedAt`、`paneKey`、`workspaceListId`、`mainAgent.{state,outcome,stateStartedAt}` 全部与 `#8` 逐字一致。
- **WorkRoute 裁剪与撞单常量**：`vendor/upstream/config/ttl.yaml:144-153` 与 `chain-pruning.ts:35` 证实 30d (`2,592,000,000 ms`) / 2 MiB (`2,097,152 B`) / 24h (`86,400,000 ms`) / 30 min (`1,800,000 ms`) 与 `#8` 完全一致。
- **Onboarding 4 阶段真源与 `blocksSetup`**：`vendor/upstream/src/shared/tracker/guide-steps.ts:79-200` 证实 `selection:backendSelected`、`tracker:initialized`（真源 `docs/agents/issue-tracker.md`）、`gh:remote`/`glab:repoAccess`/`tea:repoAccess`（`blocksSetup: true`）与 `#7` 一致；`docs/agents/workspace.yaml` 仅在显式调用 `deck.workspace.selectBackend` 时写入。
- **与 `team-agent-router` 零冲突共存**：工具前缀（`deck_*` + `suggest_next_steps` vs `tar_*`）、状态栏 ID（`deck-workroute`/`deck-env` vs `team-mode`）、数据目录（`~/.orca/mattpocock-deck` vs `~/.orca/team-agent-router`）、`AGENTS.md` 定界符、以及 `agent.prompt.before` 恒等 `return next()` 经核验均 100% 正交。

---

## Reconciled v0.2 Decision Baseline

> 本节为 Orca MattPocock Deck v0.2 唯一权威设计基线（已通过 Orca `1.4.309` `orca plugin validate --json` 完整校验 `valid: true, errors: []`）。后续最终 v0.2 规格书直接逐字引用本节。

### 1. Host Baseline & Manifest Identity

- `manifestVersion`: `2`
- `id`: `"mattpocock-deck"`
- `engines.orca`: **`">=1.4.308"`**（Host API `1.10`，较 v0.1 `>=1.4.300` 升级以保证 `agents.list({ workspaceId })`）
- `execution`: `"trusted-worker"`，`pluginApi`: `1`
- `contributes.panels`: 1 项 `{ id: "deck", title: "MattPocock Deck", icon: "layers", entry: "panel/index.html", ui: "html", whenHidden: "keep" }`
- `contributes.mcpServers`: 1 项 `name: "mattpocock-deck"`（MCP 握手 `serverInfo.name`: `"orca-mattpocock-deck"`）

### 2. Capabilities（精确 8 项批准 / 7 项拒绝）

- **批准（8 项）**：
  1. `workspace:read` — `workspace.readContext`, `workspace.list`, `project.list`, `terminal.list`, `workspace.{changed,created,removed}`
  2. `workspace:write` — `terminal.focus`, `workspace.open`, `editor.open`（工作区相对路径白名单）, `workspace.rename`（**代码门禁禁调 `commands.run` 与 `project.setHidden`**）
  3. `workspace:create` — `workspace.create`（带 `agent` 时动态叠加 `agent:launch`；`open: true` 无需 `workspace:write`）
  4. `agent:read` — `agents.list({ workspaceId })`, `agent.status.changed`
  5. `agent:launch` — `agent.launch`, `agent.resume`（无需 `history:read`）, `workspace.create({ agent })`
  6. `terminal:send` — `terminal.sendText`（单行/聚焦）, `terminal.close`（仅 T1 10s 撤销关闭本插件新建终端）
  7. `settings:own` — 读写 6 项 `contributes.settings`
  8. `notifications:show` — 防刷屏桌面通知（30s 单键冷却、3 条/60s 全局突发上限、`notificationsEnabled` 控制）
- **零权限面板 API（不进入 `capabilities`）**：`orca.shell.openExternal`（仅 `https:`/`http:`、`≤4,096` 字、同步用户手势）、`orca.files.saveAs`（≤8 MiB 脱敏包、两步式同步用户手势）、`statusBar.update`（Worker 侧零权限）。
- **明确拒绝（7 项枚举内）**：`history:read`、`storage:own`、`terminal:read`、`secrets:own`、`appearance:write`、`automation:read`、`automation:write`。
- **禁止臆造名**：`agent:resume`、`editor:open`、`terminal:focus`、`commands:run`、`shell:openExternal`、`files:saveAs`、`filesystem:*`、`git:*`、`network:*`。

### 3. Hooks（精确 2 项，零额外 Capability，严格纯度与延后出队契约）

| Hook `event` | `onError` | 同步回调内唯一允许操作 | 异步出队（回调返回后执行） | 性能预算 |
| --- | --- | --- | --- | --- |
| `agent.tool.after` | `"pass"` | Observe-only；O(1) 规范名过滤（剥离 `mcp__<server>__`），仅匹配 `deck_*` 与 `suggest_next_steps` 并入内存队列 | `suggest_next_steps` 解析暂存、`terminalId↔ticketKey` 内存绑定与异步 `bind` 补录、节流 `≥500 ms` `panels.post` | 目标 `<5 ms` / 硬限 `<50 ms` |
| `agent.prompt.before` | `"pass"` | **永不改写 `prompt`、永不 `{ deny }`、原样 `return next()`**；仅同步标记清该 `terminalId` 过期建议缓存，并在命中结构化派发/已有票号标记时写 LRU-128 内存提示表 `terminalPromptHints`（TTL 30 min） | 经 `queueMicrotask` / 调度器执行 `panels.post('deck.suggestions.changed', 空态)` 等一切桥接调用 | 目标 `<5 ms` / 硬限 `<50 ms`；**严禁磁盘/网络/Host RPC** |

- **明确拒绝的 Hooks（6 项）**：`terminal.send`、`agent.tool.before`、`agent.launch.before`、`workspace.create.before`、`workspace.create.after`（由 `workspace.created` 事件取代）、`editor.save.before`。

### 4. Events（精确 4 项）

`workspace.changed`、`workspace.created`、`workspace.removed`、`agent.status.changed`。

### 5. Transport Table（Quick Dispatch / Confirm Dispatch / Ticket Worktree）

| 通道 | 底层机制 | 权限 / 条件 | 长度上限与溢出策略 | 多行安全 | 跨工作区 | 焦点与验证 |
| --- | --- | --- | --- | --- | --- | --- |
| **T1** | `agent.launch` + `terminal.focus` | `agent:launch` + `workspace:write` | Host 上限 `4,096` 字（`T2`）；本地超限时写 `<dataDir>/prompts/<ts>-<rand8>.md`（`0600`，启动清 >7d）发短指引；远端超限转 Confirm Dispatch | **安全**（`argv --`） | 是 | `autoFocus=true` 时紧跟 `terminal.focus`；early-resolve 后 8s 观察进入活跃态；10s 内提供 `[撤销关闭]`（`terminal.close`） |
| **T2** | `workspace.create({ projectId, name, baseBranch?, agent, prompt, setup?, open })` | `workspace:create` + `agent:launch`（`open: true` 无需 `workspace:write`）；仅 Git 项目 | Host 上限 `4,096` 字（`w2`）；溢出同 T1 | **安全**（`argv --`） | 建并切入 | `open: autoFocus`（`true` 时原生原子切焦，不重复调 `workspace.open`/`terminal.focus`）；遇 setup 未决报错弹出确认条供选 `setup: "skip"` |
| **T3a** | `terminal.sendText({ terminalId, text, enter: true })` | `terminal:send`；**仅限 `safeForSendText`（单行、无控制字符、无占位符、`≤2,048` 字）且目标在当前聚焦工作区** | Host 上限 `4,096` 字（`k3`），**Deck 安全阈 `2,048` 字** | **仅单行**（严禁多行与手工 `\x1b[200~`） | **否** | 发送后按 `autoFocus` 调 `terminal.focus` |
| **T3b** | Worker 受控子进程 `execFile(cli, ['terminal','send','--terminal',id,'--text',text,'--enter','--json'], { shell: false, timeout: 20_000 })` | 仅限本地宿主（`hostId == null \|\| hostId === 'local'`）；独立实现 CLI 路径解析（缓存 10 min，不跨插件依赖 `team-agent-router`）+ Windows `.cmd` 护栏 | **argv 安全阈 `≤64 KiB`（Windows `≤16 KiB`）** 防 `E2BIG`；超阈值写 `<dataDir>/prompts/` 临时文件发短指引 | **安全**（`sendTerminalAgentPrompt` 括号粘贴 + ESC 清洗 + Render Gate） | **是**（本地） | 须验退出码 0 与 JSON 回执，发送后按 `autoFocus` 调 `terminal.focus`；任何失败 fail-closed 返 `relay_failed` 转 Confirm Dispatch，**绝不回退裸 T3a** |

- **CLI 禁令精确边界**：严禁 Worker 调用 `commands.run` 或 `host-admin` 类越权 CLI（如 `orca plugin open`）绕过面板/UI 契约；T3b `orca terminal send` 是唯一经批准的受控本地 CLI 中继（因 Host API 1.10 无原生 `agentPrompt` 接口）。
- **防 `team-agent-router` 误触发**：所有 Deck 构造的提示词中，仓库路径与角色一律包反引号（如 `` `mm-zcx/Orca-plugin` ``），禁止正文出现裸 `@owner/repo`（匹配真实 `MENTION_RE = /(?<![\w.+/@:-])@([a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*)(?![\w/:@-]|\.\w)/gi`）。

### 6. Settings Keys（`orca-plugin.json` `contributes.settings`，精确 6 项）

| Key | Type | Default | Enum / Constraints | 迁移与说明 |
| --- | --- | --- | --- | --- |
| `dataDir` | `string` | `""` | 自定义路径，缺省 `~/.orca/mattpocock-deck` | 沿用 v0.1 |
| `defaultAgent` | `string` | `"claude"` | Agent ID | 沿用 v0.1 |
| `defaultDeliveryMode` | `string` | `"auto"` | `["auto", "new-terminal", "ticket-worktree"]` | 读旧值自动迁移：`"launch" → "new-terminal"`、`"type" → "auto"` |
| `dispatchAutoFocus` | `boolean` | `true` | — | v0.2 新增（统一 camelCase，禁用 `dispatch.autoFocus`） |
| `deliveryAutoEnter` | `boolean` | `true` | — | 默认值由 v0.1 `false` 改为 `true`（仅作 Confirm Dispatch 已有终端勾选初始值） |
| `notificationsEnabled` | `boolean` | `true` | — | v0.2 新增，控制后台跃迁通知（不抑制用户主动点击命令的必要引导） |

### 7. Prefs Keys（`<dataDir>/ui-prefs.json`，`settingsLogs.setPrefs`，键长硬限 `≤256` 字符）

| Key 模式 | 作用域 | 值格式（JSON/字符串） | 生命周期与清理 |
| --- | --- | --- | --- |
| `matt-deck:locale` | 全局 UI 语言 | `"zh" \| "en"` | 沿用 v0.1；独立于技能目录 `manifest.lang` |
| `matt-deck:dispatch:ws:<wsHash16>` | 单工作区（`wsHash16 = sha256(canonicalWorkspaceKey).slice(0,16)`） | JSON `{ workspacePath, defaultMode?, agent?, autoFocus?, baseBranch?, updatedAt }` | 仅用户显式设为本工作区默认时写入，LRU 上限 64 条（字段为 `baseBranch`，禁用 `worktree.baseBranch`） |
| `matt-deck:onboarding:proj:<projHash16>` / `matt-deck:onboarding:ws:<wsHash16>` | Git 项目按 `projectId` 共享（跨 Ticket Worktree）；非 Git 按 `canonicalWorkspaceKey` 独立 | JSON `{ dismissedAt, dismissedStageHash }` | 4 阶段全部通过自动清除 |
| **已废弃遗留键（v0.2 停止读写、静默忽略）** | — | `matt-deck:antigravity-send-mode`、`matt-deck:auto-inline-bar`、`matt-deck:pane-bar-pos` | **不新增 `matt-deck:dispatch-mode`** |

### 8. MCP Surface & Internal IPC（11 Tools / 0 Resources / 2 IPC Routes）

- **保留并清洗文案的 10 个 `deck_*` 工具**：
  - 5 个只读工具：`deck_context`、`deck_issue_get`、`deck_map_snapshot`、`deck_issue_list`、`deck_work_route`（接入实时 `workRouteRunning`，替换 `assembly.ts:991` 空桩）
  - 4 个远端票面写工具（`IPC_WRITE_DECK_TOOLS`：禁断连重发 + 触发远端快照刷新 + 记账 WorkRoute）：`deck_issue_create`、`deck_map_plan_create`、`deck_map_link`、`deck_issue_patch`
  - 1 个工作路线上报写工具（记账/释放 WorkRoute + 触发 `onWorkRouteMutated` 刷新 WorkRoute 与状态栏，不触发远端快照刷新）：`deck_issue_report`
- **保留并升级的第 11 个工具**：`suggest_next_steps`（移除 `_meta.ui.resourceUri`，纯文本降级为紧凑 Markdown 排序清单，经 Worker `agent.tool.after` + `agent.status.changed` 驱动面板 `SuggestBubbleBar`）。
- **彻底移除的 3 个工具**：`deck_status_bar`、`deck_status_refresh`、`deck_status_prefs`。
- **MCP Resources**：`2 → 0`（移除 `ui://matt-skills-deck/suggest.html` 与 `ui://matt-skills-deck/status.html`，移除 `@modelcontextprotocol/ext-apps`）。
- **Sidecar 内部 IPC 路由（`4 → 2`）**：仅保留 `GET /ipc/v1/health` 与 `POST /ipc/v1/deck.exec`（移除 `/ipc/v1/statusBar.read` 与 `/ipc/v1/prefs.mutate`；Worker 进程内直调 `runtime.readStatusBar` 与 `services.settingsLogs`）。
- **Web/Worker 契约变更**：移除 `shell.pickDirectory` / `shell.openExternal` / `shell.startConversation`；以 `deck.desktop.openFile` 替代 `deck.shell.openPath` 静默 OS `open`；`LogsExportData` 增加脱敏 `content?: string`（≤8 MiB，经 `rpc-chunk.ts` 分片）供 `orca.files.saveAs` 使用。

### 9. WorkRoute States, Transitions & Click/Resume Matrix

- **存储路径与保留/撞单不变量**：`<dataDir>/work-route/<wsHash>.jsonl`（首次启动从 `<dataDir>/home/.dsh/mattskillsdeck/work-path/<wsHash>.json` 一次性迁移 v3）；**30 天保留期**（`2,592,000,000 ms`）、**2 MiB UTF-8 上限**（`2,097,152 B`）、**24 小时在办窗口**（`86,400,000 ms`）、**30 分钟成对最小间隔跨会话撞单**（`1,800,000 ms`，正交 `collision` 字段，不占 5 态枚举）；写盘前经 `work-path-privacy.ts` 脱敏，`orcaSessionId` 永不外泄给 MCP 或日志。
- **封闭 5 态与严格优先级**：`blocked` (5) > `waiting` (4) > `working` (3) > `done` (2) > `stale` (1)。
- **状态推导**：
  - 存活 `terminalId` 且宿主 `state === 'blocked' | 'waiting' | 'working'` → 对应状态（`terminalPresence: 'live'`）；
  - 存活 `terminalId` 且 `state === 'done'` 且 `≤24h` → `done`（`'live'`；`mainAgent.outcome === 'failure'` 附失败子标）；
  - 无存活终端、`!worktreeDeleted` 且 `≤24h` → `done`（有可恢复 `orcaSessionId` 且命中 26 种可恢复 Agent 枚举 → `'exited-resumable'`；否则 `'exited-unresumable'` 或 `'worktree-only'`）；
  - `worktreeDeleted === true` 或 `>24h`（含存活 `done` 超 24h）→ `stale`（`'worktree-deleted'` 或对应值）。
- **点击交互**：
  - `live` → `terminal.focus({ terminalId })`（若返回 `terminal_exited` 即时转入 `exited-resumable` 或 `workspace.open`）；
  - `exited-resumable` → 主按钮 `[恢复会话]` 调 `agent.resume({ workspaceId, agent, sessionId: orcaSessionId })`（仅需 `agent:launch`）→ `terminal.focus({ terminalId })`；失败回退 `[在同工作区新开会话]`；
  - `exited-unresumable` / `worktree-only` → `workspace.open({ workspaceId })` + 次按钮 `[新开会话]`；
  - `worktree-deleted` → 标 `stale`，主按钮 `[清理记录]`（追加 `dismiss`）+ 次按钮 `[新建 Ticket Worktree]`。

### 10. Ticket Worktree Naming & Concurrency

- **标准名**：`ticket-<number>-<slug>`（总长 `≤40` 字符，无前导 `-`、无空白）：
  - `<number>`：**严格 `[a-z0-9]{1,12}`（不含连字符 `-`）**；远程后端为正整数，本地 Markdown 去非 `[a-z0-9]` 字符后小写截断 ≤12 字（例 `ticket-md04-auth-flow`）；
  - `<slug>`：ASCII 归一化小写、非 `[a-z0-9]` 合为单 `-`、去首尾 `-`、`≤24` 字符、禁以 `-c\d+` 结尾；纯中文/非 ASCII 剩余 `<3` 字符时取 UTF-8 SHA-256 前 6 位十六进制；
  - 副本后缀：`-c<k>`（`k = 2, 3, …`，仅藏在折叠子菜单）。
- **唯一识别正则**：**`^ticket-([a-z0-9]{1,12})-`**（检查 `workspace.list` 同 `projectId` 项的 `name` 与 `branch`）。
- **基线分支与并发**：默认省略 `baseBranch`（走项目默认分支），可由工作区覆写 `baseBranch` 或 Confirm Dispatch 指定；同 `projectId` 下 `N >= 4` / `N >= 8` 展示软提醒徽章，永不硬阻断；非 Git 文件夹置灰保护。

### 11. Session Identity Chain（MCP → Worker IPC）

扩展 `IpcDeckExecRequest.callerMeta?: { processSessionId, terminalHandle?, paneKey?, orcaAgentSessionId?, providerSessionId?, workspaceId? }`：

1. **Level 1（可选环境变量精确关联，尽力而为）**：启动只读读取 `ORCA_TERMINAL_HANDLE`（PTY 终端）、`ORCA_PANE_KEY`（Linux/WSL 终端）、`ORCA_AGENT_SESSION_ID`（结构化/Agent 会话，优先匹配 `agents.list.sessionId`）、`CLAUDE_CODE_SESSION_ID`（仅第二候选，须与 `agents.list.sessionId` 核验一致后方可存入 `orcaSessionId`）。命中后赋 `sessionKey = "orca-session:<sid>"` 或 `"orca-term:<tid>"`。
2. **Level 2（单活跃 Agent 辅助关联）**：无环境命中时，若该 `workspaceId` 下**恰好 1 个**未被认领的 `state === 'working'` Agent，挂辅助展示关联 `correlation: 'single-active'` 供 `terminal.focus`，**账本分桶与撞单主键仍保持 Level 3 `processSessionId`**。
3. **Level 3（每 MCP 进程稳定唯一兜底）**：`processSessionId = "orca-mcp:" + process.pid + "-" + crypto.randomBytes(4).toString("hex")`（Worker 无 `callerMeta` 时生成 `orca-worker:<pid>-<hex8>`；**禁止 `'antigravity-session'` 或 `'orca-mcp-session'` 等跨会话固定常量**）。

### 12. Command IDs（精确 6 项，零返回值依赖）

| Command ID | Title | `when` | 主职责 |
| --- | --- | --- | --- |
| `mattpocock-deck.open-workroute` | `MattPocock Deck: Open WorkRoute` | `workspace` | 15s 意图 `{ view: "workroute" }` + `panels.post('deck.navigate')` + 300ms ack / 通知兜底 |
| `mattpocock-deck.new-demand` | `MattPocock Deck: New Demand (Explore / Implement)` | `workspace` | 15s 意图 `{ view: "new-demand" }` + `panels.post` / 通知兜底 |
| `mattpocock-deck.refreshStatus` | `MattPocock Deck: Force Refresh Snapshot & Checks` | `workspace` | 保留 v0.1 ID；置 `deck-env` `刷新中…` → 强制刷新快照与检查 → 更新状态栏与 `deck.changed` |
| `mattpocock-deck.focus-active-ticket` | `MattPocock Deck: Focus Active Ticket Terminal` | `workspace` | Worker 直达：按 `blocked > waiting > working`（聚焦仓优先）挑目标并 `terminal.focus` / `agent.resume` |
| `mattpocock-deck.run-skill` | `MattPocock Deck: Run Skill Quick-Pick` | `workspace` | 15s 意图 `{ view: "skill-quick-pick" }` + `panels.post` / 通知兜底 |
| `mattpocock-deck.runChecks` | `MattPocock Deck: Run Environment Checks` | `workspace` | 保留 v0.1 ID；强制重跑检查链 → 更新 `deck-env` + 切 `checks` 视图 |

### 13. Status Bar Items（精确 2 项，`text ≤64`、`tooltip ≤256`、`alignment: "right"`）

| `id` | 默认声明 | 绑定命令 | 动态状态机（合法 `IconName` 与 `Tone`） |
| --- | --- | --- | --- |
| `deck-workroute`（替换 v0.1 `deck-counts`） | `text: "Deck: --"`, `icon: "layers"`, `tone: "neutral"` | `mattpocock-deck.open-workroute` | `blocked` (`error`/`danger`) > `waiting` (`warning`/`warning`) > `working` (`activity`/`accent`) > 空闲计数 `可接 x · 故障 y · 诊断 z` (`layers`/`danger\|warning\|neutral`) > 无聚焦 `Deck: --` |
| `deck-env` | `text: "环境 --"`, `icon: "check"`, `tone: "neutral"` | `mattpocock-deck.refreshStatus` | 刷新中 `刷新中…` (`refresh`/`neutral`) → 就绪 `✓ GitHub` (`check`/`success`) → 未全过 `环境 4/6` (`warning`/`warning`) → 降级 `Deck 降级` (`error`/`danger`) → 无聚焦 `环境 --` |

### 14. Onboarding Stages（4 阶段单一真源 `ONBOARDING_STEPS`）

| Order | `OnboardingStageId` | Scope | 唯一真相源与通过条件 | 阻断关系 |
| --- | --- | --- | --- | --- |
| 1 | `skills:installed` | `machine`（含工作区可见范围） | 5 级探测 + `.matt-deck-skills.json`；27 个内置技能全部按其已安装语言（`en` 或 `zh` 任一）对齐 `VERSION`（`v1.3.2`）与 `treeSha256`（用户确认「保留本地」的 `conflict` 视为已确认；切换面板 UI 语言不触发回退） | 阻断 ③ |
| 2 | `selection:backendSelected` | `project` | `docs/agents/workspace.yaml` 或 `docs/agents/issue-tracker.md` 显式选定（绝不自动写入 `workspace.yaml`） | 阻断 ③ |
| 3 | `tracker:initialized` | `project` | **`FILE_EXISTS docs/agents/issue-tracker.md`**（非 `workspace.yaml`）；点击主按钮走 Quick Dispatch T1 `setupRun`（`/setup-matt-pocock-skills`），绝不静默写 `AGENTS.md` | 被 ①② 阻断 |
| 4 | `checks:coreReady` | `project` | `deck.checks.run` 所选后端核心子集 + `deck.bootstrap`（`ipcReady === true` && `sqliteAvailable === true`） | 终态闸门 |

- 全部通过自动折叠并清除该项目的 dismiss 记录；手动收起后按项目永久静默（回退仅亮顶栏 `引导 k/4` 琥珀点，不强弹卡片）；Settings/Checks 提供常驻重入入口。

### 15. Skill Targets, Probe, Manifest & 5 States

- **4 个写入目标**（默认优先级：已有 `.matt-deck-skills.json` > 已有最多技能 > 按 `defaultAgent`：`claude` 选 `global-claude`，非 `claude` 选 `global-agents`）：`global-claude`（`~/.claude/skills`）、`global-agents`（`~/.agents/skills`）、`workspace-claude`（`<cwd>/.claude/skills`）、`workspace-agents`（`<cwd>/.agents/skills`）。
- **5 级探测顺序**（v0.2 修正精确 `source` 标识）：`<cwd>/.claude/skills` → `<cwd>/.agents/skills` → `<cwd>/.agent/skills`（只读兼容级，不作写入目标）→ `~/.claude/skills` → `~/.agents/skills`。
- **托管清单 `<targetDir>/.matt-deck-skills.json`**：`{ schemaVersion: 1, pluginVersion, skillsVersion: "v1.3.2", lang: "en" | "zh", updatedAt, skills: { [name]: { treeSha256, fileCount } } }`（EN 83 文件 / 27 目录，ZH 52 文件 / 27 目录，按所选 `lang` 分别校验）。
- **5 种技能状态**：`missing`（直装零弹窗）、`ready`（跳过）、`outdated`（清单匹配且版本落后或用户在技能安装器显式切目标语言，原子 `.bak-<hex>` 替换零弹窗）、`conflict`（绝不静默覆盖；提供 `[保留本地]` 与需内联 `role="alertdialog"` 确认的 `[覆盖…]`）、`symlink-blocked`（永久拒绝覆盖）。安装成功后提示并附 `[▶ 新开智能体会话]`（`agent.launch` + `terminal.focus`）。

### 16. Explicit Rule Opt-in & Package / Build Budgets

- **Explicit Rule Opt-in**：唯一托管写入 `<workspaceRoot>/AGENTS.md`，定界符 `<!-- orca-mattpocock-deck:rules:start v1 -->` … `<!-- orca-mattpocock-deck:rules:end -->`（7 行 / 4 条铁律 / ~125 tokens，与 `/setup-matt-pocock-skills` 的 `## Agent skills` 正交；第 1 条明确 `deck_*` 可用时优先、不可用时回退 `docs/agents/issue-tracker.md` 所列 CLI；若仓内仅有 `CLAUDE.md` 无 `AGENTS.md`，Diff 预览页必须醒目提示 Claude Code 需 `@AGENTS.md` 引用或点击 `[复制规则片段]` 手动贴入 `CLAUDE.md`）；5 徽章（`disabled`/`enabled`/`outdated`/`modified`/`malformed`），4 道安全校验 + 原子落盘 + `editor.open` 直开 + 一键撤销（空文件二选一内联确认条）；严禁静默改写全局 `~/.claude/CLAUDE.md`。
- **包体与产物预算（同步写入 `build.mjs` / `build-panel.mjs` / `inspect:deck` 门禁）**：插件包 `≤300 files` / `≤10.0 MiB`（Orca 硬限 `2,000` / `50 MiB`）；`core.mjs ≤3.5 MiB`、`mcp-server.mjs ≤350 KiB`、`app.js ≤2.5 MiB`、`app.css ≤120 KiB`、`index.html ≤6 KiB`、`skills/`+`skills-zh/` `≤200 files` / `≤2.0 MiB`；`/assets/chunks/` 门禁 `0`；7 个旧宿主禁止字面量全清零。
