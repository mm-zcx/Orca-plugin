# FeatherHunter 原仓高效交互机制与 Orca v0.2 适配调研报告

> **归属工单**：`mm-zcx/Orca-plugin#3`（父规划地图 `#2`：Orca MattPocock Deck v0.2 体验升级规划地图）  
> **调研日期**：2026-12-14  
> **一手源码基准**：
> - 原始上游：`FeatherHunter/dsh-mattpocock-skills-deck` `v1.9.0-beta.34`（`package.json` 版本号；`main` 分支 HEAD `857160ee2d`，最新 Git Tag 为 `v1.9.0-beta.33` @ `0e957cf46d`）
> - 本仓 v0.1 基线：`perch` 工作树 `plugins/mattpocock-deck/` 与 `packages/mattpocock-deck/src/panel/`
> - 目标宿主契约：Orca 1.4.308+ / Host API 1.10 官方类型定义（`plugins/mattpocock-deck/.orca/types/{orca-host,orca-worker,orca-frame,orca,orca-services}/index.d.ts`）
> - 规范术语表：根目录 `GLOSSARY.md`（全文统一采用 `Quick Dispatch`、`Confirm Dispatch`、`Ticket Worktree`、`WorkRoute`、`Onboarding Card`、`Runtime Coordination`、`Explicit Rule Opt-in`）

---

## 核心摘要（Executive Summary）

本次通过逐行阅读 `FeatherHunter/dsh-mattpocock-skills-deck`（`857160ee2d`）的客户端状态栏、浮层/面板、内核动作层、宿主生命周期与工具壳源码，并与本仓 v0.1 实现及 Orca Host API 1.10 契约对照，得出以下五项一手结论：

1. **原仓「极顺手」的本质是「单行高频入口 + 无弹窗草稿直填 + 单一真源引导」**：原仓在 DSH 对话输入框正上方挂载单行胶囊状态栏（`StatusBar.ts:350-471`），配合 `props.inputActions.setDraft` 与票行 1 键动作分类器（`row-actions.ts:49-65`），做到点任何票/技能/建议气泡均 **0 次确认弹窗**；而本仓 v0.1 因 `withOrcaDelivery` 强制把每一次送达拦截进三步全页表单 `DeliveryModal`（`packages/mattpocock-deck/src/panel/main.tsx:273-352`、`delivery-modal.tsx:214-434`），且送达后不自动聚焦目标终端（`delivery.ts:144,168`），造成严重交互割裂。
2. **重要一手勘误——`runningMarkers.ts` 与 `stallWatch.ts` 均不负责 Agent 会话追踪**：源码核实 `src/host/runningMarkers.ts:26-64` 仅探测 Git 仓库状态标记（`MERGE_HEAD` / `REBASE_HEAD` / `CHERRY_PICK_HEAD` / `REVERT_HEAD`），`src/host/stallWatch.ts:51-66` 仅是 Git 子进程 `stdout/stderr` 字节增长看门狗；真正追踪「哪个会话在办哪张票 + 是否正在运行」的是四件套——工具壳写入记账 `work-path-record.ts`、账本裁剪 `work-path-ledger.ts`、24h/30min 纯函数读出 `work-path-readout.ts` 与宿主实时态叠加 `running-sessions.ts`（同时旧版正则抓取文件 `src/seam/editor.ts:1-30` 已清空退役）。
3. **Orca Host API 1.10 已原生覆盖原仓最关键的宿主协同能力**：Orca 虽然没有 DSH 的 `conversation.input.dock` 输入框上方插槽与 DOM `setDraft`，但 Host API 1.10 已原生提供 `terminal.focus`、`workspace.open`、`workspace.create`（原生 **Ticket Worktree**）、`workspace.rename`、`agents.list`（含 `working | blocked | waiting | done` 与 `sessionId`）、`agent.status.changed` 事件、`agent.tool.after` Hook、`agent.listSessions` / `agent.resume`、`editor.open` 与 `notifications.show`（`.orca/types/orca-host/index.d.ts:51-339`），可直接构建比 DSH 更原生、免 DOM Hack 的 **Quick Dispatch + WorkRoute + Runtime Coordination**。
4. **`suggest_next_steps` 可通过 Orca `agent.tool.after` Hook 完整重构吸收**：原仓已撤销早期向 `SKILL.md` 注入规则的高风险做法（`src/host/bootstrap.ts:207-208`），改把触发规则直接写入工具定义 `definition.description`（`src/deck/tools/suggest-next-steps.ts:63-90`）。在 Orca 中，MCP 工具本身已注册 `suggest_next_steps`，Worker 侧只需监听 `agent.tool.after` + `agent.status.changed`（`done`/`waiting`），即可将结构化下一步建议推送至面板，点击即走 **Quick Dispatch**，无需依赖 DSH 私有 `sessions.binding(sid).eventSource`。
5. **6 步初始化链与技能分发必须「机制吸收、落地换轨」**：原仓以 `GUIDE_STEPS` 单一真源（`src/shared/tracker/guide-steps.ts:79-177`）驱动状态栏单步引导条与检查页同序，并用 `blocksSetup: true` 防止前置条件未就绪时误报初始化警告；这套状态机可直接吸收为独立面板顶部的 **Onboarding Card**。但原仓 27 技能免拷贝注册依赖 DSH 私有 `ctx.get('skills').registerProvider`（`src/host/bootstrap.ts:40-236`），Orca 外部 CLI Agent 依赖本机目录扫描，因此须把 v0.1 藏在技能页折叠栏里的 `SkillInstallBar`（`skill-install.tsx:67`）前移为 **Onboarding Card** 第一步，并与 **Explicit Rule Opt-in** 清晰解耦。

---

## 一、胶囊栏与状态感知机制（`src/client/statusbar/`）

### 1.1 宿主挂载位与 11 项高频入口拓扑

原仓 `src/client/statusbar/StatusBar.ts` 挂载在 DSH 宿主插槽 `conversation.input.dock`（`StatusBar.ts:350`），紧贴对话输入框卡片正上方，通过 CSS 变量计算与输入框卡片精确等宽（`dswsStatusDockGeom`，`StatusBar.ts:129-138`：`width: calc(100% - 2 * var(--dsh-composer-side-clearance, 0px))`、`maxWidth: var(--dsh-composer-card-max-width, 100%)`）。

整条单行胶囊（`.dsws-capsule`，点击空白处 `openPanel(s)`，`StatusBar.ts:388-471`）从左到右按频率排布 11 个功能单元：

