# Orca FlowDeck — 窄侧栏合并信息架构与需求自动分配/路由容灾交互原型（Issue `#108`）

> **定位声明**：本目录为 `wayfinder:prototype` 低保真交互验证原型（隶属规划地图 `#105`），用于验证合并后的统一插件 **Orca FlowDeck**（承接 `#107` ADR-0008 与 `#111` ADR-0009）在 Orca **280px–380px 窄侧栏（深浅双色）** 下的信息架构与核心交互流，**不包含也不修改任何生产代码、`GLOSSARY.md` 或 `docs/adr/`**。
>
> **维护者正式拍板定案（2026-12-20）**：**`Q1=A / Q2=A / Q3=A`**（全部按推荐方案锁定，直接移交 Wave 4 `#106` 统一插件实施规格）。

---

## 1. 快速运行与自动验收

- **离线浏览器直开**（零构建、零外部依赖、无 CDN）：
  直接打开 [`index.html`](./index.html)，顶部演示控制栏支持一键切换：
  - **宽度预设**：`280px` / `320px` / `380px`
  - **宿主主题**：`Dark` / `Light`（严格消费 Orca `--orca-*` 语义 CSS 变量）
  - **4 组模块场景**：`路由关闭（纯净态）` / `路由开启（正常）` / `冷却避险 + 满并发溢出 + 切备用` / `角色名录开启态`
- **无头 Chrome CDP 全矩阵自动验收**（零 npm 依赖，Node 24+ + 本机 Google Chrome）：
  ```bash
  node docs/prototype/unified-narrow-pane/verify.mjs
  ```
  自动校验 **3 宽度（280/320/380px）× 2 主题（Dark/Light）× 4 场景 × 3 主页签 + 4 关键子视图 + 2 轻浮层 = 114 格布局矩阵**（零横向溢出、零子元素右越界、零控制台/页面报错）以及 3 组端到端交互流断言。

---

## 2. 核心窄侧栏信息架构（IA）设计方案

针对合并后同时承载「工单/地图/WorkRoute」「三轨自动路由与 4 跳备用链」「跨工作区并发水位与双粒度冷却」「角色名录」与「单总开关 `modules.smartRouting`」五大能力，本原型提出并验证了以下 4 项核心落位决策：

### 2.1 一级导航壳层：恒定 3 Tab 工作台 + 环境与设置 3/4 分区自适应（Recommended）

- **顶栏恒定 4 件（36px）**：`[工作区切换(状态点/锁)]` + `[本仓派发预设/智能路由胶囊]` + `[快捷技能浮层 ✨]` + `[环境与设置 ⚙(优先级状态点)]`。
  - `modules.smartRouting === false` 时，胶囊仅显示生效单 Agent（如 `claude`）；
  - `modules.smartRouting === true` 时，胶囊显示状态点 + `智能路由`（`≤295px` 自动收窄为 `Auto`），点击展开 `WorkspaceDispatchPresetPopover`，支持**单仓独立开关 Smart Routing**（ADR-0008 §2.3）。
- **一级工作台 Tab 恒定 3 项（36px）**：`看板` | `地图` | `运行态 [徽章]`。
  - **为什么绝不增设第 4/5 一级 Tab（如独立「路由」或「角色」Tab）？** 在 280px 窄侧栏下，3 Tab 保持每项 ~88px 清晰点击区且 100% 沿袭 Deck v0.3 的日常工作流肌肉记忆；路由策略与角色名录属配置与按需检视面，不应长期挤占高频工作台空间。
- **「环境与设置」次级全页视图自适应分段**：
  - `modules.smartRouting === false`（纯净态）：精确 **3 分区**（`环境 | 技能 | 设置`），彻底隐藏所有路由、冷却、并发与角色名录元素；
  - `modules.smartRouting === true`（开启态）：平滑扩展为 **4 分区**（`环境 | 路由 | 技能 | 设置`），2 字中文标签在 280px 宽度下 4×62px 零溢出。
  - **无损切换**：在「设置」或「路由」中开关 `modules.smartRouting` 不删除任何已配置的轨道、备用链、并发上限、角色源或 `cooldowns.json`。

### 2.2 并发水位、双粒度冷却与两步防误触熔断/恢复的双落位分工（Recommended）

| 落位层次 | 承载位置 | 承担职责 | 窄栏设计要点 |
| --- | --- | --- | --- |
| **L1 宿主状态栏** | 底部 2 项状态栏 `flowdeck-work` + `flowdeck-env` | 全天候 P0 告警与一键直达 | 严格执行 ADR-0009 `Q5=A`：`P0a (Pending Gate) > P0b (Active Cooldown)`，双告警并存时 tooltip 并列披露计数；裁决清零后瞬降 P0b 并点击直达 `routing#cooldowns`；`smartRouting === false` 时静默隐藏冷却分支 |
| **L2 运行态态势条** | `运行态 (WorkRoute)` 顶部折叠条 | 排障现场随手看水位 + 立即熔断/恢复 | 默认单行紧凑显示 `冷却 N · 并发 X/Y` + `熔断/水位` 展开钮，不挤压下方 4 档单流（Gate/阻塞/活跃/编排）；展开即见 `working+starting/cap` 进度条、`waiting (不计入)`、`omittedHostIds (零 WSL 唤醒)`、双粒度实时倒计时、`立即恢复` 与 **2 步防误触熔断确认表** |
| **L3 策略与配置全页** | `环境与设置 → 路由` | 全量配置与长效治理 | 承载 `modules.smartRouting` 总开关、`智能推荐三轨`、1 行折叠 `Q3=B` 保真说明、完整水位与冷却管理（`routing#cooldowns` 锚点）、三轨摘要+原地 4 跳编辑、并发上限/溢出策略及角色名录 |

