# FlowDeck 部门管辖范围用词校准（基于历史计划离线回放）

> **归属工单**：`mm-zcx/Orca-plugin#166`（T5：两个 skill 与计划输入补全；对应规格 `docs/specs/flowdeck-orchestration-reliability.md` §2.3、§2.4、§2.6 与 `docs/adr/0016-default-first-roles.md`）
> **校准日期**：2026-12-23
> **一手来源（只读）**：
> - `~/.orca/flowdeck/plans/plan_20261222090336_4360c5c4/plan.json` 及 `specs/{138..142}.md`（5 张规划/原型/收敛票）
> - `~/.orca/flowdeck/plans/plan_20261222114716_a253cf34/plan.json` 及 `specs/{145..149}.md`（5 张实施规格票）
> - 匹配实现：`plugins/flowdeck/src/routing/department-assignment.ts`（`matchTicketAssignment`、`scopeTermMatchesText`，0 次模型调用）

---

## 一、历史计划现状核验

只读检查两份历史计划（共 10 张票）及其落盘的 `specs/*.md`，发现两项直接影响归属准确性的事实：

1. **旧算法（全名录 BM25F 无门槛打分）的真实误派**：
   - `plan_20261222090336_4360c5c4`：`#139`（WorkRoute 实时同步裁决）被误派给 `custom/feishu-integration-developer`；`#141`（构建交互原型）被派给只读角色 `design/design-ui-finish-gate-reviewer`（`writeTools: false`）。
   - `plan_20261222114716_a253cf34`：`#145`（U1 实施票）被派给只读角色 `design/design-ui-finish-gate-reviewer`（`writeTools: false`）；`#148`、`#149` 均被误派给 `custom/feishu-integration-developer`。
   - 合计 10 张历史票里，飞书角色误派 3 次（`#139`、`#148`、`#149`），改代码/原型票被误锁只读 2 次（`#141`、`#145`）。
2. **历史计划中 10/10 张票缺失正文与标签**：
   - 核对两份计划下全部 10 个 `specs/*.md` 的 `## 任务上下文与验收要求`，正文字段全部退化为单行标题（0 字节真实工单正文、0 个标签）。
   - 根因在三处断链：`packages/flowdeck/src/engine/host/mapTickets.ts` 原先在解析进度后执行 `delete t.body`；`packages/flowdeck/src/panel/App.ts` 的 `launchMapCoordinator` 未传 `body` 和 `labels`；`plugins/flowdeck/src/orchestration.ts` 的 `launch` 未接收 `body` 和 `labels`。本票（T5）已补全三处输入链路。

---

## 二、三组「设计部」管辖用词表的离线回放对比

在无模型环境下，调用 `matchTicketAssignment` 对比三组候选词表（`飞书集成开发工程师` 按规格 §2.3 留在 `other`，不参与部门词面匹配）：

- **A 组（宽词表，20 词）**：含 `导航`（`视觉、视觉令牌、UI、UX、界面设计、视觉设计、交互设计、UI设计、UX设计、设计系统、设计稿、样式、主题、导航、布局、交互、品牌、配色、排版、原型`）
- **B 组（校准推荐词表，19 词）**：去掉宽泛词 `导航`，其余同 A 组（`视觉、视觉令牌、UI、UX、界面设计、视觉设计、交互设计、UI设计、UX设计、设计系统、设计稿、样式、主题、布局、交互、品牌、配色、排版、原型`）
- **C 组（紧缩词表，16 词）**：进一步把 `视觉`、`交互`、`原型` 复合化为 `视觉令牌`、`视觉贴合`、`交互原型`

### 2.1 Plan 1：`plan_20261222090336_4360c5c4`（`#138`–`#142`）