| 顺序 | 元素 | 源码位置 | 折叠优先级 | 交互路径与高频价值 |
| --- | --- | --- | --- | --- |
| 1 | 品牌词 `MattSkillsDeck` | `StatusBar.ts:392-399` | 1（最先收起） | 点击 `togglePanel(s)` 开关右侧面板 |
| 2 | `SessionChainCapsule`（本会话在办票） | `StatusBar.ts:400`、`SessionChainCapsule.ts:436-566` | 仅目录前缀 12，票号永不折 | 点击直跳该票/容器详情；悬停弹出 420px WorkRoute 浮层 |
| 3 | 无界面挂载 `SuggestStreamMount` + `ShownAttentionMount` | `StatusBar.ts:400` | — | 订阅当前会话工具事件流，驱动下一步建议气泡与面板可见心跳 |
| 4 | **可接**（绿 `#4ade80` + 数量 `fr`） | `StatusBar.ts:401-416` | 9（仅折文字，保留数字） | 点击直接切列表并筛选 `stateFilter='frontier'`；**悬停**弹 `PortalOverlay` 菜单「新建需求」→ 打开探索/实施双卡弹窗 `entryChooserOpen` |
| 5 | **故障**（红 `#f87171` + 数量 `bugN`） | `StatusBar.ts:417-430` | 10（仅折文字，保留数字） | 点击直接筛 `lblFilters=['bug']`；**悬停**弹「新建缺陷」→ 直接开新会话并预填缺陷模板 |
| 6 | **诊断**（琥珀 `#f59e0b` + 数量 `triageN`） | `StatusBar.ts:431` | 11（仅折文字，保留数字） | 点击直接筛 `lblFilters=['needs-triage']` |
| 7 | **固词**（沉淀零丢失快照） | `StatusBar.ts:432` | 7 | 单击直填当前输入框 `injectFixate(s)`，零弹窗 |
| 8 | **交接双半胶囊**（左「交接」/ 右「新开」） | `StatusBar.ts:433-459` | 8（左半文字） | 左半填交接提示词并轮询 `.scratch/handoff/{ts}-*.md`；文件落盘后右半转蓝，点击复制并开新会话预填读取提示词 |
| 9 | **环境**（`n/total` 绿/黄/红） | `StatusBar.ts:460` | 4（词）/ 5（数字） | 单击直达 `checks` 页签 |
| 10 | **刷新** + 日期时间 | `StatusBar.ts:461-464` | 2（词）/ 3（日期）/ 6（时间） | 单击触发 `refreshAll(s)` |
| 11 | `SkillFloatList` + 日志点 + `deckDoorCapsuleTail`（`∨` 折叠 / 红 `X` 关闭） | `StatusBar.ts:465-467` | — | 右端技能浮层一键注入 `/<skill>`；折叠状态栏与关闭工具箱解耦 |

此外，原仓将 `FormModalSeat` 挂载在 `StatusBar` 根层（`StatusBar.ts:357`），使建仓表单、后端切换确认框与文档布局小卡即使在右侧 Dock 关闭时也能正常弹出。

> **对照本仓 v0.1**：`plugins/mattpocock-deck/src/status-bar.ts:42-71` 仅在 Orca 底部状态栏注册了 2 个纯文本项（`deck-counts`：`可接 x · 故障 y · 诊断 z` 与 `deck-env`：`环境 n/m`），点击只触发 `refreshStatus` / `runChecks` 命令弹出一条 Toast（`worker.ts:279-308`），**无法直接筛选列表、无法呼出新建需求/技能/WorkRoute，也无法自动展开面板**。

### 1.2 12 级确定性渐进折叠机（`capFold.ts` + `capFoldMachine.ts`）

窄屏下如何既保住全部核心信号又不换行抖动，是原仓极值得吸收的工程细节：

- **显式 12 级优先级清单**（`src/client/statusbar/capFold.ts:57-70`）：`1=品牌(逐字)` → `2=刷新词` → `3=日期(逐字)` → `4=环境词` → `5=环境数(逐字)` → `6=时间(逐字)` → `7=固词` → `8=交接词` → `9=可接词` → `10=故障词` → `11=诊断词` → `12=票号目录前缀(逐字)`。**所有图标与核心数字（可接/故障/诊断数、票号数字）均不在折叠表内，永不消失**（`capFold.ts:26-28`）。
- **首帧零闪屏**：`CAP_FOLD_START_FOLDED = ['1']`（`capFold.ts:82-90`）默认先折掉最易超宽的品牌词，避免挂载首帧「完整撑开→瞬间收缩」的跳动。
- **反测量陷阱守卫**（`src/client/statusbar/capFoldMachine.ts`）：
  - `capFoldRoom(cap)`（`capFoldMachine.ts:13-19,216-244`）在节点未完成布局（`clientWidth <= padding`，典型值为 `12px`）时返回 `null` 并拒绝折叠，防止把所有文字误折空；
  - `capFoldFits`（`capFoldMachine.ts:199-214`）测量前临时对子项设置 `flex: '0 0 auto'` 获取真实自然宽，避免 `flex-shrink` 造成的假适配；
  - 用 `(roomW | items | hash)` 指纹缓存（`capFoldMachine.ts:81-90`）与 `requestAnimationFrame` 合并触发（`capFoldMachine.ts:141-145`），杜绝重排死循环。

### 1.3 `SessionChainCapsule` 与跨会话 WorkRoute 浮层

`src/client/statusbar/SessionChainCapsule.ts`（566 行）与 `src/client/views/shared/workRouteTable.ts`（533 行）共同构成原仓的 **WorkRoute** 展示层，遵守四条严格纪律：

1. **纯只读消费者，零前端猜测**：只消费宿主给出的 `workRouteTable`（`SessionChainCapsule.ts:5-7`），仅过滤 `r.currentSession === true`（`SessionChainCapsule.ts:225`）作为本会话胶囊主项，彻底杜绝从聊天文本或 CLI 参数里猜票号。
2. **双路选源，首帧几十毫秒直出**（`workRouteTable.ts:505-521`、`src/client/kernel/work-route-own.ts:104-154`）：优先读取轻量本机只读电话 `wf.workRoute`（不触发 25s 全量远端刷新，按 `sid|cwd` 丢弃迟到回包，失败按 `1.2s / 2.5s` 重试两次），读不到才回退到快照携带的 `workRouteTable`，且 `adoptWorkRouteTableIfNewer`（`work-route-own.ts:163-187`）拒绝用旧表或 `{ok:false}` 覆盖已有健康表。
3. **四态诚实显示**（`SessionChainCapsule.ts:208-232,438-444`、`workRouteTable.ts:10-14`）：严格区分 `loading`（小转圈）、`idle/empty`（胶囊返回 `null` 零占位，不塞空标签）、`unreadable`（11px 告警图标 + 原因悬停，绝不拿「读坏了」冒充「没人在办」）、`ok`（图钉图标 + 容器图标 + 两段式票号徽标，仅多 effort 目录前缀参与折叠，票号永不截断，`SessionChainCapsule.ts:560-563`）。
4. **不侵占正文高度 + 指针就近排序**：
   - 胶囊悬停浮层（420px 宽，`SessionChainCapsule.ts:471-537`）顶部粘性单行标头左侧显示「工作路线 · 本会话 N 条 · 更新时间」，右侧直接给出跨会话提示「另有 X 个会话在办 Y 条」（`chainHeaderOf`，`SessionChainCapsule.ts:378-402`）；条目按旧→新排布并自动滚到底部（`chainMenuScrollToEnd`，`SessionChainCapsule.ts:404-408,476`），**最新在办票贴在最靠近鼠标指针的底端**，超 24h 标 `stale` 徽章（`capsuleStaleOf`，`SessionChainCapsule.ts:324-329`）。
   - 面板内跨会话全表从列表正文顶部迁至页签行右端小图标 `WorkRouteTrigger`（`Dock.ts:76,381,438-439`、`workRouteTable.ts:396-494`），点击经 `portalTop` 弹出至少 680px 宽浮层（贴右缘对齐，列宽按内容收缩，行点击按 `(effortId, paddedNumber)` 直跳票/容器详情）。

