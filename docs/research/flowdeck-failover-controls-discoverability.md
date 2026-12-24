# 「立即接替」按钮和协调者横幅出现在哪里：可见性、到达路径与数据新鲜度的一手事实

- **研究工单**：`mm-zcx/Orca-plugin#176`（只读调研；结论供修复票 `#178` 使用）
- **调研日期**：2026-12-24
- **实测环境**：macOS arm64，本机 Orca CLI `1.4.321`，FlowDeck `1.1.1`（已安装内容与仓库 `main@3ebb130` 的 `plugins/flowdeck/panel/app.js` 逐字节一致，sha256 前缀 `05c4f5f935e5`）
- **一手信源**：
  1. 面板源码：`packages/flowdeck/src/panel/{App.ts, main.tsx, store.ts, views/BoardView.ts, views/WorkRouteView.ts, components/TopBar.ts, components/PrimaryTabs.ts, domain/routing-preview.ts, domain/work-route-takeover.ts, rpc/client.ts}`、`packages/flowdeck/src/shared/work-route-urgency.ts`
  2. 插件源码：`plugins/flowdeck/src/{orchestration.ts, worker.ts, work-route-runtime.ts, notifications.ts, status-bar.ts, navigation-intent.ts, orca-types.ts, orca-compat/orchestration-observer.ts}`
  3. 真实快照与真实渲染：用仓库里的 `createOrchestrationService` 和面板视图代码，对宿主的真实 Run 列表做一次快照，再在无头 Chrome 里按侧栏宽度渲染并量出每张卡片的位置（脚本在 `/tmp/fd-w2-4/`，不入库；截图同目录，不入库）
  4. 宿主审计日志 `~/Library/Application Support/orca/plugins-data/audit.log` 中 2026-12-23 的 `notifications.show` 记录
  5. 2026-12-23 演练记录 `/tmp/fd-a4/drill-record.md` 和当时的面板截图 `/tmp/fd-a4/panel-1.png`（15:31）

## 0. 结论

维护者找不到「立即接替」，不是一个原因，是四件事叠在一起：

1. **按钮只在一个地方**：「运行态」页签里每张运行卡片的底部。维护者当时在「看板」，而「看板」里没有任何运行、协调者或「待处理」的内容。
2. **没有任何东西把人带过去**：通知文案只说「可在面板点击「立即接替」」，不说在哪个页签；页签角标、顶栏、状态栏都不统计「协调者需要人处理」；通知点击、导航意图、定位高亮三种现成的跳转机制都指不到一张运行卡片。
3. **状态变了，面板不一定跟着变**（两处缺陷，见 §4）：协调者出错后插件立刻推给面板的是变化之前的旧快照；后台轮询的变化签名又不包含 `coordinatorFailover`，所以只变了协调者状态时不会再推。
4. **插件进程重启后状态丢失**：需要人处理的四种状态只存在内存里，重启后回落成 `active` 或 `succeeded`，横幅和按钮消失。

修复票 `#178` 的方向（一张「协调者需要处理」卡片加一键跳到运行卡片）是对的，但前提有两处需要改：「看板」里没有「待处理」这一节（§2.1）；只加卡片不修第 3 点，卡片会和按钮一样迟到（§5）。

## 1. 问题一：真实数据下，按钮在第几屏

### 1.1 按钮和横幅在哪里

两者都在运行卡片里，由 `WorkRouteView.ts` 渲染：

