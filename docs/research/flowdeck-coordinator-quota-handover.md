# FlowDeck 协调者（Coordinator Chat）额度耗尽后自动交接：检测、状态、唤醒与 GLM 冷却的一手事实报告

- **研究工单**：`mm-zcx/Orca-plugin#158`（规划票；本文的决策清单供 grilling 票 `#151` 拍板）
- **调研日期**：2026-12-23
- **实测宿主环境**：macOS arm64，本机 Orca CLI `1.4.318`（`orca --version`；`/Applications/Orca.app` 2026-12-21 更新）。Host API 仍为 `1.10`：`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`（342 行）。仓库 `main@e97d045`。全程只读：没有创建 Run、Task、worktree、chat 或 agent，没有改 `~/.orca/flowdeck/` 与 `~/.claude/`。脚本与原始输出都在 `/tmp/fd-coordinator-handover/`（下文以 `$S` 代指）。
- **一手信源清单**：
  1. Orca 1.4.318 CLI 帮助原文：`$S/cli-help.txt`（`orca orchestration <cmd> --help` 全部子命令）、`$S/cli-agent-sub-help.txt`（`orca agent send|wait|show|read|installed|models`）、`$S/cli-agent-launch-help.txt`、`$S/cli-agent-list.json`、`$S/cli-agent-installed.json`。
  2. Host API 1.10 类型声明副本：`$S/host-orca-host-1.4.318.d.ts`（原件 `/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`）。
  3. Orca 1.4.318 宿主实现（只读解包）：`/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/` 下的 `shared/agent-session/failures/{agent-session-failure,agent-session-usage-limit,agent-session-status-row-failure-kinds}.js`、`shared/agent-session/lifecycle/launch/agent-session-caller-env.js`、`shared/agent-launch/environment/structured-session-marker.js`、`cli/orchestration/runs/run-handlers.js`、`cli/orchestration/identity/terminal-identity.js`、`cli/skills/bundled-skill-guides.js`；以及从 `app.asar` 只读抽出的打包块 `$S/asar/out/main/chunks/packed-backend-TDo1aHff.js`（8.85 MB，下称 `TDo`）、`packed-backend-lazy-orchestration-db-BvKmtbJ3.js`（下称 `ODB`）。抽取工具 `$S/asar_tool.py`，上下文查看器 `$S/ctx.py`。
  4. 本机真实失败样本（只读，只引用错误码与文案形状）：Claude Code 转录 `~/.claude/projects/**/*.jsonl`（归一化结果 `$S/glm-api-error-shapes.txt`）；Orca 会话日志副本 `$S/db/asd.db`（`~/Library/Application Support/orca/agent-session-domain.db` 的拷贝）与编排库副本 `$S/db/orch.db`（`orchestration.db` 的拷贝）；`orca agent read` 实样 `$S/agent-read-sample.json`（脱敏脚本 `$S/mask_read.py`）。
  5. FlowDeck 源码：`plugins/flowdeck/src/{orchestration.ts, worker.ts, passive-cooldown-probe.ts, chat-registry.ts, delivery.ts}`、`plugins/flowdeck/src/routing/{failover-classifier.ts, cooldown-store.ts, brief-builder.ts, demand-planner.ts}`、`plugins/flowdeck/src/orca-compat/orchestration-observer.ts`。
  6. 2026-12-15 设计（git checkpoint `f9edf48:.scratch/engine-failover/`）：`$S/engine-failover/{map.md, issues_01…08, research_01…03}`。
  7. 智谱官方错误码页 <https://docs.bigmodel.cn/cn/faq/api-code>（页面 lastModified 2026-11-23）与套餐说明 <https://docs.bigmodel.cn/cn/coding-plan/usage-notes>。

---

## 核心摘要（面向 #151 拍板）