### 1.4 互斥浮层定位与双层开关（`StatusMenus.ts` + `deckDoor.ts`）

- **浮层互斥与跟随定位**（`src/client/statusbar/StatusMenus.ts:22-180`）：`placeStatusOverlay(el, align)` 以 `bottom = innerHeight - r.top` 锚定到胶囊上沿；对 `skillsOpen` / `bugMenuOpen` / `takeMenuOpen` / `backendMenuOpen` / `chainMenuOpen` 实施严格互斥（开一关四，`StatusMenus.ts:54-108`），配悬停离开防抖（`STATUS_MENU_FALLBACK_DELAY_MS`），并通过捕获期 `scroll`、`resize` 与 `ResizeObserver` 实时重定位（`StatusMenus.ts:128-180`）。
- **折叠视图与停用工具箱解耦**（`src/client/statusbar/deckDoor.ts:148-309`）：
  - `∨` 仅隐藏状态栏胶囊（`setDeckStatusBar(cwd, false)`，`deckDoor.ts:161-165`），保留面板与 MCP 工具；
  - 红 `X` 弹出锚定式 220px 确认浮层（`deckDoorCloseConfirmEl`，`deckDoor.ts:167-257`），确认后同时关闭面板并调用 `setDeckTools(cwd, false)`，经宿主侧 `deckToolGate.ts` 从当前工作区所有 Agent 会话收走全部 12 个 Deck 工具。

### 1.5 下一步建议气泡全链路（`suggest-next-steps.ts` + `suggestStream.ts` + `suggestBubble.ts` + `suggestEngine.ts` + `suggestTimeline.ts`）

这是原仓最具差异化的「轮末助推」交互，其架构非常干净：

1. **工具侧极简契约**（`src/deck/tools/suggest-next-steps.ts:36-90,201-260`）：
   - 工具名 `suggest_next_steps`，接收 2–4 条建议（`MIN_ITEMS=2, MAX_ITEMS=4`），每条 6 个必填字段：`intro`（显示宽度 ≤30 格，约 15 汉字，胶囊仅展示此句）、`prompt`（≤500 字，点选后直填，支持「留待填位置」如冒号或 `【在此填写…】`）、`reason` / `gain` / `cost`（各 ≤48 字）、`priority`（0–10，按分降序截留前 4 条）。
   - **重要演进事实**：原仓在 `#1412` 曾把调用规则硬塞到 `/ask-matt` 返回正文，因污染技能风险高被维护者撤回，最终改为直接写入工具 `definition.description` 与参数说明（`suggest-next-steps.ts:54-65`、`src/host/bootstrap.ts:207-208`）。
2. **流式监听与回合生命周期同步**（`src/client/statusbar/suggestStream.ts:282-315,423-489`）：
   - 订阅 DSH 私有 `ctx.get('sessions').binding(sid).eventSource`（只读不 `retain`）；
   - 捕获 `tool/call` 与 PTC `tool/ptc-dispatch-start` 中的 `suggest_next_steps` 调用参数，在回合内暂存最新一组，等到 `turn/end`（无论 `completed`/`aborted`/`error`/`interrupted`）整组推给气泡层；
   - 一旦下一轮 `turn/start` 开始（用户已发新消息），立即 `onClear()` 清掉过时建议；
   - **切回重放恢复**（`restoreFromReplay`，`suggestStream.ts:423-473`）：后台跑完的会话切回时，扫描历史 `snapshot.entries` 找最后一条未过期的建议调用，并对照 `localStorage['dsws.suggestClosed']`（`{sid: {callId, at}}`，`suggestStream.ts:123-180`）防刷新复活。
3. **气泡呈现与防遮挡动效**（`suggestBubble.ts:39,69-232,341-387`、`suggestEngine.ts:7-102`、`suggestTimeline.ts:32-46`）：
   - 最多 4 枚等宽预算胶囊（`pillCapPx`）浮于 `.dsws-capsule` 上方；
   - 悬停/聚焦展开 4 行决策卡（推荐分 / 理由 / 优点 / 缺点，`popBodyOf`，`suggestBubble.ts:185-199`），经 CSS 变量 `--dsws-sugg-pop-shift/-y` 视口钳制防裁切；
   - 单击立即 `inject(st, prompt)` 并播选出微动效，`Esc` 一键消隐；遵循 `prefers-reduced-motion`，且刻意避免祖先设置 `opacity < 1` 破坏 `backdrop-filter`（`suggestEngine.ts:7-9`）。

---

## 二、浮层、快捷入口与零阻力操作链路（`floating/`、`panel/`、`kernel/`、`seam/editor.ts`）

### 2.1 从 v0.1 摩擦到原仓一键直达：动作分类器与送达链路对比

原仓之所以感觉「点一下就走」，核心是三层收敛：

1. **单一动作分类器**（`src/client/kernel/row-actions.ts:33-65,123-178`）：
   - 容器优先判定 `containerActionOf`（`row-actions.ts:33-45`）：先识别探索地图 / 规格容器，按空态/进行中/全关呈现三态按钮（规格对应 `拆票 /to-tickets`、`执行 /implement-spec`、`完成`；探索地图对应 `检查`、`执行`、`完成`，详情底栏 `DetailActionBar.ts:54-88` 共用同一真源），避免把 `ready-for-agent` 的规格误判成普通票 `/implement`。
   - 普通票按固定优先级梯队分类（`rowActionKind`，`row-actions.ts:49-65`）：`needs-triage`/无标签 → `diagnose` → `ready-for-human` → `takeover` → `needs-info` → `supplement` → `bug` → `fix` → `wayfinder:{grilling,research,prototype,task}` → `ready-for-agent` → `implement`，兜底 `execute`。
   - 按钮底色直接匹配标签色，窄栏（`<380px`）自动收成纯图标（`row-actions.ts:145,152`），点击直调 `inject(st, text)`。
