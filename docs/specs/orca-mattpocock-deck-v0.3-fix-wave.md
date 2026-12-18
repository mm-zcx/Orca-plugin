# Orca MattPocock Deck v0.3.0 发布前修复实施规格（Fix Wave）

- **状态**：待实施（经维护者于 2026-12-17 裁决「先修一波再发」，2026-12-18 确认按**档 A** 范围起草规格并建票）
- **依据报告**：`docs/releases/mattpocock-deck-v0.3.0.md`（来源探索地图 #24、裁决票 #33，及本地分支 `research/v0.3-experience` 下的 8 份走查笔记）
- **上游设计**：`docs/specs/orca-mattpocock-deck-v0.3.md`
- **范围档位（档 A）**：全部 **11 项发布前必修**（6 组根因）+ 与必修同文件的 **轻量 P1**（`D1`、`D2`、`R3–R6`、`O4–O5`、`N2`）；较大块新 UI（`F5` 手动挂接入口与 PR 自动提议、`O6` 波次预览/TAR 勾选/翻页、`D3` 派发弹层模型选择、`F6–F8`、`N3`、`G1` 浏览器门禁扩展）与 P2/P3/F-13 明确不在本波范围内（延后至 v0.3.1）。

---

## 1. 背景与目标

v0.3.0 的自动化构建、10 条闸门、5 条静态红线与 v0.2 老流程回归均已通过，但在真机与全链路台架走查中，5 个新模块（M1–M5）全部命中「真机主流程走不通 / 静默失效 / 信任问题」类必修缺陷：

1. Chat 启动回执解析出 `structured-agent-session-<uuid>` 断句柄且 `chat rename` 参数错，导致 T3c 续写、页签改名与编排 `steer` 全部失败（`A1/A2/O1/O2`）；强制 `chat` 不校验回执（`B1`）；失败文案吐出完整命令行（`C1/O3`）。
2. 真机 Host API `workspaceId`（`identity:wt2:local:<uuid>`）与 CLI `worktreeId`（`<repo-uuid>::<path>`）100% 失配，导致第 5 数据源与 `agent list` 跨源断链（`F1`）。
3. 面板创建 Ticket Worktree 时全线丢弃 `issueUrl`/`surface`/`model`/`effort`，导致 `--reference` 自动挂接从未触发（`F2`）。
4. `deck.checks.vmDoctor` 缺 `--path <cwd>`、失败退码 1 吞明细、通过吞 `warn`（`F3`）；远端工作区被 `workspace-sync.ts` 静默丢弃导致本机误跑误报（`F4`）。
5. 会话恢复在真链路 `session_not_found` 后被 `getSnapshot()` 瞬间复活成死循环（`R1`），且可恢复映射纯内存存放、重启/升级即全部归零（`R2`）。
6. 桌面通知仅在可见态停于 WorkRoute「编排运行」子页签时轮询触发，切走/隐藏/停其他页签永远 0 通知（`N1`）。

**本规格目标**：用最小、干净、可验证的 4 个切片一次修平上述 11 项必修与同文件轻量 P1，保持 8 项能力 / 1 钩子 / 11 MCP 工具面 / 零 `--from` 伪造 / 零 `orcaSessionId` 泄露等全部红线不变，通过全量门禁与真机复测后交付日常使用。

---

## 2. 不变红线（全切片强制遵守）

1. **权限与工具面冻结**：`orca-plugin.json` 保持精确 **8 项能力**、**1 个只观测 Hook（`agent.tool.after`）**、**11 个 MCP 工具**与 0.2.0 冻结契约逐字节一致。
2. **CLI 边界唯一**：`plugins/mattpocock-deck/src/orca-cli.ts` 仍是插件侧唯一 `node:child_process` 入口；永不伪造 `--from` 调用 `orchestration run-create/task-create/worker-start/send/gate-resolve`。
3. **隐私零泄露**：真实 `orcaSessionId` / 终端 `sessionId` 仅驻留 Worker 内存与私有 `0600` 存储文件，绝不出现在任何 RPC 回包、面板 DOM、MCP 工具返回、Toast 或日志中。
4. **单测与门禁隔离**：所有插件测试使用可注入执行桩与沙箱隔离，绝不触碰真实 `~/.orca` 或启动真实 Orca 会话；动工前建议维护者在本地打一个 WIP 基线提交（不推送），不修改 `orca-catalog.json`。