### 2.3 需求自动分配（单票 Path B）与 Map 一键编排（Path A）交互闭环

1. **需求提交 / 单票派发（`NewDemandView` & `Board` & `ConfirmDispatchView`）**：
   - **0-Token 实时预判**：输入标题/正文实时展示 3 级确定性分轨结果（Tier 1 标签 / Tier 2 关键词 / Tier 3 默认）、**无门槛 Top-1 角色匹配（`Q1=B`）** 与 4 跳备用链实时健康胶囊（`就绪` / `整 Agent 冷却` / `单模型冷却` / `满并发溢出`）。
   - **碰撞避险（`Q2=A`）**：若当前 Git 工作区已有另一活跃 `working` 工单（如 `#109`），单票派发卡片与新建需求预览自动标出 **WT 避撞** 并升格为独立 **Ticket Worktree**。
   - **手动覆盖与诚实披露**：Confirm Dispatch 顶部嵌入可点击的 4 跳候选快选卡（`bypassAutoFailover: true`，全界面零 `T1/T2/T3a` 内部代号）；自动切备用时展示黄色诚实披露横幅（标明 `原 Agent → 新 Agent` 与原因）并触发 1 条节流提醒；全冷却硬拦截（`degraded_all_cooled` 严禁盲派）与 `uncertain` 红态硬停（禁止切备用、禁止写冷却）均以高对比 `Callout` 显式阻断。
2. **Map 一键自动分配编排（`MapOrchestrationView`）**：
   - 顶部高亮展示 Worker 确定性预计算降本证据：**`0 路由 MCP 往返`**、**`领队载荷 34.9k → 4.9k 字 (-85.9%)`**、约省 `~8.5k tok`，并说明离线落盘 `specs/*.md` + `plan.json` + `coordinator-pack.md`（仅内联 `retry-1` + 3 次熔断人工硬门控 `Q3=A`）。
   - 若 Coordinator 领队 `balanced` 主跳不可用，顶部显式给出 **`Q4=A` 领队自动避险披露**（如 `claude → dsh`）。
   - 拓扑波次（波次 1/2/3）纵向堆叠适配 280px 窄宽，逐票标出轨道、Top-1 角色、生效跳（含 `备1/备3` 标）、**写冲突自动升格 Ticket Worktree**（如 `#112` 与 `#113` 共享 `plugins/flowdeck/src/orca-compat/`）、**冷却避险/满并发溢出边**、**只读清单 ≤80 文件**（`#114`），并允许逐票下拉手动覆盖后一键 `启动编排领队`。

### 2.4 角色名录（Role Roster）落位（对齐 `#107 Q2=C` + `#111 Q1=B`）

- 遵循 `#107` 维护者已拍板的 **`Q2=C` 单开关原则**：不引入独立的第二套布尔开关 `modules.roleRoster`，由 `modules.smartRouting` 统一启停。
- 遵循 `#111` **`Q1=B` 无门槛 Top-1 匹配原则**：开启 Smart Routing 后内置 3 角色（`architect` / `researcher` / `implementer`）静默生效；外部角色包（如 `agency-agents`）与搜索/改轨管理收纳在 `环境与设置 → 路由` 底部**按需折叠卡**（附顶部快捷直达锚点），并在新建需求/确认派发中提供单行下拉切换，确保日常看板零噪音、且角色正文严格限制在 Worker 离线规格内（`≤3 KiB/Worker`，领队 `0 B`）。

---

## 3. 视图状态矩阵

| 预设状态 | `smartRouting` | 一级 Tab | 环境与设置分区 | 看板 / 运行态差异 | `flowdeck-work` 状态栏 |
| --- | :---: | :---: | :---: | --- | --- |
| **`pure_off`（路由关闭·纯净态）** | `false` | `看板 \| 地图 \| 运行态` | `环境 \| 技能 \| 设置` (3) | 零轨道/角色/冷却/水位元素，纯单 Agent 工作流 | `P2 运行中(1)`（忽略冷却分支） |
| **`routing_normal`（路由开启·正常）** | `true` | `看板 \| 地图 \| 运行态` | `环境 \| 路由 \| 技能 \| 设置` (4) | 看板展示轻量轨道/角色/Agent 胶囊；运行态顶部单行折叠态势条 | `P2 编排中(1) · 活跃 1` |
| **`failover_spillover`（冷却避险+满并发+切备用）** | `true` | `看板 \| 地图 \| 运行态` | `环境 \| 路由 \| 技能 \| 设置` (4) | 展开双粒度冷却倒计时与满载水位条；展示诚实切备用横幅、Pending Gate、`Q2=A` WT 避撞与 `Q4=A` 领队避险 | `P0a 待裁决(1)`（裁决后瞬降 `P0b 冷却中(2)`） |
| **`role_roster_open`（角色名录开启态）** | `true` | `看板 \| 地图 \| 运行态` | `环境 \| 路由 \| 技能 \| 设置` (4) | 自动定位至 `路由 → 角色名录` 展开态，挂载 `agency-agents` + 工作区覆写角色，支持关键词搜索与改轨 | `P2 运行中(1)` |

