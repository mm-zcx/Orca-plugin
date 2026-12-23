# FlowDeck 角色按类别匹配调研（借鉴 agency-agents-zh，用 #145–#149 验证）

> **归属工单**：`mm-zcx/Orca-plugin#160`（`wayfinder:research`）；结论供定稿工单 `#153`「定稿 角色类别模型与匹配规则」采用  
> **调研日期**：2026-12-23  
> **一手源码基准**：
> - 本仓 `main` @ `e97d045`：`plugins/flowdeck/src/routing/{classifier,roster-index,prompt-registry,fallback-router,demand-planner}.ts`、`plugins/flowdeck/src/rpc-router.ts`、`plugins/flowdeck/src/orchestration.ts`、`packages/flowdeck/src/panel/App.ts`、`packages/flowdeck/src/panel/domain/routing-preview.ts`、`packages/flowdeck/src/panel/views/{MapOrchestrationView,EnvSettingsView}.ts`
> - 实际规划产物：`~/.orca/flowdeck/plans/plan_20261222114716_a253cf34/plan.json`（`createdAt` 2026-12-22T11:47:16Z，`schemaVersion` 3，5 张票）
> - 参考角色库：`jnMetaCode/agency-agents-zh` @ `4a84e21`（本地克隆 `/tmp/orca-mattpocock-research/agency-agents-zh`）
> - 当前角色名册 13 个：内置 7 + 角色包 `team-agents` 的 `design/` 5 个 + 维护者自导入 `custom/feishu-integration-developer` 1 个

---

## 问题

2026-12-22 五票规划把 #145（实施票）派给只读审查角色，把 #148、#149 派给与票无关的飞书集成角色。维护者问：导入角色时让 AI 协助判断角色属于哪个类别（渐进式披露），后续导入更多角色是否更好；分类借鉴 `agency-agents-zh`。本笔记回答四问：参考库怎样组织角色；离线原型「先按票的类别收窄、再在类别内选」对 #145–#149 是否修好；票的类别怎样在规划时零模型判定；两条硬规则（改代码的票不派只读角色；类别内无明显合适角色时回轨道默认）是否改变结果。

## 核心摘要

1. **参考库的「部门」= 目录名 = 文件名前缀，frontmatter 里没有部门字段**（`scripts/lint-agents.sh:40` 只要求 `name`/`description`/`color`/`emoji`；`scripts/check-counts.mjs:28` 用路径首段推导部门）。它把飞书角色放在 `engineering/engineering-feishu-integration-developer.md`——和 `engineering-senior-developer.md`、`engineering-code-reviewer.md` **同部门**。所以部门级收窄本身挡不住 #148。
2. **今天的匹配是对全名册、零阈值的关键词计分**（`classifier.ts:363-378`、`classifier.ts:409-455`）。飞书角色胜出不是因为它像，而是因为 CJK 二元组「卡片」只在它一家的 `whenToUse` 与 `description` 里出现，idf 冲到约 2.3（`roster-index.ts:389`），一个子句就能压过所有角色；`keySlug` 权重 4.0（`roster-index.ts:10-16`）对「实施」意图没有竞争者。
3. **离线原型（规划器真实输入 = 只有标题 + 依赖）**：类别优先 B 修好 #149（2/5）；加两条硬规则 C 修好 #145、#149（3/5）；再加「领域专名门」S1 后 E 为 **4/5**——**#148 仍错**（去掉飞书后落到 `builtin/writer`，因为「卡片操作闭环」里的「操作」命中「操作指南」）。修 #148 还需要一个「类别内无动词级命中 → 轨道默认」的地板规则。
4. **规划器根本没有拿到票的正文和标签**：多票启动路径 `packages/flowdeck/src/panel/App.ts:1742-1750` 只传 `ticketKey`/`title`/`deps`/可选 `agent`，`orchestration.ts:389-400` 原样映射（`summary` 字段从未被填），而宿主侧 `mapTickets.ts:150-152` 读正文只为算进度随后 `delete t.body`。`KEYWORD_BODY_SLICE_CHARS=1000`（`classifier.ts:13`）在这条路上是死代码。这是与类别无关、必须单独修的输入缺陷。
5. **零模型判定票的类别可行，但只用标题不够**：标签枚举 `MAP_TICKET_LABEL_ENUM`（`packages/flowdeck/src/mcp/tool-schemas.ts:49-54`）只有 wayfinder 四种，仓库里也没有 `type:design` 类标签；标题名词规则对 #147/#149 准、对 #145 误判为 design（标题含「视觉令牌」，实为构建门禁实施）。推荐「显式类别（确认界面可改）> 标签 > 标题规则 > 默认 engineering」，并把票正文接回规划器。