---

## 3. 修复设计细则（按 4 个切片）

### 切片 Fix-1：CLI 协议底座、强制 Surface、报错脱敏与 `vm env doctor`（波次 1）

- **覆盖条目**：必修 `A1/A2/O1/O2`、`B1`、`C1/O3`、`F3`；轻量 P1 `D1`。
- **独占文件边界**：
  - `plugins/mattpocock-deck/src/orca-cli.ts`
  - `plugins/mattpocock-deck/src/delivery.ts`
  - `packages/mattpocock-deck/src/panel/shell/delivery-outcome.ts`、`AppShell.tsx`（仅 D1 文案）
  - `packages/mattpocock-deck/src/panel/features/checks/index.tsx`（仅 F3 明细展示）
  - `plugins/mattpocock-deck/src/orca-types.ts`（仅 `VmEnvDoctor` 结构化返回字段，如需要）
  - 单测：`plugins/mattpocock-deck/src/__tests__/orca-cli.test.ts`、`delivery.test.ts`
- **具体改动**：
  1. **纯 UUID 句柄提取（A1/A2/O1/O2）**：
     - 在 `orca-cli.ts` 的 `stripOrcaSessionPrefix` / `parseLaunchOutcome` 中，统一规范化 `orca_session_id:structured-agent-session-<uuid>`、`structured-agent-session-<uuid>:<paneUuid>`、`orca_session_id:<uuid>` 等形态，提取出纯 `<uuid>` 作为 `orcaSessionId`；`normalizeOrcaSessionArg` 输出 `orca_session_id:<uuid>`（不再拼入 `structured-agent-session-`）。
     - 同步兼容旧形式输入，防止调用方误传带前缀句柄。
  2. **修正 `chat rename` 参数协议（A2/O2）**：
     - `renameChatTabViaCli` 由位置参数 `['chat', 'rename', sessionArg, title, '--json']` 改为符合 Orca 1.4.312 CLI 的选项参数：`['chat', 'rename', '--session', sessionArg, '--name', title, '--json']`。
  3. **强制 `surface: 'chat'` 回执校验（B1）**：
     - `launchAgentViaCli` 与 `delivery.ts` 在请求 `surface === 'chat'` 时，校验回执 `launch.kind === 'chat'`；若回执实际为 `terminal`，返回结构化失败（如 `reason: 'surface_mismatch'` / 诚实提示「该 Agent 未以 Chat 形态打开，已回落为终端」），绝不按 Chat 成功吞掉。
  4. **CLI 错误文案统一脱敏（C1/O3）**：
     - 在 `runOrcaCliJson` 的错误构造中，禁止把 `execFile` 的原始 `Command failed: <bin> <argv>` 直接暴露给调用方/面板；提取结构化 `error.message` / `stderr` 摘要并剥离 `--prompt`、路径命令行与 `orca_session_id:*` 句柄。
  5. **`vm env doctor` 传参、非 0 退码解析与 `warn` 展示（F3）**：
     - `runVmEnvDoctorViaCli` 支持 `cwd?: string` 参数，本地有效时传 `['vm', 'env', 'doctor', '--path', cwd, '--json']`，超时由 `15_000 ms` 放宽至 `25_000 ms`（实测真机约 9.7 s）。
     - `runOrcaCliJson` 支持对退出码非 0 但 `stdout` 为合法 JSON 的诊断命令（如 `vm env doctor` 返回 `{ ok: false, checks: [...] }`）保留结构化回包而不退化为裸 `Command failed`。
     - `checks/index.tsx` 渲染完整 `checks[]` 状态统计（`pass / warn / fail`），逐条列出 `warn` 与 `fail` 的检查项名、原因与 `remediation` 建议，不再把通过态压成单行静态文字。
  6. **Chat vs 终端文案对齐（D1）**：
     - `delivery-outcome.ts` 与 `AppShell.tsx` 依据 `launchKind === 'chat'` 展示「已在新 Chat 启动并切焦」等文案，区分 Chat 与终端，不再处处写「终端」。