---

## 4. 与 `#107` / `#111` / `#110` 契约映射表

| 上游契约条款 | 本原型验证落点 |
| --- | --- |
| `#107` ADR-0008 `Q1=A`（身份 `Orca FlowDeck`、`FlowDeck` 面板标题、2 项右对齐状态栏） | 模拟宿主窗头 `FlowDeck`、底部 `flowdeck-work` + `flowdeck-env`、`.flowdeck-skills.json` |
| `#107` ADR-0008 `Q2=C`（单开关 `modules.smartRouting`、关闭无损退化、本仓覆盖） | 顶栏预设浮层单仓开关、设置/路由总开关、关闭态 3 分区纯净退化 |
| `#107` ADR-0008 `Q3=A`（4 项宿主设置 + `config.json` 统一真源 + 5 级解析优先级） | 设置页区分 `config.json` 与 4 项只读宿主设置；右侧透视台实时显示 5 级解析链 |
| `#107` ADR-0008 `Q4=A`（非阻断旧插件共存横幅与卸载命令） | `failover_spillover` 场景看板顶部可关闭共存横幅 + `环境` 页卸载命令 |
| `#111` ADR-0009 `Q1=B`（0-Token 3 级分轨 + 无门槛 BM25F Top-1 + 0 分兜底角色） | `FlowDeckLogic.classifyTrack` & `matchRolePersona`、新建需求实时预判 |
| `#111` ADR-0009 `Q2=A`（单票 Path B 零领队开销 + 本仓活跃碰撞自动升格 Ticket Worktree） | 看板/新建需求 `WT 避撞` 徽标与 `Callout`（检测到 `#109` 运行中自动升格 `new-child`） |
| `#111` ADR-0009 `Q3=A`（`coordinator-pack.md` 仅内联 `retry-1` + 3 次熔断人工硬门控） | `MapOrchestrationView` 预计算摘要、波次卡 `retry-1` 标注与 `Pending Gate` 裁决卡 |
| `#111` ADR-0009 `Q4=A`（Coordinator 走 `balanced` 备用链自动容灾与诚实披露） | `MapOrchestrationView` 领队避险横幅 + 启动后 WorkRoute 诚实披露 |
| `#111` ADR-0009 `Q5=A`（`P0a Gate > P0b Cooldown` 决胜 + 被动冷却静默不弹重复窗） | `flowdeck-work` P0a→P0b 降级闭环、tooltip 双计数披露、点击精准锚定 |
| `#110` 实测基线（`34.9k → 4.9k 字` / `-85.9%` / `0 路由 MCP` / `relayed-wsl:` 防护） | `MapOrchestrationView` 降本指标卡 + 并发水位 `omittedHostIds: relayed-wsl:Ubuntu` 披露 |

---

## 5. 280–380px 深浅双色自检证据

通过本机 Node `v24.16.0` + 无头 Google Chrome CDP 执行 `node docs/prototype/unified-narrow-pane/verify.mjs` 实测结果：

- **布局矩阵全绿**：**114 / 114** 检查格（`280px / 320px / 380px` × `Dark / Light` × 4 场景 × 3 主页签 + 4 关键子视图 + 2 轻浮层），**`overflowFailures: 0`**（`main.scrollWidth <= main.clientWidth + 1` 且无任意可见子元素右缘越出面板 >2px）。
- **零运行异常**：**`consoleErrors: 0`**、**`pageErrors: 0`**。
- **合规文案门禁**：Confirm Dispatch 与全面板零 `T1/T2/T3a` 内部传输代号，图标均采用内联 Lucide 24-grid SVG（零禁用字符字形）。
- **视觉人工核查**：导出 6 组 2× 截图至临时目录（未入仓）逐张人工审阅，已修复波次头窄宽折行与长角色键下拉轻微裁切。

---

## 6. 文件清单

- [`index.html`](./index.html) — 离线静态入口
- [`styles.css`](./styles.css) — Orca `--orca-*` 深浅双色变量与 `@container fd-pane` 280–380px 响应式样式
- [`app.js`](./app.js) — 纯净可移植领域逻辑（`FlowDeckLogic`）+ 窄侧栏交互壳层 + 右侧契约透视台
- [`verify.mjs`](./verify.mjs) — 零依赖无头 Chrome CDP 114 格矩阵与 3 组场景端到端验收脚本
- [`README.md`](./README.md) — 本架构决策、状态矩阵、契约映射与验收证据说明
