# Ponytail Band & Board 遥测实现与 Orca FlowDeck 宿主观测面调研报告

- **研究工单**：[`mm-zcx/Orca-plugin#123`](https://github.com/mm-zcx/Orca-plugin/issues/123)（父规划地图 `#121`）
- **调研日期**：2026-12-21
- **上游 Ponytail 核查基线**：
  - 仓库：`https://github.com/DietrichGebert/ponytail`
  - 精确 Commit SHA：**`c01848810e995f356b91dfcf5d1d24fa8c5dda67`**（`PR #1663`: *Show recorded subagent usage when older chat totals disagree*）
  - 发布版本：`@dietrichgebert/ponytail@5.4.0`（`package.json:2-3`）
- **本机 Orca 与 FlowDeck 核查基线**：
  - 实装 Orca 版本：**`1.4.315`**，Host API **`1.10`**，`pluginApi: 1`（`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`）
  - 仓库基线：`mm-zcx/Orca-plugin` `origin/main` **`9308bd6`**（`Orca FlowDeck v1.0.0`）
- **术语约定**：全文严格遵循仓库根目录 [`GLOSSARY.md`](../../GLOSSARY.md) 规范术语（`Observation Coverage`、`SkillLens`、`Post-Adopt Baseline`、`Runtime Coordination`、`Workbench`、`Environment & Settings`、`Navigation Intent`、`WorkRoute`、`Orchestration Run`、`Coordinator Chat`、`Worker`、`Explicit Rule Opt-in` 等）。

---

## 核心结论摘要（面向 L3/L4 归属与权限护栏裁决）

1. **Ponytail Band & Board 是“轻量静态代码纪律 + 重型 Claude Code 私有账本引擎”的复合体**：
   - 其 **代码纪律指标**（代码复用率 `reuse_pct`、`reused`/`new`、悬空调用点 `callers_open`、最近编辑后测试通过态 `tests`）仅需 `git grep` + 正则定义提取 + 工具调用拦截，体量小（`metrics.ts` 324 行 + `definition-search.mjs` 32 行），**天然跨 Agent 可移植**。
   - 但其 **财务与会话账本指标**（`cost_usd`、`tokens_total`/`tokens_output`、5m/1h 缓存拆分、`agent_minutes`、子 Agent 归因、多 worktree / fork 去重与 `AbovePrompt` 实时悬浮条）强依赖 **Claude Code `2.1.290+` 私有插件模块运行时**（`claude-code` 的 `ui.render(AbovePrompt)`、`$.session.usage()`、`turn.complete`）以及 **`~/.claude/projects/` JSONL 转录 + Claude Desktop 元数据**，合计超过 **3,300 行**（`register.tsx` 630 行 + `ponytail-band-import.js` 1,917 行 + `threads.js` 946 行 + `ledger.js` 447 行），**无法原样跨 Agent 移植**。
2. **严守 ADR-0008（8 权限、禁 `history:read`、1 只观测 `agent.tool.after`、2 状态栏项）下，FlowDeck 的真实观测边界清晰可界定**：
   - **可原生跨 Agent 实现**：L3 通过 `Explicit Rule Opt-in`（`AGENTS.md`）、`Skill Projection` 与派发态 `Role Brief`/`--spec-file` 生效；L4 可对本机 Git 工作区基于 `git diff`/`git grep` 独立计算 `reuse_pct` 与 `callers_open`（100% 跨 Agent），并通过 `agent.tool.after` + `orca orchestration worker-read` 计算测试通过态 `tests`（覆盖受监管 `Worker` 与本机已挂 HTTP Hook 的终端 Agent）及粗粒度活跃耗时。
   - **明确 `Observation Coverage` 盲区**：无 `cost_usd`、无精准 Token（含缓存拆分）与子 Agent 计费；本机未挂 HTTP Hook 的自由 `Chat Session` / Codex CLI 无 `agent.tool.after` 事件；`ssh` / `wsl` / `relayed-wsl` 远端工作区既不触发 `agent.tool.after` 也受 ADR-0009 禁扫约束。
3. **局部放开约束的性价比极度不对称**：
   - **不建议放开 `agent.prompt.before`**：Orca 永不对人类键盘输入触发此 Hook（`orca-host.d.ts:333`），且 FlowDeck 本身已掌握 Path A/B 派发提示词构造，新增该 Hook 徒增串行延迟、审批摩擦与旧插件并存冲突。
   - **不建议在 FlowDeck 内放开 `history:read`**：`agent.listSessions` 仍**不含 `cost_usd`、不含缓存拆分、不含 subagent、不含 Antigravity IDE、不含 SSH**（`orca-host.d.ts:278`），却会直接违背 ADR-0008/0009 的 **零 WSL 唤醒红线**并显著抬高权限审批摩擦。
   - **高性价比零权限桥接**：若仅需在 FlowDeck 中查看本机 Claude Code 的费用/Token/历史趋势，**只读桥接 `~/.config/ponytail/band/`**（CSV + `board-threads.json` + 跳转 `board.html`）需 **0 新增权限、0 新增 Hook、0 WSL 唤醒、0 转录解析维护债**，只需在 UI 诚实标注 `Observation Coverage`。
4. **与暂缓独立插件 `SkillLens`（`#93` / ADR-0005）的归属界限分明**：
   - **FlowDeck**：聚焦“当前工作区 / 单工单 / 实时纪律与协作态势”（代码复用检查、悬空调用提醒、末次编辑后测试态、WorkRoute、路由并发/冷却健康）。
   - **SkillLens（未来独立插件）**：聚焦“跨会话 30 天纵向归因与技能/人设进化闭环”（`S_obs`、`Post-Adopt Baseline`、P1 回归、P2 模型错配、P3 缺陷摘要、`readBeforeEditRatio`/`verifyAfterEditRatio`），并按 ADR-0005 承载 `history:read` 权限与长期游标账本。
   - **Ponytail Band 只读桥接（可选）**：聚焦“Claude Code 个人/项目级消费与活跃热力图展示”，由外部 Ponytail 负责采集与加锁写入。

---

## 一、Ponytail Band & Board 内部实现全拆解

> 所有行号均对应 `DietrichGebert/ponytail@c01848810e995f356b91dfcf5d1d24fa8c5dda67`（v5.4.0）。

### 1.1 架构分层：L3 经典 Hooks vs L4 Band Module vs Statusline

Ponytail 在 `hooks/` 下将三类能力完全解耦：

| 组件 | 入口与核心文件 | 宿主机制 | 职责 |
| --- | --- | --- | --- |
| **L3 经典命令 Hooks** | `hooks/claude-codex-hooks.json:1-41`、`hooks/ponytail-activate.js`、`hooks/ponytail-subagent.js`、`hooks/ponytail-mode-tracker.js` | Claude Code / Codex / Copilot / Cursor / Qoder 经典 `SessionStart` / `SubagentStart` / `UserPromptSubmit` 命令 Hook | 读写 `$CLAUDE_CONFIG_DIR/.ponytail-active` 模式旗标（`off`/`lite`/`full`/`ultra`）、注入规则集与 `ponytail-map.js` 代码地图；`/ponytail band [on\|off\|import]` 由 `ponytail-mode-tracker.js:88-109` 拦截（且显式排除 Copilot/Codex/Qoder/CodeBuddy/Cursor） |
| **L4 Band & Board 模块** | `hooks/claude-band.json:1-6` → `hooks/band/register.tsx`（630 行）、`metrics.ts`（324 行）、`definition-search.mjs`（32 行）、`ledger.js`（447 行）、`rows.mjs`（105 行）、`navigation.mjs`（86 行）、`threads.js`（946 行）、`board.ts`（783 行）、`ponytail-band-import.js`（1,917 行） | **仅 Claude Code `2.1.290+`** 新型插件模块系统（`import { atom, read, update } from 'claude-code'`，`README.md:138`） | 在终端或 Claude Desktop 输入框上方渲染实时 Band（`ui.render` `AbovePrompt`），记录会话账本 CSV、构建 `board-threads.json` 与自包含 `board.html`，支持历史 JSONL 批量导入与 Webhook 推送 |
| **Shell Statusline 脚本** | `hooks/ponytail-statusline.sh:1-18`、`hooks/ponytail-statusline.ps1:1-24` | Claude Code `settings.json` `statusLine.command` | **仅读取 `$CLAUDE_CONFIG_DIR/.ponytail-active` 首行**并打印 ANSI `[PONYTAIL]` / `[PONYTAIL:MODE]`（`ultra` 为 173 琥珀色，其余 108 绿色）；**完全不读取 Band CSV 或任何遥测指标** |

### 1.2 核心指标逐项计算算法

#### (1) 代码复用率（`reuse_pct`、`reused`、`new`）与悬空调用（`callers_open`）

- **支持语言与正则规则**（`hooks/band/definition-search.mjs:4-32`）：
  - 覆盖 5 类语言：Python（`.py`）、JS/TS 全后缀（`.js/.jsx/.ts/.tsx/.mjs/.mjsx/.mts/.mtsx/.cjs/.cjsx/.cts/.ctsx`）、Go（`.go`）、Rust（`.rs`）、Ruby（`.rb`）。
  - 源码注释明确承认这是正则近似（`definition-search.mjs:2`：`shortcut: regex, not a parser; nested and dynamic definitions are missed`）。
- **排除规则与泛型名过滤**（`hooks/band/metrics.ts:11-20`）：
  - `SKIP_DIR` 跳过 `node_modules`、`.git`、`dist`、`build`、`out`、`vendor`、`venv`/`.venv`、`__pycache__`、`coverage`、`.next`、`target`、`migrations`、`fixtures`、`test(s)`/`__tests__`/`spec`。
  - `SKIP_FILE` 跳过 `test_*`、`*_test.*`、`*.test.*`、`*.spec.*`、`*.gen.*`、`*.min.*`、`*.d.*`。
  - `GENERIC` 排除 24 个常见通用名（`main`, `init`, `run`, `get`, `set`, `test`, `setup`, `open`, `close`, `read`, `write`, `start`, `stop`, `load`, `save`, `update`, `create`, `delete`, `handle`, `render`, `index`, `new`, `call`, `apply`）。
- **会话基线采集**（`hooks/band/register.tsx:261-265,297,322-327`）：
  - 在 `session.start`（及 `/clear`、`/resume`、`/branch` 切换 session ID 后）执行：
    ```bash
    git grep -I --untracked -nE '^[[:space:]]*(export|async|def|class|function|func|pub|fn)[[:space:]]' -- <DEF_PATHS>
    ```
    并传入 `GIT_LITERAL_PATHSPECS=0`、`GIT_ICASE_PATHSPECS=0`（`definition-search.mjs:18-26`）。
  - `parseDefs(stdout)`（`metrics.ts:36-45`）过滤 `isSource(file)` 后提取已有符号表 `known: Map<name, "file:line">`。
- **增量编辑追踪**（`hooks/band/register.tsx:357-382`）：
  - 拦截 `tool.call` 中的 `Edit` 与 `Write`，先以 `inProject(file, root)`（`metrics.ts:60-64`）剔除项目外临时脚本。
  - `Write` 调用前读取原文件作 `before`，`Edit` 直接取 `e.old_string` / `e.new_string`。仅在 `ran.deny === undefined && !ran.isError`（编辑成功）后统计：
    - `created`（新建定义）：`isSource(file)` 时取 `newDefs.filter(n => !oldDefs.includes(n))` 并并入 `b.created`。
    - `reused`（复用已有定义）：对 `addedLines(before, after)`（`metrics.ts:48-51`，按行集合差）运行 `callsIn(text, known, newDefs)`（`metrics.ts:53-57`，正则 `/(?<![\w$])([A-Za-z_$][\w$]*)\s*\(/g`），命中 `known` 且不在 `newDefs` 与 `GENERIC` 中则并入 `b.reused`。
    - `removed`（删除/改名定义）：`oldDefs.filter(n => !newDefs.includes(n))` 并入 `b.removed`。
  - **复用百分比阈值**（`metrics.ts:299-300`）：
    $$\text{percent}(\text{reused}, \text{created}) = \begin{cases} \text{undefined} & \text{if } \text{reused} + \text{created} < 3 \\ \operatorname{round}\!\left(\frac{\text{reused}}{\text{reused} + \text{created}} \times 100\right) & \text{otherwise} \end{cases}$$
    （避免刚新建 1–2 个辅助函数时误报 `0% reuse`。）
- **悬空调用检测（`callers_open`）**（`hooks/band/register.tsx:424-439`）：
  - 每次主线程 `turn.complete` 遍历 `b.removed`，执行 `git grep -I --untracked -nw -e <name>`；若仓库中已无任何该符号的定义，但仍有匹配 `(?<![\w$])<name>\s*\(` 的调用点，则记录 `file:line` 到 `openCallers` 并弹出 `⚠ N callers open` 警告。

#### (2) 最近编辑后测试通过态检测（`tests`: `none | pass | fail | stale`）

- **测试命令识别**（`hooks/band/metrics.ts:66-68`）：`TEST_CMD` 正则覆盖 18 类测试运行器（`npm [run] test`, `pnpm [run] test`, `yarn test`, `bun test`, `npx jest/vitest`, `jest`, `vitest`, `pytest`, `python[3] -m pytest`, `go test`, `cargo test`, `mvn test`, `gradle test`, `rspec`, `phpunit`, `dotnet test`, `node --test`, `deno test`, `make test`）。
- **通过/失败计数解析**（`hooks/band/metrics.ts:70-79`）：`testCounts(output)` 解析 `(\d+) (?:passed|passing)\b` / `(?:ℹ |# )pass (\d+)` 与对应 `failed|failing|fail` 行。
- **状态机流转**（`hooks/band/register.tsx:348-355,378`）：
  1. `tool.call` 拦截 `Bash`：若未被拒绝且命中 `isTestCommand(e.command)`，根据 `ran.isError` 设为 `pass` 或 `fail` 并解析通过/失败数。
  2. 随后任意 `Edit`/`Write` 修改 `isCode(file)`（命中 5 类语言后缀，**包含测试文件本身**）且当前 `b.tests.state !== 'none'`，立刻将状态翻转为 **`stale`**（UI 显示 `no test since change` / `code changed since`）。

#### (3) Agent 耗时、轮次耗时、Token 与费用核算、子 Agent 归因

- **实时采集（`hooks/band/register.tsx:385-465`）**：
  - **主会话 `turn.complete`（`e.agentId === undefined`）**：
    - 直接调用 Claude Code 私有引擎接口 `$.session.usage()`（返回 `cost.usd` 与 `startedAt`）与 `$.session.turns()`。
    - 单轮费用 `turn = cost >= b.cost ? cost - b.cost : cost`，保留最近 20 轮 `turnCosts` 用于桌面端 SVG 柱状迷你图（`metrics.ts:104-112`）。
    - Token 由每轮 `e.usage`（`input_tokens`, `output_tokens`, `cache_read_input_tokens`, `cache_creation_input_tokens`）累加到 `b.tokens`；耗时累加 `b.busyMs += e.durationMs`。
    - 标题与主模型：通过 `findTranscript()`（`register.tsx:145-160`）定位 `~/.claude/projects/<slug>/<session>.jsonl`，调用 `grep -F '"type":"custom-title"'` 与 `grep -o '"model":"claude-[^"]*"'`（规避 `$.fs.read` 4 MiB 上限，lines 124-139）提取最新侧栏名与出现最多的回复模型。
  - **子 Agent `turn.complete`（`e.agentId !== undefined`，lines 387-412）**：
    - 累加到 `b.workers[]`（`id`, `started`, `turns`, `tokens`, `agentMinutes`），并把子 Agent 的 `e.usage` 和 `e.durationMs` 合并进父会话的 `b.tokens` 与 `b.busyMs`（费用已包含在 Claude Code 的 `$.session.usage().cost.usd` 总计中，故无单独子 Agent 费用）。
- **历史导入与离线补算（`hooks/ponytail-band-import.js:1-1917`）**：
  - 流式逐行读取（1 MiB buffer，避免 512 MB 单字符串限制，`readRecords` lines 97-146）`~/.claude/projects/*/<session>.jsonl` 及其 `<session>/subagents/agent-*.jsonl`。
  - **价格表核算**（`PRICES`, lines 23-62）：内置 13 个 Claude 模型单价（`claude-fable-5-1` 至 `claude-haiku-4-5`，含 5m/1h 缓存写拆分、Haiku 5.5 >100k 长上下文阶梯价、Web Search `$10/1000`）；未知模型或 `speed === 'fast'` 返回 `null`（CSV 留空不猜价）。最终费用取 `Math.max(cost-state.totalCostUSD, estimate)`（`withUsage`, lines 242-259）。
  - **Fork / 多 worktree 去重与防重复计费**：
    - `coverSharedPrices`（lines 1344-1431）构造带容量二分图最大流，在父会话与 fork 会话共享相同 `message.id` 时精确扣减已付费用。
    - `unpaidAgentTime`（lines 319-410）以 `IDLE_MS = 30 * 60000`（30 分钟空闲上限）累加有效工作区间，减去跨副本/跨子 Agent 已计费的共享前缀时间。
    - 每次导入落盘内容寻址不可变回执 `import-usage/<sha256>.json`（`v2.<hash>`，lines 1468-1548），实时续跑时由 `liveReceipt`（lines 1570-1657）按字节游标增量追加新回执。
- **线程树与子 Agent 还原（`hooks/band/threads.js:1-946`, `navigation.mjs:1-86`, `board.ts:47-75`）**：
  - 扫描 `~/.claude/projects/` 及 Claude Desktop 私有目录 `~/Library/Application Support/Claude/claude-code-sessions`（Linux/Windows 对应 XDG/`%APPDATA%`）（`desktopChats`, `threads.js:13-43`），关联 `sessionId ↔ cliSessionId` 与 `spawnedFrom.sessionId` 建立 `chat → child / batch / agent` 树形导航。
  - 读取 `<session>/subagents/agent-<id>.meta.json`（`agentType`, `description`, `model`, `parentAgentId`）与 `agent-<id>.jsonl`，当旧 CSV 仅有总计时，通过时间线匹配与动态规划回溯（`tiedTurns` / `rewind`, `threads.js:169-218,655-866`）反推各子 Agent 归属，并明确标注“子 Agent 明细不重复计入父线程总计，且无单独费用”（`board.ts:775`）。

### 1.3 落盘 Schema、路径、并发锁与 Fork/Resume 处理

| 项 | 精确实现与源码引用 |
| --- | --- |
| **根目录** | `${XDG_CONFIG_HOME:-$HOME/.config}/ponytail/band/`（`register.tsx:167-169`, `ponytail-band-import.js:766-768`） |
| **按项目 CSV 文件** | `<project.replace(/[^\w.-]/g, '_')>.csv`，RFC 4180 引号转义（`rows.mjs:2-36`） |
| **精确 17 列 CSV Schema** | `key,started,project,name,cost_usd,turns,agent_minutes,tokens_total,tokens_output,reuse_pct,reused,new,callers_open,tests,level,model,import_usage`（`metrics.ts:285`, `ponytail-band-import.js:17`） |
| **主键与旧 8 位前缀兼容** | `key = "${session}-${startedAt}"`（`metrics.ts:206`）；旧版 8 字符短前缀 `legacyTaskKey`（`metrics.ts:208-211`）在 `adoptTask`/`readTask`（`ledger.js:274-366`）与 `snapshots`（`rows.mjs:62-97`）中仅当 transcript 唯一且无歧义时才自动升级认领并跨项目迁移，避免双会话误合并 |
| **辅助索引与离线产物** | `board-threads.json`（`0600`，线程树与子 Agent 归因索引，由 `threads.js:886-940` 维护）；`import-usage/<sha256>.json`（`0700` 目录，导入/续跑增量回执链）；`board.html`（无服务端、无网络的纯离线单页 HTML，含暗/亮/系统主题、KPI 卡片、项目流图、12 周蜂巢热力图、搜索表与 SVG/PNG 分享卡，`board.ts:749-782`） |
| **跨进程/跨适配器写锁** | `ledger.js:9-231` 实现双层锁：本机目录原子改名锁 `.ponytail-writer` + 共享文件锁 `.agy-band.lock`（及 `.reap` 回收锁，`STALE_MS = 15s`，过期标记 `RETIRED = 1980-01-01`），专门用于与外部 **`ponytail-codex-band`** 和 **`ponytail-agy-band`** 适配器安全并发写入同一 CSV 目录 |
| **Resume / `/clear` / `/branch`** | `/clear` 触发 `session.end(reason='clear')` 清零 `TASK` 计数器但保留费用基线（`register.tsx:330-334`）；`/clear`、`/resume`、`/branch` 后由 `command.run` 重建 `known` 符号基线并调用 `resume()` 从 CSV 恢复累计 `turns`/`spent`/`tokens`/`busyMs`/`tests`/`name`/`model`（`register.tsx:322-327`, `metrics.ts:216-247`）；Webhook（可选）仅允许 `https:` 或 `localhost`/`127.0.0.1`/`[::1]`（`metrics.ts:302-317`） |

### 1.4 依赖拆解：纯本地可算（跨 Agent 可移植） vs Claude Code 私有强依赖

| 能力 / 指标 | 纯本地 Git / FS / 通用工具事件可算？（跨 Agent） | 硬依赖 Claude Code `2.1.290+` 私有 API / 日志？ | 精确原因与源码证据 |
| --- | :---: | :---: | --- |
| **代码复用率 (`reuse_pct`, `reused`, `new`)** | **是（100% 可独立重算）** | 否（仅需 Git + 本地文件 diff） | `definition-search.mjs` + `metrics.ts:11-64` 均为零依赖纯函数；任何 Agent 只要工作在本机 Git 仓，均可用 `git grep` + `git diff` 算得等价指标 |
| **悬空调用点 (`callers_open`)** | **是（100% 可独立重算）** | 否 | 仅依赖编辑前后的定义差集 + `git grep -I --untracked -nw`（`register.tsx:424-439`） |
| **末次编辑后测试态 (`tests`: `pass`/`fail`/`stale`)** | **部分可算（依赖工具事件或输出）** | 否，但需要“命令执行结果 + 代码变更时间序” | `TEST_CMD` + `testCounts`（`metrics.ts:66-79`）是纯正则；在 Orca 中可通过 `agent.tool.after` 或 `worker-read` 获取，但受限于观测面覆盖（见 §2.2） |
| **活跃耗时 (`agent_minutes` / 粗粒度)** | **近似可算（会话级）** | 精确轮次 `durationMs` 与子 Agent 去重硬依赖私有 API/日志 | 跨 Agent 可用状态机 `working` 区间累加估算，但无法像 `register.tsx:387,454` 与 `ponytail-band-import.js:319` 那样做到毫秒级轮次与子 Agent 去重 |
| **费用 (`cost_usd`, `lastTurn`)** | **否** | **硬依赖** | 依赖 `$.session.usage().cost.usd`（`register.tsx:414,443`）或 `~/.claude/projects/*.jsonl` 中 `cost-state` + Claude 专属 `PRICES` 表（`ponytail-band-import.js:23-62`） |
| **精准 Token (`tokens_total`, `tokens_output`, `cacheRead/Write`)** | **否** | **硬依赖** | 依赖 `turn.complete` 的 `e.usage`（`register.tsx:386,453`）或 Claude JSONL 每条回复的 `message.usage`（含 5m/1h 缓存写字段） |
| **子 Agent 树与归因 (`workers`, `board-threads.json`)** | **否（对 Claude 私有 Subagent）** | **硬依赖** | 依赖 `turn.complete(e.agentId)`、`subagents/agent-*.{meta.json,jsonl}` 及 Claude Desktop `claude-code-sessions/*.json`（`threads.js:13-43,106-127`）；（注：Orca 原生 `Orchestration Run` 拥有独立的 `run/task/worker` 树，但那是 Orca 编排层而非 Claude 私有 Subagent） |
| **输入框上方实时悬浮条 (`AbovePrompt` Band)** | **否** | **硬依赖** | 依赖 `claude-code` 模块的 `on('ui.render', { component: 'AbovePrompt' })`、`atom/read/update`、`$.ui.resolve`（`Box`/`Text`/`Button`/`Svg`）与 `$.command.run`（`register.tsx:1-2,467-629`），Orca Host API `1.10` 无任何等价输入框插槽 |

---

## 二、Orca 1.4.314+ 宿主能力、钩子与 FlowDeck 现有观测边界

> 核查依据：Orca `1.4.315` Host API `1.10`（`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts`）、[`docs/research/orca-1.4.308-capabilities-and-hooks.md`](./orca-1.4.308-capabilities-and-hooks.md)、[`ADR-0008`](../adr/0008-unified-plugin-identity-config-and-migration.md) §1.3–§1.4、[`ADR-0009`](../adr/0009-unified-orca-orchestration-compat-and-auto-dispatch.md) §1.4 & §4，以及 `plugins/flowdeck/` 现行源码。

### 2.1 FlowDeck 现行宿主契约基线（`plugins/flowdeck/orca-plugin.json`）

- **Manifest 版本**：`manifestVersion: 2`，`engines.orca: ">=1.4.314"`，`execution: "trusted-worker"`，`pluginApi: 1`。
- **精确 8 项能力（`capabilities`）**：`workspace:read`、`workspace:write`、`workspace:create`、`agent:read`、`agent:launch`、`terminal:send`、`settings:own`、`notifications:show`（`orca-plugin.json:139-148`）。**明确禁用 `history:read`**（ADR-0008 §1.3）。
- **精确 4 个事件（`events`）**：`workspace.changed`、`workspace.created`、`workspace.removed`、`agent.status.changed`（`orca-plugin.json:83-88`）。
- **精确 1 个只观测 Hook（`hooks`）**：`{ "event": "agent.tool.after", "onError": "pass" }`（`orca-plugin.json:89-91`）。现行实现位于 `work-route-runtime.ts:1134-1158`，严守 M7 纯度（同步 `< 5ms`，O(1) 工具名映射 + 500 条有界队列 + `queueMicrotask` 异步消费，同步栈零磁盘/RPC/面板/日志 IO；仅匹配 `flowdeck_*` 与旧 `deck_*` 写工具）。
- **精确 2 个右对齐状态栏项（`statusBarItems`）**：`flowdeck-work`（5 级紧迫度：`P0a 待裁决 Gate > P0b 冷却 > P1 阻塞/待输入 > P2 运行中 > P3 就绪`，点击走 `Navigation Intent`，`status-bar.ts:1-16,247-273`）与 `flowdeck-env`（后端健康与技能投影，`status-bar.ts:535-580`）。
- **单一 `node:child_process` 观测边界（`plugins/flowdeck/src/orca-compat/`）**：
  - `catalog-and-concurrency.ts` + `work-route-runtime.ts:68-100`：共享 `<= 2s` 单飞缓存的 `orca agent list --environment local --json`（仅读内存状态，零 WSL 唤醒）。
  - `orchestration-observer.ts:1-501`：纯只读 `run-list` / `run-show` / `task-list` / `worker-list` / `gate-list` / `worker-read` / `agent read` / `brief` + 无 `--from` 的安全 `stopWorker` / `releaseWorker`。
  - `passive-cooldown-probe.ts:1-140`：6 门控被动冷却探针（仅在 `mainAgent.outcome === 'failure'`、本机 `local`、`kind === 'chat'` 时用 `worker-read`/`agent read --limit 5` 读末尾 `system` 结构化错误块）。
  - `cli-transport.ts:57-70`：5 级宿主分类（`local` > `relayed-wsl` > `wsl` > `paired-server` > `ssh`），非本机严格 Fail-Closed、零 WSL 唤醒。

### 2.2 Option A vs Option B 能力与代价对比矩阵

| 维度 / 选项 | 宿主 API 可用性（Orca 1.4.315 / Host API 1.10） | 可实现的 L3 激活信号与 L4 指标 | `Observation Coverage` 盲区与跨 Agent 退化 | 权限审批 / 性能 / 安全与维护代价 |
| --- | --- | --- | --- | --- |
| **Option A（基准）：严守 ADR-0008**<br>（8 权限、禁 `history:read`、1 只观测 `agent.tool.after`、2 状态栏项） | **100% 现成可用**（零 Manifest 变更） | **L3**：① `Explicit Rule Opt-in`（`AGENTS.md` 规范块，跨所有读取 `AGENTS.md` 的 Agent）；② `Skill Projection`（`~/.agents/skills/` + 托管软链）；③ Path A `--spec-file` / Path B `agent.launch` 派发时直接注入纪律指令与代码地图摘要。<br>**L4**：① **Git/FS 离线或轮次后静态计算 `reuse_pct`、`reused`/`new`、`callers_open`**（在工作区 `agent.status.changed` 进入 `done`/`waiting` 或面板点击刷新时异步跑 `git diff` + `git grep`，**100% 跨 Agent**）；② **测试通过态 `tests` (`pass`/`fail`/`stale`)**：扩展 `agent.tool.after` 队列过滤覆盖 `Bash`/`Edit`/`Write`（仍保持同步 `< 5ms` 入队，异步识别 `TEST_CMD`）+ 对受监管 `Orchestration Run` Worker 从 `worker-read` 提取工具结果；③ **粗粒度活跃时长**：由 `agent.status.changed` 累加 `working` 区间。 | ① **自由 `Chat Session`（无 HTTP Hook 的原生 ACP）与 Codex CLI**：收不到 `agent.tool.after`，无法实时捕获 `tests`（仅 Git 指标仍可用）；<br>② **SSH / WSL / `relayed-wsl` 远端工作区**：`agent.tool.after` 不触发（`orca-host.d.ts:336`），且 `cli-transport.ts` 禁止跨宿主扫描本地 FS；<br>③ **费用与精准 Token**：`cost_usd`、`tokens_total`/`output`、缓存拆分、子 Agent 计费 **完全不可见**。 | **最优**：0 新增权限、0 重新审批、0 WSL 唤醒、工具延迟 `< 5ms`（若扩展 `agent.tool.after` 仅在队列里保留工具名 + 文件路径/命令头 ≤256B，避免拷贝大 `output`）；保持 2 状态栏整洁与现有安全红线。 |
| **Option B1：新增 `agent.prompt.before` Hook** | Host API 1.10 支持（`orca-host.d.ts:333`，0 新增 capability，需插件更新 Hook 审批） | 可对**程序化**送入终端 Agent 的提示词（`launch` / `orchestration` / `driving`）动态改写前缀或注入 L3 纪律模式。 | **重大局限**：① **永不拦截人类在桌面/手机/配对端键盘手工输入**（`orca-host.d.ts:333`）；② **不拦截 `terminal.sendText`**（走 `terminal.send`）；③ **不覆盖原生 `Chat Session` 输入框**；④ 对 FlowDeck 自身发起的派发，Worker 在调用 `agent.launch` / 生成 `--spec-file` 前本就能直接拼装，Hook 反而多此一举。 | **高摩擦、低收益**：每次程序化派发增加同步串行延迟（2,000ms 预算）；若用户仍并存 `team-agent-router` 或其他改写型插件，极易产生双系统头叠加与顺序不确定性（`orca-1.4.308:217-227`）。 |
| **Option B2：放开 `history:read`（`agent.listSessions`）** | Host API 1.10 支持（since 1.9，`orca-host.d.ts:278-282`，仅 `trusted-worker`） | 新增本机历史会话元数据：`totalTokens`、`messageCount`、`createdAt`、`updatedAt`、`branch`、`running`。 | **远不如 Ponytail 完整**：① **无 `cost_usd`**；② **无 `tokens_output` 与 5m/1h 缓存拆分**；③ **明确排除 Antigravity IDE 对话与所有 Subagent 转录**（`orca-host.d.ts:278`）；④ **不含 SSH/远端主机**。 | **触发两项 ADR 硬红线**：① 打破 ADR-0008 “≤8 权限”零增长预算，升级时强弹敏感权限重新审批（暴露本机全部历史会话标题/首句片段）；② **Windows 上会唤醒已休眠的 WSL 发行版**（`orca-host.d.ts:278` 明确注明 `WSL distributions included on Windows`，违背 ADR-0008 §1.3 & ADR-0009 §1.4 零 WSL 唤醒红线）。 |
| **Option B3：新增第 3 个状态栏项（如 `flowdeck-band`）** | Host API 1.10 支持（上限 8 项，`capability: null`） | 在底栏常驻展示单行紧凑指标（如 `复用 71% · ✓ 12 tests`），`statusBar.update` 零权限刷新。 | ① 64 字符硬上限，信息密度远低于 Claude `AbovePrompt` Band；② **仍无法直接打开侧栏面板**（只能走 `Navigation Intent`，`orca-1.4.308:234-243`）；③ 切换到未挂钩 Agent 或远端工作区时长期显示 `–` 造成视觉噪音。 | 违背 ADR-0008 §1.4 将旧双插件 3 项状态栏收敛为 2 项的瘦身决策，加剧窄窗口底栏拥挤。 |
| **Option B4：只读桥接本机 `~/.config/ponytail/band/`**（可选外部数据源） | `trusted-worker` 原生 Node `fs` 只读可用（**0 新增 Orca capability、0 新增 Hook、0 状态栏增长**） | 当用户本机已安装 Ponytail 时，直接按当前工作区项目名只读解析 `<project>.csv` 与 `board-threads.json`，在 FlowDeck 面板（或 `Environment & Settings` / `Workbench` 折叠卡）展示 Ponytail 采集的 `cost_usd`、`tokens_total`/`output`、`agent_minutes`、`reuse_pct`、`tests` 与子 Agent 树，并提供一键打开 `board.html`（`shell.openExternal` 仅限 `http/https/mailto`，本地文件可由 Worker 展示路径或通过安全本地动作打开）。 | ① **仅覆盖已安装 Ponytail 的本机 Claude Code 会话**（以及用户额外安装的 `ponytail-codex-band`/`ponytail-agy-band`）；② 未装 Ponytail 或在 SSH/远端工作区时自动静默隐藏，绝不报错或误导；③ 必须带显式 `Observation Coverage` 标签注明“外部 Ponytail 账本（仅 Claude Code）”。 | **零权限风险、零 WSL 唤醒、零转录解析维护债**：严格遵守**只读禁写**（绝不自行写 CSV，规避复刻 `ledger.js` 447 行跨进程双锁协议）；文件不存在或格式升级时 Fail-Open 降级即可。 |

### 2.3 对 `agent.tool.after` 扩展观测的安全与性能核算

若在 **Option A** 下考虑利用现有唯一的 `agent.tool.after` Hook 补齐 L4 `tests`（`pass`/`fail`/`stale`）或编辑文件提示，必须核实两项一手约束：
1. **载荷体量与 `< 5ms` 门禁**：`agent.tool.after` 载荷为 `{ agent, workspaceId, terminalId?, tool, input, callId?, output? }`（`orca-host.d.ts:337`）。其中 `output`（尤其是 `Bash` 测试输出或 `Read` 文件内容）可能较大；同步回调内只能做 O(1) 工具名白名单判断（如 `Bash`/`Edit`/`Write`/`flowdeck_*`）并只截取轻量字段（`command` 前 256 字符、`file_path`、`isError`、及测试输出末尾 ≤4 KiB）入队，**严禁在同步栈做正则扫描或磁盘 IO**，确保现有 `work-route.test.ts` 200 次基准 `avg < 5ms, P95 < 5ms` 门禁持续全绿。
2. **宿主覆写不可变性**：`agent.tool.after` 为 `result: never` 的 Observe-only Hook（`orca-host.d.ts:337`、`orca-1.4.308:197`），宿主 fire-and-forget 不等待返回，永不拖慢 Agent 工具调用，但**也无法阻断或注入上下文**。

---

## 三、与暂缓独立插件 `SkillLens` 的边界与重叠度矩阵

### 3.1 `#93` 剥离背景与三者定位边界

根据 [`mm-zcx/Orca-plugin#93`](https://github.com/mm-zcx/Orca-plugin/issues/93)（2026-12-20 维护者裁决 `Q1=A / Q2=C / Q3=A / Q4=A`）、[`docs/specs/team-agent-router-v0.5-failover-and-slimming.md`](../specs/team-agent-router-v0.5-failover-and-slimming.md) §1 与 [`ADR-0005`](../adr/0005-skilllens-skillopt-orca-native-fusion.md) / [`GLOSSARY.md`](../../GLOSSARY.md)：

- **为什么剥离 `SkillLens` / `SkillOpt`**：维护者明确指示「将 `skilllens` 和 `skillopt` 移除，把它单独做一个插件，暂时不做」，从而在日常编排/工作台插件中彻底切除 ~4,865 行诊断/提案/覆写代码、移除 `history:read` 权限与长期 `watermark.json`/`session-index.json` 状态包袱，并保持 MCP 工具与权限最小化。
- **三个域的清晰职责切分**：
  1. **Orca FlowDeck（当前工作区与工单级 Workbench）**：解决**“当下正在写/跑的这张工单有没有遵守编码纪律、跑得健不健康、有没有卡在 Gate/冷却/未测代码上”**——空间维度是**当前工作区/工单**，时间维度是**当前会话或未提交变更**，权限严守 ADR-0008（8 权限，禁 `history:read`）。
  2. **SkillLens（暂缓的未来独立插件 — 跨会话技能/人设进化诊断）**：解决**“过去 30 天内哪个 `Role Persona` 或 `skill` 在哪类模型上持续退化、是否出现 `Post-Adopt Baseline` 回归或模型错配，并驱动 `SkillOpt` 生成 `Staged Proposal` / `Skill Overlay`”**——空间维度是**跨项目/跨会话的技能与角色资产**，时间维度是**30 天滚动窗口**，按 ADR-0005 独立持有 `history:read`、L1 `worker-read` 游标与完整 `Observation Coverage` 报表。
  3. **Ponytail Band 只读桥接（可选外部适配器）**：解决**“用户想顺便看自己在 Claude Code 里花了多少钱、多少 Token、12 周活跃热力图”**——完全由外部 Ponytail 维护其 Claude Code 私有账本与 `board.html`，FlowDeck 零权限按需只读展示，不重复造轮子。

### 3.2 逐项指标归属与重叠度矩阵

| 指标 / 信号 | Ponytail Band & Board | SkillLens（ADR-0005 暂缓独立插件） | FlowDeck 原生（严守 ADR-0008） | 重叠度与推荐归属裁决 |
| --- | --- | --- | --- | --- |
| **代码复用率 (`reuse_pct`, `reused`/`new`)** | 实时 `Edit`/`Write` + `git grep` 计算，写入 CSV | **无**（不分析代码符号复用） | 可按工作区/工单在本地 Git 仓独立计算（100% 跨 Agent） | **零重叠**；属典型编码纪律指标 → **归 FlowDeck**（本地 Git 按需/状态跃迁后异步算，不强绑 Claude Hook） |
| **悬空调用点 (`callers_open`)** | 每次 `turn.complete` 跑 `git grep` 检查已删符号残留调用 | **无** | 可在本地 Git 仓基于 diff 独立计算（100% 跨 Agent） | **零重叠**；属编码卫生检查 → **归 FlowDeck**（Deck Checks / 工单就绪检查或 WorkRoute 轻量徽标） |
| **末次编辑后测试态 (`tests`: `pass`/`fail`/`stale`)** | 拦截 `Bash` + `Edit`/`Write` 维护状态机 | 仅近似计算跨会话聚合行为代理 `verifyAfterEditRatio`（`ADR-0005` §1.2） | 可经 `agent.tool.after` + `worker-read` 实时维护当前会话/工单测试态（标明观测盲区） | **低重叠（实时状态 vs 30 天比率）**；实时测试态 → **归 FlowDeck**；跨会话 `verifyAfterEditRatio` → **留 SkillLens** |
| **编辑前先读比例 (`readBeforeEditRatio`) & 技能加载深度 (`bundledAssetDepth`)** | **无** | L1 `worker-read` 工具序列统计（`ADR-0005` §1.2） | 不需要 | **零重叠** → **专归 SkillLens** |
| **会话 Token 总量 (`tokens_total`, `tokens_output`, `cacheRead/Write`)** | `turn.complete` 实时累计 + JSONL 导入精确缓存拆分 | 仅用 `history:read` `agent.listSessions.totalTokens` 驱动 `avgMarginalTokens` 与 P1 `tokenGrowthRatio` | **禁用 `history:read`**，不原生采集 | **中重叠（财务明细 vs 回归代理）**；精确 Token/缓存拆分 → **留 Ponytail 只读桥接**；`tokenGrowthRatio` 回归判定 → **留 SkillLens** |
| **API 费用 (`cost_usd`, `lastTurn`, `avg/turn`)** | `$.session.usage().cost.usd` + Claude `PRICES` 表 + fork 最大流去重 | **无精确美元账单**（Orca Host API 1.10 无此字段） | 不原生采集 | **零重叠** → **专归 Ponytail 只读桥接**（切勿在 FlowDeck 复刻多厂商模型价格表与 JSONL 账本） |
| **Agent 活跃耗时 (`agent_minutes`, 12 周热力图, Streak)** | 精确轮次 `durationMs` + 30 分钟空闲切分 + 离线 `board.html` | 仅用 `startedAtMs`/`lastActivityMs` 判断会话窗口，不做个人热力图 | 仅需 WorkRoute 活跃状态与阻塞/等待停留计时（45s/90s Dwell） | **低重叠**；实时阻塞停留 → **归 FlowDeck**；历史耗时热力图 → **留 Ponytail 只读桥接** |
| **子 Agent / Worker 层级与归因** | Claude 私有 `subagents/agent-*.{meta.json,jsonl}` + Desktop sidechat 树 | 按 `run_id`/`task_id`/`dispatch_id` 关联 `plan.json` 与 `personaSha256` 归因缺陷 | WorkRoute 5 源融合 + `orchestration-observer` 实时展示 Orca 原生 `Orchestration Run` / `Worker` / `Decision Gate` | **不同对象（Claude 私有 Subagent vs Orca 原生 Orchestration Worker）**；Orca 编排态 → **归 FlowDeck**；Claude 私有 Subagent 钻取 → **留 Ponytail 只读桥接**；缺陷归因 → **留 SkillLens** |
| **工具失败/重试爆发/噪声过滤 (`nonNoiseErrorCount`, `infraNoiseCount`, `retryBurstCount`, `failureExcerpts`)** | **无** | 核心输入（`noise-filter.js` + 15 步线性衰减打分 `defectSignalScore`） | 仅 6 门控被动探针识别额度/429/认证失败写入临时 `Agent Cooldown`（`passive-cooldown-probe.ts`） | **低重叠（运维容灾冷却 vs 提示词缺陷诊断）**；实时熔断 → **归 FlowDeck**；提示词缺陷取证 → **留 SkillLens** |
| **模型分层错配 (`P2 TARGET_MODEL_MISMATCH`) & `Post-Adopt Baseline` P1 回归** | 仅在 Board 表格显示 `model` 列 | 核心诊断输出（`diagnostics.js`，驱动升轨建议与一键回滚） | 不做跨 30 天统计回归（仅做实时 3 轨路由与 4 跳容灾） | **零重叠** → **专归 SkillLens** |
| **`Observation Coverage` 诚实盲区披露** | 仅页脚静态声明「仅统计 Claude Code `/cost`，子 Agent 无单独价格」 | 核心一等公民字段 `coverageReport`（按 L1/L2/L3 与盲区枚举显式汇报） | 若 FlowDeck 引入 L4 纪律指标或 Ponytail 只读桥接，**必须复用同一 `Observation Coverage` 术语与诚实披露原则** | **原则共享**：不把“未观测到测试/未装 Ponytail”误报为“全局健康/0 费用” |

---

## 四、给父规划地图 `#121` 的关键决策事实输入

基于上述一手核查，面向 `#121` 后续 L3/L4 规格裁决的硬事实边界如下：

1. **L3（编码纪律激活）无需新增 `agent.prompt.before` Hook**：Orca 宿主机制决定了 `agent.prompt.before` 覆盖不了人类手工输入与原生 `Chat Session`；跨 Agent 唯一可靠的 L3 组合是 **`Explicit Rule Opt-in`（`AGENTS.md`）+ `Skill Projection` + FlowDeck 派发态（`--spec-file` / `agent.launch`）注入**。
2. **L4 指标应明确拆为两条正交轨道，且都不应突破 ADR-0008 的 8 权限 / 禁 `history:read` / 1 Hook / 2 状态栏红线**：
   - **轨道 1（FlowDeck 原生、跨 Agent、零新权限）**：工作区/工单级编码纪律检查 —— 基于本地 Git diff/grep 的 **`reuse_pct` / `callers_open`**（100% 跨 Agent），以及利用现有 `agent.tool.after`（严守 `< 5ms` M7 队列）+ `worker-read` 的 **`tests` 通过/过时态**，诚实披露 `Observation Coverage`（标注自由 Chat / Codex CLI / SSH 远端盲区）。
   - **轨道 2（可选只读外部桥接、零新权限）**：若维护者希望在 FlowDeck 中顺带查阅 Claude Code 费用/Token/历史趋势，可做**纯只读 `~/.config/ponytail/band/` 消费桥接**（只读 CSV + `board-threads.json` 或引导打开 `board.html`），严禁写入 CSV、严禁自研多厂商费用账本、严禁引入 `history:read`（防 WSL 唤醒与权限膨胀）。
3. **跨会话 30 天诊断、Token 回归监测与技能自动进化**严格留给已按 `#93` 暂缓的独立插件 **`SkillLens` / `SkillOpt`**，不在 FlowDeck 中回流复燃。

---

## 五、一手信源索引

### 上游 `DietrichGebert/ponytail`（Commit `c01848810e995f356b91dfcf5d1d24fa8c5dda67`, v5.4.0）
- `package.json:1-48`（版本 `5.4.0` 与发布文件清单）
- `README.md:132-148,199-200`（Band/Board 功能边界与 Claude Code `2.1.290+` 前置条件）
- `hooks/claude-band.json:1-6`（Band 模块入口注册）
- `hooks/claude-codex-hooks.json:1-41`、`hooks/ponytail-activate.js:1-120`、`hooks/ponytail-subagent.js:1-95`、`hooks/ponytail-mode-tracker.js:1-120`（L3 经典 Hooks 与 `/ponytail band` 命令分发）
- `hooks/ponytail-statusline.sh:1-18`、`hooks/ponytail-statusline.ps1:1-24`（仅读取 `.ponytail-active` 模式旗标）
- `hooks/band/definition-search.mjs:1-32`（5 语言顶层定义正则与 `git grep` 路径规则）
- `hooks/band/metrics.ts:1-324`（复用率算法、`TEST_CMD`/`testCounts`、17 列 `CSV_HEADER`、`resume()`、`snapshot()`、`webhookRequest()`）
- `hooks/band/register.tsx:1-630`（Claude Code 私有 `claude-code` 模块 API、`tool.call`/`turn.complete`/`ui.render(AbovePrompt)`、`findTranscript()`）
- `hooks/band/types.d.ts:1-40`（`Band` 与 `Tests` 类型及 `declare module 'claude-code'`）
- `hooks/band/ledger.js:1-447`（`.ponytail-writer` + `.agy-band.lock` 并发锁、`adoptTask`/`readTask`/`upsertLedger`）
- `hooks/band/rows.mjs:1-105`（RFC 4180 CSV 解析与 8 字符旧前缀无歧义展开 `snapshots()`）
- `hooks/band/navigation.mjs:1-86`（`home`/`projects`/`benchmarks`/`automated`/`other` 与 `agent` 树构建）
- `hooks/band/threads.js:1-946`（Claude Desktop `claude-code-sessions` 扫描、`subagents/agent-*.{meta.json,jsonl}` 解析与回溯归因、`board-threads.json` 索引）
- `hooks/band/board.ts:1-783`（离线自包含 `board.html` 生成、KPI/流图/12 周热力图/分享卡）
- `hooks/ponytail-band-import.js:1-1917`（流式 JSONL 读取、Claude `PRICES` 价格表、`unpaidAgentTime`、`coverSharedPrices` 最大流去重、`import-usage/<sha256>.json` `v2` 回执链）

### 本仓库与 Orca 宿主一手信源（`mm-zcx/Orca-plugin@9308bd6` / Orca `1.4.315`）
- `/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts:145-146,278-342`（Host API `1.10` `statusBar.update`、`agent.listSessions`、`PluginEvents`、`PluginHooks` 精确契约）
- [`GLOSSARY.md`](../../GLOSSARY.md)（全仓权威领域词汇与 `SkillLens`/`Observation Coverage`/`Post-Adopt Baseline` 术语定义）
- [`docs/research/orca-1.4.308-capabilities-and-hooks.md`](./orca-1.4.308-capabilities-and-hooks.md)（15 项封闭能力、Hooks 触发边界、2s 超时、多插件链顺序与状态栏点击限制）
- [`docs/adr/0005-skilllens-skillopt-orca-native-fusion.md`](../adr/0005-skilllens-skillopt-orca-native-fusion.md)（`Superseded / Extracted` 状态、`SkillLens` 三层管道与 `coverageReport` 契约）
- [`docs/adr/0008-unified-plugin-identity-config-and-migration.md`](../adr/0008-unified-plugin-identity-config-and-migration.md) §1.3–§1.4（8 权限零增量、禁 `history:read`、1 只观测 Hook、2 状态栏收敛）
- [`docs/adr/0009-unified-orca-orchestration-compat-and-auto-dispatch.md`](../adr/0009-unified-orca-orchestration-compat-and-auto-dispatch.md) §1.4 & §4（5 级宿主分类、零 WSL 唤醒、`P0a > P0b` 状态栏、6 门控被动探针）
- [`docs/specs/team-agent-router-v0.5-failover-and-slimming.md`](../specs/team-agent-router-v0.5-failover-and-slimming.md) §0–§1 与 [`mm-zcx/Orca-plugin#93`](https://github.com/mm-zcx/Orca-plugin/issues/93)（`SkillLens`/`SkillOpt` 剥离裁决依据）
- [`plugins/flowdeck/orca-plugin.json`](../../plugins/flowdeck/orca-plugin.json)（现行 8 权限 / 4 事件 / 1 Hook / 2 状态栏声明）
- [`plugins/flowdeck/src/worker.ts`](../../plugins/flowdeck/src/worker.ts)、[`plugins/flowdeck/src/work-route-runtime.ts`](../../plugins/flowdeck/src/work-route-runtime.ts)、[`plugins/flowdeck/src/status-bar.ts`](../../plugins/flowdeck/src/status-bar.ts)、[`plugins/flowdeck/src/passive-cooldown-probe.ts`](../../plugins/flowdeck/src/passive-cooldown-probe.ts)、[`plugins/flowdeck/src/orca-compat/cli-transport.ts`](../../plugins/flowdeck/src/orca-compat/cli-transport.ts)、[`plugins/flowdeck/src/orca-compat/orchestration-observer.ts`](../../plugins/flowdeck/src/orca-compat/orchestration-observer.ts)、[`plugins/flowdeck/src/orca-compat/catalog-and-concurrency.ts`](../../plugins/flowdeck/src/orca-compat/catalog-and-concurrency.ts)
