# FlowDeck 只读工作区清单：截断根因与「工作区地图」设计

- 日期：2026-12-23。票：#155（地图 #150 的调研票）。代码基线：`main` `e97d045`。
- 性质：只读调研，不改业务代码。复现脚本与原始输出在 `/tmp/fd-manifest/`（`repro.mts`、`rank.mjs`、`outline.mjs`），不在仓库里。

## 问题

只读工作区清单（Readonly Workspace Manifest）在字节上限处被截断。2026-12-22 的 #145（只读的设计票）拿到的清单截在 `packages/mattpocock-deck/package-lock.json`，`packages/flowdeck` 下的路径一个都没有。要回答：上限在哪、为什么不看票、锁文件为什么占额度，以及怎样让只读票要读的路径留在上限之内。

## 结论

上限没有问题，问题在三处：清单按字母序广度优先取文件，和票无关；只读护栏把它当成「只能读这些」的许可清单；截断提示让 Worker 停下来回报缺路径，多耗一轮往返。推荐把平铺文件清单换成**工作区地图**：先定这张票的范围（哪几个包），再给每个范围的目录地图和文件数，余下的额度给票里点名的文件。上限仍是 2,048 字节，护栏改成「先看地图，其余用检索工具查，不许臆造」。

## 现状：清单怎样生成

- 预算是硬编码的常量：`READONLY_MANIFEST_MAX_FILES = 80`、`READONLY_MANIFEST_MAX_BYTES = 2_048`（`plugins/flowdeck/src/routing/budgets.ts:18-19`）；调用方传更大的值也会被压回常量（`plugins/flowdeck/src/routing/workspace-manifest.ts:243-258`）。ADR-0009 只定了预算，没有定选取规则（`docs/adr/0009-unified-orca-orchestration-compat-and-auto-dispatch.md:274`、`:295-296`、`:319`）。
- 只给只读票收集，在本地主机上：`if (ct.writeTools) continue`（`plugins/flowdeck/src/routing/demand-planner.ts:581-595`）。唯一的输入是票的 `files` 字段（`:590`），模式固定为 `auto`（`:591`）。
- `files` 里全是存在的精确文件时不扫描，直接用这些文件（`workspace-manifest.ts:313-335`，来源 `exact-files`）。实测给两个精确路径，返回这两个文件、`skippedScan: true`。
- 没有提示时从工作区根目录扫描（`:405-406`）。扫描是广度优先：每个目录内的条目按名字排序（`:430`），先把本层所有目录排进队列，再逐个访问（`:412-453`）。文件一遇到就收，收满为止（`:370-390`）。
- 渲染时原样平铺，截断只加一行「（清单已截断 [原因]，缺路径请直接回报）」（`plugins/flowdeck/src/routing/brief-builder.ts:544-557`）。

## 根因

1. **选取与票无关。** 扫描不知道票的内容，结果只由目录结构和名字顺序决定。本仓库里 `docs/` 排在 `packages/` 前面，根目录文件又排在一切前面。
2. **字节上限比文件数上限先到。** 路径平均 39.4 字节，2,048 字节只装得下 52 条，80 条的文件上限在本仓库用不到。
3. **源码目录太深。** 代码在 `packages/flowdeck/src/…`，深度至少 3；广度优先会先访问所有深度 2 的目录，额度在到 `src/` 之前就用完了。
4. **许可清单的措辞。** 护栏原文是「严格按只读工作区清单中的真实路径读取文件，禁止盲猜路径或修改代码；缺路径立即回报」（`brief-builder.ts:53-54`）。清单只有全部候选路径的 3%，Worker 却被要求只读清单里的路径、不许自己找。截断本身不致命，这句护栏才让 #145 卡住。

锁文件并不特殊：清单只记路径字符串，不读文件内容，`package-lock.json` 占的额度就是它名字的 17 个字节加路径前缀。它出现在清单里只因为包根目录下的文件离根目录近，排在源码前面。生成目录（`dist`、`build`、`coverage` 等）本来就按名字忽略（`workspace-manifest.ts:23-40`），占额度的其实是包的元数据文件。

## 复现

`node --import ./packages/flowdeck/scripts/ts-hook.mts /tmp/fd-manifest/repro.mts`，对当前仓库用默认参数：

| 项 | 今天的结果 | 2026-12-22 #145 实际收到的 |
| --- | --- | --- |
| 来源 | `workspace-root` | 同 |
| 截断原因 | `maxBytes` | `maxBytes` |
| 文件数 / 字节 | 52 / 2,048 | 52 / — |
| 按顶层目录 | 根目录 7、`docs/` 36、`scripts/` 1、`plugins/` 1、`packages/` 7 | 同样止于 `packages/*/` 的元数据文件 |
| `src/` 下的路径 | 0 | 0 |