| 元素 | 位置 | 出现条件 |
| --- | --- | --- |
| 协调者横幅 `div.fd-callout`，testid `wr-run-failover-banner-<runId>` | `packages/flowdeck/src/panel/views/WorkRouteView.ts:634-719`，在卡片标题行下方 | 有 `coordinatorFailover` 且 `state !== 'active'`（`:636`） |
| 「立即接替」`wr-coord-handover-<runId>` | `WorkRouteView.ts:767-795`，在卡片底部 | `showCoordControls = !r.legacy && !isPendingPlaceholder && (r.status === 'running' \|\| Boolean(r.coordinatorFailover))`（`:728`） |
| 「钉住当前引擎」`wr-coord-pin-<runId>` | 同上一行 | 同上 |
| 「补发交接提示词」`wr-coord-resend-handoff-<runId>` | `WorkRouteView.ts:680-696`，在横幅内 | 仅 `successor_start_failed` |
| 「用 X 接替」`wr-coord-handover-engine-<runId>-<engine>` | `WorkRouteView.ts:697-717`，在横幅内 | 仅 `chain_exhausted` 且有可用引擎 |

所以一个正在运行的 Run，即使协调者完全正常，卡片上也有「立即接替」按钮；横幅才是「需要你看一眼」的信号。本机今天真实快照里的 8 个 Run 中，有 3 个带这个按钮（2 个 `running`，1 个演练时置为 `uncertain_attention`），只有 1 个带横幅。

### 1.2 「全部」分段里的排列顺序

`renderMainStream`（`WorkRouteView.ts:869-1184`）在「全部」分段里按这个顺序排：待裁决的裁决卡 → 活跃工单卡片 → 运行卡片 → 已结束工单 → 旧版运行。运行卡片在所有裁决卡和所有活跃工单卡片**之后**。运行卡片自身不按工作区过滤，也不排序：顺序等于插件快照里的顺序，而快照顺序等于宿主 `run-list` 的顺序（按创建时间倒序，见 §2.2）。

### 1.3 量出来的位置

做法：取宿主真实 Run 列表的快照，把最新的 Run（演练用的 `run_aecd58c1e981`）置为 `uncertain_attention`，在它前面放 0、4、12 张「运行中」的工单卡片（标题取自本仓库台账），用真实的 `WorkRouteView` 和编译后的 `app.css` 渲染，在无头 Chrome 里量「立即接替」按钮相对滚动容器的位置。

| 场景（最新的 Run 出事） | 视口 | 卡片顶部 | 按钮所在屏 | 首屏能看到按钮 |
| --- | --- | --- | --- | --- |
| 0 张工单卡片 | 320×800 | 122 px | 1 | 是（按钮 277–305 px，可见高度 724 px） |
| 0 张工单卡片 | 1100×1020 | 122 px | 1 | 是（按钮 245–273 px） |
| 4 张工单卡片 | 320×800 | 520 px | 1 | 是，但压在底边（按钮 674–702 px） |
| 4 张工单卡片 | 380×900 | — | 1 | 是（按钮 660–688 px） |
| 4 张工单卡片 | 280×700 | 540 px | 2 | 否（按钮 694–722 px，可见高度 624 px） |
| 12 张工单卡片 | 320×800 | 1315 px | 3 | 否（按钮 1469–1497 px） |
| 12 张工单卡片 | 1100×1020 | 1315 px | 2 | 否（按钮 1438 px） |

截图：`/tmp/fd-w2-4/wr-drill-0-320x800.png`、`/tmp/fd-w2-4/wr-drill-0-1100x1020.png`、`/tmp/fd-w2-4/wr-drill-4-320x800.png`、`/tmp/fd-w2-4/wr-drill-12-1100x1020.png`；渲染页 `/tmp/fd-w2-4/render-drill-{0,4,12}.html`。

读法：

- 出事的是**最新**的 Run、前面没有或只有几张工单卡片时，按钮在首屏。4 张是 320×800 的临界点（只剩 22 px 余量）。
- 前面有十几张工单卡片，或者面板窗口比较矮时，按钮在第二、三屏，而且首屏上没有任何东西提示往下还有东西。
- 出事的不是最新的 Run 时更糟：今天真实的另外两个 `running` 的 Run 排在第 6、8 位，它们的「立即接替」在 320×800 下分别位于第 2 屏（1050 px）和第 2 屏（1434 px），在第 1 个 Run 的卡片之后。
- 演练当时的工单卡片数无法复原。15:31 的面板截图（`/tmp/fd-a4/panel-1.png`）显示「看板」上 #161 处于「运行中」，而 #161 所属的 Run（`run_20ee22060340`）有 13 个 Worker，所以当时「全部」分段里很可能有不止 4 张活跃工单卡片排在演练 Run 前面。