---

### 切片 Fix-2：WorkRoute 跨源对齐、Ticket Worktree 挂接与会话恢复（波次 2，与 Fix-3 并行）

- **覆盖条目**：必修 `F1`、`F2`、`F4`、`R1`、`R2`；轻量 P1 `D2`、`R3`、`R4`、`R5`、`R6`。
- **独占文件边界**：
  - `plugins/mattpocock-deck/src/workspace-sync.ts`
  - `plugins/mattpocock-deck/src/chat-registry.ts`
  - `plugins/mattpocock-deck/src/work-route-runtime.ts`
  - `plugins/mattpocock-deck/src/worktree.ts`
  - `plugins/mattpocock-deck/src/rpc-router.ts`（含透传 Fix-1 的 `vmDoctor` `cwd`、F2 `deck.worktree.create` 参数与 F4 远端工作区护栏）
  - `packages/mattpocock-deck/src/panel/features/workroute/WorkRouteView.tsx`、`workroute/index.tsx`
  - `packages/mattpocock-deck/src/panel/shell/delivery-modal.tsx` 及看板/地图触发 `deck.worktree.create` 处（仅补传 `issueUrl` / `surface`）
  - 单测：`plugins/mattpocock-deck/src/__tests__/work-route.test.ts`、`worktree.test.ts`、`rpc-router.test.ts`
- **具体改动**：
  1. **跨源工作区规范化路径对齐（F1）**：
     - 在 `work-route-runtime.ts` 建立 `canonicalPath → workspaceId`（统一 `fs.realpathSync` / `path.resolve`）双向索引；`listWorktreePsViaCli` 与 `listLiveAgentsViaCli` 返回的 `worktreeId`（`<repo-uuid>::<path>`）解析其 `<path>` 段或直接用 `entry.path`，按规范化路径映射到 Host API 的 `workspaceId`（`identity:wt2:local:<uuid>`），同时保留精确 `id` 兜底兼容单测。
  2. **Ticket Worktree 参数全链路透传（F2）**：
     - `rpc-router.ts` 的 `deck.worktree.create` 解构并透传 `issueUrl`、`surface`、`model`、`effort` 至 `WorktreeCreateRequest`。
     - 面板发起 Ticket Worktree（看板卡片菜单、Confirm Dispatch T2 模式）时带入当前工单的远程 `url`（`issueUrl`）；无远程 URL 的本地 Markdown 票保持不传 `--reference`。
  3. **保留远端工作区元数据与诚实护栏（F4）**：
     - `workspace-sync.ts` 在保留本地列表的同时，额外记录远端工作区元数据（`id`、`path`、`hostId`、`name`），不再静默丢弃。
     - `rpc-router.ts` 中 `deck.checks.vmDoctor`、`deck.reference.attach` 与 `worktree.ts` 优先检查目标是否命中远端工作区，命中时明确返回 `status: 'remote_host'` 与清晰中文提示，绝不在本机误跑误报通过。
  4. **会话恢复状态机去复活 + 私有持久化（R1、R2、R4、R6）**：
     - `R1`：`markSessionUnresumable(ticketKey, sessionId)` 记录不可恢复的 `(ticketKey, sessionId)` 墓碑并同步清除/标记 `terminalSessionInfo` 对应项；`getSnapshot()` 绝不对已标不可恢复的同一 `sessionId` 重新调用 `recordResumableSession`。
     - `R2`：在 `<dataDir>/work-route/resumable-sessions.json`（`0600`，目录 `0700`，原子写）持久化 `{ ticketKey, sessionId, agent, workspaceId, updatedAt, resumable }` 私有映射，Worker 启动初始化时加载，跨重启/升级可恢复；严格保证该文件不经任何 RPC/MCP/日志外泄。
     - `R4`：`resumeTicket` 成功后即时更新运行态并触发 `reconcileAgents([workspaceId])`，使行卡片立刻切为存活态与「切到终端」。
     - `R6`：`agent.status.changed` 早于 `agents.list` 到达时，优先继承账本或已有会话记录中的真实 `agent`，不硬编码覆盖为 `'claude'`。
  5. **恢复失败诚实回落 UI（R3）**：
     - `workroute/index.tsx` / `WorkRouteView.tsx` 在 `resume` 失败（含 `session_not_found`、`unavailable`）时，给出 `warning` 级别反馈与明确内联或持久操作入口 `[在同工作区新开会话]` + `[打开工作区]`，不弹绿边短命 Toast。
  6. **WorkRoute Chat 状态回落与去重（D2、R5）**：
     - 配合 Fix-1 的纯 UUID，`chatRegistry` 对同一 `orcaSessionId` 合并单条记录（保留 `ticketKey` 且随 `agent list` 更新 `state` 与 `title`）；`work-route-runtime.ts` 允许 Chat 行从 `working` 正确回落到 `done`，且 `sessionKind === 'chat'` 的 `done` 行保持展示「继续对话」主按钮（不因 `presence === 'exited'` 消失）。