---

## 一、`agency-agents-zh` 怎样组织角色

### 1.1 组织方式

| 维度 | 做法 | 出处 |
| --- | --- | --- |
| 部门 | 一级目录即部门；文件名 `<dept>-<slug>.md` 带部门前缀 | `scripts/check-counts.mjs:28`（`department = 路径首段`）、`engineering/engineering-feishu-integration-developer.md` |
| 数量 | README 称 22 个部门、328 个角色 | `README.md:5` |
| frontmatter | 仅 `name`、`description`、`emoji`、`color`；**无部门、无 whenToUse、无 track** | `scripts/lint-agents.sh:40` `REQUIRED_FRONTMATTER=("name" "description" "color" "emoji")`；`design/design-ui-designer.md:1-6` |
| 目录 | `CATALOG.md` 每部门一个 H2 + 「中文名 / 文件路径」两列表 | `CATALOG.md:47`「设计部 (11)」、`:63`「工程部 (75)」、`:397`「测试部 (10)」 |
| 按类安装 | `scripts/install.sh --category <名>`，可重复传 | `scripts/install.sh:35-38`、`:500`；`README.md:1164-1171` |
| 部门怎么来 | 没有分类学论证；`UPSTREAM-AUDIT.md:30-31` 只记录「随翻译批次新建部门」 | 同左 |

本地统计（`@4a84e21`，`ls */*.md`）：engineering 75、specialized 64、marketing 44、gis 13、security 12、design 11、testing 10、product 6、project-management 7、research 1、integrations 1（只有 `README.md`，不是角色）等。

### 1.2 哪些部门适合软件团队名册，现有角色怎样映射

| FlowDeck 角色（现 `division`） | 参考库对应 | 建议类别 |
| --- | --- | --- |
| `builtin/architect`（builtin） | `engineering/engineering-software-architect.md` | engineering |
| `builtin/debugger`（builtin） | `engineering/engineering-incident-response-commander.md`（最近） | engineering |
| `builtin/implementer`（builtin） | `engineering/engineering-senior-developer.md` / `engineering-rapid-prototyper.md` | engineering |
| `builtin/reviewer`（builtin） | `engineering/engineering-code-reviewer.md` | engineering |
| `builtin/writer`（builtin） | `engineering/engineering-technical-writer.md` | engineering |
| `builtin/tester`（builtin） | `testing/testing-test-automation-engineer.md`（验收可配 `testing-reality-checker.md`） | testing |
| `builtin/researcher`（builtin） | `research/research-synthesist.md` | research |
| `custom/feishu-integration-developer`（custom） | `engineering/engineering-feishu-integration-developer.md`（同部门！） | engineering |
| `design/design-*` × 5（design） | `design/design-*` 同名 5 个 | design |

软件团队真正用得上的部门只有 **engineering、design、testing、research** 四个（外加可选的 product、project-management）；marketing、sales、gis、healthcare 等对本仓无意义，不建议照搬 22 个。

### 1.3 风险：部门级收窄挡不住 #148

参考库自己就把飞书角色放在 engineering，和 senior-developer 同部门。原型验证（`/tmp/fd-role-category/feishu-discriminators.out` S3）：把飞书移出 engineering 后 #148 落到 `builtin/writer 0.313`，仍不是 implementer。所以「类别」要配两条互补规则才有用：**(a)** 集成/平台专名角色只有票面出现该专名才可入选；**(b)** 类别内没有动词级命中（实现/交付/重构/测试…）就回轨道默认。

---

## 二、离线原型

### 2.1 输入与脚本