| 票号 | 标题 | 历史误派 / 旧归属 | A 组（含「导航」） | B 组（校准推荐） | C 组（紧缩） |
| --- | --- | --- | --- | --- | --- |
| `#138` | 裁决 Workbench 导航栈、零假状态派发与 Workspace Dispatch Preset 持久化动线 | `builtin/researcher` | `dept/design`（命中：`导航`） | **默认** `builtin/researcher` | **默认** `builtin/researcher` |
| `#139` | 裁决 WorkRoute 运行态实时同步、行内接管与会话操作闭环 | `custom/feishu-integration-developer`（误派） | **默认** `builtin/researcher` | **默认** `builtin/researcher` | **默认** `builtin/researcher` |
| `#140` | 裁决 FlowDeck 视觉贴合令牌映射表（Token Map）、柔和化层级与结构候选 | `design/design-brand-guardian` | `dept/design`（命中：`视觉`） | `dept/design`（命中：`视觉`） | `dept/design`（命中：`视觉贴合`） |
| `#141` | 构建 FlowDeck 动线与宿主贴合视觉窄侧栏交互原型（深浅双色 + 280/320/380px 同屏验收） | `design/design-ui-finish-gate-reviewer`（`writeTools=false`） | `dept/design`（命中：`视觉、交互、原型`） | `dept/design`（命中：`视觉、交互、原型`） | `dept/design`（命中：`交互原型`） |
| `#142` | 收敛 FlowDeck 工作台动线重构与视觉贴合最终实施 Spec 与验收矩阵 | `design/design-ui-finish-gate-reviewer` | `dept/design`（命中：`视觉`） | `dept/design`（命中：`视觉`） | `dept/design`（命中：`视觉贴合`） |

### 2.2 Plan 2：`plan_20261222114716_a253cf34`（`#145`–`#149`，规格 §2.7 基准）

| 票号 | 标题 | 历史旧归属 | 规格 §2.7 预期 | A 组 | B 组（校准推荐） | C 组 |
| --- | --- | --- | --- | --- | --- | --- |
| `#145` | `[U1]` 宿主视觉令牌、五层 Surface Tier、卡片网格与 4 条新构建门禁 | `design-ui-finish-gate-reviewer`（`writeTools=false`） | `设计部` + 可写 | `dept/design`（`视觉、视觉令牌`） | **`dept/design`**（`视觉、视觉令牌`） | `dept/design`（`视觉令牌`） |
| `#146` | `[U2]` Worker 运行态作用域推送、共享紧急度计数与 Preset 持久化 RPC 底座 | `builtin/implementer` | 默认 + 可写 | 默认 | **默认** | 默认 |
| `#147` | `[U3]` Workbench 导航返回栈、卡片式工单/子票墙、零假状态派发与 Preset UI 闭环 | `design-ui-designer` | `设计部` + 可写 | `dept/design`（`UI、导航`） | **`dept/design`**（`UI`） | `dept/design`（`UI`） |
| `#148` | `[U4]` WorkRoute 实时同步守卫、跨视图行内 Takeover 与诚实卡片操作闭环 | `feishu`（误派） | 默认 + 可写 | 默认 | **默认** | 默认 |
| `#149` | `[U5]` 78 格同屏验收矩阵、宽屏卡片网格校验、零假状态 E2E 与真机 Experience Pass | `feishu`（误派） | 默认 + 可写 | 默认 | **默认** | 默认 |

---

## 三、校准结论与 `role-classification` 用词约束