1. **协调者的额度耗尽今天是"看不见"的，而不是"看见了你没处理"。** `agent.status.changed` 只带 `mainAgent.outcome === 'failure'`（`orca-host.d.ts:314`），插件随后用 `orca agent read` 读会话；但真实输出是 `entries[]` 里的 `{kind:'error', text}` / `{kind:'message', role:'assistant', text}`，而插件只认 `role === 'system'` 的 `blocks[].failure|providerFrame`（`failover-classifier.ts:442-480`、`passive-cooldown-probe.ts:106-119`），于是落到 `no_structured_failure`（`passive-cooldown-probe.ts:305-308`）。本机 5 个 Orca 会话、20 条 Claude Code 真实记录都是这个形状。
2. **额度用完与并发上限可以靠错误码分开，之前的"无法分辨"结论过时了。** Claude Code 经 GLM 的 429 最终行会回显网关正文：`API Error: Request rejected (429) · [1308][已达到 5 小时的使用上限。您的限额将在 2026-12-14 00:40:45 重置。][<request id>]`（时间已归一化）。官方码表：1302 并发/频率、1305 过载、1308 5 小时上限、1310 周/月上限、1316/1317 上限且余额不足，全部 HTTP 429。`next_flush_time` 只是消息模板里的占位符，被替换成时间后进入正文，**原始 429 body 不会到达插件**；重置时间要从中文句子里解析。
3. **交接在 Orca 侧是现成的：后继会话自己跑 `orca orchestration run-use --id <run_id>`。** 宿主实现直接改写 `runs.coordinator_handle / coordinator_pane_key / coordinator_orca_session_id`，`consumer_generation + 1`，并 `fenceUnacknowledgedMailboxDeliveries('run:<id>')`（`ODB` 第 1026 行）；旧协调者不会被停掉，只是失去这个 Run。插件进程没有编排身份，不能替后继者执行 `run-use`（`terminal-identity.js:19-48,152-166`），只能把命令预写进后继者的启动提示。
4. **状态基本都在磁盘上，缺的是"协调者脑子里的东西"。** `plan.json` + `coordinator-pack.md` + `specs/` 在 `<dataDir>/plans/<planId>/`；任务、派发、门禁、邮件在 `orchestration.db`（`tasks`、`dispatch_contexts`、`worker_dispatches`、`decision_gates`、`messages`），全部可以不绑定就读（`task-list --run`、`worker-list --run`、`gate-list --run`）。缺口：`plan.json` 没有 `runId`；协调包里没有 `run-use`、没有 `gate-create/gate-resolve`，Decision Gate 的问答只存在于旧聊天记录里。
5. **唤醒的关键未知仍是"非 Claude 引擎的 Chat 收到编排邮件后会不会起一轮"。** 宿主的 Chat 投递路径与引擎无关（`TDo` 第 2527 行 `orchestrationStructuredMailboxPointerDelivery`；官方指南 "In a chat, each message arrives whole as its own message"），`orca agent send` 的帮助也不限引擎；但本机没有 Antigravity/dsh 协调者被 `worker_done` 唤醒过的样本，必须实测。
6. **1308 的冷却不需要新机制，只需要把重置时间算出来。** `cooldown-store.ts:330-360` 已有 `resetsAt + 30s` 优先路径；缺的是从错误文案里解析 `[1308]` 与 `您的限额将在 … 重置`。1302/1305 继续走 2/5/15 分钟阶梯，不触发交接。
7. **四项必须改宿主**：向插件暴露聊天轮次的失败事实；给 worker 一个向 Chat 发消息的 Host API；让 Run 可以被重绑到指定会话（或由宿主自动重绑）；让宿主自己的用量上限解析器认识 GLM 码（否则每个客户端都要重新解析中文）。

---

## 一、问题（Question）

维护者的原话：「其实我还要提有一点，就是我的claude code 使用的是智谱的模型，有 5 小时的限制，导致用量用完后，不能自动切换到其他有余量的模式下继续进行」。

已定：交接是自动的，沿协调者现有的 Fallback Chain，先 Antigravity、后 DeepSeek Harness（`dsh`）。要回答六件事：协调者自己因额度停摆时插件怎么知道、怎么与并发限制区分；后继者需要什么状态才能不问维护者接着干；插件能不能唤醒 Antigravity/dsh 上的后继者；与 2026-12-15 成员侧设计的关系；哪些离不开宿主改动；1308 的冷却怎么算到真实重置点。

## 二、逐问发现

### 2.1 检测：插件怎么知道协调者停了，为什么停

**信号链（今天）**

- 唯一的实时信号是 `agent.status.changed`，载荷只有 `state` 与 `mainAgent.{state, outcome, stateStartedAt}`（`orca-host.d.ts:314`）。插件在 `worker.ts:1284-1299` 分发：`outcome === 'failure'` 才进被动探针 `passiveCooldownProbe.handleAgentStatusChanged`。
- 本机日志证实 GLM 1308 那一轮在宿主里的记录是 `lastTurn = {state:'settled', outcome:'failure', reply:'API Error: R…'}`（`$S/db/peek5.py`），错误状态行是该轮最后一项，之后直到有人再发消息前没有任何新项。所以 `outcome === 'failure'` 这一步对 1308 是成立的。
- 探针随后跑 `orca agent read <id> --limit 5 --json`（`orchestration-observer.ts:330-368`）。CLI 1.4.318 的真实返回：`result` 键为 `agent, entries, kind, limited, orcaSessionId, source`，尾部两项是 `{"kind":"message","role":"assistant","text":"API Error: …"}` 与 `{"kind":"error","text":"API Error: …"}`（`$S/agent-read-sample.json`，脱敏输出见 `$S/mask_read.py`）。

