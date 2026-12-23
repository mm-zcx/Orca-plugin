# FlowDeck 编排可靠性：角色按类别匹配、集成分支前沿、协调者故障转移 — 最终实施规格与验收矩阵

> **状态**：**定稿（按推荐方案）**。依据维护者的 `/goal 慢慢推进到地图结束`，四张定稿票都在推荐答案上关闭；维护者尚未逐项签字。签字问题见第 11 节；要推翻任何一条，改对应定稿票的评论和本文件即可。
>
> **上游依据**：规划地图 [#150](https://github.com/mm-zcx/Orca-plugin/issues/150)；调研 [#155](https://github.com/mm-zcx/Orca-plugin/issues/155)、[#157](https://github.com/mm-zcx/Orca-plugin/issues/157)、[#158](https://github.com/mm-zcx/Orca-plugin/issues/158)、[#159](https://github.com/mm-zcx/Orca-plugin/issues/159)、[#160](https://github.com/mm-zcx/Orca-plugin/issues/160)；定稿 [#153](https://github.com/mm-zcx/Orca-plugin/issues/153)、[#151](https://github.com/mm-zcx/Orca-plugin/issues/151)、[#154](https://github.com/mm-zcx/Orca-plugin/issues/154)、[#152](https://github.com/mm-zcx/Orca-plugin/issues/152)；规格票 [#161](https://github.com/mm-zcx/Orca-plugin/issues/161)。
>
> **决策增量**：[ADR-0014 协调者故障转移](../adr/0014-coordinator-failover.md)、[ADR-0015 集成分支前沿](../adr/0015-integration-branch-frontier.md)；[ADR-0009](../adr/0009-unified-orca-orchestration-compat-and-auto-dispatch.md) 的 §2.2 和 §3.3 各有一条修订注；根 [GLOSSARY.md](../../GLOSSARY.md) 新增 11 条术语，并更新了「编排执行包」的定义。
>
> **调研笔记**（`docs/research/`）：`flowdeck-role-category-matching.md`、`flowdeck-readonly-manifest.md`、`flowdeck-integration-branch-frontier.md`、`flowdeck-coordinator-quota-handover.md`、`flowdeck-acceptance-install.md`。
>
> **基线**：`main` `e97d045`；插件 `1.1.0`（已安装，内容哈希 `d736b324…`）；桌面 Orca `1.4.318`，Host API `1.10`。
>
> **参考**：`FeatherHunter/dsh-mattpocock-skills-deck` 的 `implement-spec`（集成分支、合回后重估前沿）；`jnMetaCode/agency-agents-zh`（角色分部）。

---

## 0. 零矛盾审校与基线一致性核验

| 核验维度 | 核验结果 | 说明与冲突收口 |
| --- | --- | --- |
| ADR-0009 §2.2（`Q1=B`，无置信度门槛） | 通过，带修订 | 门槛仍然没有。变化只有一处：打分之前先按票的类别和工种收窄候选集。修订注已写在该节。 |
| ADR-0009 §3.3（按波次执行） | 被 ADR-0015 取代 | 协调者包第 2 节改为「集成分支与启动命令」：初始启动顺序加上带 `--base-branch` 的启动命令。修订注已写在该节。 |
| ADR-0009 §1.1（`node:child_process` 只允许出现在 `plugins/flowdeck/src/orca-compat/`） | 通过 | 合并由协调者会话用普通 Git 完成，插件不执行 Git。插件新增的宿主命令都走 `orca-compat/` 里现成的 `runOrcaCliJson` 路径。 |
| ADR-0006（冷却阶梯） | 通过，带扩展 | `rate_limit_429` 仍是 2/5/15 分钟阶梯（`docs/adr/0006-tar-fallback-chain-concurrency-cooldown.md:448`）；1308、1310 新增 `usage_limit`，冷却到重置时间。 |
| ADR-0008（外壳红线）与 ADR-0010（MCP 面） | 通过 | 恒定 3 个页签、4 个顶栏控件、2 个状态栏项、8 项权限、1 个只观测 Hook；不新增 MCP 工具。新增的都是 RPC 动作和已有页面里的入口。 |
| `[#<票号>]` 关联不变量 | 通过 | 任务标题和规格第 1 行的前缀不变；重派的新任务沿用同一个前缀。 |
| 五份调研笔记 | 通过 | 协调者回代码核对过各笔记的关键结论。与定稿不一致的地方：#160 提议的「分数地板」换成按工种收窄，因为 `Q1=B` 不允许置信度门槛；#157 验证了 `--base-branch` 的实际起点，#154 的 P2 以此为准。 |
| 基线测试 | 通过 | `e97d045` 上 `npm run check`：scripts 28/28、panel 42/42、worker 167/167、inspect 13/13。 |

## 1. 目标、范围与不变红线

### 1.1 目标

| 编号 | 目标 | 对应的事故 | 验收 |
| --- | --- | --- | --- |
| G1 | 票派到类别和工种相符的角色；改代码的票不派只读角色 | #145 派给只读评审；#148、#149 派给飞书角色 | A1 |
| G2 | 依赖票在它依赖的票的成果之上开工，合回一张、解锁一批 | #146 的工作树起点比集成分支旧一个提交 | A2 |
| G3 | 只读票拿到能用的路径信息 | #145 的只读清单 52 条里没有一条 `src/` 路径 | A3 |
| G4 | 协调者额度耗尽后自动接替，同一个 Run 接着走 | 智谱 5 小时额度用完后只能人工重开 | A4 |
| G5 | 运行有固定阶段，先安装再验收，合回 main 前有明确要求 | 集成后没安装就请验收；在已安装插件读取的工作区里写入 | A5 |

### 1.2 不在范围

- 成员侧的跨引擎分组（2026-12-15 的设计）。它等 G4 成立之后再议。
- 方案 B：插件自己按规则推进 Run。只有 T1 的验证不通过时才另行决定。
- 编排阶段的模型调用。类别和工种在导入时定一次，之后不再花 token。
- 修改 Orca 宿主。需要宿主改的地方列在第 7 节，作为要求提出。
- 自动切回原来的引擎。

### 1.3 不变红线

1. 规划阶段 0 次模型调用。
2. 插件不执行 Git；合并和解决冲突都由协调者会话完成。
3. 拿不准的失败不自动重试；协调者不自己改派，不新建替代任务（容灾铁律第 2、5 条；ADR-0014 把第 5 条扩到协调者自己）。
4. 合回 main、推送、清理，三件事都要维护者明确要求。
5. 角色文件属于维护者。本规格不删除、不改写 `~/.orca/flowdeck/prompts/` 下的任何文件；归类写入也只发生在维护者确认之后。

## 2. 角色按类别与工种匹配（定稿 #153，调研 #160）

### 2.1 事实

- 今天的选择过程是对整个名录打分，没有任何门槛（`plugins/flowdeck/src/routing/classifier.ts:363-378`、`:409-455`）。飞书角色赢在「卡片」这个二字词只出现在它的描述里。
- 从地图的启动入口，计划生成只拿到标题和依赖，拿不到正文和标签：`packages/flowdeck/src/panel/App.ts:1742-1750` 只传 `ticketKey`、`title`、`deps`；`plugins/flowdeck/src/orchestration.ts:389-400` 把 `summary` 映射成 `body`，但 `summary` 从来没被填过；`packages/flowdeck/src/engine/host/mapTickets.ts:149-152` 解析完进度后删掉了 `body`。ADR-0009 §2.2 写的「正文前 1,000 字」在这条路径上是死代码。
- 参考库 `agency-agents-zh` 的分部就是目录名，也是文件名前缀；飞书角色在 `engineering/` 下，和实现类角色同部。只按分部收窄挡不住 #148，所以还要按工种收窄。

### 2.2 数据

- 新增两个字段：`category`，取值 `engineering`、`design`、`testing`、`research`，显示名工程、设计、测试、研究；`product`、`project-management` 保留不用。`kind`，取值 `implement`、`review`、`research`、`debug`、`document`、`architect`。
- `division` 不动，仍然是键的命名空间。已有的 `implementation` 标志与 `kind: implement` 对齐。
- 存储：内置的 7 个角色写在代码里；导入的角色写进角色文件的 frontmatter（`category:`、`kind:`），并镜像到 `registry.json`。读取处在 `plugins/flowdeck/src/routing/prompt-registry.ts:275-352`。

当前 13 个角色的归类：

| 角色 | 类别 | 工种 | 依据 |
| --- | --- | --- | --- |
| `builtin/architect` | engineering | architect | 内置 |
| `builtin/debugger` | engineering | debug | 内置 |
| `builtin/implementer` | engineering | implement | 内置 |
| `builtin/reviewer` | engineering | review | 内置 |
| `builtin/writer` | engineering | document | 内置 |
| `builtin/tester` | testing | implement | 内置 |
| `builtin/researcher` | research | research | 内置 |
| `design/design-brand-guardian` | design | review | 目录名 |
| `design/design-ui-designer` | design | implement | 目录名 |
| `design/design-ui-finish-gate-reviewer` | design | review | 目录名 |
| `design/design-ux-architect` | design | architect | 目录名 |
| `design/design-ux-researcher` | design | research | 目录名 |
| `custom/feishu-integration-developer` | engineering | implement | 维护者确认一次 |

### 2.3 未归类的角色

没有类别的角色不参加自动匹配。它们仍然可以被手动指定，或者用 `role:<key>` 标签指定。设置页把这类角色单独列出，每一行带一个「归类」入口。

### 2.4 票的类别、工种、是否改代码

| 输入 | 规则 |
| --- | --- |
| 显式指定 | 确认视图里改过的，最优先。 |
| 标签 | 其次。`type:*` 标签要先扩展 `packages/flowdeck/src/mcp/tool-schemas.ts:49-54` 的 `MAP_TICKET_LABEL_ENUM`。 |
| 标题规则 | 先定工种：出现调研、评审、排查、文档这类词，取对应的工种。再定类别：出现测试、验收、回归这类词取测试；出现视觉、布局、导航、交互这类词取设计。 |
| 默认 | 类别 `engineering`，工种 `implement`。 |
| 是否改代码 | 规格票默认是。地图票按标签：`wayfinder:task`、`wayfinder:prototype` 是，`wayfinder:research`、`wayfinder:grilling` 否。改代码的票工种取 `implement`，除非显式指定；不改代码的票走标题规则，没有命中取 `review`。 |

### 2.5 匹配步骤

1. 显式指定优先。确认视图提示类别或工种不符，不拦。
2. 候选集 = 同类别、同工种的角色。空集时放开到同类别的其他工种。仍为空，取轨道默认角色（`plugins/flowdeck/src/routing/classifier.ts:17-21`）。
3. 键或名称里带产品名（飞书、钉钉、微信、Slack、Discord、Telegram 等）的角色，只有票面提到这个产品时才是候选。
4. 其余候选照旧打分，平局规则不变。
5. 两条硬规则的落点：「改代码的票不派只读角色」由工种保证；「没有合适的就回退」指候选集为空，不看分数。

### 2.6 导入时的协助

- 插件自己不调用模型。`roster.manage` 的 `import` 动作（`plugins/flowdeck/src/rpc-router.ts:1960-1968`）接受调用方给的建议，每个文件一条：类别、工种、理由。调用方就是维护者带着 AI 的会话。
- 新增动作 `categorize`：给一个已导入的角色写入类别和工种，维护者确认之后才落盘。
- 建议和确认结果写进快照的 frontmatter（`plugins/flowdeck/src/routing/prompt-registry.ts:634-636`）和 `registry.json`。

### 2.7 计划输入补全与确认视图

- `flowdeck.orchestration.launch` 的输入补上正文和标签；`mapTickets.ts` 保留正文直到计划生成结束。必须和 2.5 同一片上线：只补输入、不收窄候选，结果会更差（#146 会派给只读的完成度评审）。
- 上线之后，标题规则改为读标题和正文，并在 `~/.orca/flowdeck/plans/` 的历史计划上重新校准用词表。
- 确认视图每张票显示「类别 · 工种 → 角色」和依据（显式指定、标签、标题规则、默认），点一下能改，写进现有的 `track`、`roleKey` 覆盖（`packages/flowdeck/src/panel/store.ts:238`）并新增 `category`、`kind`。
- 面板里的第二个匹配器 `packages/flowdeck/src/panel/domain/routing-preview.ts:544-583` 改成调用同一个函数。它今天的标签写着 `BM25F Top-1 (Q1=B)`，算法其实不同。

## 3. 只读工作区地图（调研 #155）

### 3.1 根因

- 预算是两个常量：`READONLY_MANIFEST_MAX_FILES = 80`、`READONLY_MANIFEST_MAX_BYTES = 2_048`（`plugins/flowdeck/src/routing/budgets.ts:18-19`）。
- 没有路标时，收集器从仓库根开始按名称顺序做广度优先扫描（`plugins/flowdeck/src/routing/workspace-manifest.ts:412-453`），遇到文件就加（`:370-390`）。源码在深度 3 以下，字节预算在走到 `src/` 之前就用完了。本仓库实测：52 个文件，2,048 字节，其中 `docs/` 36 个、`packages/` 下 7 个全是包的元数据，`src/` 路径 0 个。
- 只读护栏写着「严格按清单中的真实路径读取文件…缺路径立即回报」（`plugins/flowdeck/src/routing/brief-builder.ts:53-54`），把 3% 的抽样当成了白名单。

### 3.2 设计

1. 定范围根：票点名的路径、标题和正文里像路径的字符串、与票面用词重合的包根（分词沿用角色匹配的那一套）；都没有时，所有包根各占一行。
2. 每个范围根给一张到深度 2 的目录图，带递归文件数，公共前缀只写一次，元数据文件不列。实测 `packages/flowdeck` 加 `plugins/flowdeck` 是 15 行、1,364 字节；深度 3 是 46 行、2,955 字节，超预算，所以停在深度 2。
3. 余下的字节数给票点名的文件（必须存在），再给入口文件。
4. 还放不下就去掉最弱的那个范围根，并用一行写明规则。
5. 护栏改为：「先用只读工作区地图定位；地图没列到的路径，用检索工具查到再用，禁止凭记忆臆造路径或修改代码」。

预算常量不动。路标全是存在的文件时仍走今天的精确清单（`workspace-manifest.ts:313-335`），这条路径已验证可用。

## 4. 计划原则清单、集成分支与重派（定稿 #154，调研 #157）

### 4.1 七条原则

| 编号 | 原则 | 级别 | 对应的事故 |
| --- | --- | --- | --- |
| P1 | 要改代码的票必须派可写角色 | 阻止 | #145 |
| P2 | 依赖票建立在它依赖的票的成果之上：有且只有一条集成分支，起点提交已记录；每张实现票的启动命令都带 `--base-branch <集成分支>` | 阻止 | #146 |
| P3 | 每张实现票声明检查：规格里有「声明的检查」一节，写命令和预期结果 | 阻止 | #148 回报 16/16，实际 22/22 |
| P4 | 角色来自票的类别和工种：显式指定的角色与类别或工种不符 | 提示 | #153 第 9 条 |
| P5 | 只读票带路标：只读票的规格里有文件或范围提示 | 提示 | #145 |
| P6 | 并发上限写在计划里 | 阻止 | — |
| P7 | 一张票同时只有一条活动任务；重派之后旧任务取消 | 阻止 | — |

### 4.2 自检的位置和呈现

- 自检在 `flowdeck.orchestration.launch` 里做（`plugins/flowdeck/src/rpc-router.ts:1430-1443`），时机是计划生成之后、协调者包落盘之前。面板的确认视图和 MCP 工具走同一个入口。
- 全部通过：一行「计划自检 7 项通过」。提示：黄色，写明原因，能一键改的给一键改。阻止：红色，「启动」按钮不可用，写明缺什么。
- 最后一道拦截：协调者包的第 1 节固定是「计划自检结果」。有阻止项时插件不写包、不启动；包里出现阻止项就什么都不许跑。
- 自检只用标题、标签、票的类型、依赖、角色、分支、声明的检查。

### 4.3 派错之后

- 只读角色的角色简报第一行加一句：「这张票要你改代码而你没有写权限时，不要绕，直接回报 failed，原因写派错角色」。
- 协调者发现派错：停下这一张票，报告违反了哪条原则和 Worker 的原话；不自己改派；互不依赖的票照常推进。
- 重派由维护者在面板上点，或者一句话，协调者执行。范围：同一张票；任务正文除了角色简报不变；写入权限不放宽，只读票要换成可写角色，维护者先把这张票标成改代码；一张票同时只有一条活动任务。
- 宿主事实：角色简报在任务规格里，换角色只能是新任务；`--retry-of` 只换引擎、模型、推理强度时才能留在原任务上（`orca orchestration worker-start --help`）。

### 4.4 走向与并发

每收到一条 `worker_done`，协调者走五步，然后停下等唤醒：

1. 在票的工作树里重跑声明的检查。
2. 通过才合回集成分支，用 `--no-ff`。
3. `orca orchestration task-list --run <runId> --ready --json`。
4. 把所有就绪的票启动起来，到并发上限为止。
5. 停下。

- 下游票在上游合回集成分支之后启动，不是在 Worker 回报完成的时候。
- 并发上限来自计划：现有的并发设置加写冲突矩阵。遇到 1302、1305 可以临时调低；调高要问维护者。
- 检查没过：不合回；用 `send --to dispatch:<id>` 把输出交回同一个 Worker，最多两轮；还不行就停下，把输出交给维护者选（再试、换角色重派、取消）。
- 合并冲突：先让原 Worker 把集成分支合进它自己的分支并重跑检查；做不了才停下报告。
- 真依赖和防冲突边：宿主只有一种边，两种都会挡住启动，都要等合回。协调者包把每条等待关系标成「要它的成果」或「避免同时改同一处」，分不清的按前者。
- 取消：`worker-stop`，任务置 `failed`、结果写 `cancelled`，下游不动，写进报告。
- 波次只剩一个用途：第一次启动的顺序。

### 4.5 Worker 活动时怎样问维护者

- 协调者在对话里用选择题问；Worker 等着；协调者停下，不轮询；答案用 `reply` 送回。
- 落盘：任务上没有活动 Worker 时用 `gate-create` 加 `gate-resolve`（已验证）；有活动 Worker 时记在这次运行专用的「等待裁决」任务上。这个任务在运行开始时创建，永远不派发。

## 5. 协调者故障转移（定稿 #151，调研 #158）

### 5.1 触发条件

| 信号 | 处理 |
| --- | --- |
| 智谱 1308、1310，或 1316、1317 里带余额不足的；Antigravity 账号额度用完；dsh 的 `QUOTA:`；引擎不可用或登录失效 | 先写冷却，再故障转移 |
| 智谱 1302、1305 | 只写短冷却，不转移 |
| 拿不准（`unconfirmed`、`interruption`、`cancellation`，或认不出的错误） | 不转移；发一条通知，面板上给「立即接替」 |

前提：这个对话是某次运行的登记协调者，而且这次运行还有没完成的事。

### 5.2 交接时保留什么

| 内容 | 在哪里 | 交接后 |
| --- | --- | --- |
| 计划、协调者包、各票规格 | `<数据目录>/plans/<planId>/` | 原样可用 |
| 任务、派发、决策门、邮件 | Orca 的运行数据库 | 不绑定就能读：`task-list`、`worker-list`、`gate-list` 都带 `--run` |
| 运行标识 | 计划目录里新增的 `run.json`：`runId`、`planId`、协调者对话的标识、第几跳、开始时间 | 插件在 `run-create` 之后用 `run-show --full` 反查并写入 |
| 每次交接 | 计划目录里的 `handoff.json`：`runId`、`planId`、`generation`、`fromChat`、`toChat`、`reasonCode`、`resetsAt`、时间、任务概况、未答的决策门 | 逐次追加 |
| 维护者做过的决定 | 决策门记录，或票的评论 | 规则：问过维护者之后，协调者必须落盘（见 6.2 第 10 条） |

### 5.3 接替者

- 沿协调者自己的备用链取下一个可用的：先 Antigravity，再 DeepSeek Harness。冷却写在前，接替者自然落在下一跳（`plugins/flowdeck/src/routing/demand-planner.ts:234-302` 会跳过冷却中的跳）。
- 插件用一段交接提示词新开一个对话。它醒来的头几条命令：`orca orchestration run-use --id <run_id> --json`；读计划目录；`task-list`、`worker-list`、`gate-list` 带 `--run`；`check --json`。
- 已答过的决策门不再问。

### 5.4 旧协调者与备用链用尽

- 旧协调者不自动关。`run-use` 之后它不再绑定这次运行，面板把它标成「已故障转移」，发一条通知。
- 备用链用尽：停下，运行保持原样（Worker 照常跑完，结果排在运行邮箱里），通知一次，面板上给「选一个引擎接替」。绝不落到没配置的引擎上。

### 5.5 冷却

| 错误码 | 类别 | 时长 |
| --- | --- | --- |
| 1308、1310 | `usage_limit` | 到真正的重置时间，加 30 秒，最长 24 小时；没有时间戳就 60 分钟后再探一次 |
| 1302、1305 | `rate_limit_429` | 现有的 2、5、15 分钟阶梯 |
| 1309、1316、1317、1113 | `auth_or_billing` | 需要维护者处理，不自动过期 |

1308 的限额是账号级的，所以记在 Agent 级的键上。重置时间从错误文本里解析：`您的限额将在 YYYY-MM-DD HH:MM:SS 重置`，按东八区算。

### 5.6 识别链路要补的两处

- 探针只读 `role: "system"` 的条目（`plugins/flowdeck/src/passive-cooldown-probe.ts:106-119`、`:305-308`；`plugins/flowdeck/src/routing/failover-classifier.ts:442-480`），而真实记录里错误文本落在 `kind: "error"` 的条目和助手消息上。要归一成同一种形状。
- 加入智谱错误码和重置时间的解析，放在 `plugins/flowdeck/src/routing/failover-classifier.ts:335-361` 的 `providerframe` 分支里、`RATE_LIMIT_429_RE` 之前。

### 5.7 上线门槛

T1 的五项真实启动验证全部通过，T9 才能上线（见 8.1 的 T1）。第 1 或第 2 项不通过就停下报告；方案 B 另行决定，不在本规格里。

## 6. 运行阶段与协调者手册（定稿 #152，调研 #159）

### 6.1 八个阶段（编号 0 到 7）

| 阶段 | 进入条件 | 协调者做什么 | 退出条件 |
| --- | --- | --- | --- |
| 0 计划 | 维护者点了启动 | 自检；建集成分支和它的工作树；`run-create`；建「等待裁决」任务；写 `run.json` | 协调者包已写，没有阻止项 |
| 1 实现 | 票就绪：上游已合回，并发没满 | 从集成分支起点 `worker-start` | 收到 `worker_done`，带检查输出 |
| 2 复核 | — | 在票的工作树里重跑声明的检查 | 全部通过 |
| 3 合回集成分支 | — | `--no-ff` 合并；在集成工作树里再跑一遍检查 | 集成分支上有合并提交，检查通过 |
| 4 验收安装 | 全部合回，或维护者想先看 | 比哈希，变了才装；从集成工作树装；把批准命令交给维护者 | `status running`，哈希一致，`flowdeck_context` 有应答 |
| 5 请维护者验收 | — | 发验收报告 | 维护者的裁决；要改就回到阶段 1 |
| 6 合回 main | 维护者明确要求 | 合并；推送是另一个要求 | 本地 main 包含集成分支 |
| 7 清理 | 维护者明确要求 | 删工作树和分支 | 没有残留；每张任务要么已完成，要么有说明 |

阶段 1 到 3 按票循环。验收报告四部分：票和提交、协调者自己跑的检查结果、与规格不一致的地方、没有验证的东西。

### 6.2 手册十五条

开工：

1. 先读协调者包的第 1 节；有阻止项就什么都不跑。
2. 所有写入都在子工作树里做，不在已安装插件读取的工作区里写（`orca plugin list --json` 的 `source.reference`）。
3. 开工顺序：集成分支和它的工作树、`run-create`、「等待裁决」任务、`run.json`，然后才是第一批票。

每轮：

4. 走 4.4 的五步，走完停下等唤醒。
5. 检查没过：不合回；交回同一个 Worker，最多两轮；然后停下报告。
6. 冲突：先让原 Worker 合并集成分支并重跑检查。
7. `run-current` 为空：你已经不是协调者，不建任务、不派发、不答决策门。

问决定：

8. 用选择题，一轮问完，每题带推荐答案；问题和结论放在这一轮最后一段文字里。
9. Worker 在跑：在对话里问，记到「等待裁决」任务上。Worker 不在：`gate-create`，然后 `gate-resolve`。
10. 决定必须落盘。

工作区：

11. 新工作树第一步装依赖，命令写在票的规格和声明的检查里。
12. `AGENTS.md` 的规则块是插件生成的。发现意外改动，先 `git status` 和 `git diff` 查来源，不提交也不还原，写进报告。

验收与收尾：

13. 先安装，再请验收。
14. 合回 main、推送、清理，各自都要维护者明确要求；可以合并成一次提问。
15. 派错角色：停下这一张票，报告原则编号和 Worker 的原话，不自己改派。

### 6.3 手册在包里的位置和预算

- 协调者包固定四节：第 1 节「计划自检结果」，第 2 节「集成分支与启动命令」，第 3 节「容灾 5 步铁律」，第 4 节「协调者手册」。
- 手册最多 2,400 字，一条一行。基础预算从 1,500 改为 4,200；每票 850 和总上限 16,000 不变（`plugins/flowdeck/src/routing/budgets.ts:11-13`）。
- 超预算时的裁剪顺序：先裁每票的备用链细节，最后裁手册，铁律永不裁（`plugins/flowdeck/src/routing/brief-builder.ts:1289-1320`）。
- 启动提示加一句「手册在包的第 4 节」（`plugins/flowdeck/src/routing/brief-builder.ts:1350`）。

### 6.4 实现票规格的模板

每张实现票的规格固定包含：`[#票号]` 前缀、目标、改动范围、声明的检查（命令和预期结果）、第一步装依赖、起点分支（集成分支）、回报格式。只读票的规格另加路标（文件或范围）。

## 7. 宿主侧待提的要求与遗留问题

### 7.1 宿主侧要求（每条一个确定的要求和一个理由）

| 编号 | 要求 | 理由 |
| --- | --- | --- |
| H1 | `agent.status.changed` 事件带上失败事实：错误类别、HTTP 状态、不超过 512 字的错误文本 | 插件现在要再调一次 `orca agent read` 去猜原因，猜出来的也不是宿主自己的分类 |
| H2 | 给插件一个向对话发消息并等待这一轮结束的方法 | Host API 只有 `terminal.sendText`；短冷却之后重新唤醒、接替之后补发，都没有受支持的入口 |
| H3 | 把一次运行重新绑定到指定的会话：`orchestration.runUse` 带目标，或者自动完成 | `run-use` 只能由接替者自己执行；它不头一个做，交接就停在那里 |
| H4 | 宿主自己的限额识别要认得智谱的错误码 | 智谱的码全是 HTTP 429，宿主一律归成「服务方响应失败」，通知和面板都显示错类别 |
| H5 | 允许在有活动 Worker 的任务上开决策门 | 问题就是在 Worker 运行中冒出来的；现在 `gate-create` 返回 `task_not_startable`，记录只能另找地方 |
| H6 | 从文件夹安装、内容与已安装的相同时，把来源路径改成这次传入的路径 | 来源记录按内容哈希存；同哈希安装后 `source.reference` 仍指向旧路径，唯一的更正办法是卸载重装，而卸载会关掉面板页签 |

是否提给 Orca 上游，等维护者一句话。

### 7.2 遗留问题

1. T1 的五项真实启动验证还没做（见 8.1）。
2. dsh 的对话模式在这台机器上是否存在，未知。
3. 忙碌的对话收到编排邮件时是排队还是打断，没查到。
4. 手册在 GLM 上多花多少 token，没量过。
5. 标题规则的用词表、产品名表、工种划分，都只在 5 张票上验证过，要在历史计划上校准。
6. 昨天验收报告里的无头 Chrome 数字（264 格、78 格）没有独立复跑。
7. `orca worktree` 以任意提交为起点没有验证；仓库是否定义了 setup 钩子没查。
8. `docs/agents/workspace.yaml` 未跟踪，不是这次工作产生的。
9. 宿主侧 6 条要求还没有提给上游。

## 8. 垂直实施切片与写冲突矩阵

### 8.1 切片

**T1 真实启动验证**（需要维护者同意，会花 Antigravity 和 dsh 的额度）

在一个抛弃式工作区上做五项，每项写下命令和结果：

| 项 | 做什么 | 通过标准 |
| --- | --- | --- |
| 1 | `orca orchestration send --to run:<run_id>` 发一封邮件给绑定的 Antigravity 对话 | `orca agent read <会话> --json` 里出现引用邮件主题的新一轮 |
| 2 | 在那个对话里执行 `orca orchestration run-use --id <run_id>` | `run-show --full` 里 `coordinator_handle` 换成新对话，代数加一 |
| 3 | 重绑之前留一封未读邮件 | 新协调者 `check --json` 能取到它 |
| 4 | 从类似插件的进程里执行 `orca agent send` | 退出码 0，审计日志里有一行 |
| 5 | 在 Antigravity 对话里调 `flowdeck_context` | 有应答 |

**T2 识别链路**：失败帧归一；智谱错误码和重置时间解析；冷却到重置时间（5.5、5.6）。

**T3 角色类别与工种**：字段和存储；匹配步骤；导入建议和 `categorize` 动作；未归类角色不参加自动匹配；设置页的归类入口（第 2 节，2.7 的输入补全除外）。

**T4 只读工作区地图**（第 3 节）。

**T5 计划输入补全、确认视图与校准**：正文和标签进计划；规则读正文；历史计划校准；确认视图显示与改写；面板匹配器同源（2.7）。

**T6 计划原则清单与集成分支**：七条原则和自检；集成分支；协调者包第 1、2 节；「等待裁决」任务；`run.json`；规格模板；启动命令带 `--base-branch`（4.1、4.2、4.4、4.5、6.4）。

**T7 协调者手册与预算**：包的第 4 节；预算；启动提示；验收安装步骤进手册（6.3，手册第 11、13、14 条）。

**T8 派错处理与重派**：只读角色简报第一行；面板的重派入口；取消旧任务、建新任务的流程（4.3）。

**T9 协调者故障转移**：登记协调者、触发、写冷却、新开对话、交接提示词、`handoff.json`、面板横幅和两个按钮、通知（第 5 节）。

**T10 文档收口与发布记录**：回看 `AGENTS.md` 规则块的生成文字（`plugins/flowdeck/src/migration/rules-opt-in.ts:36-40`）；版本号；发布说明。

### 8.2 依赖与并行

- T2、T3、T4 互不依赖，可以并行。
- T5 等 T3。T6 等 T4、T5。T7 等 T6。T8 等 T3、T6。T9 等 T1 通过、T2、T7、T8。T10 等 T9。

### 8.3 写冲突矩阵（主要文件）

| 文件 | T2 | T3 | T4 | T5 | T6 | T7 | T8 | T9 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `plugins/flowdeck/src/routing/brief-builder.ts` | | | 写 | | 写 | 写 | 写 | 写 |
| `plugins/flowdeck/src/orchestration.ts` | | | | 写 | 写 | | 写 | 写 |
| `plugins/flowdeck/src/routing/classifier.ts` | | 写 | | 写 | | | | |
| `plugins/flowdeck/src/routing/demand-planner.ts` | | 写 | | 写 | 写 | | | |
| `plugins/flowdeck/src/rpc-router.ts` | | 写 | | | 写 | | 写 | 写 |
| `plugins/flowdeck/src/routing/failover-classifier.ts`、`cooldown-store.ts`、`plugins/flowdeck/src/passive-cooldown-probe.ts` | 写 | | | | | | | 写 |
| `plugins/flowdeck/src/worker.ts` | | | | | | | | 写 |
| `plugins/flowdeck/src/routing/workspace-manifest.ts` | | | 写 | | | | | |
| `packages/flowdeck/src/panel/*` | | 设置页 | | 确认视图、匹配器 | 自检结果 | | 重派入口 | 横幅、按钮 |

由此得到两条串行链：`brief-builder.ts` 上的 T4 → T6 → T7 → T8 → T9；`orchestration.ts` 上的 T5 → T6 → T8 → T9。`classifier.ts`、`demand-planner.ts`、`rpc-router.ts` 的写入都落在这两条链的顺序里，不产生环。

## 9. 测试与门禁

- 每片合入前：`npm run check`（scripts、panel、worker、inspect）加上该片自己的用例；改了协议另跑 `npm run gen:contract -- --check`；装好的插件上跑 `orca plugin test plugins/flowdeck`，不带 `--environment local`。
- 规划阶段 0 次模型调用：T3、T5、T6 的用例都在无模型环境下跑通。

各片必须有的用例：

| 片 | 用例 |
| --- | --- |
| T2 | 真实形状的 1308 记录（`kind: "error"` 和助手消息两种落点）被识别成 `usage_limit`，冷却截止时间等于文本里的重置时间加 30 秒；1302 仍是阶梯；没有时间戳是 60 分钟；`interruption` 和 `cancellation` 不触发 |
| T3 | 七条归类规则在 13 个角色上给出 2.2 的表；未归类角色不出现在自动匹配结果里；产品名规则在没有提到该产品的票上排除它；显式指定仍然优先 |
| T4 | 用 #145 的票面生成地图：有目录图和递归文件数，每个范围根至少一条 `src/` 路径，不超过 2,048 字节，来源不再是 `maxBytes` 截断；路标全是存在的文件时仍是精确清单 |
| T5 | #145 到 #149 五张票按 2.5 得到：设计 UI 设计师、内置实现工程师、设计 UI 设计师、内置实现工程师、内置测试工程师；只在标题上和标题加正文两种输入都要过；确认视图的依据显示正确 |
| T6 | 七条原则各有阻止、提示、通过的用例；有阻止项时不写包；每张实现票的启动命令都带 `--base-branch`；防冲突边标成「避免同时改同一处」 |
| T7 | 包的四节顺序固定；手册不超过 2,400 字；超预算时手册最后裁、铁律不裁；启动提示里有「手册在包的第 4 节」 |
| T8 | 只读角色的简报第一行是那句停止指令；重派后旧任务被取消、新任务正文除角色简报外不变；一张票不会出现两条活动任务 |
| T9 | 模拟登记协调者的最后一轮失败且带 1308：先写 `agent:claude` 的冷却，再新开对话，交接提示词的头一条命令是 `run-use`，`handoff.json` 多一条；1302 不转移；拿不准的错误只发通知 |

## 10. 验收矩阵

| 编号 | 验什么 | 怎么验 | 通过标准 |
| --- | --- | --- | --- |
| A1（G1） | 角色派得对 | 用插件的匹配函数离线重放 #145 到 #149；在确认视图里看一遍 | 五张票的角色与 2.5 一致；改代码的票没有落到只读角色上 |
| A2（G2） | 依赖票站在成果之上 | 在抛弃式仓库上跑一次两张票的运行，B 依赖 A | B 的工作树起点提交包含 A 的合并提交；A 合回之前 `task-list --ready` 里没有 B |
| A3（G3） | 只读票拿得到路径 | 用 #145 的票面生成只读工作区地图 | 有目录图和 `src/` 路径，不超过 2,048 字节 |
| A4（G4） | 协调者接得上 | T1 五项通过之后，和维护者约一次真实演练；自动化用例见 T9 | 演练里接替者自己完成 `run-use`，接着推进，没有重复提问 |
| A5（G5） | 阶段和手册到位 | 读协调者包；按阶段走一遍验收安装 | 包有四节；手册不超过 2,400 字；从集成工作树装出的版本能通过 `flowdeck_context` 应答 |

## 11. 签字记录

定稿方式：四张定稿票按 `/goal 慢慢推进到地图结束` 在推荐答案上关闭。维护者可以整份回复「全部同意」，也可以按编号推翻；推翻时改对应定稿票的评论和本文件。

| 问题 | 推荐答案（已采用） |
| --- | --- |
| Q1 类别和工种的集合 | 4 个类别，2 个保留；6 个工种 |
| Q2 未归类的角色 | 不参加自动匹配，可手动指定 |
| Q3 票是否改代码 | 规格票默认是；地图票按标签 |
| Q4 正文和标签喂给计划生成 | 是，和类别规则同片上线 |
| Q5 只读工作区地图 | 范围根、深度 2 的目录图、余量给票点名的文件 |
| Q6 七条原则清单 | 阻止 5 条，提示 2 条 |
| Q7 派错之后 | 协调者只停报；维护者在面板上重派；换角色是新任务 |
| Q8 走向 | 合回一张、解锁一批，不再固定波次 |
| Q9 检查没过 | 不合回，同一个 Worker 最多两轮 |
| Q10 协调者故障转移 | 插件触发并启动接替者；五项真实启动验证是上线门槛 |
| Q11 运行阶段与手册 | 8 个阶段（编号 0 到 7），15 条手册，手册不超过 2,400 字 |
| Q12 1308 的冷却 | 冷却到真正的重置时间 |

## 12. 例外与推迟

- 例外：宽泛重构这类必须共用一条分支的规格，仍可用原有的串行写冲突边，不另开集成分支。
- 推迟：成员侧的跨引擎分组；方案 B；自动切回原引擎；把 `division` 合并进 `category`。