「需处理」分段（`WorkRouteView.ts:1035-1129`）只渲染裁决卡、需处理的工单卡和需处理的 Worker 卡，**不渲染运行卡片**。协调者出事而这个分段里没有别的事项时，看到的是空状态「没有需要你处理的事项」（`wr-empty-attention`，`:1040-1052`）。「编排」分段（`:1131-1183`）先渲染裁决卡，再渲染运行卡片，所以在这里出事的 Run 最靠前。

## 2. 问题二：运行列表是否按工作区过滤

**不过滤。** 证据链：

1. 插件调用 `listRuns({}, deps.cliDeps)`，请求体是空的（`plugins/flowdeck/src/orchestration.ts:1251`）。
2. `listRuns` 只在有 `params.limit` 时才加 `--limit`，结果原样返回，不排序、不过滤（`plugins/flowdeck/src/orca-compat/orchestration-observer.ts:161-180`）。
3. 宿主的 `run-show --id <id> --full --json` 返回的 Run 记录只有 `id, objective, coordinator_handle, consumer_generation, legacy, created_at, updated_at`，没有工作区或仓库字段。面板拿不到可以用来过滤的信息。
4. 实测：今天的快照里第 7 个 Run 是另一个项目的（「开发 Telegram 本地网页版媒体下载工具」）。

维护者在这台机器的任何工作区打开面板，看到的都是同一份列表：全部非旧版 Run 里最新的 8 个（`MAX_ACTIVE_RUNS_TO_EXPAND = 8`，`plugins/flowdeck/src/orchestration.ts:135`、`:1296-1299`）。本机宿主里现在有 18 个 Run，所以另外 9 个永远不进面板，不论它们的协调者是什么状态。

附带一个宿主事实：`orca orchestration run-list --json` 不带 `--limit` 时只返回 10 条，而且每条只有 `id` 和 `objective` 两个字段；`--limit 200` 被拒（上限 100）。插件没有传 `limit`，目前靠 `run-show` 逐个补全，所以不受前一点影响。

## 3. 问题三：协调者需要人时，有哪些通知，点击后到哪里

### 3.1 五种状态各自的面板文案和系统通知

| `coordinatorFailover.state` | 横幅标题（`WorkRouteView.ts:644-653`） | 系统通知标题 | 通知代码 |
| --- | --- | --- | --- |
| `uncertain_attention` | 协调者上一轮异常（原因未确认，未自动转移） | 协调者上一轮异常（未自动转移） | `plugins/flowdeck/src/orchestration.ts:2372-2385`，`notifications.ts:152-153` |
| `pinned_blocked` | 协调者引擎已钉住（未自动转移） | 协调者引擎已钉住，未自动接替 | `orchestration.ts:2421-2435`，`notifications.ts:146-147` |
| `chain_exhausted` | 协调者备用链已用尽 | 协调者备用链已用尽 | `orchestration.ts:1796`、`:2031`，`notifications.ts:139` |
| `successor_start_failed` | 接替者没有启动 | 接替者没有启动 | `orchestration.ts:1658-1665` |
| `succeeded` | 协调者已故障转移（第 N 代） | 协调者已故障转移（第 N 代） | `orchestration.ts:1987`，`notifications.ts:122` |

需要人处理的前四种，通知正文都让维护者去面板点按钮：`notifications.ts:147`「…可在面板点击「立即接替」」，`:153`「…如需切换请在面板点击「立即接替」」。正文被截到 240 字符，**不含页签名字**。

### 3.2 点击通知会到哪里