**断点**：`extractTrailingSystemMessages` 只收 `role === 'system'`（`passive-cooldown-probe.ts:106-119`），`extractStructuredFailureFromTranscript` 只读 `role === 'system'` 的 `blocks[].failure|providerFrame`（`failover-classifier.ts:442-480`）。真实条目没有 `role`，于是 `no_structured_failure`，既不写冷却也不可能有交接。测试夹具全是 `role:'system'` 形状（`__tests__/acceptance-v10.test.ts:1059`、`__tests__/routing-core.test.ts:609`），所以现有测试没有暴露这个漂移。这是 FlowDeck 侧的缺口，数据本身已经到了插件手里。

**宿主自己怎么归类**：宿主对 Claude 的失败只在 `error === 'rate_limit'` 且文案匹配 Anthropic 句式时才标 `usageLimitReached`（`TDo` 第 2645 行 `function VPa`；正则 `RPa=/all available accounts have exhausted a shared session or weekly usage limit/i`、`zPa=/earliest reset at …/`、`SPa=/^Claude AI usage limit reached\|(\d{9,11})/`、`CPa=/^You(?:'|\u2019)ve hit your ((?:[\w-]+ )*)limit\b/`、`EPa=/\bresets … (am|pm)/`），否则标 `providerResponseFailed`。GLM 的中文正文一条都不匹配。会话日志里这一项存成 `{kind:'status', tone:'error', text:'API Error: Request rejected (429) · [1308][…]', providerFrame:{provider:'claude', kind:'message:result:success', payload:{head:…}}}`（`$S/db/peek4.py`），没有 `httpStatus`、没有 `usageLimit`、没有 `resetsAt`。

**错误码怎么分（官方码表 + 本机样本）**

| 码 | HTTP | 官方文案（模板） | 含义 | 本机真实样本 | 建议归类 |
| --- | --- | --- | --- | --- | --- |
| 1302 | 429 | 您的账户已达到速率限制，请您控制请求频率 | 并发/频率 | 无 | `rate_limit_429`，2/5/15 分钟阶梯，不交接 |
| 1305 | 429 | 该模型当前访问量过大，请您稍后再试 | 过载 | 无 | 同上 |
| 1308 | 429 | 已达到 ${number} ${unit} 的使用上限。您的限额将在 ${next_flush_time} 重置 | 5 小时额度 | 20 条 Claude Code 记录、6 条 Orca 状态行，全部此形状 | `usage_limit`，冷却到解析出的重置点；触发交接 |
| 1309 | 429 | GLM Coding Plan 套餐已到期 | 套餐 | 无 | `auth_or_billing`；交接 |
| 1310 | 429 | 您已达到每周/每月使用上限，您的限额将在 ${next_flush_time} 重置 | 周/月额度 | 无 | `usage_limit` + 重置点；交接 |
| 1313 | 429 | 公平使用策略限制 | 风控 | 无 | `rate_limit_429`；不交接 |
| 1316 / 1317 | 429 | 已达到 5 小时 / 7 天使用上限，主账号余额不足…限额将在 {next_flush_time} 重置 | 额度 + 余额 | 无 | `auth_or_billing` + 重置点；交接并提示充值 |
| 1113 | 429 | 您的账户已欠费，请充值后重试 | 欠费 | 无 | `auth_or_billing`（现有 `BILLING_EXHAUSTED_RE` 不含此句，需补） |

真实样本时间跨度 2026-12-12 至 2026-12-22，见 `$S/glm-api-error-shapes.txt`；样本里重置时间与错误时间相差 40 分钟到 5 小时不等，与"滚动 5 小时窗口"一致，时区为本机本地时间（Asia/Shanghai）。

**`next_flush_time` 会不会到插件**：不会。宿主代码（解包目录 + 抽出的打包块）与本机日志里都没有 `next_flush_time` 这个键；官方示例的错误体是 `{"error":{"code":"1001","message":"…"}}`，占位符只出现在 message 模板里。可用的是文案里的 `[1308]` 与 `您的限额将在 <YYYY-MM-DD HH:MM:SS> 重置`。

**Antigravity / dsh 自己的额度信号**（后继者也会耗尽）：宿主对 Antigravity 有单独的 `limit`/`isAccountSpent` 描述符，从 `mainAgent.failure.message` 解析重置秒数（`TDo` 第 260 行 `rVe`、第 1747 行 `nRn`）；dsh 的 headless 约定是 `dsh: QUOTA: …` 与 `RATE_LIMIT`（`$S/engine-failover/research_03-…md` 第 61-64 行），Chat 模式文案未验证。

### 2.2 状态：后继者要不问人接着干，需要什么、在哪里

