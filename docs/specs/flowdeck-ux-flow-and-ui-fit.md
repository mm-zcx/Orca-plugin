# FlowDeck 工作台全链路动线重构与宿主贴合视觉升级 — 最终实施规格（Spec）与验收矩阵

> **状态**：**定稿 PASS（维护者已签字放行，可直接交棒 `/to-tickets`）**  
> **上游依据**：规划地图 [#136](https://github.com/mm-zcx/Orca-plugin/issues/136)、调研 [#137](https://github.com/mm-zcx/Orca-plugin/issues/137)、裁决 [#138](https://github.com/mm-zcx/Orca-plugin/issues/138)、裁决 [#139](https://github.com/mm-zcx/Orca-plugin/issues/139)、裁决 [#140](https://github.com/mm-zcx/Orca-plugin/issues/140)、交互原型与收尾审查 [#141](https://github.com/mm-zcx/Orca-plugin/issues/141)、收敛审校 [#142](https://github.com/mm-zcx/Orca-plugin/issues/142)  
> **维护者拍板增补**：除确认全部默认裁决外，明确要求 **Map V2 子票墙（及工单列表视图）禁止扁平列表式，统一采用独立卡片式（Card Wall / 响应式卡片网格）**（见第 4.2 节与第 9 节）。

---

## 0. 零矛盾审校与基线一致性核验

对 `#138`、`#139`、`#140`、`#141` 四张上游票与 `GLOSSARY.md`、`ADR-0008..0013` 逐项交叉核验，结论如下：

| 核验维度 | 核验结果 | 说明与冲突收口 |
|---|---|---|
| **ADR-0008**（统一插件身份与外壳红线） | **通过** | 恒定 3 个主 Tab（`Board` / `Map` / `WorkRoute`）、4 个顶栏控件、2 个状态栏项、8 项权限、1 个只观测 Hook。本波只改高度、画法与交互诚实度，不增删壳层槽位。 |
| **ADR-0009**（Orca 兼容层与自动派发） | **通过** | 不新增 `child_process` 边界；`NewDemand` 复用既有 `flowdeck.tickets.create` + `flowdeck.demand.dispatch`；`WorkRoute` 接管严格遵循 Host API 1.10（Chat 会话不伪造 `terminal.focus`）。 |
| **ADR-0010**（MCP 工具面与上下文体积预算） | **通过** | 零新增 MCP 工具；`#138` B6 的 Preset 读写 RPC 属**面板私有 RPC**，不进入 `tools/list`，对 MCP token 预算影响为 0。 |
| **ADR-0011..0013**（精简编码模块与观测边界） | **通过** | Preset 持久化三态合并完整兼容 `leanCoding` 开关与档位；卫生检查量表保留语义图形色 + 文字读数，不触碰外部 Band 只读边界。 |
| **跨票语义收口（#139 × #140）** | **已收口** | `#139 §3.3` 的 `waiting` 运行态统一取 `#140 §3.2` 警示色（浅色图形与文字均 `#b45309`，深色图形 `#eab308` / 文字 `#fbbf24`），6px 静止圆点，动词「去回复」。 |
| **跨票横幅/提示收口（#138 × #140）** | **已收口** | `#138 B3/B5` 要求 `DispatchBanner` 挂全局槽位；提示条时长统一按 `#140 §5`：成功/信息 `3.2s` 自动消失，警示 `6s`，危险常驻带关闭与恢复动作。 |
| **原型实测与维护者拍板吸收（#141 → Spec）** | **已吸收** | ① 吸收 `<340px` 去计数括号、`<300px`「待派发」→「待派」且分段内边距 `6px`、Map V2 `.pills` 允许换行、P-5 首块顶部 `0px` 位移；② 按维护者拍板将 Map V2 子票由扁平列表式升级为**独立卡片式（响应式卡片网格）**，波次间仅用标题分隔、绝不套双层边框。 |
| **ADR / GLOSSARY 增量** | **无需新 ADR；已补 3 条 GLOSSARY** | 令牌取值与面板交互契约不改变插件架构护栏，无需新增 ADR；已向 `GLOSSARY.md` 补入 `Surface Tier`、`Harness–Host Token Drift`、`Takeover` 三条规范术语。 |

---

## 1. 目标、品牌原则与不变红线

### 1.1 四条视觉品牌原则（冲突时按 A → B → C → D 让位）
- **A. 宿主是唯一的颜色来源**：FlowDeck 的品牌即 Orca。中性灰加近黑主按钮，蓝色仅作链接/信息，状态色仅出现在 5 处（6px 圆点、16px 图标、文字、Callout/Toast 3px 左条、量表填充）。
- **B. 层次先靠留白和字重，再靠底色差，最后才靠边框**：阴影仅用于一级卡片和浮层；相邻两级表面绝不同时带边框。
- **C. 一屏只有一个实心主按钮**：看板为「新建需求」，Map V2 为头卡主操作，子视图为粘性提交栏主按钮；其余行内与卡片动作重量不超过描边按钮。
- **D. 状态说实话（信得过 / Trust Rider）**：加载、错误、空态、提交中各画各的样子；严禁造假工单号、本地乐观注入运行态、吞错（`.catch(() => {})`）或失败报成功。

### 1.2 不变红线
1. 严守 `ADR-0008`（3 Tab / 4 顶栏 / 2 状态栏 / 8 权限 / 1 只观测 Hook）与 `ADR-0010`（0 新增 MCP 工具）。
2. 构建门禁不退让：零外部 CDN、零写死明暗背景色、`app.css <= 120 KiB`、零 `window.confirm`、零内部传输代号（`T1..T4`）与禁用字符字形（`▶/▾/▸/■`）。
3. 窄侧栏 `280 / 320 / 380px × 明/暗`：**0px 横向溢出**（覆盖主容器与 `.pills/.meta/.toolbar`）、**`.ms-main` 内 0 嵌套纵向滚动**、**最小字号 12px**、**最小文本对比度 >= 4.5:1**。

---

## 2. 工作台动线重构：导航栈、零假状态派发与 Preset 持久化（#138）

### 2.1 子视图返回栈（B1 & B2）
- 引入子视图栈，`ui.subview` 保持为栈顶语义（兼容现有断言）。
- **详情链栈深上限**：**3 层**（已确认）。同票已在栈中时截断至该位置（天然阻断 `#A → #B → #A` 环）；达上限再点依赖时替换栈顶并提示「返回上级可回到上一张」。
- **详情缓存与重验**：详情数据按工单号缓存，返回时立即渲染缓存并后台重验。
- **ConfirmDispatch 压栈**：从详情或列表进入确认派发均改为压栈；取消与返回统一出栈回到进入前视图，取消时丢弃草稿；提交中禁用返回、取消与提交按钮。
- **清栈时机**：每个栈项携带 `sourceTab`；切换 Tab、切换工作区（`selectWorkspace`）、收到宿主导航意图时统一清栈。

### 2.2 零假状态派发统一状态机（B3 & B5）
- **提交中态**：按工单号维护 `busy` 态，动作开始即禁用对应按钮防连点。
- **零本地乐观注入**：Worker 返回前严禁修改本地运行态列表、工单行或并发计数；删除 `launchMapCoordinator` 离线假运行路径。
- **落点规则**：
  - Map V2 单票派发成功后**留在发起处**，不切 Tab、不回 Board；成功提示附「查看运行态」入口。
  - 地图级「启动编排领队」维持成功后切 WorkRoute（已测契约）。
  - `DispatchBanner` 挂至全局槽位，保证在 Board / Map V2 / TicketDetail 任何发起处均可见。
- **Worker 返回映射**：
  - 成功（`ok: true` 且 `status ∈ { dispatched, launched, sent, typed }`）：拉取 `flowdeck.orchestration.snapshot`；快照出现会话前显示中性「已受理，等待会话出现」，不显示「运行中」。
  - 需确认（`requires_confirmation | confirm_required | setup_decision_needed`）：打开该票 ConfirmDispatch（不再归入「启动失败」）。
  - 结果未知（`uncertain_halted` 或 RPC 超时）：提示去 WorkRoute 核实并触发快照重读（**将 `flowdeck.deliver.send` 加入慢路由表，超时与 `demand.dispatch` 对齐为 60s**）。
  - 跳转（`jumped_busy | jumped_worktree | orphan_worktree`）：如实提示已跳转到已有会话或工作区。
  - 其余：按失败呈现 danger 提示并保留现场。
- **三处缺陷修复**：
  1. `submitConfirmDispatch` 提交时必传 `agent: draft.agentOverride`；
  2. 找不到草稿工单时报错且绝不发 RPC（移除回退到 `tickets[0]`）；
  3. 横幅携带触发工单自身 `ticketKey`，移除 `Banners.ts:170` 的 `'108'` 字面量。

### 2.3 NewDemand 两步串行契约（B4）
- 本轮提供「创建并派发」主路径（已确认），两步串行：
  1. 先调 `flowdeck.tickets.create`（`kind: 'issue'`）获取真实工单号，面板严禁伪造工单号；
  2. 再调 `flowdeck.demand.dispatch`。
- **异常分支**：
  - 建票失败：留在表单，行内错误 + danger 提示，保留草稿；
  - 建票成功但派发未成功：呈现「已创建未派发」常驻 warning 横幅（含原因 +「重试派发」+「查看工单」）；`requires_confirmation` 直接进该票 ConfirmDispatch；`uncertain_halted` 报 danger +「检查活跃会话」。
- **落点**：成功后落 Board，依赖建票后的 `snapshot` 广播更新列表，不本地插入假行。

### 2.4 Workspace Dispatch Preset 持久化（B6）
- **定稿方案**：新增一对面板私有 Worker RPC（读/写各一），入参 `{ cwd, patch }`，返回合并后预设与生效值，统一键生成与三态合并（全清空即删键），写后广播使用请求目录而非宿主焦点目录。
- **通用强制要求**：四个下拉（智能路由、Agent、精简编码两项）共用同一保存函数；写入必须 `await` 并校验结果，失败回滚本地值并弹 danger 提示；切换工作区、焦点变化、`routing.updated` 时重读当前工作区预设。

### 2.5 Board 刷新与编排预览过滤（B7）
- Board 筛选栏刷新按钮补齐 busy 态，与 Map V2 对齐。
- 编排预览与启动默认**仅含未关闭子票**，取消「无未关闭则回退全部」；全部已关闭或已归档容器下入口可见但禁用，并说明原因；预览摘要明示「已排除 N 张已关闭子票」。

---

## 3. WorkRoute 实时同步、跨视图接管与诚实操作闭环（#139）

### 3.1 单一同步入口与推送复用
- **面板单一入口** `syncRuntimeFromWorker(cwd, { orchestration, reconcile, reason })`：
  - **S1 范围键**：以面板当前激活 `workspace.path` 为准（固定/跟随一致）；
  - **S2 顺序守卫**：自增序号 + `cwd` 比对，迟到或过期响应一律丢弃；
  - **S3 先清后拉**：范围变化立即清空 `tickets / runs / gates`、置 `runtimeStatus = 'loading'`、清零 Tab 徽标；
  - **S4 单飞**：同 `cwd` 并发请求合并；
  - **S5 失败可见**：置 `runtimeStatus = 'error'` 并渲染带「重试」的 danger Callout，不回退旧数据；
  - **S6 唯一写入源**：`workroute` 切片仅由本入口、推送或动作返回的 `snapshot` 写入。
- **Worker 侧复用 `flowdeck.workroute.changed`**（不新增事件/RPC/权限）：
  - 载荷追加可选 `scope: { cwd, workspaceId }` 与 `orchestration?: OrchestrationSnapshotData`；
  - 面板仅在归一化 `scope.cwd === workspace.path`（或旧 Worker 无 `scope`）时应用；`orchestration` 按 `at` 单调应用；
  - 看门狗每次 tick 计算签名（Run/Gate/Worker 状态），变化即 `schedulePush(0)`；主动拉取编排快照后调用 `wake()`；
  - `enrichSnapshotWithCliSources` 追加的 Chat 会话严格按快照范围过滤。
- **延迟透明**：WorkRoute 头部显式展示「更新于 N 秒前」（编排看门狗上界 15s）。

### 3.2 跨视图行内「接管（Takeover）」
- 看板 / Map V2 / 工单详情统一调用 `actions.takeOverTicket(ticketKey, origin)`，由纯函数 `resolveTakeoverTarget` 按固定优先级解析：
  1. 待裁决 Decision Gate → 动词「去裁决」：切 WorkRoute 并定位高亮（`is-located` 2px 强调色描边，2.4s 淡出；`prefers-reduced-motion` 下静态描边）；
  2. 在办 Terminal Session → 动词「切到终端」：调 `terminal.focus`，按 `focused / preempted / exited / failed` 诚实反馈（M12 不注入提示词）；
  3. 在办 Chat Session → 动词「打开会话」：打开工作区并在运行态定位；若面板固定在别处，不悄悄切范围，明确提示「面板当前固定在『Y』，取消固定后可在运行态定位」；
  4. 可恢复已退出会话 → 动词「恢复会话」：调恢复 RPC 并按 status 反馈；
  5. 均无 → 不显示接管按钮。
- **运行态视觉映射表（四视图共用纯函数）**：
  - 待裁决：`待裁决` · 危险色 6px 脉冲点 · `去裁决`
  - `blocked`：`阻塞` · 危险色 6px 静止点 · `去处理`（与前置工单阻塞胶囊「已阻塞」区分）
  - `waiting`：`待输入` · 警示色 6px 静止点 · `去回复`
  - `working`：`运行中` · 信息色 6px 脉冲点 · `切到终端` / `查看会话`

### 3.3 计数单一真源与卡片诚实操作
- 将 `computeWorkRouteUrgencyCounts` 提至 `packages/flowdeck/src/shared/work-route-urgency.ts`，Worker 状态栏与面板共用；删除假 Run `panel-gates`；在办判定统一为 `live === true && state ∈ { blocked, waiting, working }`。
- **卡片动作行**：最多 2 个显式按钮 + `···` 菜单，窄侧栏不换行；**停机与清理记录**必须走行内 `role="alertdialog"` 二次确认（严禁 `window.confirm`）。
- **按返回 `status` 反馈**：
  - Decision Gate `steer` 返回 `sent` 后**不标记已裁决**，显示「待 Coordinator Chat 确认」直至下次快照；
  - `resume` 仅在 `resumable === true` 且非在办时出现；`dismiss` 仅对非在办记录出现；失败必须保留记录并弹 danger/warning。
- **三段筛选与异常态**：`全部`（Gate 置顶）/ `需处理`（`= totalAttention`）/ `编排`（含 Gate 与 Run，修复现状隐藏 Gate 缺陷）；加载（骨架条）、三段空态、读取失败（danger Callout + 重试）、`liveStatusAvailable === false`、`orchestration.available === false` 均独立呈现。

---

## 4. 视觉深度贴合：令牌映射、五层表面层级与卡片式布局（#140 + #141 + 维护者拍板）

### 4.1 令牌映射表（Token Map）与五层表面层级（Surface Tier）
- **根治 12 项硬质感根因（`FD-R01..R12`）**：
  - 台架令牌统一抽离至单一夹具文件（`FD-SC7`），对齐 Orca 1.4.318 实测 22 个 `--orca-*` 变量，必消费宿主变量扩至 10 个（补 4 个前景变量）；
  - 补定义 `--fd-success` / `--fd-info`（修 `FD-R06`）；
  - 字阶收敛为 `12 / 14 / 16px`（取消 12.5px 根字号）；
  - 控件高度四档：`24px`（图标下限/紧凑选择/状态栏）/ `28px`（顶栏/工具栏/搜索/卡片动作/页签/分段容器）/ `32px`（表单输入/选择器/独立按钮/菜单项）/ `36px`（仅 3 个粘性提交栏）；
  - 动效统一 `--fd-motion: 150ms cubic-bezier(.4, 0, .2, 1)`，配 `prefers-reduced-motion: reduce`；全站交互元素统一 `3px` `:focus-visible` 焦点环。
- **五层表面层级**：
  1. **面板底**：`--orca-background`（明）/ `--orca-card`（深），无边框、无阴影、无圆角；
  2. **一级卡片**：`--fd-card`（明白 / 深按 `--orca-secondary` 混色提亮），明半透明边 + `--fd-shadow-sm` / 深整条边，`--fd-radius-xl: 14px`，内边距 `8px`（宽屏卡片网格可扩至 `10px`），卡距与页边距 `6px`；
  3. **凹槽**：`--orca-muted`，无边框、无阴影，`--fd-radius-lg: 10px`（3-Tab 行高 36px，分段容器 28px）；
  4. **内嵌分组**：`--fd-surface-inset`，无边框、无阴影，`8px` 圆角（详情代码块、编排预览跳链区、Callout 等二级内嵌区块；**不再包裹 Map V2 子票卡片**）；
  5. **浮层**：`--fd-popover`（95% 半透明 + `backdrop-filter: blur(8px)`），`1px var(--orca-border)`，floating/notice 阴影，`10px` 圆角。
- **五组语义配色（最差底面 `--orca-secondary` 上文字均 `>= 4.5:1`）**：
  - 信息/链接：`#0969da` / `#4493f8`（4.76 / 4.88）
  - 成功：图形 `#16a34a` / `#4ade80`，文字 `#15803d` / `#86efac`（4.60 / 10.78）
  - 警示：图形 `#b45309` / `#eab308`，文字 `#b45309` / `#fbbf24`（4.61 / 9.07）
  - 危险：图形 `var(--orca-destructive)`，文字 `#b91c1c` / `#fca5a5`（5.93 / 7.97）
  - 地图/AI 紫：图形 `#8b5cf6` / `#a78bfa`，文字 `#7e22ce` / `#d8b4fe`（6.41 / 8.56）

### 4.2 结构候选、卡片式工单墙（维护者硬要求）与窄侧栏精细化
- **直接进实施规格（非结构候选）**：`FD-SC1`（`<select>` 静态外观自绘 + Lucide `chevronDown`，保留原生弹出）、`FD-SC4`（徽章中性底 + 6px 圆点）、`FD-SC5`（无缝凹槽 3-Tab）、`FD-SC7`（台架单真源夹具）。
- **经原型验证的结构候选（全部纳入实施）**：
  - `FD-SC2`：工单详情正文去嵌套滚动，轻量结构化排版（标题/段落/列表/围栏代码/行内代码/链接 6 种，不解析 HTML、零依赖、代码块自动换行）；
  - `FD-SC3`：看板状态筛选改凹槽分段控件；
  - `FD-SC6`：加载（3 张同形骨架卡，`aria-busy="true"`）、空态（20px 图标+标题+说明+描边钮）、错误态（danger Callout + 重试）彻底分离；
  - `FD-SC8`：卡片元信息收敛为一行「6px 轨道色点 + 次要文字」，仅异常态（切备/冷却/工作树避让/阻塞）留胶囊，单卡最多 2 枚，超出收进 `+N`。
- **卡片式工单与子票墙硬要求（维护者拍板定稿）**：
  - **Map V2 子票墙严禁扁平列表式（`.mrow`）**：每个子票必须渲染为独立**一级卡片（`.card`）**，直接落于面板底面（`--fd-bg`）；多波次分组仅用轻量波次标题行（`.sect`：`波次 W1 · N 张子票`）分隔，**取消外层 `.wave` 凹槽/边框包裹**，既满足卡片式视觉预期，又严守「相邻两级表面绝不同时带边框」；
  - **响应式卡片网格（`.fd-card-grid`）**：看板工单区与 Map V2 子票区统一使用 `display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 6px;`（在宽侧栏/独立面板 `>= 480px` 下自动呈现 2–3 列卡片网格，在 `280–380px` 窄侧栏下自然落为单列独立卡片，零横向溢出）；
  - **统一卡片纵向骨架**：顶行（`#key` + 状态徽章 + 可选波次标识）→ 元信息与依赖区（轨道色点/角色/认领或更新时间、可点击前置阻塞芯片）→ 粗体工单标题（最多 2–3 行，`overflow-wrap: anywhere`）→ 贴底操作行（`margin-top: auto`，主动作 + `详情` + `···` 菜单，保证网格内同行卡片底栏对齐）。
- **`#141` 原型实测暴露并锁定的窄侧栏细节**：
  1. `<340px`：分段控件计数去掉括号（如 `全部 8` 替代 `全部(8)`）；
  2. `<300px`：看板分段「待派发」自动缩为「待派」，分段项水平内边距收敛至 `6px`，杜绝省略号吞计数；
  3. Map V2 指标胶囊行 `.pills` 启用 `flex-wrap: wrap`，严禁 `overflow: hidden` 裁切「并发溢出 1」等关键数据；
  4. P-5 骨架屏防跳动口径锁定为：**骨架屏到内容渲染完成时，第一个内容块顶部坐标位移 `=== 0px`**。

---

## 5. 例外清单（Exception List）与推迟清单（Deferral List）

### 5.1 例外清单（8 条，评审分歧时以此为准）
1. 类型与轨道色仅出现在 6px 圆点上，卡片无左条、无整圈彩边。
2. 控件高度分 `24 / 28 / 32 / 36px` 四档（36px 仅限 3 个粘性提交栏）。
3. 卡片次要文字保留 `12px`。
4. 边框跟随宿主取值，不守 `3:1`；键盘可见性由 `3px` 焦点环保障，文字对比度 `>= 4.5:1` 不变。
5. 链接蓝（`#0969da` / `#4493f8`）是唯一彩色强调，不取 `--orca-primary`。
6. 分段控件段高 `22px`（全站唯一 `<24px` 目标，满足 WCAG 2.2 间距例外且段宽 `>= 24px`）。
7. 语义色仅出现在五处：圆点、图标、文字、Callout/Toast 左条、量表填充。
8. 深色卡片比面板底亮一档并配整条边框（阴影在近黑底不可见）。

### 5.2 推迟清单（本波不做，不计入验收债）
- 自绘 `<select>` 下拉弹出列表；
- 卡片入场交错动画、页签滑动指示条；
- `EnvSettingsView` 分组折叠；
- 工单正文表格与图片渲染、正文链接外跳宿主浏览器；
- `>= 600px` 宽屏控件字号档；
- 清理 `#140 §3.2` 列出的 10 个不再被引用旧令牌（`--fd-{info,success,warning,danger,purple}-{bg,border}`）；
- Chat 会话行内回复框、WorkRoute 批量清理已结束记录、看门狗 15s 周期调优（`#139`）；
- `280px` 窄侧栏下 Map V2 卡片内筛选段因 `@container (max-width: 250px)` 隐藏计数。

---

## 6. 垂直实施切片与写冲突矩阵（可直接交棒 `/to-tickets`）

划分 **5 个垂直切片**，明确文件所有权，支持 **Slice 1 ∥ Slice 2** 先行并行，随后 **Slice 3 → Slice 4**，最后 **Slice 5** 全矩阵验收：

| 切片 | 目标与范围 | 独占/主要写入文件 | 依赖 |
|---|---|---|---|
| **Slice 1：视觉基础、卡片网格与构建门禁** | 抽离 22 个宿主变量单真源夹具（`FD-SC7`）；重构 `panel.css`（Token Map、五层表面层级、语义配色、`.fd-card-grid` 响应式卡片网格、`FD-SC1/SC4/SC5`、4 档高度、焦点环与动效）；在 `gates.mjs` 落地 4 条新门禁 | `packages/flowdeck/src/panel/styles/panel.css`、`packages/flowdeck/scripts/lib/gates.mjs`、`packages/flowdeck/tests/fixtures/host-tokens.mjs`、`packages/flowdeck/tests/verify-panel.mjs` | 无（可立即开工） |
| **Slice 2：Worker 运行态推送、Preset RPC 与共享计数** | 提取 `shared/work-route-urgency.ts`；`flowdeck.workroute.changed` 增加 `scope` 与 `orchestration`；看门狗签名推送 + `wake()`；`enrichSnapshotWithCliSources` 范围过滤；新增 Preset 读写面板 RPC；`deliver.send` 60s 慢路由 | `packages/flowdeck/src/shared/work-route-urgency.ts`、`plugins/flowdeck/src/orca-types.ts`、`plugins/flowdeck/src/work-route-runtime.ts`、`plugins/flowdeck/src/worker.ts`、`plugins/flowdeck/src/rpc-router.ts`、`plugins/flowdeck/src/status-bar.ts`、`packages/flowdeck/src/panel/rpc/client.ts` | 无（与 Slice 1 并行） |
| **Slice 3：Workbench 动线、卡片式工单/子票墙与零假状态派发** | 落地 `#138` B1..B7（子视图栈、ConfirmDispatch 压栈与 `agentOverride` 修复、NewDemand 两步串行、Preset 浮层保存与回滚、Board 刷新 busy、编排预览过滤）；落地 `FD-SC2/SC3/SC6/SC8`、Map V2/Board 卡片式网格（去 `.wave` 嵌套框与 `.mrow`）及 `<340px`/`<300px`/`.pills` 换行；全局 `DispatchBanner` | `packages/flowdeck/src/panel/store.ts`、`packages/flowdeck/src/panel/App.ts`、`packages/flowdeck/src/panel/views/{BoardView,MapView,TicketDetailView,ConfirmDispatchView,NewDemandView,MapOrchestrationView,Banners}.ts` | Slice 1 + Slice 2 |
| **Slice 4：WorkRoute 实时同步、跨视图接管与诚实卡片** | 落地 `#139`：`syncRuntimeFromWorker`（S1..S6）、`resolveTakeoverTarget` 与 `takeOverTicket`、共享运行态映射表、`WorkRouteView.ts`（三段筛选含 Gate、2 钮+`···`、行内 `alertdialog` 二次确认、空/错/降级态、「更新于 N 秒前」） | `packages/flowdeck/src/panel/views/WorkRouteView.ts`、`packages/flowdeck/src/panel/domain/work-route-takeover.ts`、`packages/flowdeck/src/panel/App.ts`（仅同步与接管入口）、`packages/flowdeck/src/panel/store.ts`（仅 `workroute` 切片） | Slice 2 + Slice 3（串行合入 `App.ts`/`store.ts` 避免写冲突） |
| **Slice 5：同屏验收矩阵、E2E 与 Experience Pass** | 补全零假状态自动化测试；生成 13 场景 × 280/320/380px（含宽屏卡片网格验证）× 明/暗三联图与 P-1..P-8 实测表；交付维护者真机 Experience Pass | `packages/flowdeck/tests/**` | Slice 1..4 |

---

## 7. CI 门禁与零假状态自动化测试用例

### 7.1 新增 4 条构建门禁（`packages/flowdeck/scripts/lib/gates.mjs`）
1. **未定义令牌门禁**：扫描 `panel.css` 中所有 `var(--fd-…)`，每个名称必须在同一样式表内有定义（防 `FD-R06` 复发）。
2. **宿主变量必消费门禁**：从 6 个扩至 10 个（补齐 4 个前景变量）。
3. **语义对比度门禁**：按 WCAG 2.1 公式自动计算五组语义文字色在 `--orca-secondary`（明 `#f5f5f5` / 暗 `#262626`）上的对比度，全部 `>= 4.5:1`。
4. **台架令牌单真源门禁**：`verify-panel.mjs` 与验收脚本必须引用同一 `host-tokens.mjs` 夹具（标注实测 Orca 版本），禁止内联硬编码。

### 7.2 零假状态与动线自动化测试必测清单
- **导航栈（#138）**：`#A → #B → #C → #D` 达上限 3 替换栈顶并提示；`#A → #B → #A` 截断去重；详情进入 ConfirmDispatch 取消后回详情；切 Tab/工作区清栈。
- **零假状态派发（#138）**：`quickDispatch`/`submitConfirmDispatch` 在 RPC 返回前不写本地运行态；`submitDemand` 建票失败留表单、建票成功派发失败显「已创建未派发」常驻横幅；`submitConfirmDispatch` 透传 `agentOverride`；找不到草稿工单不发 RPC；`launchMapCoordinator` 无离线假运行；全关闭/已归档地图禁用编排入口。
- **Preset 持久化（#138）**：保存等待 RPC 返回；RPC 失败回滚本地值并弹 danger；切换工作区/焦点变化重读目标工作区预设；全清空删键。
- **WorkRoute 同步与接管（#139）**：迟到旧范围响应被丢弃（S2）；切范围旧条目立即归零（S3）；不匹配 `scope` 的推送被忽略，旧 Worker 无 `scope` 兼容；面板与状态栏对含真实 Worker 的 Run 计算出相同 `totalAttention`；`steer` 返回 `sent` 后 Gate 仍为待裁决；`resume` 返回 `unresumable` 不报已恢复；`dismiss` 对在办记录不可用且失败保留记录；CLI 外部发起 Run 15s 内可见；Terminal 四态反馈与 Chat 固定他仓提示。

---

## 8. 同屏验收矩阵（Side-by-side Acceptance Matrix）与 Experience Pass 清单

### 8.1 同屏验收矩阵
- **覆盖维度**：13 场景（`board`、`map`、`map-archived`、`map-closed`、`detail`、`confirm`、`demand`、`workroute`、`wr-empty`、`empty`、`error`、`loading`、`pinned`）× 3 宽度（`280 / 320 / 380px`）× 2 主题（明 / 暗）= **78 格**，每格输出「贴合前 | 改后 | 宿主参照」三联图；另加宽屏（`>= 720px`）抽检卡片网格多列排布与同行底栏对齐。
- **自动化硬指标（P-2..P-5 & P-8）**：
  - 横向溢出 `0px`（含 `.pills/.meta/.toolbar` 与分段项 `scrollWidth <= clientWidth`）；
  - 最小字号 `>= 12px`，最小控件高 `>= 24px`（分段段高 `22px` 属例外 6）；
  - 最低文本对比度 `>= 4.5:1`；
  - `P-2`：280px 标题 `<= 2` 行，380px 首张票卡距内容区顶部显著低于贴合前（原型实测 `34px` vs `70px`）；
  - `P-3`：`FD-SC8` 元信息单行不折行，异常胶囊 `<= 2` 枚；
  - `P-4`：`FD-SC2` 代码块与长链接零横向滚动；
  - `P-5`：骨架屏到内容首块顶部垂直位移 `=== 0px`；
  - `P-8`：280px 看板三段无折行、无省略号截断。

### 8.2 维护者真机 Experience Pass 清单
1. 在真实 Orca 宿主右侧栏（280 / 320 / 380px 及拉宽态，明暗各一遍）打开 Board / Map / WorkRoute，核验第一眼贴合度、卡片式排布与信息密度。
2. 实跑一次完整高频流：`Board 建需求 → 查看详情 → 点依赖进二级详情 → 返回 → 确认派发改 Agent → 留在原处 → 去运行态接管（Terminal & Chat）→ 停机二次确认`。
3. 在固定工作区 A 时切换宿主到 B，验证 WorkRoute 不被 B 覆盖、取消固定后无 A 残留。
4. 触发一次失败分支（断网或冷却），确认无假成功、错误清晰且可重试。

---

## 9. 维护者签字定稿记录（HOLD → PASS）

2026-12-22 维护者已完成审阅并放行（**PASS**）：
1. **卡片式布局拍板**：Map V2 子票墙（及工单视图）**不做扁平列表式，采用独立卡片式 + 响应式卡片网格**（窄侧栏单列独立卡片、宽面板多列卡片墙，已同步更新原型与第 4.2 / 第 6 节）。
2. **全部默认裁决确认生效**：
   - `#138` 三项：NewDemand 仅做「创建并派发」两步串行；Workspace Dispatch Preset 走专用面板 Worker RPC；详情链返回栈深上限取 `3`（同票截断去重）。
   - `#139` 五项：复用 `flowdeck.workroute.changed` 带 `scope` 与编排快照；接受 15s 看门狗上界；Chat 接管打开工作区并定位；Decision Gate `sent` 后显示「待 Coordinator Chat 确认」；逐卡清理不做批量清理。
   - `#140` / `#141` 视觉与窄侧栏细节按原型定稿方案推进（实施期按真机 Experience Pass 微调深色卡片提亮与宿主圆角/输入框细节）。