2. **当前会话直填 vs 新会话草稿先行**：
   - 当前会话内操作走 `inject(st, text)`（`src/client/kernel/api-io.ts:62-81`）：追加尾换行 `withTrailingNewline` → `st.injector(bodyText)`（即 DSH `inputActions.setDraft`）→ Toast → `ensureInjectFocusAtEnd()`（DOM 查找 `.p_FcLG_card`/`[data-dsh-composer]` 把光标移到末尾并滚底，120ms 重试一次，`api-io.ts:86-166`）；无输入框时降级复制剪贴板。
   - 跨票/新建需求操作走 `openTextInNewSession`（`src/client/kernel/api-new-session.ts:46-386`）：先按当前工作区尝试**复用空白会话**（带防复活归档校验 `allowReuse`、未知归档列表 fail-closed 与 `staleDraftOf` 守卫，`api-new-session.ts:135-210`），不可复用则创建带 `{ workspaceId, agentPreset: 'ptc' }` 的新会话（`createVerifiedPTCSession`，`api-new-session.ts:301-386`），遵循 `#315` 草稿先行约束写入目标会话的 `storeOf(sid).incomingDraft = text`，切焦过去由 `StatusBar` 消费填入输入框并自动重命名 `[New] <动作>`（`api-new-session.ts:234-280,334-368`）。
3. **统一声明式动作派发器**（`src/client/kernel/actions.ts:23-224`）：将 `inject-prompt` / `open-url` / `rpc` / `form` / `refresh` / `wizard` / `contract-op` 7 类操作收口到 `createActionDispatcher`，表单提交值自动并入后续 `submitAction` 并回传结构化错误（含 `kind` / `repoUrl` / `halfCreated`）。

> **对照本仓 v0.1 根因定位**：
> - `packages/mattpocock-deck/src/panel/main.tsx:273-352` 的 `withOrcaDelivery` 把全部 5 个页签的 `deliverPrompt` 统一劫持进 `DeliveryModal`（`delivery-modal.tsx:214-434`），**哪怕是无待填位的常规一键操作，也必须经历「1 预览 → 点下一步 → 2 选目标 → 点发送 → 3 发送完成停留 1.2s」共 3 次点击**；
> - `plugins/mattpocock-deck/src/delivery.ts:144,168` 调用 `agent.launch` 或 `terminal.sendText` 后**没有调用 `terminal.focus`**，结果 `delivery-modal.tsx:419` 只能提示用户「文字已输入终端，请切到终端查看」，强迫手动切焦。

### 2.2 技能浮层与 `+N` 溢出标签浮层

- **技能浮层 `SkillFloatList.ts`**（`src/client/floating/SkillFloatList.ts:1-138`）：胶囊最右端一枚技能图标，悬停或点击在上方弹出 `PortalOverlay`（高度上限 `min(300px, calc(100vh - 24px))`），列出全部 `SKILLS` 等宽名称与 `HoverTip` 说明，单击或 `Enter/Space` 直接 `inject(s, '/' + sk.name)` 并关闭浮层（`SkillFloatList.ts:129`），把「切技能页签 → 找技能 → 点发送 → 切回看板」的 4 步压成 **1 步**。
- **`+N` 溢出标签浮层 `Pop.ts`**（`src/client/floating/Pop.ts:1-78`）：固定定位浮层自动贴合面板边界、越界时上下翻转箭头，点击外部或滚动即收起，避免展开全部标签把卡片撑爆。

### 2.3 多层草稿保持与跨工作区防污染机制

源码核实原仓的「切会话 / 切仓草稿保持」由四层独立设计共同保证，而非单一缓存：

1. **按会话隔离的 `incomingDraft` 握手**（`StatusBar.ts:147-169`、`api-new-session.ts:155-171,261-289`）：每个 `sessionId` 拥有独立 `storeOf(sid)`；待注入提示词暂存在目标会话的 `incomingDraft`，只有切进该 `sessionId` 时由 `StatusBar` 按 `consumedDraftRef.current === props.sessionId` 精确消费一次并清空；若上次复用空白会话留下未消费的 `reuseDraftPending + incomingDraft`（`staleDraftOf`），下次派发主动丢弃旧草稿且不复用该会话，防止串话。
2. **视图模型「共享投影帧 + 会话私有阅读态」解耦**（`src/client/kernel/deck-view-model.ts:10-28,49-58,119,394`、`deck-view-binding.ts:266,415`）：
   - `DeckFrame`（`projection / counts / readout`）按「工作区 + 库版本号」跨会话共享，切会话零重算；
   - 评论输入草稿 `reading.draft`（`st.cmtDraft`，见 `IssueDetailComments.ts:64,79`）与当前打开的 `(activeIssue, activeMap, effortId)` 存在会话私有的 `reading` 切片中，快照刷新或切换其他会话均不会冲掉尚未提交的评论草稿。
3. **跨工作区防污染守卫 `isPollutedSnapshot`**（`src/client/panel/DockSync.ts:44-69,70-152`）：切仓时严格比对 `snap.workspaceRoot` 与当前 `wsKeyOf(cwd)`（删除了早年允许父子目录前缀匹配的误白名单，杜绝嵌套仓库串快照），检测到污染自动触发自愈刷新。
4. **弹窗取消回滚草稿**（`StatusBackend.ts:92-104,192`、`prompts-setup.ts:48-54`）：打开文档布局选择卡时先保存 `setupLayoutDraftBefore`，取消即回退，不污染已确认配置。

### 2.4 新建需求「探索 / 实施」双卡引导（`entry-choice.ts` + `entry-card.ts`）

原仓把最容易让新人困惑的「我该用 `/wayfinder` 还是 `/grill-with-docs`」浓缩成一张共享双卡选择器（`ENTRY_CARDS = ['map', 'spec']`，`src/client/kernel/entry-choice.ts:49,181-303`）：

- **双入口复用、自适应布局**：状态栏「可接」悬停菜单触发（`from='statusbar'`）向上弹出，视口够宽时横排 769px；面板页签栏触发（`from='panel'`）向下弹出竖排 392px（`entry-choice.ts:84-97`）；完整键盘支持（方向键 / `Tab` / `Enter` / `Space` / `Escape`，`entry-choice.ts:197-210`）。
- **直觉化 SVG 路径卡面**（`src/client/kernel/entry-card.ts:226-267,339-453`）：
  - **探索地图（`map`）**：虚线「需求」→ 3 个 `?` 进入迷雾 → 开放圆环；底部流程链标注 `/wayfinder → {/prototype, /research, /grilling, /domain-modeling} → 目标明确 → /to-spec → /to-tickets`。点选即以 `newWayfinderText(st)` 调用 `openTextInNewSession`。
  - **实施地图（`spec`）**：实线「需求」→ 4 张已勾蓝色子票 → 勾选圆环；底部流程链标注 `/grill-with-docs → 目标明确 → /to-spec → /to-tickets`。点选即以 `newSpecText(st)` 调用 `openTextInNewSession`。

### 2.5 `src/seam/editor.ts` 退役与 `Dock.ts` / `OverlayGate.ts`

- **`src/seam/editor.ts`（仅 30 行空桩）**：`extractIssueRefs` 恒返回 `[]`、`recordIssuePath` 为空函数，明确标注 `#345` 已彻底退役旧版「扫描正文 `#N` 猜票号」方案，改由工具壳权威写入 WorkRoute 账本。
- **`Dock.ts` 三重折叠与 `OverlayGate.ts` 门禁**（`src/client/panel/Dock.ts:78-80,131-244,382-436`、`OverlayGate.ts:1-91`）：
  - 面板宽 `<380px` 自动进入 `narrow` 态；头部行（刷新字 → 耗时 → 仓名逐字 → 调色/切换/归属图标，刷新图标永不折）与页签行（压到纯图标）各有独立防抖折叠机；
  - 后端未选定前展示全屏选择门禁，选定后通过 `wf.bind` 绑定并刷新快照，按 `#664` 约束**绑定本身不强行注入初始化提示词**，而是交由单步引导条按顺序推进。