| 状态 | 今天在哪里 | 持久？ | 后继者怎么拿 |
| --- | --- | --- | --- |
| 计划、波次、每票的 create/start/retry-1 命令、角色、隔离方式、依赖 | `<dataDir>/plans/<planId>/plan.json`（本机实样 39 KB，键含 `tasks[].taskCreateCommand / workerStartCommand / retryRecipes[].retryCommand / dependsOn / isolation / roleKey`）与 `coordinator-pack.md`（6 KB）、`specs/*.md` | 是（`brief-builder.ts:1148-1247` 渲染，0600 落盘） | 读文件即可，引擎无关 |
| `runId` | 不写回：`plan.json` 无此键；`orchestration.ts:581-590` 只把 `chatRef / orcaSessionId` 放进内存里的 `pendingLaunches`（15 分钟 TTL） | 否 | 用 `orca orchestration run-show --id <run> --json --full` 的 `coordinator_handle`（Chat 协调者为 `orca_session_id:<id>`）与已登记的协调者 Chat 对上；`run-list --json` 只返回 `id, objective` |
| 任务状态、结果、依赖 | `orchestration.db` 表 `tasks(status, result, deps)` | 是 | `orca orchestration task-list --run <run_id> --json`（插件已有 `listTasks`，`orchestration-observer.ts:204-215`） |
| 派发与 worker 状态、失败计数、启动参数 | 表 `dispatch_contexts(status, failure_count, last_failure, assignee_orca_session_id)`、`worker_dispatches(state, stage, start_options, last_error)` | 是 | `orca orchestration worker-list --run <run_id> --json`（插件已有 `listWorkers`，`:226-234`） |
| Decision Gate 的问题、选项、裁决 | 表 `decision_gates(question, options, status, resolution)` | 是 | `orca orchestration gate-list --run <run_id> --json`（"--run inspects a named Run without binding"） |
| 未读邮件（`worker_done`、`escalation`、`question`） | 表 `messages(read, sequence)`、`deliveries` | 是 | 后继者绑定后 `orca orchestration check --json` 取最早未读批次；`inbox --terminal run:<run_id>` 可回看 |
| 协调者在对话里问过维护者的门禁答案、临时改的角色/模型、维护者的口头约束 | 只在旧 Chat 的对话记录里 | 否 | **缺口**。协调包从未提及 `gate-create / gate-resolve`（`brief-builder.ts:1175-1244` 只有 run-create、task-create、worker-start、retry-1 与铁律），所以门禁实际上是在聊天里问的，答案没有落盘 |
| 协调者 Chat 登记项 | `ChatRegistry` 持久化（`chat-registry.ts:90,221-261`） | 是 | 面板/插件用 |

**`run-use` 的确切语义**（CLI 帮助 `$S/cli-help.txt:39-41` + 宿主 `ODB` 第 1023-1026 行）：

- 后继会话运行 `orca orchestration run-use --id <run_id>`，宿主执行 `UPDATE runs SET coordinator_handle=?, coordinator_pane_key=?, coordinator_orca_session_id=?, coordinator_orca_session_id_generation=consumer_generation+1, consumer_generation=consumer_generation+1`，随后 `fenceUnacknowledgedMailboxDeliveries('run:<id>')`，并把调用者从它协调的其它 Run 上解绑。
- 旧协调者不会被停止，也不会收到通知；它只是不再拥有这个 Run，之后再跑 `run-current` 会得到空。
- 拒绝条件：Run 由配对的另一台 Orca 协调（`consumer_fenced`："Run … is coordinated from <label>, which stays its only coordinator"）；旧式采用且有未完成 legacy 工作时需要 `--takeover-legacy`，且必须在原协调者终端里跑。
- 身份：`--from` 缺省取注入的 `ORCA_AGENT_SESSION_ID`，其次 `ORCA_TERMINAL_HANDLE`（`terminal-identity.js:19-48`）。插件 worker 进程两者都没有，也没有结构化会话标记，会落到 `no_active_sender_terminal`（`:152-166`）。所以**重绑必须由后继者自己在它的会话里执行**，插件只能把命令写进它的启动提示。
- Antigravity 的 Chat 有编排身份：共享 `agy acp` 进程的工具 shell 带 `ANTIGRAVITY_CONVERSATION_ID`，Orca CLI 用 `ORCA_AGENT_SESSION_TOOL_TOKEN` 向宿主换一次会话身份（`agent-session-caller-env.js:11-45`）；非 bot 会话还带 `ORCA_MCP_TOKEN` 用于宿主 MCP 中继——这也回答了 12-15 设计里"非 Claude 引擎能否拿到插件 MCP 工具"的疑问的一半（机制存在，是否对 `flowdeck_*` 生效未验证）。dsh 不在该表的 `SHARED_TOOL_PROCESS_SESSION_FILES` 里，未验证。

### 2.3 唤醒：后继者在 Antigravity / dsh 上，插件能不能叫醒它