---

### 切片 Fix-3：后台编排通知闭环与编排台收敛（波次 2，与 Fix-2 并行）

- **覆盖条目**：必修 `N1`（及 `O1` 领队绑定兜底）；轻量 P1 `N2`、`O4`、`O5`。
- **独占文件边界**：
  - `plugins/mattpocock-deck/src/orchestration.ts`
  - `plugins/mattpocock-deck/src/notifications.ts`
  - `plugins/mattpocock-deck/src/worker.ts`（后台编排观察定时器生命周期）
  - `packages/mattpocock-deck/src/panel/features/map-v2/index.tsx`（O4 跳转意图与领队启动通知）
  - `packages/mattpocock-deck/src/panel/features/workroute/OrchestrationConsole.tsx`（O4 占位展示、O5 历史 Run 折叠）
  - 单测：`plugins/mattpocock-deck/src/__tests__/v03-chat-orchestration.test.ts`、`packages/mattpocock-deck/tests/v03-panel-ui.test.mts`
- **具体改动**：
  1. **Worker 侧后台编排通知观察循环（N1）**：
     - 在 `worker.ts` 增加受控低频后台观察循环（仅在 `notificationsEnabled === true` 且存在活跃 Run 或近 15 分钟内发起过编排领队时按 15 s 间隔拉取只读 `orchestration.snapshot()`；连续无活跃 Run 时自动休眠，不空转消耗 CLI）。
     - 保证用户切走面板、隐藏窗口或停在其他页签时仍能按节流纪律收到桌面通知，且不会在切回 WorkRoute 瞬间补弹过期通知。
  2. **通知复合事件合并与限流不丢总览（N2）**：
     - `notifications.ts` 在同轮快照中：同一 Run 既出现单 Worker 失败又已判定 Run 失败时，优先合并为 1 条 Run 失败通知（带失败数）；同一 Worker 同轮既有 Pending Gate 又 `waitingOnHuman` 时只发 Gate 通知。
     - 仅在 `notify()` 真正 `delivered: true`（或被 `disabled`/`unavailable` 静音）后才写入 `known*` 集合；被 `burst_limit` 拦截的重要事件（尤其是 `orchestration_failed`）不标为已处理，待滑窗释放后可补发。
  3. **编排领队绑定兜底与拉起占位体验（O1 兜底 + O4）**：
     - `orchestration.launch` 在内存写入最近拉起的领队占位记录（`objective`、`chatRef`、`workspaceId`、`launchedAt`、`ticketKeys`），在领队真正建出 `run-create` 之前，编排台立即展示「编排领队已启动（等待创建 Run）」卡片，且 `orchestration.snapshot` 按规范化 UUID 准确绑定 `coordinatorChatRef`（不依赖改名成功）。
     - 发起成功后通过导航意图自动落到 WorkRoute 的「编排运行」子页签（不改动 `workroute/index.tsx` 逻辑冲突面：由 `OrchestrationConsole` 与 `map-v2/index.tsx` 协作或沿用 `AppShell` 导航参数）。
  4. **编排台按活跃度收敛历史 Run（O5）**：
     - `orchestration.ts` 对已全部完结且无活跃 Worker、无 Pending Gate 的历史 Run 仅保留摘要或默认折叠（且跳过每 6 s 对已完结历史 Run 重复拉取 4 条 CLI，按 Run 完结缓存），优先展示当前工作区或活跃中的 Run；`OrchestrationConsole.tsx` 将历史已完结 Run 折叠到「历史已完结 Run (N)」开关下，避免别仓 16 条已释放 Worker 淹没窄栏。