---

## 三、宿主协同、WorkRoute 真相与 6 步初始化收口（`src/host/`、`src/deck/`、`src/shared/tracker/`）

### 3.1 关键源码勘误：`runningMarkers.ts` 与 `stallWatch.ts` 的真实职责

逐行查验 `src/host/` 确认以下两份文件与 Agent 会话追踪**完全无关**，后续设计票切勿按文件名误读：

- **`src/host/runningMarkers.ts`（68 行，lines 26-64）**：检测 **Git 仓库进行中操作状态标记**（`MERGE_HEAD`、`REBASE_HEAD`、`CHERRY_PICK_HEAD`、`REVERT_HEAD`），采用文件系统优先（`existsViaFs`）+ `git rev-parse -q --verify` 兜底，双路失败返回 `{ ok: false, kind: 'env-fs', detail }`。它服务于原仓的版本管理（Git）页签，而 Map #2 已明确把完整 Git 页签划为 Out of scope。
- **`src/host/stallWatch.ts`（66 行，lines 51-66）**：是 **Git 子进程输出字节流看门狗**（`makeStallWatch`），按 `clamp(200..1000, floor(stallMs/4))` 周期采样 `handle.collected.stdout/stderr` 字节数，若连续 `stallMs` 零字节增长则调用 `handle.terminate()` 返回 `{ signal: 'stalled', stallMs }`（因此要求 Git 命令显式带 `--progress`）。它不是 Agent 卡死检测器。

### 3.2 真实的会话—票务协同架构（WorkRoute 四层设计）

原仓真正回答「哪个会话正在办哪张票、是否撞单、是否还在运行」的是四层高内聚模块：

1. **写入层——工具壳 5 写工具自动入账**（`src/deck/shell/work-path-record.ts:8-26,153-288`）：
   - 仅 5 个写工具在 `status === 'ok'` 时记账：`deck_issue_report`（`report/reported`）、`deck_issue_create`（`create/auto`）、`deck_issue_patch`（`edit/auto`）、`deck_map_plan_create`（`plan/auto`，仅记本次新建的非 skipped 子票，不记容器本身）、`deck_map_link`（`link/auto`）；
   - 所有读工具不记账，`partial` 部分成功按失败不记账；票号统一过 `chainTicketKey` 去 `#` 去前导零（消除 Markdown `"01"` vs `"1"` 双行分裂）；
   - 支持 `deck_issue_report(release=true)` 撤销误报，但由 `hasWork` 字段守卫——凡做过建/改/关/建计划/挂边的票返回 `blocked: 'has-work'` 拒绝释放（`work-path-ledger.ts:193-199,243-254`）。
2. **存储与裁剪层**（`src/deck/shell/work-path-ledger.ts:7-27,202-355`）：
   - 按 `workspaceRoot` 散列落盘 v3 JSON，按会话分页、页内按 `ticketKey` 去重，落盘走「读-合并-写」保证多会话交替写不互相覆盖；
   - 裁剪红线：**30 天保留期**（`WORK_ROUTE_IN_PROGRESS_WINDOW_MS`）+ **2MB UTF-8 字节上限**（`CHAIN_MAX_BYTES`，二分保留最新前缀，中文按字节精准计量）。
3. **纯函数读出与撞单算法**（`src/deck/shell/work-path-readout.ts:8-23,117-281`）：
   - `active = (at - actionAt <= 24h)`，24h–30d 标为 `stale`；
   - **撞单（`collisions`）**：当前会话动过的票，在前后 **30 分钟**内也被其他会话记过（按任意两笔最小间隔算，而非总跨度），只提醒不阻断写入；
   - 原始 `sessionId` 永不暴露给模型或界面，缺失标题时用 6 位短散列拼成 `会话 ××`（`workPathSessionLabel`，`work-path-readout.ts:100-104`）。
4. **实时运行态叠加 + 工具与面板同源**（`src/deck/shell/running-sessions.ts:54-118`、`src/deck/tools/work-route.ts:190-215`、`src/refresh/rooms/host/work-route-readout.ts:85-111`）：
   - `runningSessionLabels` 查询 DSH 私有 `ctx.get('agents').list()`（筛选 `agent.status === 'running'`，排除 `selfSessionId` 与 `header.origin === 'subagent'`，上限 24），按工作区根匹配返回正在跑的会话标签（**fail-closed**：空数组语义为「未知」，绝不谎称「无人运行」）；
   - `deck_work_route` 工具与面板快照 `createWorkRouteTableReadout` 共用同一份账本读出，杜绝 AI 看到的和人看到的各说各话。

### 3.3 交接（Handoff）与认领（Claim）闭环

- **双半交接协议**（`src/client/kernel/api-handoff.ts:44-157`、`src/host/handoffClaim.ts:59-138`）：
  - 左侧点击生成时间戳 `ts`，注入带 `{ts}-*.md` 约定路径的沉淀交接提示词，轮询 `wf.handoffResolve`（最多 600 次 ≈ 10 分钟）；
  - 宿主 `handleHandoffResolve` 扫描 `<workspaceRoot>/.scratch/handoff/*.md`，当传入 `args.name`（精确名或 `{ts}-*` 前缀）时**严格匹配或返回 `null`，绝不回退到历史旧文件**，避免 AI 还没写完就被误读成上一次交接文档；
  - 右侧点击做工作区同源校验（`handoffCwdMatches`，fail-closed）与 800ms 防抖，先探测文件存在再复制到剪贴板并新开会话预填读取提示词。
- **并发安全认领**（`src/host/handoffClaim.ts:145-218`）：经统一写会话读取当前用户并先拉取已有 `assignees` 做**并集**写入，防止认领时把协作者抹掉，成功后仅失效本工作区根缓存。

### 3.4 会话生命周期、命名守护与工具闸门

- **O(1) 单会话目录反查**（`src/host/sessionLifecycle.ts:39-172`）：先查内存 `sessions.get(sid)`，未命中再走 DSH `sessionPersistence.open(key, 'read')` 单条读盘（配 2000 条 LRU + singleflight `diskInflight`，取代 O(N) 全量扫盘），随即附带 `canonicalKey` 算出的 `workspaceRoot`，让面板 <1s 显示正确仓库身份。
- **事件驱动会话自动更名 `namingGuardian.ts`**（`src/host/namingGuardian.ts:63-117,280-456`）：
  - 持久化 `naming-guardian.json`（防抖落盘，10 分钟每仓回退游标，无空转轮询）；
  - 新开会话先标 `[New] <动作>`，一旦工具新建了票（`handleDirectCreated`）或工单索引差值匹配到新票号（分页拉取 + 5 轮回退保底），立即产出更名计划升级为 `[#N] <标题>`；
  - 凭 `firstUserText` / `titleSource` 追踪归属，检测到用户手动改过标题则标记 `outcome === 'locked'`（`namingGuardian.ts:412-417`），永不覆盖人工命名。