**今天 Claude Code 协调者是怎么被叫醒的**

- worker 发 `worker_done` 到 Run 信箱，宿主投递给绑定的协调者。官方指南："In a chat, each message arrives whole as its own message: act on it"；终端协调者则由宿主键入一条指向 `check` 命令的便签（`cli/skills/bundled-skill-guides.js`，`## When Orca wakes you` 一节，第 5008 行附近）。
- 投递实现按"结构化会话"而非按引擎：`orchestrationStructuredMailboxPointerDelivery` 通过 `resolveStructuredTarget` 解析任意结构化会话的托管权（`TDo` 第 2527 行、第 2672 行 `structuredMailboxCustody`）。`run-use` 之后，发往 `run:<id>` 的邮件自然落到新协调者。
- 现行协调者提示已经要求"启动当前就绪波次后立即停止工具调用，等待 Orca 反应式唤醒"（`brief-builder.ts:1355`），与"结束本轮、靠邮件唤醒"的模型一致，不依赖 Claude 专有的 hook。

**12-15 设计里"只有 Claude Code 有唤醒机制"的说法要修正**：那说的是引擎自身的机制（后台任务、`codex exec resume` 等）。Orca 的 Chat 邮件投递走的是和 `orca agent send` 相同的会话提交路径，而 `agent send` 的帮助写明只拒绝终端 agent、不限引擎（`$S/cli-agent-sub-help.txt:18-23`）。因此**理论上**Antigravity/dsh 的 Chat 协调者会被同样的邮件唤醒；**但没有实测样本**，而且有三条限制：

1. 后继者必须以 Chat 启动（`orca agent launch --surface chat`）；终端形态会被 `agent send` 拒绝，且终端协调者的唤醒是另一条 PTY 路径。
2. dsh 在本机没有任何 Chat 样本（`$S/cli-agent-list.json`：4 个 antigravity、2 个 claude），dsh 的 Chat 模式是否已开启未验证；帮助写明 dsh 的 `--model/--effort` 只在 Chat 模式生效。
3. 忙碌中的 Chat 会把邮件排在当前轮之后（"A busy chat queues the message behind its current turn"），`--now` 才打断；宿主投递编排邮件时用的是哪种，未验证。

**插件主动叫醒后继者（用于决策）**：`orca agent send <orca_session_id> <text> --json` 发送，`orca agent wait <request-id> --timeout <s>` 等本轮结束（最多 600 秒），`orca agent read` 读回复。插件 worker 已经用同一条 `runOrcaCliJson` 路径跑 `agent read`（`orchestration-observer.ts:361-368`），所以 `agent send` 在技术上可达；但 Host API 没有对应方法（`orca-host.d.ts` 全文无 `agent.send`），插件进程发出的 `agent send` 是否会被宿主审计/放行未验证。

**如果唤醒不成立，最小的诚实替代**：插件自己推进 Run——按 `task-list --run` / `worker-list --run` 的状态轮询（`worker.ts:238-298` 已有 Run 轮询），就绪波次直接用 `plan.json` 里预编译的 `workerStartCommand` 启动，铁律用代码确定性执行，后继者只在 Decision Gate 时被 `agent send` 问一次并 `agent wait` 等答案。代价是协调者的判断力退化为规则，面板必须如实标出"当前由插件推进、协调者仅裁决"。

### 2.4 与 2026-12-15 设计的关系

| 12-15 概念 | 协调者交接 | 理由 |
| --- | --- | --- |
| 组（groups）/ 三档备用链 | **复用**协调者自己的 Fallback Chain（`coordinatorCandidate.candidatesStatus`、`compileFallbackChain({taskId:'coordinator'})`，`orchestration.ts:468-506`），不另建组 | 维护者已定"沿现有备用链，Antigravity → dsh" |
| `uncertain` 永不自动重试 | **复用**：只对 `settled + outcome failure` 且错误条目带额度/账户码的协调者交接；`unconfirmed`、`interruption`、`cancellation`、1302、1305 一律不交接 | 避免重复拉起协调者（ADR-0009 §2.4 的硬停原则） |
| 暂停阶梯（5 分钟起 ×2，上限 60） | **部分复用**：1302/1305 沿用现有 `rate_limit_429` 2/5/15 分钟阶梯；1308/1310 改为冷却到真实重置点 | 阶梯是为"分不清"设计的，现在能分清 |
| 一次失败即暂停 | **复用**（一次 1308 即交接） | 滚动 5 小时窗口内不会自愈 |
| `failover-state.json` | **新建** `handoff.json`（放 `plans/<planId>/`），不混入成员侧状态文件 | 语义不同：记录的是 Run 的协调者代际 |
| 手动固定 / 立即重试 / 清除暂停 | **复用**为面板三动作：钉住当前引擎、立即交接、清除冷却 | 与 `flowdeck_routing` 现有动作同形 |
| 成员侧"只换成员不换领队" | **推翻**：这张票就是换领队 | 维护者的新需求 |
| 领队换引擎后"调 `tar_status` 接续" | **升级为**：`run-use` + `handoff.json` + `plan.json` | 现在有 Run 可绑 |
| 需新建 | 失败条目归一化（`kind:'error'`）、GLM 码解析、交接提示（含 `run-use`）、`handoff.json`、代际事件与横幅、门禁落盘规则 | 上文各节 |