`docs/` 一项占 36 条，是 52 条里的 69%；`packages/` 的 7 条全是 `.gitignore`、`.npmrc`、`package.json`、`package-lock.json`、`skills-source.json` 这类元数据文件。12-22 那份清单的原文在 `~/.orca/flowdeck/plans/plan_20261222114716_a253cf34/specs/145.md` 的「只读工作区清单」一节，末行就是截断提示。该计划的 `plan.json` 里 #145 这个任务没有 `files` 字段，所以走了根目录扫描。

## 排除掉的做法

- **调大上限。** 仓库有 1,868 个受控文件，去掉元数据还有 1,855 个。就算给到 8,192 字节也只能列 200 个左右，仍是抽样；而且只读角色简报本身的上限是 8,192 字节（`PATH_B_ROLE_BRIEF_MAX_BYTES`，`budgets.ts:22`），清单再大就挤掉角色指令。
- **按票的文本给文件排相关度。** 做了离线原型（`rank.mjs`：路径分词与标题、正文做加权重叠，带逆文档频率）。#145 的标题加正文只与 3 条路径有词面重叠，#147 只有 1 条。票是中文，讲的是「令牌」「构建门禁」，路径是英文，词面排不出有用的文件清单。
- **让模型来选。** 每次计划都要花额度，也破坏规划阶段零模型调用的保证（`GLOSSARY.md` 的 Orchestration Run 词条）。

## 推荐设计：工作区地图

预算不变，改清单里装什么。全部步骤零模型调用。

1. **先定范围。** 按优先级取这张票涉及的包根目录（带 `package.json` 或 `orca-plugin.json` 的目录）：票的 `files` 提示所在的包；标题和正文里形如路径的字串所在的包（含反引号里的文件名）；目录名或包的 `name`、`description` 与票的标题、标签、正文前 1,000 字有词面重叠的包（复用角色匹配的分词器）；都对不上时取全部包根目录，只给一行。
2. **每个范围给目录地图。** 范围内到第 2 层的每个目录一行，带递归文件数，前缀只写一次；元数据文件不列。
3. **余下的额度给文件。** 先列票里点名的、确实存在的文件，再列各范围根目录下的入口文件。
4. **放不下时按规则省略。** 先省匹配最弱的那个范围，并用一行写明「按与工单的匹配度选取，已省略 …」，不再让 Worker 回报。
5. **改两句文字。** 护栏改成：只读护栏：先用只读工作区地图定位；地图没列到的路径，用检索工具查到再用，禁止凭记忆臆造路径或修改代码。截断提示同步改成第 4 条的那一句。

理由：只读 Worker 本来就有检索和读取工具，缺的不是许可而是方位。目录地图回答的是「东西在哪」，这个问题有确定的答案，一个范围几百行代码也能在十几行里说清；平铺文件清单回答的是「有哪些文件」，这个问题在 2 KiB 里没有不骗人的答案。

实测（`outline.mjs`，以 `packages/flowdeck` 和 `plugins/flowdeck` 为范围）：第 2 层目录地图 15 行、1,364 字节，余下约 680 字节可给 15 个左右的文件；第 3 层 46 行、2,955 字节，超限，所以深度定在第 2 层。以 #145 为例，地图里有一行 `packages/flowdeck/src/engine/483 mcp/6 panel/26 shared/48`，Worker 能直接看到 `panel/` 和 `scripts/` 在哪；票里点名的 `docs/specs/flowdeck-ux-flow-and-ui-fit.md` 会被验证后列入。

## 需要同步改动的地方（供实施规格采用）

- `workspace-manifest.ts`：范围判定、目录地图、文件选取；`exact-files` 分支保持不变。
- `brief-builder.ts:53-54` 的护栏、`:553-555` 的截断提示。
- `GLOSSARY.md` 的 Readonly Workspace Manifest 词条：定义从「有上限、懂忽略规则的真实文件路径摘要」改成「有上限的范围与目录摘要，外加票里点名的文件」。
- 计划侧：只读票应尽量带 `files`。#155 只提出这一点，是否写进原则清单由 #154 决定。

## 未验证

- 目录地图在别的仓库形态下的表现（单一包、单语言、超浅目录）没有试过。
- 第 1 条的范围判定只做了人工核对（#145、#147 的正文都出现 `flowdeck` 和同一个规格文件路径），没有写成脚本跑全集。
- Worker 收到地图后是否真的不再卡住，需要一次真实的只读派发来确认。

## 来源

- 代码：`plugins/flowdeck/src/routing/workspace-manifest.ts`、`budgets.ts`、`brief-builder.ts`、`demand-planner.ts`（行号见上文，基线 `e97d045`）。
- 规格：`docs/adr/0009-unified-orca-orchestration-compat-and-auto-dispatch.md:274`、`:295-296`、`:319`；`GLOSSARY.md` 的 Readonly Workspace Manifest 词条。
- 现场：`~/.orca/flowdeck/plans/plan_20261222114716_a253cf34/specs/145.md`、同目录 `plan.json`。