- **按工作区工具闸门 `deckToolGate.ts`**（`src/host/deckToolGate.ts:39-52,174-453`）：监听 DSH 私有 `agent/created` / `agent/disposed` 与设置总线，在 `deckTools === 'off'` 的工作区上对 agent 作用域调用 `tools.restrict({ deny: DECK_GATED_TOOL_NAMES })`（只传 `deny` 不传 `allow`），按工作区彻底收走全部 12 个工具。

### 3.5 建仓半成品保护与 27 技能免拷贝注册

- **`publishFlow.ts` 建仓自愈与半成品恢复**（`src/host/publishFlow.ts:94-308`）：预检 `git rev-parse --is-inside-work-tree`，遇 `dubious ownership` 自动写 `safe.directory` 自愈（`preflightWorkspaceGit`）；若远端建仓成功但首次 `push` 失败，保留 `halfCreated: true` 与 `git remote get-url origin` 恢复的 `repoUrl`（`publishFlow.ts:178-206`），允许用户走 `handleRetryPush` 只重试推送，不重复建空仓。
- **`bootstrap.ts` 技能注册机制**（`src/host/bootstrap.ts:40-267`）：通过 DSH 私有 `ctx.get('skills').registerProvider` 以优先级 `BUNDLED_RANK = 350`（高于用户目录 400/500）把内置 `bundled-skills/<name>/SKILL.md` 直接暴露给 DSH 内置 Agent，**零磁盘拷贝**；同时集中导出 27 技能清单与 3 链技能（`wayfinder` / `setup-mattpocock-skills` / `ask-matt`）。

### 3.6 6 步渐进式初始化链与收口条件

原仓的初始化体验之所以顺滑而不吵闹，靠的是**一套声明式步骤表同时驱动引导条、检查页排序与自动修复动作**：

1. **单一真源步骤表**（`src/shared/tracker/guide-steps.ts:79-177`、`src/shared/tracker/check-catalog-views.ts:157-169`）：
   - **GitHub 后端（6 步）**：
     1. `selection:backendSelected`（就绪模式 `gate`，蓝色信息态，需用户在门禁选定后端）
     2. `gh:installed`（检查 `gh` CLI）
     3. `gh:authed`（区分 `failed` 需登录 + 重检按钮 vs `pending` 仅中性提示重试，`guide-steps.ts:227-267`）
     4. `gh:remote`（标 **`blocksSetup: true`**，缺失时提供 2 步建仓表单动作，阻断后续初始化提示避免用户白填布局）
     5. `tracker:initialized`（真实判据：`FILE_EXISTS: docs/agents/issue-tracker.md`，**不是** `workspace.yaml`，`check-catalog-views.ts:157-169`）
     6. `skill:wayfinder`（聚合检查 3 个链技能：`wayfinder`、`setup-matt-pocock-skills`、`ask-matt`）
   - **GitLab 后端（6 步）**：将第 2–4 步替换为 `glab:installed` → `glab:authed` → `glab:repoAccess`（`blocksSetup: true`）。
   - **本地 Markdown 后端（3 步）**：`selection:backendSelected` → `tracker:initialized` → `skill:wayfinder`。
2. **单步暴露与收口规则**（`src/client/statusbar/bannerChain.ts:97-134,349-384`）：
   - 每次只展示**第一条未通过**且带有 `.banner` 的步骤，绝不同时堆叠多条告警；
   - 快照未就绪或 `blocksSetup` 步骤缺读数时退到中性重检条 `CHAIN_UNREAD_STEP`，避免闪出错误的黄色初始化横幅；
   - 6 步（或 Markdown 3 步）全部 `passed` 后，引导条自动消失收口。
3. **四出口合一的布局卡决策**（`src/client/kernel/prompts-setup.ts:30-81`、`SetupCard.ts:39-71`、`store-switch.ts:251-303`）：状态栏黄条、检查页按钮、切换后端、建仓后补发全部汇总至 `injectSetupDecision`；先校验 `setupBlockedByGuide`，通过后再按需弹出 `SetupLayoutCard`（单上下文 `single` vs 多上下文 `multi`），确认后注入初始化或后端对齐提示词。

---

## 四、Orca 适配映射表（可直接喂给后续设计决策票）

按 Orca 1.4.308+（Host API 1.10，`.orca/types/orca-host/index.d.ts`）与本仓独立开发原则，将上述全部机制分为三类：
- **(A) Orca 原生等价替代**：由 Orca 宿主 API / Events / Hooks / StatusBar / Worktree 原生承载；
- **(B) 面板内重构吸收**：在独立 HTML 面板内按 Orca 桌面端窄栏习惯重新设计吸收；
- **(C) 依赖 DSH 私有宿主能力应明确舍弃**：与 DSH 内部架构强耦合、在 Orca 中无意义或易碎的机制。