### 2.5 离不开 Orca 宿主改动的事

1. **在 `agent.status.changed`（或新事件）里带上失败事实**：`mainAgent.failure = {kind, httpStatus?, detail.text ≤ 512}`。理由：Host API 没有任何读取 Chat 会话的方法（`orca-host.d.ts:36-289`），插件只能起 CLI 子进程读 `orca agent read`，而该输出的形状已经与插件的假设漂移（`kind:'error'` vs `role:'system'`），这是一切检测的地基。
2. **给 worker 一个向 Chat 会话发消息并等待本轮结束的方法**（等价 `agent.send` + `agent.wait`）。理由：叫醒后继者、向后继者要一个裁决，都只能靠 CLI；Host API 只有 `terminal.sendText`，对 Chat 无效。
3. **让 Run 能被重绑到指定会话**（`orchestration.runUse` 接受目标会话，或宿主在旧协调者会话结束/失败后自动转绑）。理由：`run-use` 只绑调用者，插件没有编排身份也不该冒充；今天交接能否成立取决于后继引擎是否正确执行一条 shell 命令。
4. **宿主自己的用量上限解析器认识 GLM 码**（`TDo` 第 2645 行 `VPa` 只认 Anthropic 句式）。理由：否则每条 `1308` 在宿主里都是 `providerResponseFailed`，`usageLimit.resetsAt` 永远为空，每个客户端都要重新解析中文。

### 2.6 GLM 1308 的冷却怎么算，代码放哪

- **公式**：`resetsAtMs = Date.parse(ts.replace(' ', 'T') + '+08:00')`，`ts` 取自 `您的限额将在 (YYYY-MM-DD HH:MM:SS) 重置`；随后沿用现有路径 `expiresAt = min(resetsAtMs + 30s, now + 24h)`，`resetsAtSource: 'provider'`（`cooldown-store.ts:330-333, 353-360`）。`MAX_COOLDOWN_TTL_MS = 24h` 对 5 小时窗口足够；1310 的周上限超过 24 小时时会在 24 小时后放行、下一次失败再冷却，可接受。
- **解析不到时间戳时**：1308/1316 仍判 `usage_limit`，但用阶梯最高档 60 分钟（`cooldown-store.ts:37-42`），下一次失败会重新探针。
- **代码位置**：
  1. `plugins/flowdeck/src/routing/failover-classifier.ts`：新增 `GLM_ERROR_CODE_RE = /\[(\d{4})\]\[/` 与 `GLM_RESET_RE = /您的限额将在 (\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}) 重置/`，一个纯函数 `parseGlmQuotaSignal(text): {code, resetsAtMs} | null`；码表映射按 2.1 的表；`FailureSignalInput` 已经有 `resetsAt` 入口，`classifyFailureForCooldown` 的 `'providerframe'` 分支（`:335-361`）在 `RATE_LIMIT_429_RE` 命中前先查 GLM 码，把 `usage_limit` 与 `resetsAtMs` 一起返回。
  2. `plugins/flowdeck/src/passive-cooldown-probe.ts`：在 `extractTrailingSystemMessages` 之前把 `entries[]` 归一化——`kind === 'error'` 或 `role === 'assistant'` 且文本以 `API Error` 开头的条目映射成 `{role:'system', blocks:[{providerFrame:{tone:'error', text}}]}`；并补 `__tests__` 夹具（用 `$S/agent-read-sample.json` 的形状，不含正文）。
  3. `plugins/flowdeck/src/routing/cooldown-store.ts`：窗口计算不改；只把 1113 的中文欠费句补进 `BILLING_EXHAUSTED_RE`（`failover-classifier.ts:81-82`）。
- **与交接的衔接**：冷却键是 `agent:claude`（`failover-classifier.ts:208-211`）。`resolveCoordinatorCandidate` 本来就跳过冷却中的跳（`demand-planner.ts:234-302`），`hopsToTry` 也按 `candidatesStatus` 过滤（`orchestration.ts:501-506`）；只要冷却先于交接启动写入，后继者自然从 Antigravity 起。

## 三、可行性裁决