**哪里都不会到。** 插件调用的是 `orca.host.call('notifications.show', { title, body })`（`plugins/flowdeck/src/notifications.ts:282`），只传标题和正文。仓库里没有任何点击处理；仓库内的宿主资料（`docs/research/orca-1.4.308-capabilities-and-hooks.md`）也没有记载通知可以带点击目标。宿主点击通知本身是否会聚焦 Orca 窗口，不在本仓库范围内，本次未验证。

### 3.3 面板里现成的三种「带人过去」机制，都到不了运行卡片

| 机制 | 能到哪里 | 代码 | 到不了运行卡片的原因 |
| --- | --- | --- | --- |
| 状态栏条目 → `openStatusTarget` | `workroute#gates` → 运行态「需处理」；`workroute#active` → 运行态「全部」；`routing#cooldowns`；其余 → 看板 | `packages/flowdeck/src/panel/App.ts:964-977`；优先级在 `domain/routing-preview.ts:1183-1307` 和 `plugins/flowdeck/src/status-bar.ts:182-209` | 优先级只看裁决数、冷却数、阻塞/等待/运行中的工单数，不看协调者状态。没有待处理工单时是「FlowDeck 就绪」→ 看板 |
| 导航意图 `flowdeck.navigate` | 13 个视图之一，可带 `filter` 和 `ticketKey` | `plugins/flowdeck/src/orca-types.ts:1387-1407`；`packages/flowdeck/src/panel/store.ts:1854-1868` | 没有 Run 标识字段 |
| 定位高亮 `locatedTarget` | 裁决卡、工单卡 | `App.ts:2081-2096`（`locateInWorkRoute`）、`:150-158`（`scrollLocatedIntoView`） | `WorkRouteView.ts:154` 和 `:565` 只给裁决卡和工单卡加 `fd-is-located`，运行卡片没有 |

### 3.4 看板和页签角标上什么都没有

- 「看板」`BoardView.ts` 只读 `state.board.*`，是一张按跟踪器工单排的卡片网格（`board-card-grid`，`:241-379`），没有任何运行、协调者或「待处理」内容。
- 页签角标 `workroute-tab-badge` 显示的是 `totalAttention`（`components/PrimaryTabs.ts`）。`computeStatusBarSummary` 没有把 `coordinatorFailover` 传给 `computeWorkRouteUrgencyCounts`（`domain/routing-preview.ts:1183-1307`）。实测：演练 Run 置为 `uncertain_attention` 后角标仍然不出现，分段是「全部 | 需处理 | 编排 8」，「需处理」后面没有数字（见 `/tmp/fd-w2-4/wr-drill-4-320x800.png`）。
- 顶栏 `components/TopBar.ts` 只有四个控件：工作区切换、预设、快捷技能、设置，不显示协调者状态。

15:31 的面板截图印证了这一点：通知发出 5 分钟后，「看板」上只有 #161、#136 两张工单卡和一条迁移横幅，没有任何地方提到演练 Run 或协调者。

### 3.5 演练当天通知的实际发送情况

宿主审计日志里 2026-12-23 的 `notifications.show` 记录中，标题长度 15 字符（即「协调者上一轮异常（未自动转移）」）的有六条：15:26:24、15:57:52、16:32:52、17:07:52、17:42:52、18:17:52，间隔正好 35 分钟。插件里没有任何 35 分钟的定时器，同一个键的冷却只有 30 秒（`notifications.ts:20`、`:266`），所以这是协调者每 35 分钟又失败了一轮、每轮各通知一次。35 分钟的节奏来自宿主或对话一侧，本次没有查到来源。

## 4. 面板数据的新鲜度：状态变了不一定推给面板

这一节不在工单的四个问题里，是查问题三时发现的，是「没看到」最直接的一个原因。