- 脚本（全部在 `/tmp/fd-role-category/`，直接 import 本仓 `plugins/flowdeck/src/routing/index.ts`，无模型调用）：
  - `faithful-repro-req.mts` → `faithful-repro-req.out`：复现规划器真实选择（标题 + 依赖），5/5 与 `plan.json` 一致。
  - `category-first.mts` → `category-first.out`：策略 A/B/C/D 四列 + 每票各类别内的得分表。
  - `final-matrix.mts` → `final-matrix.out`：策略 B/C/E，分别在「规划器输入（无正文）」与「带需求正文」两种输入上跑。
  - `feishu-discriminators.mts` → `feishu-discriminators.out`：三种额外信号 S1/S2/S3 的判别力。
  - `why-feishu.mts`、`why-clause-dominates.mts`、`probe-148-terms.mts`：逐子句拆解飞书为何得分。
  - `roster-fields.txt`：13 个成员的 `track`/`writeTools`/`implementation`/`layer`/`division`。
- 输入：`/tmp/fd-role-category/{145..149}.title`、`.reqbody`（`gh issue view` 正文，截掉 `## 进度` 之后的 Worker 汇报，只保留需求文本；五票正文结构一致：`## Parent` / `## What to build` / `## Acceptance criteria`）、`.body`（含汇报的当前正文）。
- 规划器真实选择：`/tmp/fd-role-category/plan-json-fields.txt`（`plan.json` `tasks[]` 的 `roleKey`/`track`/`writeTools`/`roleMatchSource`/`trackSource`）。
- 类别规则（仅标题，首条命中为准）：testing = `/E2E|验收|测试|校验|QA|回归|Experience Pass|矩阵/`；design = `/视觉|令牌|Token|Surface|样式|UX|布局|导航|交互|设计/`；research = `/调研|研究|取证|摸清/`；engineering 兜底。
- 硬规则：G1 = 命中 `writeTools=false` 的角色时改派轨道默认（`classifier.ts:17-21`：deep→architect、balanced→researcher、execution→implementer）；G2 = 类别内最高分 ≤ 0 或落入类别外默认角色时回轨道默认；S1 = 角色 `key`/`name` 含 `/飞书|feishu|lark|钉钉|微信|wechat|slack|discord|telegram/i` 而票面（标题+正文）不含，则排除。

### 2.2 结果（规划器真实输入：标题 + 依赖，无正文）

| # | 规划器选择（track/source） | 意图类别 | 标题→类别 | A 今天 | B 类别优先 | C B+G1+G2 | E C+S1 | 修好 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 145 | `design/design-ui-finish-gate-reviewer`（execution/keyword，0.921，writeTools=false） | 实施 | design（「视觉」） | ✗ | ✗ finish-gate-reviewer | ✓ implementer（G1） | ✓ implementer | 是 |
| 146 | `builtin/implementer`（balanced/context_default） | 实施 | engineering（「Worker」） | ✓ | ✓ | ✓ | ✓ | 是 |
| 147 | `design/design-ui-designer`（execution/context_default） | 设计 | design（「导航」） | ✓ | ✓ | ✓ | ✓ | 是 |
| 148 | `custom/feishu-integration-developer`（execution/context_default，2.047） | 实施 | engineering（「同步」） | ✗ | ✗ feishu | ✗ feishu | **✗ writer** | **否** |
| 149 | `custom/feishu-integration-developer`（execution/context_default，1.365） | 测试 | testing（「验收」） | ✗ | ✓ tester | ✓ tester | ✓ tester | 是 |

- A 2/5；B 3/5（修 #149）；C 4/5（+修 #145）；E 4/5（与 C 同，S1 只改变 #148 的错法：feishu → writer）。
- **#148 为什么仍错**：标题子句「与诚实卡片操作闭环」被切成二元组（`why-clause-dominates.out`：与诚 诚实 实卡 卡片 片操 操作 作闭 闭环）；飞书靠「卡片」拿 3.384，去掉飞书后 `builtin/writer` 靠 description「操作指南」里的「操作」拿 0.259，`builtin/implementer` 得 0（其 `whenToUse` 没有任何二元组命中）。G2 按原型实现（最高分 > 0）不触发。要修需要**地板**（如类别内最高分 < 0.3 或前二名比值）或**动词门**（类别内无角色 `whenToUse` 的动词命中「实现/交付/重构/测试」→ 轨道默认）。
- **带需求正文时反而更差**（`final-matrix.out` 第二表，E 只有 2/5）：#145 → `design-ui-designer`（正文「令牌」「卡片网格」命中设计 `whenToUse`），#147 → G1(ux-architect)→implementer ✗，#148 → G1(debugger)→researcher ✗。正文里「卡片」出现更多（#148「诚实卡片操作」、#147「卡片式」）。结论：**类别 + 硬规则不能替代「角色需在票的类别内」这条约束，正文接入后类别规则必须改为看正文，而不只看标题**。