| 子问题 | 裁决 | 依据 |
| --- | --- | --- |
| 1a 用 `agent.status.changed` 知道协调者一轮失败 | 今天就行 | `orca-host.d.ts:314`、`worker.ts:1284-1299`、本机日志 `lastTurn.outcome='failure'` |
| 1b 读到失败原因（`orca agent read`） | 今天就行，但是 CLI 依赖 | `orchestration-observer.ts:330-368`、`$S/agent-read-sample.json` |
| 1c 插件目前能识别 GLM 1308 | **需要 FlowDeck 改动** | `kind:'error'` 条目不被 `failover-classifier.ts:442-480` 识别 |
| 1d 额度用完 vs 并发限制 | 今天就行（靠错误码），需 FlowDeck 改动才会被用上 | 官方码表 + 20 条真实样本只含 1308 |
| 1e `next_flush_time` 原始字段到达插件 | 不会到达，也不需要 | 宿主代码与日志无此键 |
| 2a 计划/任务/派发/门禁/邮件持久且可不绑定读取 | 今天就行 | `plan.json`、`orchestration.db` 各表、`task-list/worker-list/gate-list --run` |
| 2b `runId` 写回计划 | 需要 FlowDeck 改动 | `orchestration.ts:581-590` 只存内存 |
| 2c 门禁问答落盘 | 需要 FlowDeck 改动（协调包规则） | `brief-builder.ts:1175-1244` 无 gate 命令 |
| 2d `run-use` 让新会话接管并替换旧绑定 | 今天就行（由后继者自己执行） | `ODB` 第 1026 行、`$S/cli-help.txt:39-41` |
| 2e 插件替后继者执行 `run-use` | 做不到（需宿主改动） | `terminal-identity.js:152-166` |
| 2f Antigravity Chat 具备编排身份 | 今天就行（按源码） | `agent-session-caller-env.js:11-45` |
| 2g dsh Chat 具备编排身份 | 未验证 | 不在 `SHARED_TOOL_PROCESS_SESSION_FILES` |
| 3a Orca 邮件唤醒 Antigravity/dsh Chat 协调者 | 未验证（需真实启动） | 投递路径与引擎无关，但无样本 |
| 3b 插件经 `orca agent send` 叫醒 Chat | 今天就行（CLI），Host API 需宿主改动 | `$S/cli-agent-sub-help.txt:4-23`、`orca-host.d.ts` 无 `agent.send` |
| 3c 插件自驱 Run、后继者只裁决 | 需要 FlowDeck 改动（备选） | `worker.ts:238-298` 已有轮询 |
| 4 复用 12-15 的 `uncertain` 不重试 / 手动三动作 | 需要 FlowDeck 改动 | 2.4 表 |
| 5 失败事实进事件、Chat 发消息进 Host API、Run 重绑到指定会话、宿主识别 GLM 码 | 需要宿主改动 | 2.5 |
| 6 1308 冷却到真实重置点 | 需要 FlowDeck 改动（解析），窗口计算已存在 | `cooldown-store.ts:330-360` |

## 四、给 #151 的决策（编号、推荐答案、理由）

1. **触发条件**：只对已登记的协调者 Chat、`outcome === 'failure'` 且轮次已 `settled`，并且尾部错误条目带 1308 / 1310 / 1316 / 1317 / 1318-1321 / 1309 / 1314 / 1315 / 1113 时交接；`unconfirmed`、`interruption`、`cancellation` 一律不交接；1302、1305 只写短冷却；其它网络类错误不处理。理由：与 12-15 的"uncertain 永不自动重试"同源，杜绝双协调者。
2. **交接动作**：沿协调者 Fallback Chain 取下一个 `eligible` 跳，以 `orca agent launch --surface chat` 拉起**新** Chat，不续用旧 Chat。理由：旧 Chat 的上下文属于已耗尽的引擎，且 Orca 的"切换 Chat 提供方"不是插件能用的 API。
3. **后继者的第一条命令**：`orca orchestration run-use --id <run_id>`，之后读 `plan.json`、`handoff.json`，再 `task-list --run` / `worker-list --run` / `gate-list --run` / `check`。理由：2.2 的状态表；`run-use` 必须由后继者自己跑。
4. **旧协调者**：不自动关闭，ChatRegistry 标为「已交接」，面板横幅 + 1 条通知（事件 `coordinator_succeeded`，复用 `routing_failover_switched` 的节流）。理由：维护者可能要回看；重复通知是噪音。
5. **交接状态文件**：`<dataDir>/plans/<planId>/handoff.json`，代际追加：`runId, planId, generation, fromChat, toChat, reasonCode, resetsAt, at, tasksSummary, openGates`。理由：引擎无关、无 GitHub 写、面板可直接读。
6. **`runId` 落盘**：协调者执行 `run-create` 后，插件用 `run-show --full` 的 `coordinator_handle` 对 `orca_session_id:<id>` 反查并写入 `handoff.json`（不要求协调者回报）。理由：协调包不依赖任何引擎的自觉。
7. **门禁落盘规则**：协调包新增"每个 Decision Gate 先 `gate-create` 再问人，答案 `gate-resolve` 并追加到 `handoff.json`"。理由：答案今天只在旧 Chat 里。
8. **唤醒假设**：按"Orca 的 Chat 邮件投递与引擎无关"实现，提示词对所有引擎统一写"结束本轮，等 Orca 唤醒"；把第五节第 1、2 项实测作为实现运行的放行门。理由：没有反证，但不能靠信念发布。
9. **备选**：插件自驱 Run 只在 8 的实测失败时启用，v1 不做。理由：先把最诚实的路径走通。
10. **冷却**：1308/1310 → `usage_limit` 到解析出的重置点（+30 秒，上限 24 小时），无时间戳 → 60 分钟；1302/1305 → 现有 2/5/15 分钟阶梯；1316/1317/1113 → `auth_or_billing`。理由：2.6。
11. **切回**：GLM 恢复后不自动迁回；当前 Run 留在后继者直到结束，下一个 Run 由备用链重新解析。理由：没有回迁 API，避免抖动。
12. **默认开关**：随实现默认开启。理由：维护者明确要自动切换；12-15 的"默认关"是成员侧的决定。