| # | 原仓机制 | 一手源码出处 | 归类 | Orca v0.2 落地方案与对应 Host API 1.10 契约 | 权限 / 架构说明 |
| --- | --- | --- | --- | --- | --- |
| 1 | 输入框上方单行胶囊计数与快捷筛选（可接/故障/诊断/环境） | `StatusBar.ts:388-471` | **(A) + (B)** | **(A)** Orca 底部 `statusBar.update`（`orca-host/index.d.ts:147`，支持 `id/text/icon/tone/tooltip/visible`）展示精简计数与环境健康度，点击命令联动聚焦并切换面板筛选态；**(B)** 面板顶部内置单行高频操作胶囊条（可接/故障/诊断/新建需求/技能/WorkRoute） | 无需新增权限；解决 Orca 无 `conversation.input.dock` 插槽限制 |
| 2 | 12 级确定性渐进折叠机（图标与数字永不折、首帧防闪） | `capFold.ts:57-90`、`capFoldMachine.ts:13-244`、`Dock.ts:149-244` | **(B) 面板内重构吸收** | 面板顶栏、页签栏与快捷胶囊条采用基于 `ResizeObserver` + rAF 合并的优先级折叠规则，保留核心计数数字与图标 | 纯前端，特别适配 Orca 窄侧栏（<380px） |
| 3 | 一键注入提示词 + 光标置尾 DOM Hack（`setDraft` + `ensureInjectFocusAtEnd`） | `StatusBar.ts:148-169`、`api-io.ts:62-166`、`row-actions.ts:123-178` | **(A) Orca 原生等价替代** | 升级为 **Quick Dispatch**：点票行/容器三态/技能直接调 `agent.launch` 或 `terminal.sendText`（`orca-host/index.d.ts:45,201`）并紧跟 **`terminal.focus`**（`orca-host/index.d.ts:231`，1.7+）；仅当含 `【…】` 占位符、主动选编辑/换目标或高危操作时进 **Confirm Dispatch** | 需增补 `terminal.focus` 所需能力（待权限预算审查）；彻底消除 v0.1 全量强制 `DeliveryModal` 与失焦痛点；**舍弃** DOM 光标 Hack |
| 4 | 新建空白会话复用 + 多票并行工作 | `api-new-session.ts:135-386` | **(A) Orca 原生等价替代** | 升级为原生 **Ticket Worktree**：利用 `workspace.create({ projectId, name, baseBranch, agent, prompt, open })`（`orca-host/index.d.ts:243`，1.8+）为单票拉起独立 Git Worktree + Agent 终端并自动打开，或用 `agent.launch` 在当前工作区新开终端；同时用 `workspace.open`（`177`）直跳已有工作区 | 需增补 `workspace:create`（按需申请）；比 DSH 空白会话复用更彻底地解决多票并行改文件冲突 |
| 5 | 票行动作分类器 & 容器三态按钮（`rowActionKind` / `DetailActionBar`） | `row-actions.ts:33-178`、`DetailActionBar.ts:54-88` | **(B) 面板内重构吸收** | 完整保留「容器优先→8 档标签优先级梯队」单一真源分类逻辑，按钮底色跟随标签色，单击触发 **Quick Dispatch**，次入口/右键/长按触发 **Confirm Dispatch** 或 **Ticket Worktree** | 纯面板 + Worker 逻辑 |
| 6 | 新建需求「探索地图 / 实施地图」双卡弹窗（`EntryChooser`） | `entry-choice.ts:49-303`、`entry-card.ts:226-453` | **(B) 面板内重构吸收** | 在面板顶栏「新建」入口提供探索地图（`map`）与实施地图（`spec`）双卡可视化引导，选卡后直走 **Quick Dispatch**（含新建缺陷快捷项），支持键盘导航与窄栏竖排自适应 | 纯面板实现，无宿主耦合 |
| 7 | 技能速选浮层（`SkillFloatList`）与 `+N` 标签浮层（`Pop`） | `SkillFloatList.ts:1-138`、`Pop.ts:1-78` | **(B) 面板内重构吸收** | 在面板顶栏/工具条提供一键技能速选弹层（点击即 **Quick Dispatch** `/<skill>`）与卡片溢出标签浮层，免去切「技能」页签的往返 | 纯面板实现 |
| 8 | 实时 **WorkRoute**（会话—票务映射、运行态、撞单、快速跳转） | `work-path-{record,ledger,readout}.ts`、`running-sessions.ts:54-118`、`SessionChainCapsule.ts`、`workRouteTable.ts` | **(A) + (B)** | **(A) Runtime Coordination**：Worker 监听 `agent.status.changed`（`orca-host/index.d.ts:315`：`working/blocked/waiting/done` + `terminalId` + `sessionId`）与 `agent.tool.after`（`338`），叠加 `agents.list({ workspaceId })`（`135`，1.10+）与 `agent.listSessions` / `agent.resume`（`249,279`，1.8/1.9+）；保留 MCP 5 写工具记账账本（30d/2MB/24h/30min 撞单）；**(B)** 面板顶栏胶囊 + 抽屉/浮层展示全工作区 **WorkRoute**，点击条目直接 `terminal.focus` 或 `workspace.open` 跳转对应会话/终端 | 需评估增补 `agent:read`、`history:read` 与 `agent.status.changed` 事件 / `agent.tool.after` Hook；支持 Orca 原生 `waiting/blocked` 状态与桌面向用户发 `notifications.show`（`51`） |
| 9 | 下一步建议气泡（`suggest_next_steps` 轮末 2–4 条建议 + 4 行决策卡） | `suggest-next-steps.ts:36-260`、`suggestStream.ts:282-473`、`suggestBubble.ts:185-387` | **(A) + (B)** | **(A)** 保留已注册的 `suggest_next_steps` MCP 工具契约（规则留在工具描述，不污染技能文件），Worker 通过 **`agent.tool.after` Hook**（`orca-host/index.d.ts:338`）捕获 `tool` 调用的 `input/output`，结合 `agent.status.changed`（`state === 'done' \| 'waiting'`）推送到面板；**(B)** 在面板底部/悬浮区渲染 2–4 枚建议胶囊与悬停 4 行决策卡，点击直接 **Quick Dispatch** 回发对应 `terminalId` | **舍弃** DSH 私有 `sessions.binding(sid).eventSource` 与 `120ms rAF` 宿主侧栏锚点轮询；完全借 Orca 原生 Hook 实现被动 **Runtime Coordination** |
| 10 | 6 步渐进式初始化链与布局选择卡（`GUIDE_STEPS` + `bannerChain` + `SetupCard`） | `guide-steps.ts:79-177`、`check-catalog-views.ts:157-169`、`bannerChain.ts:97-384`、`prompts-setup.ts:30-81` | **(B) 面板内重构吸收** | 重构为面板顶部渐进式自消隐 **Onboarding Card**：按「本机技能安装（前移自 v0.1 `SkillInstallBar`）→ 后端选择 → CLI/认证/远端仓库（`blocksSetup` 守卫）→ `docs/agents/issue-tracker.md` 初始化」单步推进，就绪即自动收口；支持可选 **Explicit Rule Opt-in** 独立开关，绝不静默改写 `AGENTS.md` | 彻底替代 v0.1 隐藏折叠的 `SkillInstallBar` 与分散的检查页提示 |
| 11 | 交接（Handoff）与并发安全认领（Claim） | `api-handoff.ts:44-157`、`handoffClaim.ts:59-218` | **(B) 面板内重构吸收** | 保留时间戳严格匹配 `.scratch/handoff/{ts}-*.md`（不回退旧文件）与认领并集写入逻辑；交接后半段在 Orca 中改为一键 `agent.launch` + `terminal.focus` 并在新终端提交读取提示词（或打开文件 `editor.open`，`orca-host/index.d.ts:207`） | 无需 DSH 私有 API |
| 12 | 建仓半成品恢复与 `safe.directory` 自愈 | `publishFlow.ts:94-308` | **(B) 面板内重构吸收** | 吸收 `halfCreated + repoUrl` 仅重试推送状态机与 `dubious ownership` 检测，保留在 Worker 端仓库初始化流程中 | 纯 Node/Git 逻辑 |
| 13 | 切仓防污染 & 投影帧与草稿解耦 | `DockSync.ts:44-69`、`deck-view-model.ts:49-58` | **(B) 面板内重构吸收** | 以 `workspaceId + canonicalPath` 强校验快照归属；将评论草稿、Confirm Dispatch 未发草稿、导航栈按工作区/票维独立存储，避免切工作区或快照刷新丢失草稿 | 配合 Orca `storage:own` 或面板状态存储 |
| 14 | 会话自动更名 `[New]` → `[#N]` 与人工改名锁定 | `namingGuardian.ts:280-456` | **(A) Orca 原生等价替代（按需轻量实现）** | 仅对 **Ticket Worktree** 场景使用 `workspace.rename({ workspaceId, name })`（`orca-host/index.d.ts:183`，1.5+）或创建时直接传 `name`；无需为普通终端维护复杂分页差分 `naming-guardian.json` | 避免与 Orca 原生工作区/标签页命名体系冲突 |
| 15 | 打开本地 Markdown 票/文档 | `Dock.ts:276`、`DetailActionBar.ts:106` | **(A) Orca 原生等价替代** | 远程 URL 走 `orca.shell.openExternal`（`orca-frame/index.d.ts:101`）；本地工作区文件优先用 **`editor.open({ workspaceId, path })`**（`orca-host/index.d.ts:207`）在 Orca 原生编辑器页签打开，取代 v0.1 调 OS `open` 弹外部窗口（`sidecar-api.ts:88-106`） | 桌面联动体验大幅提升 |
| 16 | DSH 内存级技能提供者 `ctx.get('skills').registerProvider` | `src/host/bootstrap.ts:40-236` | **(C) 明确舍弃** | Orca 托管的是独立 CLI Agent（Claude Code / Codex 等），无插件内存技能注入接口；继续沿用并强化本机目录安装（纳入 **Onboarding Card**） | 宿主模型本质不同 |
| 17 | DSH 私有 `conversation.input.dock`、DOM 光标 Hack、`rAF 120ms` 侧栏探测 | `StatusBar.ts:129-169`、`api-io.ts:86-166`、`suggestBubble.ts:274-290` | **(C) 明确舍弃** | Orca 面板运行在沙箱 iframe 中，不能也不应探测或操作宿主 DOM | 强耦合 DSH 内部类名（`.p_FcLG_card`），维护成本高且不可移植 |
| 18 | DSH 私有按工作区工具闸门 `tools.restrict({ deny })` 与 PTC Preset 守卫 | `deckToolGate.ts:224-263`、`api-new-session.ts:305` | **(C) 明确舍弃** | Orca 通过插件启用状态与 MCP Server 生命周期统一管理，无按工作区 `tools.restrict` 或 `ptc/code` preset 概念；可在 MCP 工具内按工作区软开关返回清晰提示替代 | DSH 私有运行时接口 |
| 19 | DSH `sessionPersistence` O(1) 读盘与 `ctx.get('workspaces')` 别名矩阵 | `sessionLifecycle.ts:39-135`、`api-workspace.ts:16-96` | **(C) 明确舍弃** | Orca 直接通过标准 `workspace.list` / `workspace.readContext` / `workspace.changed` 提供结构化工作区与路径（`orca-host/index.d.ts:39,165,317`），无需任何兼容猜测 | Orca 标准契约已完备 |
| 20 | `runningMarkers.ts`（Git 合并/变基标记）与 `stallWatch.ts`（Git 子进程看门狗） | `runningMarkers.ts:26-64`、`stallWatch.ts:51-66` | **(C) 明确舍弃** | 仅服务于 DSH 自建 Git 版本管理页签；Map #2 已明确不重复建设 Source Control，由 Orca 原生侧栏承担 | Out of scope，零价值搬运 |
| 21 | `src/seam/editor.ts` 文本正则抓取票号 | `src/seam/editor.ts:1-30` | **(C) 明确舍弃** | 上游本身已在 `#345` 退役清空，v0.2 坚决不回退到正则猜票号 | 由 MCP 工具写账 + Orca Hooks 替代 |