### 2.3 飞书胜出的机制（一手数据）

- 飞书角色只有 `whenToUse` 与 `description` 各命中一个 token「卡片」（`why-clause-dominates.out`），但 13 个成员里仅它一家含「卡片」→ `idf = log(1 + (13 − 1 + 0.5)/1.5) ≈ 2.3`（`roster-index.ts:389`）。
- `coverageRatio = 命中子句数/总子句`（`roster-index.ts:525`，#148 为 1/6）只能乘性打折，抵不过 idf 峰值。
- `FIELD_WEIGHTS` `{keySlug 4.0, name 3.5, division 2.0, whenToUse 1.8, description 1.2}`（`roster-index.ts:10-16`）：`feishu-integration-developer` 的 slug token 对其他角色没有竞争，标题一旦带 developer/integration 类英文就独得 4.0 权重。
- `search()` 已支持 `options.division` 过滤（`roster-index.ts:421`、`:433`），`flowdeck.roster.search` RPC 也暴露了 `division` 参数（`rpc-router.ts:1915-1921`），但 `matchDemandRole` 从不传（`classifier.ts:413-416`）——**类别收窄在索引层已有现成钩子**。

---

## 三、规划时怎样零模型判定票的类别；AI 协助放在导入的哪一步

### 3.1 票的类别（按优先级）

1. **显式类别**：确认界面（`MapOrchestrationView.ts`）每票可改类别，随 `flowdeck.orchestration.launch` 传 `OrchestrationTicketNode`（`orca-types.ts:1655-1664` 已有 `track`/`roleKey`/`summary` 字段，可加 `category`，或复用 `track`）。现在 `store.ts:238` 的 `overrides` 类型已含 `track?`/`roleKey?`，但界面只写 `agent`（`MapOrchestrationView.ts:206-216`），`App.ts:1743` 也只回传 `agent`——这是零成本的接入点。
2. **标签**：`classifyDemandTrack` 已有标签分层（`classifier.ts:216-229`，deep > balanced > execution），同机制可加类别标签。但现状：仓库标签只有 workflow 态（`ready-for-agent` 68 次、`wayfinder:*` 共 87 次、`bug` 1 次），**没有类型标签**；`MAP_TICKET_LABEL_ENUM` 也只有四个 wayfinder 值（`tool-schemas.ts:49-54`）。要靠标签需先扩枚举（如 `type:design`、`type:test`）并让 `flowdeck_map_plan_create` 子票能带（`tool-schemas.ts:228-229` 已有 `kind`/`label`）。
3. **标题名词规则**：原型用的那组正则。对 #147（「导航」）、#149（「验收」）、#146（「Worker」）准；对 #145 误判（「视觉令牌」→ design）。标题规则要配「实施动词优先」：标题含「实现/落地/构建门禁/RPC/底座」等实施动词且无设计动词时判 engineering。
4. **票类型 `kind`**（`map-ticket`/`bug`/`issue`，`tool-schemas.ts:228`）：bug → engineering（debugger 候选），其余不足以分类。
5. **正文小节**：五票正文都有 `## What to build` / `## Acceptance criteria`（原型 `.reqbody` 已验证可解析）。验收条目含「测试」「单测全绿」「E2E」→ testing 倾向。但前提是先把正文接回规划器（见 4.4）。
6. 默认：engineering（轨道默认 implementer 在该类，最安全）。

### 3.2 一次性 AI 协助放在导入的哪一步