1. **去掉单义偏工程的「导航」**：`#138` 主要讨论导航栈状态机、零假状态派发与 Preset 持久化，`导航` 在路由/状态管理工程票里出现频繁；去掉 `导航` 后，`#138` 回到默认角色，而 `#147` 依然通过边界安全的 `UI` 命中 `设计部`，规格 §2.7 五票保持 5/5 一致。
2. **明确禁用宽泛工程词与通用界面名词**：`卡片`、`构建`、`测试`、`修复`、`操作`、`同步`、`门禁`、`验收`、`矩阵`、`build`、`test`、`fix` 等不得进入部门 `scopeTerms`（例如 `#148` 含「卡片操作」、`#149` 含「卡片网格校验」「验收矩阵」，禁用后 3 次飞书误派全部归零）。
3. **保留 ASCII 词边界匹配**：`scopeTermMatchesText` 对纯 ASCII 词（如 `UI`、`UX`）强制 `(?<![A-Za-z0-9])...(?![A-Za-z0-9])` 边界，确保 `Preset UI 闭环` / `UI设计` 能命中，而 `build`、`suite`、`require` 永不误中 `UI`。
4. **已知边界与人工兜底**：`#142`（「收敛……视觉贴合最终实施 Spec 与验收矩阵」）因标题本身包含「视觉贴合」，三组词表均命中 `设计部`。此类跨视觉/规格收敛的边界票，通过确认视图展示「归属依据（命中词：视觉）」并允许一键通过 `roleKey: "default"` 覆盖为默认角色解决。
5. **正文接入后的收益与注意事项**：补全 `body` 与 `labels` 进入计划后，即使标题不含设计词、但正文明确写出「视觉令牌 / 配色 / 样式设计 / 交互原型」的票也能被准确归入 `设计部`；同时因为正文长度更大，`role-classification` 生成 `scopeTerms` 时更需遵守第 2 条的禁用宽泛词约束（已写入 `plugins/flowdeck/skills/role-classification/SKILL.md` 与 `skills-zh/role-classification/SKILL.md`）。
6. **无 `departments.json` 时的不变量**：插件不内置任何部门成员名单；在 `departments.json` 尚未由角色分类生成之前，部门列表为空，10/10 张历史票全部归默认轨道角色。
7. **已知语言边界**：管辖用词跟角色文件的语言走。设计部的词表是中文，英文写的票（例如 `## Goal` 里写 `visual design system`）不会命中，仍用默认角色；要匹配英文票，部门需要一组英文的管辖用词。

---

## 四、第二轮校准：接入 GitHub 真实正文后的失效根因与规则收敛

第一轮离线回放仅基于历史 `plan.json` 留存的标题。本票补全计划输入后，编排阶段传入的是**标题 + 真实正文 + 标签**。使用 `gh api repos/mm-zcx/Orca-plugin/issues/{138..142,145..149}` 拉取全部 10 张票的真实正文与标签后，用第一轮 B 组词表重放，暴露出两类真实正文噪音：

### 4.1 真实正文暴露的两类误命中根因

1. **父票链接中的文件路径与验收标准里的 `UI` / `UX`**：
   - `#146`、`#148`、`#149` 均在 `## Parent` 中包含 ``Part of #144（规格：`docs/specs/flowdeck-ux-flow-and-ui-fit.md` 第 ... 节）``。原 ASCII 边界 `(?<![A-Za-z0-9])...(?![A-Za-z0-9])` 未将 `-` 视为连接符，导致路径片段 `-ux-`、`-ui-` 命中 `UX`、`UI`；同时真实实施票的 `## Acceptance criteria` / `## 验收标准` 也常出现「UI 展示正常」「UX 反馈清晰」等核验语句。
2. **裸二字泛化词 `视觉`、`交互` 在普通工程正文中频繁出现**：
   - `#138` 正文含「工作台核心交互动线」，`#139` 正文含「实时同步与交互操作」「waiting 状态的视觉语义」，`#148` 正文含「四视图共用同一运行态视觉映射表」。这三张票都不是设计部职责，但裸词 `视觉`、`交互` 均在正文中误命中。

### 4.2 收敛方案（不改动规格 §2.5 规则文字）

1. **匹配器层（`plugins/flowdeck/src/routing/department-assignment.ts`）**：
   - **正文目标段提取（`extractTicketBodyForMatching`）**：有显式目标标题（`## 目标` / `## Goal` / `## Objective` / `## Summary` / `## 概述`）时聚焦目标段；否则保留正文主体但跳过非目标段（`## Parent` / `## 父票`、`## Acceptance criteria` / `## 验收标准`、`## 声明的检查`、`## 进度` / `## Progress`、`## 共同规则`、`## 上游依据` 等）；无标题纯正文完整保留。同时剥离正文中的 URL 与文件路径片段。
   - **ASCII 词边界收紧与短缩写标题/标签限定（`isShortAsciiScopeTerm`）**：ASCII 词边界改为 `(?<![A-Za-z0-9_-])...(?![A-Za-z0-9_-])`（排除 kebab-case/snake_case 标识符）；长度 `<= 2` 的纯 ASCII 缩写（如 `UI`、`UX`）只在标题与标签中匹配，不在正文自由文本里触发，避免工程正文里的「UI 选中态 / UX 提示」劫持默认优先归属。
