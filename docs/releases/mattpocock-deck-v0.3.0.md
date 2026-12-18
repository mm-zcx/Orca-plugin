# Orca MattPocock Deck v0.3.0 体验走查报告与发布裁决

> **发布裁决**：**先修一波再发**（经维护者于 2026-12-17 确认；本机已装 `local.mattpocock-deck` 0.3.0 暂不按现状推广为日常默认版本，也不修改 `orca-catalog.json`）。
> **走查对象**：本机已装 `local.mattpocock-deck` `0.3.0`（内容哈希 `8997a9f7df6b47ee…`，与工作区 `plugins/mattpocock-deck` 逐字节一致；Orca CLI `1.4.312`；Node `v24.16.0`）。
> **对照标准**：`docs/specs/orca-mattpocock-deck-v0.3.md`（M1–M5、§8 S1–S5、§9）；术语以 `GLOSSARY.md` 为准（本轮为体验走查 Experience Pass，只记录与裁决，不改插件代码）。
> **探索地图与裁决票**：[#24](https://github.com/mm-zcx/Orca-plugin/issues/24)（9/9 子票全闭）、[#33](https://github.com/mm-zcx/Orca-plugin/issues/33)。
> **调研笔记索引**：本地分支 `research/v0.3-experience`（工作树 `/tmp/orca-deck-v03-exp/notes/docs/research/v0.3-experience/`）下 8 份完整笔记；原始证据与截图在 `/tmp/orca-deck-v03-exp/`。
> **走查日期**：2026-12-17。

---

## 1. 发布裁决与已确认决策（2026-12-17）

1. **发布裁决**：**先修一波再发**。
   - **理由**：构建/单测/静态红线与 v0.2 老流程回归全部通过，但在真机与全链路台架实测中，v0.3.0 的 **5 个核心新模块（M1–M5）全部命中「主流程走不通 / 静默失效」类必修缺陷**（共 11 项必修，收敛为 6 组根因），直接交付日常使用会在 Chat 续写、编排干预、Reference 反读与自动挂接、会话恢复、后台通知与 `vm env doctor` 上反复碰壁。
2. **必修与候选定级**：
   - **纳入必修清单（共 11 项 / 6 组根因）**：已确认 9 项（`A1/A2/O1/O2`、`F1`、`F2`、`R1`、`R2`、`N1`、`F3`、`F4`）+ 晋升 2 项候选（`B1` 强制 Chat 静默回落终端、`C1/O3` 失败文案吐出整条 CLI 命令行）。
   - **归入「建议发布前修（P1）」**：`F5`（`deck.reference.attach` 面板 0 入口 + PR 自动提议未做，可先借 CLI 绕行）及各模块 P1 费劲项（含 S5 浏览器门禁扩展）。
   - **暂不列必修（留观察/后续评估）**：`F-13`（`deck_context` 返回工作区会话 ID 给模型，属 v0.2 既有工作区上下文设计）与 P2/P3 项。
3. **CLI 授权知情确认与人工清单处置**：
   - 维护者确认本机审计日志（`~/Library/Application Support/orca/plugins-data/audit.log`）中两次 CLI `--approve` 均出自本人知情/授意：`2026-12-17 11:16:21`（`local.mattpocock-deck@0.3.0`，`ap1-f21099c3…`）与 `2026-12-15 15:53:17`（`local.mattpocock-deck@0.2.0`，`ap1-a9aa1709…`）。
   - 其余未走完的真机人工项统一并入**修复波验收清单**（§6），在必修波完成后一次复测闭环；v0.2 时代旧台账行（如 `#23`）保留只读兼容、不删不破。
4. **v0.2 遗留票收口**：
   - 关闭「v0.2 验收与发布准备」（[#23](https://github.com/mm-zcx/Orca-plugin/issues/23)）与「v0.2 体验升级实施规格」（[#11](https://github.com/mm-zcx/Orca-plugin/issues/11)），其剩余真机人工回归项由本报告 §6 承接。
5. **修复落地方式**：
   - 本报告落盘并关闭地图 [#24](https://github.com/mm-zcx/Orca-plugin/issues/24) 后，另起一份独立的 **v0.3.0 发布前修复实施规格**（按 §7 根因切片排期实施，本轮不直接改代码、不提交、不上架 `orca-catalog.json`）。

---

## 2. 八张体验票走查总览

| 票 | 范围与对照 | 走查结论 | 必修 / P1 / P2–P3 | 调研笔记与证据 |
| --- | --- | --- | --- | --- |
| [#26](https://github.com/mm-zcx/Orca-plugin/issues/26) 核对 0.3.0 的构建与测试闸门状态 | S5 构建、10 条闸门、5 条静态红线、变异抽检 | 可逐字节重建；10 条闸门全绿（446 tests 0 fail）；5 条红线未踩（0 `--from`、0 泄露 `orcaSessionId`、8 能力/1 钩子/11 MCP 工具逐字节一致）。S5 浏览器门禁未扩展覆盖 v0.3 新面（`gates.sh` 不存在） | 0 / 1 / 4 | `docs/research/v0.3-experience/gates.md`<br>`/tmp/orca-deck-v03-exp/gates/` |
| [#29](https://github.com/mm-zcx/Orca-plugin/issues/29) 打通 0.3.0 的真机体验通道 | 通道 A/B/C 与一次性仓库围栏 | 三条通道全通（A 只读已装面板、B 台架接真 CLI、C 台架全桩），一次性仓库 `deck-v03-scratch` 与安全围栏就绪；探测 0 派发 | — | `docs/research/v0.3-experience/channels.md`<br>`/tmp/orca-deck-v03-exp/channels/` |
| [#30](https://github.com/mm-zcx/Orca-plugin/issues/30) 回归 v0.2 老流程并走一遍 0.2.0 → 0.3.0 升级 | v0.2 老流程、数据迁移、MCP 11 工具面 | 老流程台架全部可用；台账只追加无丢失；0.2→0.3 升级零损坏；MCP 面与 0.2.0 逐字节相同；窄栏 320/380/460 明暗 0 溢出 | 0 / 0 / 9（多为 0.2 既有）+ F-13 留观 | `docs/research/v0.3-experience/regression-upgrade.md`<br>`/tmp/orca-deck-v03-exp/regression/` |
| [#25](https://github.com/mm-zcx/Orca-plugin/issues/25) 体验 Chat 派发与工单工作树进 Chat | M1（T1-CLI / T2-CLI / T3c、64 KiB 护栏） | 真机 3 次启动均开出 Chat、多行 9 行逐字送达、工单工作树一步建成；**但 T3c 续写发不出（A1）、页签改名无效（A2）**，WorkRoute 状态永不回落；预算 3/6 启动、1/1 续写 | **4**（A1, A2, B1, C1）/ 3 / 8 | `docs/research/v0.3-experience/chat-dispatch.md`<br>`/tmp/orca-deck-v03-exp/chat-dispatch/` |
| [#32](https://github.com/mm-zcx/Orca-plugin/issues/32) 体验地图编排：领队 Chat 与 WorkRoute 编排台 | M2（发起卡、1 次真编排、编排台、轮询） | 2 次点击、0.6 s 落盘 0600 简报、≤2 s 真机开出领队 Chat、0 次伪造 `--from`、不可见即停轮询；**但受同根因致领队改名失效（O2）与 `steer` 干预必败（O1）**，真机领队 +4m14s 遇 Claude 429 限额中止（预算 1/1 已满，后半段留人工项）；拉起落地页空且拉入别仓历史 Run | **3**（O1, O2, O3，与 #25 同源）/ 3 / 4 | `docs/research/v0.3-experience/orchestration.md`<br>`/tmp/orca-deck-v03-exp/orchestration/` |
| [#27](https://github.com/mm-zcx/Orca-plugin/issues/27) 体验桌面通知的克制程度 | M5（节流、降级、文案、TAR 共存） | 节流器（30 s 冷却、60 s / 3 条滑窗、基线静默）实测全过、Run 外 0 触发、与 `team-agent-router` 零叠加；**但后台编排通知闭环断开（N1）**——切走/隐藏/停其他页签永远 0 通知 | **1**（N1）/ 2 / 4 | `docs/research/v0.3-experience/notifications.md`<br>`/tmp/orca-deck-v03-exp/notifications/` |
| [#28](https://github.com/mm-zcx/Orca-plugin/issues/28) 体验会话恢复 | M4（`agent.resume`、失败回落、0.2 旧台账） | 隐私红线 0 泄露、0.2 旧台账（`#23`）安全折叠；**但真链路 `session_not_found` 按钮被 `getSnapshot()` 瞬间复活成死循环（R1）**，且**可恢复映射纯内存存放重启即归零（R2）** | **2**（R1, R2）/ 4 / 2 | `docs/research/v0.3-experience/session-resume.md`<br>`/tmp/orca-deck-v03-exp/session-resume/` |
| [#31](https://github.com/mm-zcx/Orca-plugin/issues/31) 体验 Reference 与 Orca Checks 联动 | M3（自动/手动挂接、第 5 数据源、Checks、`vm env doctor`） | 窄栏 12 组合 0 溢出、`commands.run` 可切 Checks 面板；**但真机 `workspaceId` 与 CLI `worktreeId` 100% 失配（F1）**、面板建 Worktree 丢 `--reference`（F2）、`vmDoctor` 缺 `--path` 且退码 1 吞明细/通过吞 `warn`（F3）、远端工作区被过滤导致 `vmDoctor` 在本机误跑误报通过（F4） | **4**（F1–F4）/ 4 / 3 | `docs/research/v0.3-experience/reference-checks.md`<br>`/tmp/orca-deck-v03-exp/reference-checks/` |

---

## 3. 发布前必修清单（阻断发布，按 6 组根因收敛）

> 严格执行地图 #24 Notes 三类标准：(1) 真机主流程走不通或悄悄降级；(2) 信任问题；(3) 从 0.2.0 升级后坏掉。

### 组 1 · Chat 会话句柄解析与改名协议（M1 + M2）
1. **[必修(1)] A1 / O1：Chat 续写（T3c）与编排经领队转达（`deck.orchestration.steer`）真机必败**
   - **根因**：`parseLaunchOutcome`（`plugins/mattpocock-deck/src/orca-cli.ts:854-894`）去掉 `orca_session_id:` 前缀后得到 `structured-agent-session-<uuid>` 当作 `orcaSessionId`，随后 `agent send` 拼出 `orca_session_id:structured-agent-session-<uuid>`；而 Orca 1.4.312 只认纯 UUID（`orca_session_id:<uuid>`），实测返回 `agent_unknown`。同一断句柄在 `orchestration.launch` 登记领队 Chat 时写入，真机 `run-show` 返回 `coordinator_handle: null` 时 `orchestration.ts:537-542` 按目标子串恰好绑定到该断句柄，导致 Gate 裁决与 Worker 引导全败。
   - **证据**：`/tmp/orca-deck-v03-exp/chat-dispatch/evidence/real-cli-wrap-scrubbed.log`、`shots/real-05..06*.png`；`/tmp/orca-deck-v03-exp/orchestration/run-real/cli-stub.log`。
2. **[必修(1)] A2 / O2：Chat 页签与编排领队页签改名无效**
   - **根因**：除与 A1 同句柄错误外，`renameChatTabViaCli`（`orca-cli.ts:1076`）传的是位置参数 `chat rename <句柄> <标题> --json`，而 Orca 1.4.312 `orca chat rename --help` 要求选项参数 `orca chat rename [--session <id>] --name <text> [--json]`。
   - **证据**：3 次真机 Chat 派发 + 1 次真机编排领队页签名均停在提示词首行。
3. **[必修(1) · 候选晋升] B1：强制 `surface: 'chat'` 回落终端时静默当成功处理**
   - **根因**：`launchAgentViaCli`（`orca-cli.ts:1056-1061`）与 `delivery.ts:772` 不比对请求的 `surface` 与实际返回的 `launch.kind`，当 Orca 因引擎不支持 Chat 回落开出终端时，Deck 会悄悄按终端成功报送。
4. **[必修(2) · 候选晋升] C1 / O3：派发/编排失败文案把整条 CLI 命令行吐给用户**
   - **根因**：错误直接透传 `execFile` 的 `Command failed: <bin> <完整 argv>`（含多行提示词、简报路径，续写/引导失败时还可能带出 `orca_session_id:` 句柄）。须在 `orca-cli.ts` 统一清洗报错，剥离 CLI 命令与敏感参数。
   - **证据**：`/tmp/orca-deck-v03-exp/chat-dispatch/shots/dry-05-after-confirm-blocked-380.png`、`/tmp/orca-deck-v03-exp/orchestration/raw/step2-dry-launch-result.json`。

### 组 2 · 真机 Workspace ID 与 CLI Worktree ID 100% 失配（M1 + M3）
5. **[必修(1)] F1：第 5 数据源（`worktree ps`）与 `agent list` 在真机上跨源关联全部断链**
   - **根因**：真机 Orca 1.4.312 Host API `workspace.list` / 账本的 `workspaceId` 是 `identity:wt2:local:<uuid>`，而 `orca worktree ps --json` 与 `orca agent list --json` 的 `worktreeId` 是 `<repo-uuid>::<path>`。`work-route-runtime.ts:401,490-498,518-526,556` 做字符串精确匹配，导致真机环境下既有工单 0% 拿到 `linkedPR`/`linkedIssue`，新 Chat 也会被 `scopedWorkspaceIds.has()` 滤掉。须改用规范化路径（`path.resolve` / `realpath`）作为跨 Host API 与 CLI 的关联键。
   - **证据**：`/tmp/orca-deck-v03-exp/reference-checks/raw-worktree-ps.json`、`scenario-results.json`（`s2c_real_id_mismatch`）。

### 组 3 · 面板创建 Ticket Worktree 丢弃 `--reference` 等参数（M3 + M1）
6. **[必修(1)] F2：面板建 Ticket Worktree 时自动挂接 `--reference <issueUrl>` 全线断链**
   - **根因**：`plugins/mattpocock-deck/panel/app.js` 中 `issueUrl` 出现 **0 次**，且 `rpc-router.ts:599-633` 的 `deck.worktree.create` 解构入参时直接丢弃 `issueUrl`、`surface`、`model`、`effort`，导致所有面板建工作树路径都不向 `orca worktree create` 传 `--reference <issueUrl>`。
   - **证据**：`/tmp/orca-deck-v03-exp/reference-checks/scenario-results.json`（`s1a` vs `s1b`）。

### 组 4 · 会话恢复状态机与持久化断层（M4）
7. **[必修(1)] R1：真链路 `session_not_found` 失败后「恢复会话」按钮瞬间复活成死循环**
   - **根因**：`resumeTicket`（`work-route-runtime.ts:1047-1048`）调用 `markSessionUnresumable` 后下一行立刻 `emitAndReturnSnapshot` → `getSnapshot()`（L503-516）仍从内存 `terminalSessionInfo` 读到旧 `tid` 并调用 `recordResumableSession` 无条件覆盖回 `resumable: true`，按钮永不消失。
   - **证据**：`/tmp/orca-deck-v03-exp/session-resume/raw/full-report.json`（`#102`）、`shots/`。
8. **[必修(1)] R2：可恢复会话映射纯内存存放，插件重启/升级即全部归零**
   - **根因**：`chatRegistry.resumableByTicket`（`chat-registry.ts:89`）与 `terminalSessionInfo`（`work-route-runtime.ts:248`）均无持久化，v4 JSONL 账本白名单丢弃 `sessionId`，也未在启动时回读持久化私有映射或宿主 `agent.listSessions`；实测重启 Worker 后 6/6 条退出终端全部丧失可恢复能力。须在 Worker 私有 0600 文件或账本私有区持久化（严禁暴露给面板/MCP/日志）。
   - **证据**：`/tmp/orca-deck-v03-exp/session-resume/raw/full-report.json`（`restartWorker`）。

### 组 5 · 后台编排桌面通知闭环断开（M5）
9. **[必修(1)] N1：切走面板、隐藏窗口或停在其他页签时永远 0 通知**
   - **根因**：`notifications.observeOrchestrationSnapshot` 仅在 `orchestration.snapshot()` 末尾调用（`orchestration.ts:634`），而 `deck.orchestration.snapshot` 只由可见态且停留在 WorkRoute「编排运行」子页签的前端 6 秒定时器触发（`workroute/index.tsx:86-92`）。用户看代码/切页签/隐藏面板时 Worker 无后台观察循环，且切回瞬间还会对旧基线补弹过期通知。须在存在活跃编排或已发起领队时由 Worker 侧按低频节流后台观察。
   - **证据**：`/tmp/orca-deck-v03-exp/notifications/static-audit.json`、`/tmp/orca-deck-v03-exp/orchestration/raw/step5-visibility-poll.json`。

### 组 6 · `vm env doctor` 失准与远端工作区静默误跑（M3）
10. **[必修(1)+(2)] F3：`deck.checks.vmDoctor` 缺 `--path <cwd>`、失败退码 1 吞明细、通过吞 `warn`**
    - **根因**：`orca-cli.ts:1266` 未传 `--path <cwd>`（误检 Worker 进程目录）；真机 `orca vm env doctor --json` 有失败项退出码为 `1` 时被 `runOrcaCliJson` 吞成裸 `Command failed` 丢弃全部 `checks[]`；通过时 `checks/index.tsx:415-436` 只显示一行静态「Orca 运行环境检查通过」吞掉所有 `warn` 与 `remediation`。
    - **证据**：`/tmp/orca-deck-v03-exp/reference-checks/vm-env-doctor.json`（真机 9,702 ms）。
11. **[必修(2)] F4：远端工作区被 `workspace-sync.ts` 静默过滤导致本机误跑与误报**
    - **根因**：`workspace-sync.ts:176-192` 在同步阶段直接丢弃 `hostId !== 'local'` 工作区，导致 `deck.checks.vmDoctor` 绕过远端护栏直接在本机执行并回报「通过」，`deck.reference.attach` 也永远走不到 `status: 'remote_host'`，只吐误导性「未找到目标 Orca 工作区」。
    - **证据**：`/tmp/orca-deck-v03-exp/reference-checks/scenario-results.json`（`s3_reference_attach_and_remote.remoteHost`）。

---

## 4. 建议发布前修清单（P1 · 明显费劲 / 规格未兑现）

| 编号 | 模块 | 问题摘要 |
| --- | --- | --- |
| **D1** | M1 | Chat 开成了，toast/模式名/复选框/菜单文案处处仍写「新终端」 |
| **D2 / R5** | M1 / M4 | WorkRoute Chat 状态永不回落（`done` 后仍「运行中」+ 同一 Chat 两条记录）；含账本行的 `done` Chat 停在 `presence: 'exited'` 导致「继续对话」按钮消失 |
| **D3** | M1 | Confirm Dispatch 弹层缺少模型 / 思考强度选择 |
| **O4** | M2 | 拉起编排领队后落地页是空的「工单会话」+ `编排运行 (0)`，无「编排领队已启动」占位行，也不自动切到「编排运行」 |
| **O5** | M2 | 「编排运行」跨仓库倾倒全部历史已完结 Run，并每 6 s 对每条历史 Run 发 4 次 CLI 轮询（14 分钟 2,832 条记录） |
| **O6** | M2 | 规格 §4.2/§4.3 四项 UI 缺失：发起卡波次预览、「附带 TAR 提示」勾选框、地图「编排选中」与工单拆分菜单入口、「查看输出」翻页（忽略 `nextCursor`） |
| **R3** | M4 | 会话恢复失败 Toast 为绿边 `tone="success"`、3.5 s 消失、无 `[在同工作区新开会话]`/`[打开工作区]` 按钮（违背 §6.1） |
| **R4 / R6** | M4 | 恢复成功后卡片不即时变活需手动刷新；`agent.status.changed` 早于 `agents.list` 时硬编码 `agent: 'claude'` 致非 Claude 会话恢复传错引擎 |
| **N2 / N3** | M5 | 同轮复合事件连弹 2 条（Worker 败+Run 败、Gate+waiting）且 `known*` 先写入致 `burst_limit` 永久吞掉 `orchestration_failed` 总览；规格 §6.2 状态栏降级态未实现 |
| **F5** | M3 | 规格 §5 未兑现：`deck.reference.attach` 面板 0 入口，评论/`deck_issue_report` 自动提议 PR 挂接未做（手动挂接须离开面板敲 `orca reference add`） |
| **F6 / F7 / F8** | M3 | WorkRoute「工单会话」子页签无 6 s 轮询；纯 worktree `linkedIssue` 绑定及 `refs/heads/` 分支前缀边界失效；工单卡/详情页缺 `PR #n`/`MR !n` 徽标与 `[查看 PR Checks]` |
| **G1** | S5 | 浏览器门禁（`browser-harness.mjs`）未接入 npm 脚本，且未扩展覆盖 Chat / 编排 / Reference / Resume |

---

## 5. 推迟与留观清单（P2 / P3 & F-13）

- **留观**：`F-13`（`deck_context` 返回 `data.workspace.sessionId`，0.2 既有，留待后续权限评审）。
- **P2 / P3 代表项**（细节见各份调研笔记）：
  - M1：落盘阈值实际 4,096 字而非 64 KiB（帧上限 66,560 B 拦在前面）；T2 弹层缺 Surface 选择；工单号丢前导零；320 px 页脚路径被遮。
  - M2：`steer` 失败 toast 用绿色样式且框不关；票号正则把 `Wave5` 误标成 `#Wave5`；已退出 Worker 仍留「引导」按钮；320/380 px 标题截断、toast 盖底栏。
  - M3：移除 Reference 后 `chatRegistry` 旧 `ticketKey` 残留；从未调 `orca reference list` / `linkedItems`；URL 校验放行 `"https://"` 与含空白串；`vm env doctor` 15 s 超时对真机 9.7 s 余量偏紧；部分 `PR Checks` 按钮漏 tooltip；体检卡未折叠。
  - M4：缺「可恢复」徽标；`unavailable` 失败未标 `resumable: false`；`README.md:48` 与 `WorkRouteView.tsx:8` 旧注释仍写禁止 `agent.resume`。
  - M5：通知文案缺工单号与 `runId`、失败不报失败数、硬编码中文；「配置」页缺通知快捷开关；`knownWaitingDispatches` 只增不删致二次等待漏报。
  - v0.2 既有：MCP 每次回执「额度读数还没同步上来」（F-01）；`deck_map_snapshot thin` 回显五区块大（F-02）；GitHub 后端 `closeReason` 不写 Answer/Decisions（F-03）；`plan_create` 让建图会话在办全部子票（F-04）；320 px 两枚按钮同名「+ 新建」（F-09）。

---

## 6. 合并真机人工验收清单（并入修复波复测）与遗留清理

### 6.1 授权与既有回归确认（已完成）
- [x] `2026-12-17 11:16:21` `local.mattpocock-deck@0.3.0` CLI `--approve`（`ap1-f21099c3…`）：维护者确认本人知情。
- [x] `2026-12-15 15:53:17` `local.mattpocock-deck@0.2.0` CLI `--approve`（`ap1-a9aa1709…`）：维护者确认本人知情。
- [x] v0.2 旧台账行处置（回应地图 Fog #1）：`#23` 等旧行保留只读兼容、不删不破。

### 6.2 修复波完成后真机复测清单（吸收 #23 遗留项 + v0.3 新项）
1. **Chat 派发与续写（修完 A1/A2/B1/C1 后）**：确认真机 Chat 页签名自动改为 `#<n> <标题>`、T3c「排队发送 / 立即插队」真送达且 WorkRoute 状态随 `done` 回落；用不支持 Chat 的 Agent 实测强制 `chat` 诚实报错；核对各 Agent 的 Chat | CLI 选择与快捷派发自动切焦。
2. **真机编排闭环（待 Claude 限额重置 + 修完 O1/O2/N1 后）**：完整跑完 1 轮 2 票真编排，确认领队建 Run → 拆任务 → 起 Worker → 编排台实时反映、Gate 快捷裁决与「引导」送达领队 Chat，以及切走面板/隐藏窗口时真机 macOS 通知体感、点击落点与「Settings → Plugins → Orca MattPocock Deck」开关持久化。
3. **Reference、Ticket Worktree 与 Checks（修完 F1/F2/F3/F4 后）**：在 GitHub 后端仓库点「在 Ticket Worktree 启动」，核对 `orca worktree ps` 带上 `linkedIssue` 且 WorkRoute 展示 `PR #n` 徽标；点击「查看 PR Checks」点亮 Orca 右侧栏 CI；实测 `vm env doctor` 的 `warn`/`fail` 明细；在 SSH 远端工作区核对远端清晰提示与 WorkRoute 降级。
4. **会话恢复（修完 R1/R2 后）**：真实终端退出后点「恢复会话」核对上下文回来；删除转录后验证 `session_not_found` 不死循环并给出清晰下一步；完整重启 Orca 后验证跨重启可恢复。
5. **v0.2 承接桌面项（来自 #23）**：点一次双状态栏项与 6 条命令（含侧栏关闭时导航提示）；工作区内技能点「打开文件」；暗色主题 320/380/460 肉眼观感；下次自然升级时顺带确认一次桌面重新审批弹窗。

### 6.3 本轮一次性仓库遗留清理（维护者随时可执行）
本轮真机走查痕迹全部局限在一次性仓库 `deck-v03-scratch`，本仓 `Orca-plugin` 未建任何测试分支或工作树：
1. 在 Orca 中关闭 `deck-v03-scratch` 下的 4 个测试 Chat 页签（3 个来自 #25，1 个来自 #32 领队 Chat）。
2. 移除测试工单工作树：`/Users/mm-kzl/orca/workspaces/deck-v03-scratch/ticket-2-02-chat`（分支 `ticket-2-02-chat`）。
3. `/tmp/orca-deck-v03-exp/` 为本轮原始证据目录（含研究笔记工作树 `/tmp/orca-deck-v03-exp/notes`），确认不再需要排查后可删除。

---

## 7. 后续修复规格建议切片（另起规格）

建议在关闭地图 #24 后，按上述 6 组根因拆为 **4 个可并行/串联验证的修复切片** 立项：
- **Fix-1（CLI 协议与句柄底座）**：统一修复 A1/A2/O1/O2（纯 UUID 句柄 + `chat rename --session --name`）、B1（强制 surface 校验）、C1/O3（错误文案脱敏清洗）、F3（`vmDoctor --path` + 非 0 退码解析 + `warn` 展示）。
- **Fix-2（WorkRoute 跨源对齐与会话恢复）**：修复 F1（规范化路径跨源映射）、F2（面板 + `deck.worktree.create` 透传 `issueUrl`/`surface`/`model`/`effort`）、F4（保留远端工作区元数据并触发诚实 `remote_host`）、R1/R2（恢复状态机去重 + 私有持久化）及 R3–R6 / D2。
- **Fix-3（后台通知与编排台体验收口）**：修复 N1（Worker 侧活跃编排后台观察）与 N2/N3（复合事件合并 + 限流不丢总览 + 状态栏降级），以及 O4/O5/O6/D1。
- **Fix-4（门禁补齐与真机复测发布）**：补齐 S5 浏览器门禁（Chat / 编排 / Reference / Resume）、跑通 §6.2 真机复测清单后，再定稿正式发布说明并决定是否合入 `orca-catalog.json`。

---

## 8. 修复波（规格 #34 · 档 A）实施与自动化验证记录（2026-12-18）

> **当前状态**：规格 [#34](https://github.com/mm-zcx/Orca-plugin/issues/34) 下全部修复波切片（[#35](https://github.com/mm-zcx/Orca-plugin/issues/35) Fix-1、[#36](https://github.com/mm-zcx/Orca-plugin/issues/36) Fix-2、[#37](https://github.com/mm-zcx/Orca-plugin/issues/37) Fix-3、[#38](https://github.com/mm-zcx/Orca-plugin/issues/38) Fix-4）已完成实施、全量门禁、本机 Orca 1.4.312 重装与维护者真机复测确认，已收口结单、提交推送并更新 `orca-catalog.json`。

### 8.1 修复覆盖对照（11 项必修 + 9 项同文件轻量 P1 全部落地）
- **Fix-1（#35，已关闭）**：`A1/A2/O1/O2`（纯 UUID 句柄规范化 + `chat rename --session --name`）、`B1`（强制 `surface: 'chat'` 回执校验）、`C1/O3`（CLI 报错剥离命令行/提示词/会话句柄）、`F3`（`vm env doctor --path <cwd>`、25 s 超时、退码 1 JSON 解析与面板 `warn`/`fail` 展示）、`D1`（Chat 启动文案对齐）。
- **Fix-2（#36，已关闭）**：`F1`（Host API `workspaceId` 与 CLI `<repo-uuid>::<path>` 规范化路径对齐）、`F2`（面板建 Ticket Worktree 与 `deck.worktree.create` 全链路透传 `issueUrl`/`surface`/`model`/`effort`）、`F4`（保留远端工作区元数据并触发诚实 `remote_host`/`unavailable` 护栏）、`R1/R2/R4/R6`（不可恢复墓碑防复活 + `<dataDir>/work-route/resumable-sessions.json` 私有 `0600` 持久化 + 恢复成功即时置活 + 保留真实 `agent`）、`R3`（恢复失败行内 `role="alert"` 警告区与一键新开/打开工作区）、`D2/R5`（Chat 按纯 UUID 去重与 `working → done` 回落，含账本行的 `done` Chat 保留「继续对话」）。
- **Fix-3（#37，已关闭）**：`N1`（Worker 侧 15 s 受控后台编排观察循环、连续 2 轮空闲自动休眠与 `deactivate` 清理）、`N2`（复合事件合并 + `burst_limit` 拦截不提前标已知、滑窗释放后补发总览）、`O1` 兜底与 `O4`（拉起领队 15 分钟占位卡 + 自动切入「编排运行」子页签）、`O5`（已完结历史 Run 缓存跳过 6 s 明细 CLI 轮询 + 面板默认折叠）。

### 8.2 隔离克隆全量自动化门禁与红线复跑（2026-12-18）
在全新 APFS 克隆（去掉 `.git`、沙箱禁写 `~/.orca`）上全部一次通过（退出码均为 `0`）：

| 门禁 | 结果 |
| --- | --- |
| `gen:config --check` / `gen:contract --check` | 零漂移（35 contract routes + 31 Orca additions @ `sha256:09fac08b…`） |
| `build:deck` | `core.mjs` 3.06 MiB / `mcp-server.mjs` 295.6 KiB / `panel/app.js` 1733.0 KiB / `app.css` 99.1 KiB / `index.html` 5.0 KiB；0 禁用字面量 |
| `skills:verify` / `validate` | 27 个双语技能一致；`orca-catalog.json` / `mattpocock-deck` / `team-agent-router` 全过 |
| `inspect:deck` | **11/11 PASS**（194/300 文件，7.24/10.49 MiB，最新 `contentHash`: `b3c56031f365f438a89bb631721653a2e2e79fda1a34998d1af5e3643aac844e`） |
| `test:deck`（沙箱） | **232/232 PASS**（60 suites，15 files，含全部 Fix-1/2/3 与桌面抽查回归单测） |
| `test:deck:panel` / `test:deck:scripts` / `test:tar` | **152/152** + **30/30** + **48/48 PASS**（总计 **462/462** 零失败） |
| `tsc --noEmit`（`packages` + `plugins`） | **0 错误** |
| 五条静态红线 | 精确 8 项能力 / 1 钩子（`agent.tool.after`）/ 6 命令 / 11 MCP 工具逐字节不变；`--from` 0 次；`orcaSessionId` 在 `app.js`/`mcp-server.mjs` 为 0；`app.js` 中 `issueUrl` 由 0 增至 28 |

### 8.3 本机 Orca 1.4.312 重装与真机冒烟复验
- 已执行 `orca plugin install /Users/mm-kzl/orca/workspaces/Orca-plugin/perch/plugins/mattpocock-deck --json`（权限未增减，宿主 `approval: "kept"`，无需额外授权）：
  - 运行状态：`running`，`needsReconsent: false`，`restarts: 0`，已装 `contentHash` 与工作区逐字节一致（`b3c56031f365f438…`）。
  - 插件日志确认 1 秒内就绪：`[deck] ready: plugin 0.3.0, core sha256-c2bdc8eb8de1`，零报错。
- **一次性仓库 `deck-v03-scratch` 真机冒烟与桌面抽查即时修正（2026-12-18，证据 `/tmp/orca-deck-v03-exp/fix-wave-smoke/`）**：
  - **A2 页签改名**：冒烟首次捕获真机 `orca chat rename --session` 要求纯 `<uuid>`（带 `orca_session_id:` 前缀会报 `Invalid agent session id`），已即时修正 `renameChatTabViaCli` 并重构建重装；复验通过模块调用后真机 `agent list` 页签名精确变为 `#99 修复波真机冒烟已通过`。
  - **A1 T3c 续写**：`sendChatMessageViaCli` 真机返回 `accepted / admitted_submitted`，`orca agent read` 核对 2 轮用户消息与 2 轮助手回复完整到达（末轮回复「续写收到」）。
  - **F1 + D2/R5 跨源对齐与状态回落**：真实 CLI `<repo-uuid>::<path>` 经规范化路径对齐至 Host API `identity:wt2:local:<uuid>`，`chatRegistry` 去重为 1 条记录，WorkRoute 行准确回落至 `state: "done"`、保留 `chatRef` 与改名后标题，且快照 `zeroUuidLeakedInSnapshot: true`。
  - **F3 `vm env doctor --path`**：在 `perch` 真机耗时 6.9 s 返回 9 项检查，`worktreePath` 精确匹配，汇总正确带出 1 项 `setup.script` 提醒（`8/9 通过`）。
  - **O5 已完结历史 Run 缓存**：首轮 6 次 CLI，次轮降至 2 次（`run-list` + `agent list`，对历史已完结 Run 明细调用 0 次）。
  - **桌面抽查两项 UX 修正**：①「编排运行」子页签计数改为仅统计未归档活跃 Run（`countActiveOrchestrationRuns`），0 个活跃时不再显示 `(N)`；② WorkRoute 融合引擎与 `markObserved` 改为单会话唯一归属（仅驱动最近 1 张在办票或专属 Ticket Worktree）且 Level 2 `single-active` 严格 1 对 1，杜绝单会话发消息时将同会话/同工作区所有历史已办与陈旧工单翻成「运行中」导致页签数字暴涨（如 `WorkRoute 17`）。
- **维护者桌面复测收口（#38 / #34 已结单）**：已完成真机桌面抽查（含 `vm env doctor` 明细、Chat 页签改名与续写、编排运行活跃计数、WorkRoute 单会话归属防扇出）、清理一次性测试残留，并完成本分支提交推送与 `orca-catalog.json` v0.3.0 发布条目更新。