- 导入入口：`flowdeck.roster.manage` action `import`（`rpc-router.ts:1960-1968`）→ `promptRegistry.importSource({sourcePath, mode, namespace, label, config})`（`prompt-registry.ts:589`）。只读目录名作命名空间（`:623` `slugifySegment(opts.namespace || baseName)`），不读任何类别字段，无模型判断。
- frontmatter 读取（`prompt-registry.ts:275-352`）支持 `name`、`description`、`whenToUse`、`routingTrack`/`track`、`implementation`、`writeTools`、`namespace`、`slug`、`roleKey`——**加一个 `category`（或 `department`）字段只需在这里多读一行**，并把它当 `division` 的候选而非替换（`division` 现在只是 key 命名空间，`prompt-registry.ts:289`；内置一律 `'builtin'`，`prompt-registry.ts:460-461`）。
- **推荐落点**：导入时按文件逐个归类，结果写回两处——(a) 快照文件的 frontmatter `category:`（snapshot 模式已复制到 `~/.orca/flowdeck/prompts/packs/<id>/`，`prompt-registry.ts:634-636`，可写）；(b) `registry.json` 的 `snapshotIndex[agent].division` 已有字段（现值等于命名空间）。AI 只在导入这一刻跑一次，输出「类别 + 一句理由」，用户在确认列表里可改；之后规划全程零模型。这正是维护者说的「渐进式披露」：先展示类别分组，再展开角色。
- **已导入角色怎样补类别**：内置 7 个在代码里写死映射表（见第四节）；`team-agents` 包的 `design/` 5 个按目录名 `design` 直接得类别（目录名恰好是语义部门，这是参考库命名约定的价值）；`custom/feishu-integration-developer` 用「补类别」动作（`roster.manage` 新 action，如 `categorize`）一次 AI 判定写回 `~/.orca/flowdeck/prompts/overrides/feishu-integration-developer.md` 的 frontmatter。没补的角色默认 `category = 命名空间`，不阻塞规划。

---

## 四、两条硬规则会不会改变结果

| 规则 | 在原型里的效果 | 判定 |
| --- | --- | --- |
| **G1 改代码的票不派只读角色** | 修好 #145（`design-ui-finish-gate-reviewer` `writeTools=false` → `builtin/implementer`）。#145 实际拿到的 `writeTools=false` 来自 `inferTicketWriteTools`（`demand-planner.ts:375-383`：无显式开关时取角色 `writeTools`），即只读角色连带把票变成只读派发——G1 同时纠正了角色和写权限。对 #146/#147/#149 无影响。 | **采纳**。实现点：`demand-planner.ts:449-486` 在 `roleResult` 之后加一条：`writeTools=false` 且票非显式只读（`enableWriteTools !== false`、非 `wayfinder:research/grilling`）→ 改派轨道默认。只读角色集 = 名册里 `writeTools=false` 的 8 个（`roster-fields.txt`）。 |
| **G2 类别内无明显合适角色 → 轨道默认** | 按「最高分 ≤ 0」实现**不触发**：#148 类别内 `writer=0.259>0`。只有在把飞书移走且加地板（如 < 0.3 或前二名比值）后才触发。 | **采纳但要带地板**，否则对本案零效果。地板值需用更多票校准（本原型只有 5 票，不宜定数）。 |

「角色须在票的类别内」这条原则（#153 待定）：原型证明它单独只修 #149；与 G1 合用修 #145；仍需 S1/地板才可能修 #148。建议写进原则清单，但措辞为「类别内选择，类别内不足时回轨道默认」而非硬约束。

---

## 五、建议类别表

| 角色 | 现 `division` | 建议类别 | 依据 |
| --- | --- | --- | --- |
| `builtin/architect` | builtin | engineering | 参考库 `engineering-software-architect` |
| `builtin/debugger` | builtin | engineering | 参考库 `engineering-incident-response-commander` |
| `builtin/implementer` | builtin | engineering | `engineering-senior-developer` |
| `builtin/reviewer` | builtin | engineering | `engineering-code-reviewer` |
| `builtin/writer` | builtin | engineering（或 documentation 子类） | `engineering-technical-writer` |
| `builtin/tester` | builtin | testing | `testing-test-automation-engineer` |
| `builtin/researcher` | builtin | research | `research/research-synthesist` |
| `custom/feishu-integration-developer` | custom | engineering（子类 integrations，S1 门控） | 参考库同放 engineering；加专名门而非另立部门 |
| `design/design-brand-guardian` | design | design | 目录名 |
| `design/design-ui-designer` | design | design | 目录名 |
| `design/design-ui-finish-gate-reviewer` | design | design | 目录名 |
| `design/design-ux-architect` | design | design | 目录名 |
| `design/design-ux-researcher` | design | design | 目录名 |

建议类别集合（只列软件团队用得上的）：`engineering`、`design`、`testing`、`research`；预留 `product`、`project-management`（参考库有，当前无角色）。不建议引入第三层；「集成专名」用 G1/S1 这类规则表达，不用类别表达。

---

## 六、风险