**推送的是旧快照。** 协调者状态变化后，插件回调 `onCoordinatorFailoverChanged`（`plugins/flowdeck/src/worker.ts:753-756`），它调用 `notifyOrchestrationChanged()`，后者只是 `schedulePush(0)`（`plugins/flowdeck/src/work-route-runtime.ts:1793-1795`）。推送时附带的编排快照取自 `deps.getOrchestrationSnapshot`，也就是 `orchestration.getCachedSnapshot()`（`worker.ts:808`），而它是上一次 `snapshot()` 算完后的内存副本（`orchestration.ts:389`、`:1552`、`:3311`）。`failoverStateByRunId` 更新了（`orchestration.ts:1634`、`:1774`、`:2018`、`:2372`、`:2421`），但没有人重新算快照，所以这一次推送带的是变化之前的 `coordinatorFailover`。

**只有协调者状态变化时不会再推。** 后台轮询每 15 秒重算一次快照，但只有签名变了才推送（`worker.ts:194-208`、`:230-249`）。签名 `computeOrchestrationSignature`（`worker.ts:153-173`）由这些字段拼成：Run 标识、是否旧版、`coordinatorState`、任务数、完成数、失败数、活跃 Worker 数、待裁决数、裁决和 Worker 的状态。**不包含 `coordinatorFailover`，也不包含 `coordinatorPinned`。** 用真实快照实测（`/tmp/fd-w2-4/sig-check.mts`）：

| 只改动的字段 | 签名是否变化 |
| --- | --- |
| `coordinatorFailover` 从空变成 `uncertain_attention` | 否 |
| `uncertain_attention` 变成 `chain_exhausted` | 否 |
| `coordinatorPinned` 取反 | 否 |
| 完成任务数加一 | 是 |

**用户自己打开页签也不会刷新运行列表。** 切到「运行态」时只有数据超过 5 秒旧才同步，而且只有面板从未收到过编排快照（`orchestrationAt === 0`）时才带上编排数据（`packages/flowdeck/src/panel/App.ts:846-853`）。会带上编排数据的只有：面板启动（`packages/flowdeck/src/panel/main.tsx:169`）、工作区焦点变化（`main.tsx:323-327`）、手动点「刷新」、切换工作区、钉住或接替之后（`App.ts:1047`、`:1031`、`:2670`、`:2705`、`:2740`）。「运行态」可见时每 6 秒一次的轮询只取工单数据，不带编排数据（`main.tsx:486-493`）。

合起来：协调者出错后，横幅要等到下一次因为别的原因（Worker 状态变化、任务完成等）触发推送，或者维护者手动刷新，才会出现在面板上。如果同时 `coordinatorState` 也变了（例如对话从工作变成空闲），签名会变，最多 15 秒后会推一次新的；如果没变，就一直没有。

**这一条是否就是演练当时的原因，未验证。** 15:26 那次失败的对话状态有没有同时变化，现在查不到。两处缺陷本身是读代码加脚本确认的，没有在真实宿主上复现。

## 5. 问题四：`coordinatorFailover` 什么时候是空的

快照里每个 Run 的 `coordinatorFailover` 这样得出（`plugins/flowdeck/src/orchestration.ts:1403-1433`、`:1454`）：先查内存表 `failoverStateByRunId`（`:385`）；查不到再看这个 Run 有没有插件自己的计划记录，有就给 `succeeded`（已有交接）或 `active`，没有就不带这个字段。

| 情形 | 结果 | 面板上的表现 |
| --- | --- | --- |
| 插件启动的 Run，协调者正常 | `active` | 无横幅；运行中有「立即接替」 |
| 不是插件启动的 Run（手工建的 Orca Run），或计划目录已删除的 Run | 无此字段 | 同 `active` |
| 待启动的占位 Run（`pending-coordinator:`）和旧版 Run | 无此字段 | 不显示协调者控件（`WorkRouteView.ts:728`） |
| **插件进程重启后**，原本是前四种需要人处理的状态之一 | `succeeded` 或 `active` | **横幅消失**，看起来一切正常 |

最后一行是缺陷：四种需要人处理的状态只存在内存表里，没有落盘。进程重启包括重启 Orca、重新安装或更新插件。今天 09:01 维护者更新过一次插件。