---

### 切片 Fix-4：全量门禁复跑、本机重装与真机复测收口（波次 3，依赖 Fix-2 + Fix-3）

- **覆盖条目**：全量构建/合约/测试门禁 + 报告 `docs/releases/mattpocock-deck-v0.3.0.md` §6.2 真机人工复测清单 + 一次性仓库遗留清理 + 发布拍板准备。
- **验收步骤**：
  1. 隔离克隆复跑全套自动化闸门：`gen:config --check`、`gen:contract --check`、`build:deck`、`skills:verify`、`validate`、`inspect:deck`、`test:deck`、`test:deck:panel`、`test:deck:scripts`、`test:tar`、`tsc --noEmit`（两端），全部 0 错 0 败。
  2. 静态红线复核：0 次伪造 `--from`、0 处 `orcaSessionId` 外泄、8 能力 / 1 钩子 / 11 MCP 工具逐字节不变、`orca-cli.ts` 唯一插件侧 `child_process`。
  3. 重新安装至本机 Orca 1.4.312，按 `docs/releases/mattpocock-deck-v0.3.0.md` §6.2 逐项完成真机复测（Chat 续写/改名/强报错、1 轮完整真编排与后台通知、Ticket Worktree `--reference` + PR Checks + 远端 SSH、会话恢复成功/失败/跨重启、v0.2 承接桌面项），并清理一次性仓库残留（4 个 Chat 页签 + `ticket-2-02-chat` 工作树）。
  4. 更新发布报告为可发布态，交由维护者确认提交与是否合入 `orca-catalog.json`（未经维护者明示不提交、不推送、不改 `orca-catalog.json`）。

---

## 4. 切片拓扑与并行关系

```mermaid
flowchart LR
  F1["Fix-1: CLI协议/句柄/脱敏/vmDoctor"]
  F2["Fix-2: 跨源对齐/Worktree挂接/会话恢复"]
  F3["Fix-3: 后台通知闭环/编排台收敛"]
  F4["Fix-4: 全量门禁/本机重装/真机复测收口"]
  F1 --> F2
  F1 --> F3
  F2 --> F4
  F3 --> F4
```

- **波次 1**：`Fix-1` 先行（确立纯 UUID 句柄、脱敏与 `vmDoctor --path` 底层契约）。
- **波次 2**：`Fix-2` 与 `Fix-3` **并行开工**（无共享修改文件，无相互 `blockedBy` 边，合并零冲突）。
- **波次 3**：`Fix-4` 汇聚 `Fix-2` 与 `Fix-3` 后统一跑门禁、重装与真机复测。