1. **部门 ≠ 判别力**：参考库把飞书放 engineering；只做部门收窄，#148 从 feishu 变 writer，仍错。
2. **正文缺失是独立缺陷**：不修 `App.ts:1742-1750`，任何类别规则都只能看标题；修了之后标题规则又要改为看正文，否则 #145/#147 反向出错（`final-matrix.out` 第二表）。
3. **两套匹配器**：确认界面用的是 `packages/flowdeck/src/panel/domain/routing-preview.ts:544-583` `matchRolePersona`（子串计 `+1.2`，标签写「BM25F Top-1」但算法不是），规划器用 `classifier.ts:377`。两者可能给出不同角色（界面 pill `MapOrchestrationView.ts:167-168` vs `plan.json`）。改类别匹配时必须同步改面板这份，否则确认界面继续显示假结果。
4. **类别规则是关键词**，与今天的匹配同源，同样会被「卡片」「视觉」这类跨域词误导；它只负责收窄候选集，不负责选对角色。
5. **AI 归类一次性成本与可撤销**：写回 frontmatter 的类别必须可改、可见（设置页角色列表 `EnvSettingsView.ts:118-180` 现在只显示 `layer` 与 track 下拉，需加类别）。
6. **地板阈值只有 5 票样本**；定数前应在更多历史票上回放（`~/.orca/flowdeck/plans/*/plan.json` 有现成样本）。

---

## 七、给定稿工单 #153 的决定（编号，附推荐答案与理由）

1. **类别集合与命名**：定 `engineering`、`design`、`testing`、`research` 四个（预留 `product`、`project-management`），英文 slug + 中文显示名（工程/设计/测试/研究）。理由：参考库 22 个部门里软件团队只用得上这四个；`testing` 独立是修 #149 的关键（tester 与 implementer 若同类别，#149 仍可能被 implementer 抢走）。
2. **是否沿用 `division`**：不沿用原义，**新增 `category` 字段，`division` 保留为 key 命名空间**。理由：`division` 对内置恒为 `'builtin'`、对导入恒为目录名（`prompt-registry.ts:289`、`:460-461`），且 `config.routing.divisions: Record<string, TrackId>` 另有消费方（`fallback-router.ts:680-685`），复用会混淆轨道与类别。
3. **类别存在哪**：角色 frontmatter `category:`（导入时可由目录名或 AI 写入）+ 代码内置 7 个的映射表；`registry.json` 快照索引镜像一份。理由：单一真源在角色文件，快照/链接模式都能读。
4. **已导入角色补类别**：`team-agents` 按目录 `design/` 直接得；`custom/*` 提供 `roster.manage` 新 action `categorize`，一次 AI 判定 + 用户确认后写回 frontmatter；未补的角色 `category=命名空间` 兜底，不阻塞。理由：维护者原话是「AI 协助判断、渐进式披露」，一次性判定后不再花额度。
5. **导入时 AI 协助的位置**：`promptRegistry.importSource`（`prompt-registry.ts:589`）逐文件归类，返回「角色 / 建议类别 / 一句理由」列表供确认，确认后写入快照 frontmatter。理由：这是唯一同时持有全部文件、且结果可持久化的位置；`roster.manage` 已有 `import`/`toggle`/`remove`/`export_override` 分支可并列。
6. **票的类别在规划时怎样定（零模型）**：优先级 = 显式（确认界面可改，经 `OrchestrationTicketNode` 传）> 标签（扩 `MAP_TICKET_LABEL_ENUM` 加 `type:*`）> 标题规则（含实施动词优先）> 默认 `engineering`。理由：原型验证标题规则 4/5 准；显式覆盖是纠错口；标签今天不存在所以不能做主路径。
7. **「角色须在票的类别内」是否入原则清单**：入，但措辞为「类别内选；类别内不足（地板）或命中只读角色而票改代码 → 轨道默认」。理由：原型证明单独类别约束只修 #149，与 G1 合用修 #145，#148 需地板。
8. **两条硬规则**：G1 采纳（修 #145，且连带纠正 `writeTools`）；G2 采纳但必须带地板（≤0 对本案无效）。理由见第四节。
9. **额外信号 S1（集成专名门）**：采纳为 G2 的补充：角色名/key 含产品专名而票面不含 → 排除。理由：#148 修不好的直接原因；它不是类别，是一条可解释的排除规则。**#148 要完全修好还需地板或动词门，#153 应把它列为 G2 的实现要求而非可选项。**
10. **先修输入缺陷**：`App.ts:1742-1750` 把 `body`（`mapDetail` 现在不返回正文，`mapTickets.ts:152` 已删）与 `labels` 接回 `flowdeck.orchestration.launch`，否则 `KEYWORD_BODY_SLICE_CHARS` 永远是死代码，类别规则也只能看标题。理由：这是 #145–#149 选错的共同上游；建议单开实施票，不混进 #153 的模型定稿。
11. **确认界面说明与一键改**：每票 pill 显示「类别 → 角色（规则来源：类别命中/G1 回退/地板回退/手动）」，并把 `store.ts:238` 已有的 `track`/`roleKey` 覆盖接到 UI（现只接 `agent`，`MapOrchestrationView.ts:206-216`）。理由：两套匹配器会给出不同答案，界面必须显示规划器真正会用的那个。
12. **术语**：`GLOSSARY.md` 增「角色类别（Role Category）」：规划时用于收窄候选角色集的部门标签，取值 `engineering|design|testing|research`，与轨道（Deep/Balanced/Execution）正交。理由：与现有 `division`、`track` 两个近义概念必须区分。