旁证：今天新起的进程算出的快照里，8 个 Run 的 `coordinatorFailover` 全是空的，包括演练 Run。它 15:26 时是 `uncertain_attention`，17:37 交接后是 `succeeded`，但它的计划目录已经不在 `~/.orca/flowdeck/plans/` 里了（只剩 `/tmp/fd-a4/plan_fda4-copy/`），所以现在既查不到内存状态，也查不到计划记录。

对「立即接替」按钮本身的影响有限：只要 Run 还在运行，按钮就在。受影响的是横幅，以及任何将来依赖 `coordinatorFailover.state` 做的提示（包括 `#178` 要加的卡片）。

## 6. 对修复票 `#178` 的建议

1. **先修新鲜度，再加卡片。** `computeOrchestrationSignature` 加入 `coordinatorFailover.state` 和钉住状态（`plugins/flowdeck/src/worker.ts:170`）；`onCoordinatorFailoverChanged` 推送前先重算快照（`worker.ts:753-756`）。否则卡片会和横幅一样迟到。
2. **「看板」里没有「待处理」这一节。** 维护者当时看到的「待处理」是运行态的列表。建议卡片放在「运行态」三个分段的最上方（裁决卡之前，`WorkRouteView.ts:936`、`:1040`、`:1131` 三处），同时因为没有待处理事项时维护者默认落在「看板」，「看板」卡片网格上方也放一张。
3. **「看板」的卡片需要把运行数据传进去。** `BoardView` 现在只读 `state.board.*`，要读 `state.workroute.runs`。
4. **计数要跟上。** `computeStatusBarSummary`（`domain/routing-preview.ts:1183`）和 `computeStatusBarTarget`（`plugins/flowdeck/src/status-bar.ts:182`）把「协调者需要处理」算进待处理数，页签角标和状态栏才会显示。
5. **跳转不需要宿主的新接口。** 把 `locateInWorkRoute` 扩展一个 `kind: 'run'`，目标 `wr-run-<runId>`，定位后滚动并加高亮（`App.ts:2081-2096`、`WorkRouteView.ts:732`）。注意「需处理」分段不渲染运行卡片，跳转时要把分段设为「全部」或「编排」，或者在「需处理」里也渲染出事的运行卡片。
6. **通知正文写明页签。** `notifications.ts:147` 和 `:153` 改成「请在面板「运行态」点击「立即接替」」。一行改动，直接回答「在哪里」。
7. **需要人处理的状态落盘**，或者重启后从交接记录和事件日志里重建（`orchestration.ts:385`、`:1403-1433`）。可以另开一张票，但要在 `#178` 验收时知道这个限制。
8. **可选：** 运行列表从 8 个放宽（`orchestration.ts:135`），或按工作区相关性排序，让旧的 Run 不把出事的 Run 挤出列表或挤出首屏。

## 7. 没有验证的部分

- **演练当时面板上到底有没有横幅。** 那个时刻安装的是哪一份面板代码已无法确认：安装目录里 12-23 18:34 之前的内容目录已经不存在，同内容的重新安装不写审计日志。15:31 的截图是「看板」，拍不到运行态。
- **§4 的两处缺陷在真实宿主上的表现。** 只做了读代码和签名脚本验证，没有在真实插件进程里制造一次协调者失败再观察推送内容。
- **通知正文在四种状态下的完整文案是否被 240 字符截断。** 只核对了代码里的模板。
- **宿主点击系统通知的动作**，以及 35 分钟重复通知的来源。
- **真实台账下的工单卡片数。** 渲染用的是 0、4、12 三个人为设定的数量；活跃会话列表来自宿主能力 `agents.list`，没有在宿主外重建。
- **「需处理」分段在真实数据下的样子。** 只读了代码，没有截图。
- **本笔记未提交。** 工单要求不提交，所以文件留在主检出目录的工作区里，等协调者随波次提交。