## 五、未验证项与验证命令

以下每项都需要真实启动（会消耗额度），本次未执行。

1. **Antigravity Chat 收到编排邮件后起一轮**。在一次性目录里：`orca agent launch --agent antigravity --worktree path:<scratch-ws> --surface chat --prompt "<让它 run-create 并结束本轮>" --json`；另开一个终端对同一 Run `orca orchestration send --to run:<run_id> --type question --subject t --body b --json`；然后 `orca agent read <orca_session_id> --limit 5 --json` 看是否出现新轮，`orca agent wait <request-id> --timeout 120 --json`。
2. **Antigravity Chat 执行 `run-use` 能改绑**：在该 Chat 里让它运行 `orca orchestration run-use --id <run_id> --json` 与 `run-current --json`；外部用 `orca orchestration run-show --id <run_id> --json --full` 看 `coordinator_handle` 是否变成新的 `orca_session_id:<id>`、`consumer_generation` 是否 +1；旧协调者里 `run-current --json` 应为空。
3. **dsh 的 Chat 模式在本机可用**：`orca agent launch --agent dsh --worktree path:<scratch-ws> --surface chat --prompt ping --json`；帮助写明 dsh 的 `--model/--effort` 只在 Chat 模式生效。
4. **插件进程发出的 `orca agent send` 被宿主放行**：在与插件 worker 相同的环境（无 `ORCA_TERMINAL_HANDLE`）下 `orca agent send orca_session_id:<id> "<文本>" --json`，随后查 `~/Library/Application Support/orca/plugins-data/audit.log`。
5. **重绑后未读邮件不丢**：交接前后各跑一次 `orca orchestration inbox --terminal run:<run_id> --limit 50 --json`，再由后继者 `orca orchestration check --json`，确认拿到积压的 `worker_done`（`fenceUnacknowledgedMailboxDeliveries` 对未确认投递的处理未读源码）。
6. **1302 / 1305 / 1310 等在 Claude Code 里的最终行**：只能等真实发生；届时用 `rg -o --no-filename '"text":"API Error[^"]{0,170}' ~/.claude/projects/ | sort | uniq -c` 归一化后补进 2.1 的表。
7. **非 Claude 引擎能否拿到 `flowdeck_*` MCP 工具**：在 Antigravity Chat 里让它调用 `flowdeck_context`；机制线索是 `ORCA_MCP_TOKEN` 与 `ORCA_ACP_DIRECT_MCP_AGENT`（`agent-session-caller-env.js:38-41`）。
8. **Orca 升级后 `agent read` 的条目形状**：每次升级后对同一会话重跑 `python3 -I $S/mask_read.py <sample.json>`，确认 `kind:'error'` 仍在。

相关文件（均在 `/tmp/fd-coordinator-handover/`）：`cli-help.txt`、`cli-agent-sub-help.txt`、`cli-agent-launch-help.txt`、`cli-agent-list.json`、`cli-agent-installed.json`、`host-orca-host-1.4.318.d.ts`、`asar_tool.py`、`ctx.py`、`asar/out/main/chunks/*.js`、`glm-api-error-shapes.txt`、`agent-read-sample.json`、`mask_read.py`、`db/asd.db`、`db/orch.db`、`db/peek3.py`、`db/peek4.py`、`db/peek5.py`、`db/peek6.py`、`run-list.json`、`run-show-full.json`、`engine-failover/*.md`。