---

## 八、未验证

- 地板阈值的具体数值（0.3 或前二名比值）未在 5 票之外回放；`~/.orca/flowdeck/plans/*/plan.json` 的历史样本未跑。
- `matchRolePersona`（面板第二套匹配器）在 #145–#149 上的实际输出未与 `plan.json` 对照。
- 导入时 AI 归类的提示词、准确率与额度消耗未试；只确定了落点。
- `flowdeck_map_plan_create` 子票写入标签后 GitHub 端是否保留 `type:*` 标签未试。
- 带正文输入下，类别规则若改为看正文，#145/#147 是否回到正确结果未单独验证（只验证了「标题规则 + 正文进 BM25F」会错）。
- 参考库 `integrations/` 目录只是各工具适配说明，不含角色；未逐个核对 22 个部门清单与 README 数字是否一致。

## 来源

- 本仓：`plugins/flowdeck/src/routing/classifier.ts:12-55,205-265,340-358,363-480`；`roster-index.ts:10-16,190-200,265,389,421-433,519-530`；`prompt-registry.ts:176-218,275-352,455-500,589-640`；`fallback-router.ts:676-690`；`demand-planner.ts:375-383,449-486`；`orchestration.ts:369-425`；`rpc-router.ts:920,1906-1931,1960-1992,2027-2036`；`orca-types.ts:494-511,1655-1677`；`packages/flowdeck/src/panel/App.ts:697-705,1155-1160,1715,1740-1750`；`packages/flowdeck/src/panel/domain/routing-preview.ts:93-111,501,544-583,863-905`；`packages/flowdeck/src/panel/views/MapOrchestrationView.ts:160-220`；`packages/flowdeck/src/panel/views/EnvSettingsView.ts:118-180`；`packages/flowdeck/src/panel/store.ts:238,1102-1130`；`packages/flowdeck/src/mcp/tool-schemas.ts:49-54,119-124,228-229`；`packages/flowdeck/src/engine/host/mapTickets.ts:150-152`；`packages/flowdeck/src/engine/services/tickets-service.ts:621-740`。
- 参考库 `agency-agents-zh@4a84e21`：`README.md:5,1164-1171`；`CATALOG.md:47,63,397`；`scripts/lint-agents.sh:40,101`；`scripts/check-counts.mjs:25-32,73-75`；`scripts/install.sh:35-38,500,512`；`UPSTREAM-AUDIT.md:30-31,49,53`；`engineering/engineering-feishu-integration-developer.md:1-7`；`design/design-ui-designer.md:1-6`。
- 工单：`gh issue view 145..149`、`gh issue view 153`、`gh issue view 160`、`gh label list`、`gh issue list --state all`（标签频次）。
- 原型脚本与输出：`/tmp/fd-role-category/`（`faithful-repro-req.{mts,out}`、`category-first.{mts,out}`、`final-matrix.{mts,out}`、`feishu-discriminators.{mts,out}`、`why-feishu.{mts,out}`、`why-clause-dominates.{mts,out}`、`probe-148-terms.{mts,out}`、`eng-without-feishu.out`、`roster-fields.txt`、`plan-json-fields.txt`、`writer-feishu-fields.out`）。