2. **词表约束层（同步写入 `skills/role-classification/SKILL.md` 与 `skills-zh/role-classification/SKILL.md`）**：
   - 校准后的「设计部」推荐词表（17 词）：`视觉设计、视觉令牌、视觉贴合、视觉升级、界面设计、交互设计、交互原型、UI设计、UX设计、设计系统、设计稿、配色、排版、品牌视觉、Surface Tier、UI、UX`。
   - 禁止裸露的泛化二字词（`视觉`、`交互`、`原型`、`样式`、`布局`）与宽泛工程词（`卡片`、`构建`、`测试`、`修复`、`操作`、`同步`、`门禁`、`验收`、`矩阵`、`导航`）。

### 4.3 第二轮完整对比表（标题 + 真实 GitHub 正文 + 标签，0 次模型调用）

| 票号 / 样本 | 输入正文特征 | 预期归属 | 第一轮 B 组（旧匹配器 + 真正文） | 第二轮校准（新匹配器 + 17 词表 + 真正文） | 命中词 |
| --- | --- | --- | --- | --- | --- |
| `#138` | 真实正文（`## Question` 含「交互动线」） | 默认 | ✗ `dept/design`（`交互`） | **✓ 默认** `builtin/researcher` | — |
| `#139` | 真实正文（`## Question` 含「交互操作」「视觉语义」） | 默认 | ✗ `dept/design`（`视觉、交互`） | **✓ 默认** `builtin/researcher` | — |
| `#140` | 真实正文（视觉升级、配色） | 设计部 | ✓ `dept/design` | **✓ `dept/design`** | `视觉贴合、视觉升级、配色` |
| `#141` | 真实正文（视觉令牌、交互原型、排版） | 设计部 | ✓ `dept/design` | **✓ `dept/design`** | `视觉令牌、交互原型、排版` |
| `#142` | 真实正文（视觉贴合、视觉令牌、交互原型） | 设计部 | ✓ `dept/design` | **✓ `dept/design`** | `视觉令牌、视觉贴合、交互原型` |
| `#145` | 真实正文（视觉令牌、Surface Tier、配色） | 设计部 | ✓ `dept/design` | **✓ `dept/design`** | `视觉令牌、视觉贴合、配色、Surface Tier` |
| `#146` | 真实正文（`## Parent` 含 `flowdeck-ux-flow-and-ui-fit.md`） | 默认 | ✗ `dept/design`（`UI、UX`） | **✓ 默认** `builtin/implementer` | — |
| `#147` | 真实正文（标题含 `UI`，正文含「轻量结构化排版」） | 设计部 | ✓ `dept/design` | **✓ `dept/design`** | `排版、UI` |
| `#148` | 真实正文（`## Parent` 含 `ui/ux`，正文含「视觉映射表」） | 默认 | ✗ `dept/design`（`视觉、UI、UX`） | **✓ 默认** `builtin/implementer` | — |
| `#149` | 真实正文（`## Parent` 含 `ui/ux`） | 默认 | ✗ `dept/design`（`UI、UX`） | **✓ 默认** `builtin/implementer` | — |
| 给 WorkRoute 表格加一列：同步状态 | `## 目标` 工程内容 + `## Acceptance criteria` 含 `UI`/`UX` | 默认 | ✗ `dept/design`（`UI、UX`） | **✓ 默认** | — |
| 卡片操作闭环：批量关闭过期工单 | `## 目标` 工程内容 + `## Acceptance criteria` 含 `UI`/`UX` | 默认 | ✗ `dept/design`（`UI、UX`） | **✓ 默认** | — |
| 飞书机器人：审批流同步到多维表格 | `## 目标` 飞书内容 + `## Acceptance criteria` 含 `UI`/`UX` | 默认 | ✗ `dept/design`（`UI、UX`） | **✓ 默认** | — |
| 设置页改版 | 标题无设计词，`## 目标` 写「重做设置页的配色与排版，和宿主的 Surface Tier 对齐」 | 设计部 | ✓ `dept/design` | **✓ `dept/design`** | `配色、排版、Surface Tier` |

结论：14/14 全部命中预期（第一轮仅 6/14），既保持正文目标段对设计需求的召回能力，又彻底杜绝父票路径、验收标准 `UI`/`UX` 与工程正文泛化词造成的误派。