### 附：Orca Host API 1.10 能力增量参考（供后续权限预算票审查）

本仓 v0.1 仅申请了 4 项最小权限（`workspace:read`、`agent:launch`、`terminal:send`、`settings:own`，见 `plugins/mattpocock-deck/orca-plugin.json`）。若要落地上述 **(A)** 类原生替代，后续设计决策票需重点评审以下增量：
- **高频高收益（强推荐）**：`agent:read`（解锁 `agents.list` + `agent.status.changed`，驱动实时 **WorkRoute**）、`agent.tool.after` Hook（被动 **Runtime Coordination**，接管 `suggest_next_steps` 与工具写票感知）、`terminal.focus` / `workspace.open` / `editor.open`（一键切焦与原生文件跳转）、`notifications:show`（Agent `waiting`/`blocked`/`done` 桌面提醒）。
- **按需扩展（供 **Ticket Worktree** 与会话恢复）**：`workspace:create`（单票独立 **Ticket Worktree**）、`history:read`（`agent.listSessions` 配合 `agent.resume` 断点续接）、`storage:own`（面板与 Worker 共享偏好与 WorkRoute 绑定态）。

---

## 五、喂给后续 v0.2 设计决策票的 Top 5 可行动建议

1. **把默认送达从「全量 3 步弹窗」翻转为「Quick Dispatch + 自动切焦」**：常规票行动作、容器三态按钮、技能浮层点击与建议胶囊默认走 **Quick Dispatch**（按用户偏好的默认目标立即送达并调用 `terminal.focus`），仅在含 `【…】` 待填位、主动点击编辑/换目标或高影响操作时进入 **Confirm Dispatch**；彻底告别 v0.1 的 `withOrcaDelivery` 强制三步拦截。
2. **在面板内重建「高频顶栏胶囊 + 探索/实施双卡 + 技能浮层」**：既然 Orca 无输入框上方插槽，就把原仓 `StatusBar` 最高频的 5 件事（可接/故障/诊断一键筛选、新建需求双卡引导、技能速选浮层、WorkRoute 入口、环境状态）收束到独立面板顶部 1–2 行，并吸收 `capFold` 确定性折叠机保证 Orca 窄侧栏（<380px）图标与计数永不截断。
3. **用 Orca 原生 Events + Hooks 落地被动式 **Runtime Coordination** 与实时 **WorkRoute****：保留原仓「5 写工具权威入账 + 30d/2MB/24h/30min 撞单」纯账本核心，但将实时态层全面换轨到 Orca `agents.list` + `agent.status.changed` + `agent.tool.after`，不仅显示「谁在办哪张票」，还能即时呈现 `working / waiting / blocked / done`、触发桌面通知并一键 `terminal.focus` / `workspace.open` 直达。
4. **基于 `agent.tool.after` 原生吸收 `suggest_next_steps` 轮末助推**：不碰 `SKILL.md` 注入，不靠宿主 DOM 探测；Worker 监听 `agent.tool.after` 捕获 `suggest_next_steps` 参数与 `terminalId`，在 Agent 回合结束/等待输入时于面板渲染 2–4 枚带 4 行决策卡的建议胶囊，单击 **Quick Dispatch** 直发原终端，下一轮开始自动清场。
5. **把 6 步初始化链收口为渐进式 **Onboarding Card**，并把技能安装前移 + 规则显式化**：直接吸收 `GUIDE_STEPS` + `blocksSetup` + `docs/agents/issue-tracker.md` 单一真源状态机，把本机技能安装前移为卡片第一步、后端/CLI/远端/初始化逐项过关即自动隐退，同时将写项目/用户规则抽离为独立的 **Explicit Rule Opt-in** 动作，与被动 **Runtime Coordination** 严格边界分离。
