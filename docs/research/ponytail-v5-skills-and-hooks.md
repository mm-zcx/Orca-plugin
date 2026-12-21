# Ponytail v5.4 完整架构、7 项技能与 Orca FlowDeck 27 技能冲突面及接入接缝调研报告

- **研究工单**：[`mm-zcx/Orca-plugin#122`](https://github.com/mm-zcx/Orca-plugin/issues/122)（父规划地图 `#121`）
- **调研日期**：2026-12-21
- **上游一手源码基线**：[`DietrichGebert/ponytail`](https://github.com/DietrichGebert/ponytail)
  - **版本**：`v5.4.0`（`package.json:3`、`.claude-plugin/plugin.json:3`、`.codex-plugin/plugin.json:3`、`gemini-extension.json:3`、`plugin.yaml:2`）
  - **核查 Commit SHA**：`c01848810e995f356b91dfcf5d1d24fa8c5dda67`（2026-12-14，`Show recorded subagent usage when older chat totals disagree (#1663)`）
  - **许可证**：MIT（`LICENSE`，与 `Orca FlowDeck` 一致）
- **本仓一手源码基线**：`mm-zcx/Orca-plugin` `origin/main`（`9308bd6`，`Orca FlowDeck` `v1.0.0`）
  - 领域术语与架构约束参照根目录 `GLOSSARY.md`、`docs/adr/0008-unified-plugin-identity-config-and-migration.md`（ADR-0008）与 `docs/adr/0010-mcp-surface-convergence-and-token-budget.md`（ADR-0010）。
- **Token 估算口径（与 ADR-0010 及 `packages/flowdeck/src/shared/token-budgets.ts:103-131` 完全一致）**：
  - **`tok(c/3.5)`**：`Math.ceil(chars / 3.5)`
  - **`tok(分段)`**：`Math.ceil(cjkChars * 0.67 + nonCjkChars / 4)`，其中 `cjkChars` 匹配 `/[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]/g`
  - **`<skills>` 模型可见列表口径**：按 ADR-0010 §3.1 实测公式（`- <name>: <description>\n`，展开 YAML `>` 折叠标量并去除外层引号）计算；在该口径下本仓 `plugins/flowdeck/skills-zh/` 11 项模型可见技能实测恰为 **`945 chars` / `519 tok (分段)`**，`skills/` 11 项实测 **`2,315 chars` / `579 tok (分段)`**（与 ADR-0010 记录的 `519 tok ZH` / `580 tok EN` 完全对齐）。

---

## 核心结论摘要（面向后续架构与技能治理决策）

1. **Ponytail v5.4 是典型的三层架构（L1 规则 / L2 技能 / L3 宿主运行时），资产轻量但默认模型可见面偏宽**：
   - 7 项技能均为单文件 `SKILL.md`（合计 `29,677 chars` / `29,855 B` / `8,483 tok(c/3.5)` / `7,423 tok(分段)`），但**仅 `ponytail-task-to-pr` 标记了 `disable-model-invocation: true`**，其余 **6 项全量暴露于模型 `<skills>` 列表**，会为每个会话常驻新增 **`1,690 chars` / `483 tok(c/3.5)` / `423 tok(分段)`**（相对 FlowDeck 现有 11 项英文可见技能 `579 tok` 暴涨 **`+73.0%`**）；若宿主忽略 `disable-model-invocation`，7 项合计新增 **`2,188 chars` / `547 tok(分段)`**。
   - 精简规则文件 `AGENTS.md`（`2,721 chars` / `681 tok(分段)`）与 `.agents/rules/ponytail.md`（`2,623 chars` / `656 tok(分段)`）是**硬拷贝同步体**（由 `scripts/check-rule-copies.js` 校验 7 份宿主规则副本与 `AGENTS.md` 正文一致）。注意：它远超 FlowDeck `Explicit Rule Opt-in` 的 **Context Volume Gate**（`AGENTS_RULES_MAX_CHARS_ON = 600`，`OFF = 400`），绝不可直接塞入 `<!-- flowdeck:rules:start v1 -->`。
2. **与 FlowDeck 27 项技能存在 3 处高危冲突/抢占、2 处中度重叠与 2 项高价值纯互补**：
   - **高危自动触发抢占**：`ponytail` 声明 *"Use on any coding task (writing, fixing, refactoring, reviewing, choosing dependencies)"*，会在几乎所有编码对话中与 `tdd`、`diagnosing-bugs`、`codebase-design`、`code-review` 竞争激活；`ponytail-review` 与 `code-review` 的触发词几乎重合（`"review this"` / `"code review"` / `"review my PR"`），但前者为单轴六维 Plain-English 审查，后者为双轴并行子代理（Standards + Spec），极易造成触发劫持。
   - **直接规则矛盾**：`ponytail` 要求 *"new non-trivial logic leaves one small test or an assert-based self-check"* 且偏“先实现最小改动再补一个测试”，与 FlowDeck `tdd` 的**红→绿测试先行 + 预协商 Seam**直接冲突；`ponytail` 强制 *"No abstraction, wrapper... Keep values in the form the platform already gives you"* 与 `codebase-design` / `improve-codebase-architecture` 的**深模块（Deep Module）+ 显式 Seam/Adapter**理念存在张力（需明确适用边界：增量修补 vs 架构深化）。
   - **工作流重叠**：`ponytail-task-to-pr` 是强绑定 GitHub `gh` CLI + 最多 10 轮自审循环的端到端流，与 FlowDeck 原生 **Ticket Worktree**、4 后端 Issue Tracker、`implement` / `implement-spec`、`pr`（3 段式模板）存在职责重叠加工具链不兼容（不支持 GitLab/Gitea/Local Markdown）。
   - **纯互补高价值能力**：`ponytail-debt`（`shortcut:` 债务台账扫描）与 `ponytail-audit`（全仓安全/负载/Bug/精简度六维审计，不同于只做架构深化的 `improve-codebase-architecture`）是 FlowDeck 当前 27 项技能的真实空白；`ponytail-gain` / `ponytail-help` 仅为 Ponytail 自身宣传与说明卡片。
3. **L3 生命周期 Hooks 在多 Agent 下高度碎片化，无法直接复用为 Orca 跨 Agent 机制**：
   - Ponytail L3 依赖三套截然不同的宿主注入机制：① CLI Hooks 进程（Claude Code / Codex / Cursor / Copilot / Qoder / CodeBuddy，靠 `CLAUDE_PROJECT_DIR` 哈希或全局 `.ponytail-active` 文件持久化 `lite|full|ultra|off`，且 **同仓多会话共享同一状态文件、存在并发覆写竞态**）；② 进程内插件（OpenCode `context`/`compaction` hook、Pi `before_agent_start`、Hermes `pre_llm_call`）；③ 纯 `AGENTS.md` 指令层（Gemini CLI、Antigravity、DSH、Goose、Zed、Windsurf、Cline 等 — **无 hooks、无状态持久化、无 `/ponytail` 档位切换**）。
   - Subagent 传播仅在 **Claude Code**（`SubagentStart`）与 **Qoder**（`PreToolUse(task|Task)`）完整生效；**Codex / Cursor / CodeBuddy / Copilot / Antigravity / Gemini / DSH 均不支持或丢弃 Subagent Hook 注入**。
   - 更关键的是，FlowDeck 在 `orca-plugin.json`（ADR-0008 §1.3）及 `release-audit.test.ts:154-161` 中已立下红线：**严禁新增能力（锁定 8 个 capability）与严禁注册 `agent.prompt.before` hook（仅允许 1 个 observe-only `agent.tool.after`）**。因此 Ponytail 若以 FlowDeck 能力集成，不能照搬其 `UserPromptSubmit`/`SessionStart` 写盘钩子与 `ponytail-map.js`（违背 `orca-compat/` 唯一 `child_process` 边界）。
4. **FlowDeck 上游同步与技能投影接缝清晰，但多处代码硬编码单上游与 `27` 项假设**：
   - `packages/flowdeck/skills-source.json` 为单一 `upstreamRepo` 对象，`packages/flowdeck/scripts/skills-manifest.mjs` 强制要求 `en`/`zh` 技能集 1:1 对齐且校验 `skills/VERSION` 与 `packages/flowdeck/src/shared/matt-skills.ts` 的 `SKILLS_DATA` 数组完全一致；`plugins/flowdeck/src/__tests__/retired-skills.test.ts:51-65` 硬断言 `catalog.names.length === 27`、`modelVisible === 11`、`userOnly === 16`。
   - 包体积余量充足：`plugins/flowdeck/` 当前 `215` 文件 / `5.97 MiB`（上限 `320` 文件 / `8 MiB`），`skills/ + skills-zh/` 当前 `135` 文件 / `464.7 KiB`（上限 `200` 文件 / `2 MiB`）。加入 7 项双语技能仅增 `14` 文件 / `~60 KiB`，不会触碰打包体积门禁，但会触碰 `skills-source.json`、`skills-manifest.mjs`、`matt-skills.ts`、`skilldesc.yaml`、`skill-projection.ts`、`onboarding.ts`、`rules-opt-in.ts` 与 `retired-skills.test.ts` 共 **8 处代码与门禁接缝**。

---

## 1. 领域一：Ponytail v5.4 三层架构、7 项技能与精简规则资产体量

### 1.1 Ponytail v5.4 完整架构分层（L1 / L2 / L3）

通读 `DietrichGebert/ponytail@c018488` 全仓非测试目录，其架构严格分为三层（参见 `README.md:148-151`、`docs/agent-portability.md:1-63`）：

| 层级 | 定位 | 核心文件（一手路径） | 依赖与运行方式 |
| --- | --- | --- | --- |
| **L1 — 精简规则层（Instruction Tier）** | 面向无技能/无 Hook 宿主的常驻系统规则 | `AGENTS.md`（真源）及 7 份宿主副本：`.agents/rules/ponytail.md`、`.cursor/rules/ponytail.mdc`、`.clinerules/ponytail.md`、`.github/copilot-instructions.md`、`.kiro/steering/ponytail.md`、`.qoder/rules/ponytail.md`、`.windsurf/rules/ponytail.md` | 纯 Markdown/MDC 静态文件；由 `scripts/check-rule-copies.js` 校验正文与 `AGENTS.md`（去末行自指注）字节级一致，并校验 10 条核心规则不变量同时存在于 `skills/ponytail/SKILL.md` 与 `AGENTS.md`。无 `lite/full/ultra` 档位切换。 |
| **L2 — 可移植技能与命令层（Skill Tier）** | 核心行为与专项工作流真源 | `skills/{ponytail,ponytail-review,ponytail-audit,ponytail-debt,ponytail-gain,ponytail-task-to-pr,ponytail-help}/SKILL.md`；另有 `skills/plugin.json`、7 份 `commands/*.toml`（Gemini/Antigravity/Grok）、7 份 `.opencode/command/*.md`、7 份 `.openclaw/skills/*/SKILL.md` | 标准 `SKILL.md` YAML frontmatter + Markdown 正文；可经 `npx skills add`、`~/.agents/skills/` 或宿主插件系统加载。 |
| **L3 — 生命周期 Hooks、运行时适配与 Band 观测层（Plugin/Hook Tier）** | 自动激活、档位持久化、子代理注入、代码库索引与成本面板 | **通用 Hook 核心**：`hooks/ponytail-{activate,mode-tracker,subagent,config,instructions,map,runtime}.js`；<br>**宿主 Hook 声明**：`hooks/{claude-codex-hooks,cursor-hooks,copilot-hooks,qoder-hooks}.json`；<br>**原生进程内插件**：`.opencode/plugins/ponytail.mjs`、`pi-extension/index.js`、`__init__.py` + `plugin.yaml`（Hermes）；<br>**Claude Code 专属 UI/看板**：`hooks/ponytail-statusline.{sh,ps1}`、`hooks/claude-band.json`、`hooks/band/*` + `hooks/ponytail-band-import.js` | 需要 `node` 在非交互 PATH 上（Hooks）或宿主插件运行时（OpenCode ESM / Pi / Hermes Python）；`ponytail-map.js` 调用 `git ls-files`；`band` 仅限 Claude Code `>=2.1.290` 终端/桌面端。 |

> **上游目录细节提醒**：`DietrichGebert/ponytail` 的 `skills/` 目录下除了 7 个技能子目录外，还包含一个顶层文件 **`skills/plugin.json`**（`{ "name": "ponytail", "skills": "." }`）。FlowDeck 的 `skills-manifest.mjs:142-151` 会拒收非白名单的顶层文件，导入时必须排除或显式处理该文件。

### 1.2 7 项技能精确体量、Frontmatter、触发词与外部依赖清单

所有数值均通过 Node.js 直接读取 `DietrichGebert/ponytail@c018488` `skills/*/SKILL.md` 实测（含 frontmatter 完整文件，以及剔除 YAML `>` 折叠符后的 `<skills>` 模型可见列表项开销）：

| 技能名 | 文件数 | 行数 | 全文字符 / UTF-8 字节 | 全文 `tok(c/3.5)` / `tok(分段)` | `<skills>` 列表项 `chars` / `tok(c/3.5)` / `tok(分段)` | `disable-model-invocation` | 其他 Frontmatter 字段 | 声明触发词 / 触发条件 | 外部命令 / CLI / 工具依赖 |
| --- | :---: | ---: | ---: | ---: | ---: | :---: | --- | --- | --- |
| **`ponytail`** | 1 | 53 | `3,496 c` / `3,496 B` | `999` / `874` | `379 c` / `109` / **`95`** | **未设 (`false`)** | `argument-hint: "[lite\|full\|ultra\|off]"`<br>`license: MIT` | **任意编码任务**（writing, fixing, refactoring, reviewing, choosing dependencies）；`"ponytail"`, `"be lazy"`, `"simplest solution"`, `"yagni"`, 抱怨 over-engineering / bloat | 无硬性外部 CLI（正文中要求 bug fix 前 grep 所有调用方） |
| **`ponytail-review`** | 1 | 104 | `5,314 c` / `5,314 B` | `1,519` / `1,329` | `390 c` / `112` / **`98`** | **未设 (`false`)** | 无 | `"review this"`, `"code review"`, `"review the last commit"`, `"review my PR"`, `"is this over-engineered"`, `/ponytail-review` | `git`（隐式读取 diff/commit）；若用户传 PR 链接则依赖 `gh` 或平台工具；grep 调用方 |
| **`ponytail-audit`** | 1 | 104 | `5,417 c` / `5,417 B` | `1,548` / `1,355` | `365 c` / `105` / **`92`** | **未设 (`false`)** | 无 | `"audit this codebase"`, `"review the whole repo"`, `"find bloat"`, `"what can I delete"`, `/ponytail-audit` | 无硬性外部 CLI（依赖文件读取与全仓 grep） |
| **`ponytail-debt`** | 1 | 45 | `1,769 c` / `1,769 B` | `506` / `443` | `219 c` / `63` / **`55`** | **未设 (`false`)** | 无 | `"ponytail debt"`, `"what did ponytail defer"`, `"list the shortcuts"`, `/ponytail-debt` | **`git grep --no-index --exclude-standard -nE`**（`SKILL.md:19`）；可选 **`git blame -L`**（`SKILL.md:32`） |
| **`ponytail-gain`** | 1 | 53 | `1,986 c` / `2,164 B`\* | `568` / `497` | `178 c` / `51` / **`45`** | **未设 (`false`)** | 无 | `/ponytail-gain`, `"what does ponytail save"`, `"ponytail impact"` | 无（静态 ASCII 成绩单展示，含 Unicode 块字符 `█`/`·`/`▼` 故字节数略大于字符数） |
| **`ponytail-help`** | 1 | 78 | `3,361 c` / `3,361 B` | `961` / `841` | `159 c` / `46` / **`40`** | **未设 (`false`)** | 无 | `/ponytail-help`, `"ponytail help"`, `"how do I use ponytail"` | 无（静态帮助卡，但内文硬编码了 Claude Code `/plugin`、Codex `$ponytail:*`、`~/.config/ponytail/config.json`、`band` 命令说明） |
| **`ponytail-task-to-pr`** | 1 | 180 | `8,334 c` / `8,334 B` | `2,382` / `2,084` | `498 c` / `143` / **`125`** *(模型隐藏)* | **`true`** | 无 | 仅允许用户显式调用 `/ponytail-task-to-pr`（支持 PR 链接、Issue URL/ID、纯文本或当前对话） | **强依赖 `git`（含 `git worktree list/add`、`git rev-parse --path-format=absolute`）、已登录的 GitHub `gh` CLI（`gh issue view` / `gh pr view` / `gh pr create` / `gh pr diff` / `gh pr comment` / `gh api` REST & GraphQL mutations）、宿主子代理或无头 CLI（`claude -p` / `codex exec`）、以及同目录下的 `ponytail-review/SKILL.md`** |
| **合计（全部 7 项）** | **7** | **617** | **`29,677 c` / `29,855 B`** | **`8,483` / `7,423`** | **全量 `2,188 c` / `626` / `547`<br>模型可见 (6 项) `1,690 c` / `483` / `423`** | **1 true / 6 false** | — | — | — |

\*注：`ponytail-gain/SKILL.md` 内含多字节 UTF-8 进度条与符号（`█`、`·`、`▼`），因此 UTF-8 字节数（`2,164 B`）高于 UTF-16 字符数（`1,986 c`）。

### 1.3 精简规则文件体量与 `AGENTS.md` 对比

| 规则文件（Ponytail 仓路径） | 行数 | 字符数 (`chars`) | UTF-8 字节 (`bytes`) | `tok(c/3.5)` | `tok(分段)` | 差异说明 |
| --- | ---: | ---: | ---: | ---: | ---: | --- |
| `AGENTS.md` | 33 | `2,721` | `2,721` | `778` | `681` | 比副本多末行自指注：`(Yes, this file also applies to agents working on the ponytail repo itself. Especially to them.)`（`AGENTS.md:32`） |
| `.agents/rules/ponytail.md` | 31 | `2,623` | `2,623` | `750` | `656` | 无 frontmatter 的纯规则正文，与 `.clinerules/ponytail.md`、`.github/copilot-instructions.md`、`.qoder/rules/ponytail.md`、`.windsurf/rules/ponytail.md` 逐字节完全一致（`scripts/check-rule-copies.js:18-26`） |
| `.cursor/rules/ponytail.mdc` | 37 | `2,748` | `2,748` | `786` | `687` | 正文同 `.agents/rules/ponytail.md`，顶部增加 4 行 Cursor YAML frontmatter（`alwaysApply: true`） |
| `.kiro/steering/ponytail.md` | 36 | `2,688` | `2,688` | `768` | `672` | 正文同上，顶部增加 Kiro frontmatter |
| **参照：FlowDeck `AGENTS.md` 规则块（ON）** | 5 | **`546`** | **`546`** | `156` | `137` | `packages/flowdeck/src/shared/token-budgets.ts:163-169`，**CI 上限 `AGENTS_RULES_MAX_CHARS_ON = 600`** |
| **参照：FlowDeck `AGENTS.md` 规则块（OFF）** | 4 | **`279`** | **`279`** | `80` | `70` | `packages/flowdeck/src/shared/token-budgets.ts:171-176`，**CI 上限 `AGENTS_RULES_MAX_CHARS_OFF = 400`** |
| **参照：Ponytail L3 Hook 运行时注入载荷** | — | **`2,859–2,928`** *(+Map 可再加 `~2,000 c`)* | **`2,861–2,930`** | `817–837` | `715–732` *(+Map `~530`)* | `hooks/ponytail-instructions.js:84-94` 实测：`lite = 2,914 c`、`full = 2,859 c`、`ultra = 2,928 c`；叠加 `ponytail-map.js`（默认预算 `2,000 c`，在本仓实测 `2,118 c / 530 tok`）后，单次 `SessionStart` 注入 **`~4,977–5,046 chars` / `~1,245–1,262 tok(分段)`** |

---

## 2. 领域二：Ponytail 7 项技能与 FlowDeck 27 项技能的冲突、重叠与互补矩阵

### 2.1 `<skills>` 模型可见 Token 预算影响量化（对照 ADR-0010 基线）

ADR-0010 §3.1 确立了 FlowDeck 的 `<skills>` 轻量基线：27 项上游 `mattpocock/skills v1.3.2` 中 **16 项已设 `disable-model-invocation: true`**，仅 **11 项模型可见**。下表给出若直接并入 Ponytail 技能后的精确每轮常驻 `<skills>` 开销增量（采用相同 `- <name>: <description>\n` 口径）：

| 方案组合 | 模型可见技能数 | 用户显式调用数 (`disable-model-invocation: true`) | `<skills>` 英文常驻 `chars` / `tok(c/3.5)` / `tok(分段)` | 相对 ADR-0010 EN 基线增幅 | 备注（对 ZH 译本及不守规客户端的影响） |
| --- | :---: | :---: | ---: | :---: | --- |
| **ADR-0010 基线（FlowDeck 27 项）** | **11** | 16 | `2,315 c` / `662` / **`579 t`** *(ZH: `945 c` / `519 t`)* | 基线 (`0%`) | 16 项在 Antigravity 等合规宿主中注入 `0 tok`；全量 27 项裸列表 `4,296 c / 1,074 t` (EN) |
| **基线 + 原样引入 Ponytail 7 项** | **17** *(+6)* | 17 *(+1)* | `4,005 c` / `1,145` / **`1,002 t`** | **`+73.0%` (`+423 t`)** | `ponytail`、`ponytail-review`、`ponytail-audit` 三项合计占增量 `1,134 c / 285 t`（67%），且全部引发自动触发抢占；若宿主忽略 `disable-model-invocation`，总计 `6,484 c / 1,621 t` |
| **基线 + 精选互补技能并全部标 `disable-model-invocation: true`**（如 `ponytail-audit` + `ponytail-debt`，或全部 Ponytail 技能均设为 user-only） | **11** *(+0)* | 18–23 *(+2..7)* | `2,315 c` / `662` / **`579 t`** | **`0.0%` (`+0 t`)** | 合规宿主零常驻 Token 增量、零自动触发抢占；仅在用户显式 `/ponytail-*` 或通过 **Quick Skill Float** 派发时按需加载正文 |
| **基线 + 仅保留 `ponytail-debt` 模型可见，其余 6 项 user-only 或裁撤** | **12** *(+1)* | — | `2,534 c` / `724` / **`634 t`** | **`+9.5%` (`+55 t`)** | `ponytail-debt` 触发词高度特化（`shortcut:` / `ponytail debt`），与 27 项零抢占 |

### 2.2 逐项冲突与重叠矩阵（Ponytail 7 项 vs FlowDeck 27 项）

| Ponytail 技能 | 对应 FlowDeck 技能（及 `disable-model-invocation` 状态） | 关系定性 | 精确冲突点 / 重叠点 / 互补点（一手源码引证） | 风险等级 |
| --- | --- | :---: | --- | :---: |
| **`ponytail`**<br>*(visible)* | **`tdd`** *(visible)*<br>**`codebase-design`** *(visible)*<br>**`diagnosing-bugs`** *(visible)*<br>**`improve-codebase-architecture`** *(user-only)*<br>**`implement`** / **`implement-spec`** *(user-only)* | **自动触发抢占 + 规则直接矛盾** | 1. **全域触发劫持**：`skills/ponytail/SKILL.md:4-6` 写明 `Use on any coding task (writing, fixing, refactoring, reviewing, choosing dependencies)`，覆盖所有编码/修 bug/重构/审查意图，在支持自动匹配的宿主中会无差别抢占 `tdd`、`diagnosing-bugs`、`codebase-design`、`code-review`。<br>2. **测试循环矛盾**：`ponytail/SKILL.md:41` 规定 *"new non-trivial logic ... leaves one small test or an assert-based self-check. Trivial changes need none"*（写完最小代码后补一个小测试/断言）；而 `plugins/flowdeck/skills/tdd/SKILL.md:19-38` 严格要求 **预协商 Seam（`No test is written at an unconfirmed seam`）+ 红→绿测试先行（`Red before green`）+ 垂直切片集成测试**。<br>3. **抽象哲学张力**：`ponytail/SKILL.md:34` 要求 *"No abstraction, wrapper, type conversion... Keep values in the form the platform already gives you"*，与 `plugins/flowdeck/skills/codebase-design/SKILL.md:8-66` 提倡的 **Deep Module / 显式 Seam & Adapter** 以及 `code-review/SKILL.md:43-50` 中的 **Primitive Obsession / Data Clumps** 坏味道提示形成方向冲突（Ponytail 偏“避免过度抽象”，FlowDeck 偏“通过深模块消除浅层耦合”）。<br>4. **缺陷诊断流程冲突**：`ponytail/SKILL.md:37` 要求直接 *"grep every caller ... then fix the root cause once"*；`plugins/flowdeck/skills/diagnosing-bugs/SKILL.md:17-63` 明确禁止在未建立“红色反馈循环（Phase 1）”前读代码猜原因与直接修复。 | **高（阻断级）** |
| **`ponytail-review`**<br>*(visible)* | **`code-review`** *(visible)* | **自动触发严重抢占 + 审查模型重叠但视角互补** | 1. **触发词高度重合**：`ponytail-review/SKILL.md:6-7` 触发词为 `"review this"`, `"code review"`, `"review the last commit"`, `"review my PR"`；`plugins/flowdeck/skills/code-review/SKILL.md:3` 触发词为 `review a branch, a PR, work-in-progress changes, or asks to "review since X"`。二者同时为 model-visible 时，任何“帮我 code review / review PR”请求都会产生非确定性路由竞争。<br>2. **审查机制与方法论分叉**：<br>• `code-review` 是 **双轴并行子代理审查**（`Standards`：仓库文档规范 + 12 项 Fowler 代码坏味道；`Spec`：严格回查原始 Issue/Spec 需求覆盖与范围蔓延），且**严禁跨轴合并重排**（`code-review/SKILL.md:76-89`）。<br>• `ponytail-review` 是 **单代理六维全链路审查**（`Bug` 边界值 / `Risk` 安全与数据丢失 / `Scale` 并发竞态与 `O(n^2)` / `Missing test` / `Speed` / `Lean` 可删代码），强调追读 diff 之外的调用方，但**完全不核对 Issue/Spec 规格**，且明确忽略“代码风格品味”（`ponytail-review/SKILL.md:68`）。<br>3. **协同潜力**：两者审查维度其实高度互补（`code-review` 管规范+规格一致性；`ponytail-review` 管安全/并发负载/跨调用方回归/冗余精简），**前提是消除自动触发抢占**（将 `ponytail-review` 设为 `disable-model-invocation: true` 或仅通过显式命令调用）。 | **高（抢占级）** |
| **`ponytail-task-to-pr`**<br>*(user-only: `disable-model-invocation: true`)* | **`implement`** *(user-only)*<br>**`implement-spec`** *(user-only)*<br>**`pr`** *(visible)*<br>**`code-review`** *(visible)*<br>FlowDeck 原生 **Ticket Worktree** & **Orchestration Run** | **工作流深度重叠 + 工具链与模板冲突** | 1. **无自动触发风险**（上游已设 `disable-model-invocation: true`），但流程与 FlowDeck 存在 4 处实质冲突：<br>• **强绑 GitHub `gh` CLI**：`ponytail-task-to-pr/SKILL.md:16,28,53,93-152` 硬编码 `gh issue view` / `gh pr create` / `gh api graphql`，无法在 FlowDeck 支持的 GitLab (`glab`)、Gitea (`tea`)、Local Markdown (`.scratch/`) 后端运行。<br>• **Worktree 与编排机制旁路**：自行执行 `git worktree add` 与 `claude -p` / `codex exec` 启动独立评审（`SKILL.md:39-46,66-76`），绕过 FlowDeck 的 **Ticket Worktree**、`flowdeck_issue_report`（WorkRoute 台账）、**Reference** 挂接与 Orca 原生 **Orchestration Run**。<br>• **PR 模板冲突**：`ponytail-task-to-pr/SKILL.md:54-56` 要求写自由格式 PR 描述；FlowDeck 的 `pr/SKILL.md:12-33`（model-visible）强制固定三段式结构（`## Summary` 图/伪代码 + `## Evidence` Before/After + `## Merge Danger` 门类型与爆炸半径）。<br>• **无条件修复所有 Nice-to-have 风险**：`ponytail-task-to-pr/SKILL.md:127-128` 要求连 `Nice to have` 都在最多 10 轮循环中自动修复并推 commit，在 Orca 多 Worker 协作下可能引入高额 Token 消耗与不必要改动。 | **中高（工作流冲突）** |
| **`ponytail-audit`**<br>*(visible)* | **`improve-codebase-architecture`** *(user-only)*<br>**`codebase-design`** *(visible)* | **低冲突、强互补（目标域不同）** | 1. **范围与产出显著不同**：`improve-codebase-architecture`（`user-only`）专注**架构深化机会**，依赖 `GLOSSARY.md`、`docs/adr/` 与 `codebase-design` 词汇，输出临时 HTML 报告并进入 `grilling` 追问循环（`improve-codebase-architecture/SKILL.md:3-71`）；`ponytail-audit` 专注**全仓生产可靠性与精简度排查**（Bug / 安全漏洞 / 并发扩展性 / 高危路径缺测 / 性能热点 / 死代码与多余依赖），输出限顶 20 条的纯文本分级报告（`ponytail-audit/SKILL.md:27-99`）。<br>2. **触发风险**：`ponytail-audit` 当前未设 `disable-model-invocation: true`，其 `"audit this codebase"` / `"review the whole repo"` 虽与 `improve-codebase-architecture`（已隐藏）无自动抢占，但会在每个会话常驻消耗 `92 tok(分段)`，且可能与用户说“审查整个仓库”时和 `code-review` 轻微交叉。设为 `disable-model-invocation: true` 后可零风险互补。 | **低（建议改 user-only）** |
| **`ponytail-debt`**<br>*(visible)* | *(FlowDeck 27 项无对应技能)* | **纯互补（全新能力）** | 扫描全仓 `shortcut:`（及旧 `ponytail:`）注释生成技术债台账，自动标记缺失升级触发条件的 `no-trigger` 腐烂风险，支持自定义词（`/ponytail-debt TODO`）且零写操作（`ponytail-debt/SKILL.md:1-44`）。仅依赖 `git grep` / `git blame`，与 FlowDeck 27 项零重叠、零冲突。 | **无（高价值互补）** |
| **`ponytail-gain`**<br>*(visible)* | *(无对应技能)* | **非工作流展示卡（上游自宣）** | 仅输出 Ponytail v5 在 Claude Code Opus 5.5 39 任务基准测试的静态 ASCII 柱状图（`-53% LOC / -45% output tokens / -26% cost / -41% time`），明确禁止计算当前仓库真实节省值（`ponytail-gain/SKILL.md:38-46`）。作为 FlowDeck 捆绑技能无工程增益，反而常驻占 `45 tok(分段)`。 | **低（无引入价值）** |
| **`ponytail-help`**<br>*(visible)* | **`ask-matt`** *(user-only)* | **宿主绑定帮助卡（与 FlowDeck 架构不匹配）** | 内容硬编码了 Claude Code `/plugin marketplace`、`~/.config/ponytail/config.json`、`/ponytail band`、Codex `$ponytail:*` 等外部安装和状态机制（`ponytail-help/SKILL.md:33-77`）。若直接投影给 Orca FlowDeck 用户，会给出错误指令（如指引去跑 Claude `/plugin` 或不存在的 `band` 命令），并常驻占 `40 tok(分段)`。 | **中（误导性文档冲突）** |

> **小结（对 FlowDeck 现有 11 项模型可见技能的影响）**：除上述对照外，FlowDeck 其余技能（`wayfinder`、`grilling`、`grill-me`、`grill-with-docs`、`domain-modeling`、`research`、`prototype`、`to-spec`、`to-tickets`、`to-questionnaire`、`triage`、`handoff`、`retro`、`teach`、`wait-what`、`wizard`、`writing-for-agents`、`setup-matt-pocock-skills`）与 Ponytail 7 项无直接重叠。冲突高度集中在 **编码实现（`ponytail` vs `tdd`/`codebase-design`/`diagnosing-bugs`）**、**变更审查（`ponytail-review` vs `code-review`）** 与 **PR 闭环（`ponytail-task-to-pr` vs `implement`/`pr`/Ticket Worktree）** 三条主轴上。

---

## 3. 领域三：Ponytail L3 生命周期 Hooks、状态机制与多 Agent 退化边界

### 3.1 `lite | full | ultra | off` 状态存储、作用域与解析优先级

通读 `hooks/ponytail-config.js`、`hooks/ponytail-runtime.js`、`hooks/ponytail-activate.js`、`hooks/ponytail-mode-tracker.js`、`hooks/ponytail-subagent.js`、`hooks/ponytail-instructions.js` 与 `hooks/ponytail-map.js`，其状态机制如下：

1. **默认档位解析优先级（跨重启持久，只读配置）**（`hooks/ponytail-config.js:126-148`）：
   - **L1（最高）**：环境变量 `PONYTAIL_DEFAULT_MODE`（合法值：`off | lite | full | ultra`；明确排除 `review`）
   - **L2**：用户配置文件 `defaultMode` 字段（路径优先级：`$XDG_CONFIG_HOME/ponytail/config.json` → Windows `%APPDATA%\ponytail\config.json` → macOS/Linux `~/.config/ponytail/config.json`）
   - **L3（兜底）**：硬编码 `'full'`（`DEFAULT_MODE = 'full'`）
   - 写入路径：仅 `/ponytail default <mode>` 调用 `writeDefaultMode()`（`hooks/ponytail-config.js:244-289`），使用同目录 `mkdtemp` 暂存 + `cp -p`/PowerShell ACL 继承 + 硬链接防断裂检测 + `renameSync` 原子替换。
2. **会话运行态档位存储（Flag 文件，作用域依宿主而异）**（`hooks/ponytail-runtime.js:20-76`）：
   - **宿主探测顺序（互斥环境变量链）**：
     `isCopilot`（`COPILOT_PLUGIN_DATA` 或 `CLAUDE_PLUGIN_ROOT` 含 `.vscode/.../agent-plugins`） → `isCodex`（`PLUGIN_DATA`） → `isQoder`（`QODER_SESSION_ID`） → `isCodeBuddy`（`CODEBUDDY_PLUGIN_ROOT`） → `isCursor`（`CURSOR_VERSION`） → 默认原生 **Claude Code**。
   - **状态目录 `stateDir` 映射**：
     - Claude Code：`$CLAUDE_CONFIG_DIR` 或 `~/.claude`
     - Codex：`$PLUGIN_DATA`
     - Copilot：`$COPILOT_PLUGIN_DATA` 或 Claude dir
     - Qoder：`$QODER_CONFIG_DIR` 或 `~/.qoder`
     - CodeBuddy：`$CODEBUDDY_CONFIG_DIR` 或 `~/.codebuddy`
     - Cursor：`~/.cursor`
   - **双写作用域模型（`setMode` / `readMode`）**：
     - 当宿主注入 `CLAUDE_PROJECT_DIR`（Claude Code 及 Cursor 3.20.17 均提供）时，构建 **按项目路径隔离** 的状态文件：`<stateDir>/ponytail-modes/<sha256(path.normalize(CLAUDE_PROJECT_DIR))>`，同时**镜像双写**共享文件 `<stateDir>/.ponytail-active`（供 `ponytail-statusline.sh/.ps1` 读取）。
     - 当宿主不提供 `CLAUDE_PROJECT_DIR` 时，所有项目退化为共享单个全局 `<stateDir>/.ponytail-active`。
     - **关键缺陷（源码注释自认）**：`hooks/ponytail-runtime.js:49-51` 明确指出 **同一仓库内的多个并发会话（例如 Orca 同一工作区内开多终端/多 Chat，或同仓并跑多任务）仍共享同一个 project flag 文件，最后写入者覆盖前者（last-write-wins）**；`readModeFlag` 安全防护严密（`O_NOFOLLOW`、`MAX_MODE_BYTES = 64`、防符号链接读取），但本身没有 `session_id` 维度隔离。
3. **跨 Compact / Resume 的持久机制**：
   - **Claude Code & Codex**（`hooks/claude-codex-hooks.json:4-16`、`hooks/ponytail-activate.js:172-194`）：
     - `SessionStart` 匹配 `startup|resume|clear|compact`。
     - Hook 从 stdin JSON 读取 `source` 字段：当 `source === 'compact'` 时，调用 `readMode() || 'off'` **保留压缩前的实时档位**（避免压缩后被重置回默认档位或重新激活已关闭的会话）；其余 `startup`/`resume`/`clear` 均重置为 `getDefaultMode()`（意味着 **`resume` 恢复历史会话时并不会恢复该历史会话的旧档位，而是重置为全局默认档位**）。
     - 若 `mode === 'off'`，`activate()` 直接 `clearMode()` 并静默退出。
   - **OpenCode**（`.opencode/plugins/ponytail.mjs:31-147`）：状态存在 `~/.config/opencode/.ponytail-active`（全局单一文件，跨会话共享）；V2 同时挂载 `ctx.session.hook('context', addRuleset)` 与 `ctx.session.hook('compaction', addRuleset)`（保持 Prompt Cache 稳定），V1 挂载 `experimental.chat.system.transform`；每轮系统提示词实时重注。
   - **Pi / Oh My Pi (omp)**（`pi-extension/index.js:33-258`）：**唯一实现真正按会话分支（Session-Scoped）持久化的适配器** — 通过 `pi.appendEntry("ponytail-mode", { mode })` 将档位写入会话树日志，在 `session_start` / `session_tree` / `session_switch` / `session_branch` 时从 `sessionManager.getBranch()` 回放还原，并在 `before_agent_start` 通过 `systemPromptOptions.sections.ponytail` 注入（`off` 时删除该 section）。
   - **Hermes Agent**（`__init__.py:27-194`）：档位存在 Python **进程内全局变量 `_current_mode`**（进程重启即失，无磁盘状态）；通过 `pre_llm_call` 扫描 `conversation_history` 里的 `api_content` 正则 `PONYTAIL MODE (?:ACTIVE — level: ([a-z]+)|OFF)` 判断是否因切换或 compaction 丢失，仅在变化/丢失时重注。
   - **Cursor**（`hooks/cursor-hooks.json`、`docs/cursor-hooks.md:45-120`）：`sessionStart` 将规则写入会话持久字段 `hooksAdditionalContext`；切换档位靠 `beforeSubmitPrompt` 注入未官方文档化的 `additional_context` 字段（inline 上限 `10,000 c`）；若工作区存在 `.cursor/rules/ponytail.mdc`，Hook 主动退让仅输出一行冲突提醒。
   - **Qoder**（`hooks/qoder-hooks.json`、`hooks/ponytail-mode-tracker.js:176-200`）：无 `SessionStart`，由 `UserPromptSubmit` 兼任首轮初始化 + 每轮全量重注（将确认消息与规则体合并为单条 JSON）。

### 3.2 Subagent 传播机制与 `ponytail-map.js` 副作用

- **Subagent 传播（`hooks/ponytail-subagent.js:1-95`）**：
  - 仅在 `claude-codex-hooks.json` 的 `SubagentStart`（Claude Code）与 `qoder-hooks.json` 的 `PreToolUse(task|Task)`（Qoder）挂载。
  - 读取当前 `readMode()`，若非 `off` 则输出 `hookSpecificOutput: { hookEventName: 'SubagentStart', additionalContext: getPonytailInstructions(mode) }`。
  - 支持环境变量 `PONYTAIL_SUBAGENT_MATCHER`（不区分大小写正则，在 `vm.runInNewContext(..., { timeout: 100 })` 中防 ReDoS 回溯死循环）按 `agent_type` 过滤；未配置或正则异常时 **fail-open 全量注入**。
  - 对 Windows PowerShell 管道吞 EOF 问题（`#443`/`#790`），所有 Hook 均设置了 **ref'd `1000ms` 兜底定时器** + `fs.writeSync(1, ...)` 同步写 stdout 防截断。
- **代码库索引 `ponytail-map.js`（`hooks/ponytail-activate.js:65-71`、`hooks/ponytail-map.js:1-111`）**：
  - 每次 `SessionStart` 都会由 `ponytail-activate.js` **同步 `execFileSync` 拉起子进程**执行 `ponytail-map.js`（超时 `3s`，`maxBuffer: 64 KiB`），内部再 `execFileSync('git', ['ls-files'])`（`maxBuffer: 64 MiB`），按 6 类语言正则抽取顶层导出名，按目录拼装在 `PONYTAIL_MAP_CHARS`（默认 `2,000 c`）预算内附在规则末尾。
  - **对 FlowDeck 的重要对照**：FlowDeck 在 `ADR-0009` / `ADR-0010` 中已拥有自己的 **Readonly Workspace Manifest**（`<= 80 files / 2,048 B`，纯文件列表由 Worker 离线编译进 `--spec-file`），且 `release-audit.test.ts:355-393` 严禁在 `src/orca-compat/` 之外导入 `node:child_process`。Ponytail 的 `ponytail-map.js` 不可直接放进 FlowDeck Worker 非兼容层，但其“按目录汇总顶层导出符号以促成复用”的思路可供未来架构参考。

### 3.3 多 Agent 跨宿主兼容性与退化矩阵（重点覆盖 Orca 常用 Agent）

基于 `docs/agent-portability.md:8-50`、`INSTALL.md:1-240`、`hooks/ponytail-runtime.js:20-165` 与各原生适配器代码整理：

| Agent / 宿主 | 接入层级 | `lite/full/ultra/off` 动态切换 | 跨 Compact 保留档位 | Subagent 规则传播 | 退化/断裂点（一手证据） |
| --- | :---: | :---: | :---: | :---: | --- |
| **Claude Code** | **L3 完整**（Plugin + Hooks + Band） | 支持（项目级 Flag） | 支持（`source==='compact'`） | **支持**（`SubagentStart` + `PONYTAIL_SUBAGENT_MATCHER`） | ① 同仓多会话共用同一 project flag（并发覆写）；② `resume` 重置为默认档位；③ `band` 仅支持 CLI/Desktop `>=2.1.290`，不支持 VS Code / Cloud / `claude -p`；④ 需 `node` 在非交互 PATH。 |
| **Codex (CLI & Desktop)** | **L3 部分**（Plugin + Hooks） | 支持（单全局 Flag，经 `UserPromptSubmit` 下发新规则体） | 支持（`source==='compact'`） | **不支持**（未启用/依赖 Claude 形式；Codex 需先在 `/hooks` 手动信任 2 个钩子） | ① 无 `CLAUDE_PROJECT_DIR`，所有仓库共享一个 `$PLUGIN_DATA/.ponytail-active`；② `ponytail-runtime.js:116-120` 注释：`openai/codex#16933` 若隐藏 `additionalContext` 将丢失模式可见信号；③ 技能需 `$ponytail:<skill>` 调用。 |
| **OpenCode / Kilo Code** | **L3 进程内插件**（`.opencode/plugins/ponytail.mjs`） | 支持（全局 `~/.config/opencode/.ponytail-active`） | 支持（V2 `compaction` hook） | 随会话系统提示词注入 | 全局单 Flag 跨项目共享；模式写入在下个 turn 才生效（`ponytail.mjs:43-45`）；OpenCode 2 要求 `plugins` 填目录而非 `.mjs` 文件。 |
| **Pi / Oh My Pi (omp)** | **L3 进程内扩展**（`pi-extension/index.js`） | **最佳**（真正按会话分支持久化） | 支持（`session_tree` 回放） | 宿主管理 | 唯一做到按对话分支隔离的适配器；但不运行 `ponytail-map.js`。 |
| **Hermes Agent** | **L3 原生 Python 插件**（`plugin.yaml` + `__init__.py`） | 支持（进程内存变量 `_current_mode`） | 支持（`pre_llm_call` 扫历史重注） | 依赖宿主 | ① 官方安装命令目前受阻于 `NousResearch/hermes-agent#125937`，需手工 `git clone`（`INSTALL.md:114-122`）；② 进程重启丢失切换档位；③ 共享网关需手工限权 `/ponytail`。 |
| **Cursor** | **L3 受限**（`hooks/cursor-hooks.json`） | 支持（依赖**未文档化** `beforeSubmitPrompt.additional_context`） | 会话级 `sessionStart` 持久 | **不支持**（`subagentStart` 仅支持 `permission`/`user_message`） | ① Cloud Agent 不触发 `sessionStart`；② `beforeSubmitPrompt` 的 `additional_context` 无官方文档担保，升级可能失效；③ Windows 每次提交因 PowerShell 包装耗时 `1.05–1.3s`；④ 与 `.cursor/rules/ponytail.mdc` 互斥。 |
| **Qoder** | **L3 完整**（`.qoder-plugin` + `qoder-hooks.json`） | 支持（`UserPromptSubmit` 每轮重注） | 每轮重注 | **支持**（`PreToolUse(task\|Task)`） | 无 `SessionStart`，每轮全量重注规则体（不走 `ponytail-map.js`）。 |
| **GitHub Copilot CLI / VS Code** | **L3 残缺**（`copilot-hooks.json`） | **事实不可切换**（`UserPromptSubmit` 上下文被 Copilot 忽略，见 `ponytail-mode-tracker.js:76` & `ponytail-runtime.js:109`） | 无 | **不支持** | 仅 `SessionStart` 生效，运行中 `/ponytail ultra` 或 `/ponytail off` 无法把提示送进模型上下文；VS Code Copilot 还不设 `COPILOT_PLUGIN_DATA`。 |
| **CodeBuddy** | **L3 部分**（复用 Claude 插件） | 支持 | 支持 | **不支持**（丢弃 `SubagentStart` 输出，`agent-portability.md:14`） | 仅能主会话生效。 |
| **Gemini CLI / Qwen Code** | **L1 + L2**（`gemini-extension.json`） | **不支持**（无 Hooks） | 常驻 `AGENTS.md` | 依赖宿主继承 `AGENTS.md` | 故意不放 `hooks/hooks.json`（事件名不兼容，`INSTALL.md:94-96`）；无法切换/关闭档位。 |
| **Antigravity (IDE & CLI)** | **L1 + L2**（`AGENTS.md` + `skills/`） | **不支持**（无 Hooks） | 常驻 `AGENTS.md` | 依赖工作区规则 | `agy plugin install` 仅装技能与 slash 命令，**无任何生命周期 Hook 与档位持久化**（`agent-portability.md:30-31`、`INSTALL.md:107-111`）。 |
| **DeepSeek Harness (`dsh`)** | **L1 + L2**（`AGENTS.md` + `~/.agents/skills/`） | **不支持**（无 Hooks） | 首轮载入 `AGENTS.md` | 无 Hook 注入 | 纯指令层 + 共享技能目录（`agent-portability.md:39`）。 |
| **Windsurf / Cline / Goose / Kiro / Zed / Amp / Jules / Grok / Devin** | **L1 或 L1+L2** | **不支持** | 静态规则文件 | 无 Hook 注入 | 无动态档位、无 `ponytail-map.js`、无自动关闭能力。 |

> **对 Orca FlowDeck 的架构意义**：Orca 支持多 Agent 混跑（`claude`、`codex`、`antigravity`、`gemini`、`dsh`、`opencode`、`hermes` 等），而 Ponytail 的 L3 Hooks 仅在 Claude Code 与 Qoder 接近完整，在 **Antigravity、Gemini、DSH 三个 Orca 一等公民 Agent 上完全退化为 0 Hook**，在 **Codex 上既无 Subagent 传播又无项目级隔离**。同时，FlowDeck 自身遵守 **ADR-0008 §1.3 零增量权限/Hook 红线**（禁止 `agent.prompt.before`，严禁擅改宿主 `~/.claude/settings.json` 或 `~/.cursor/hooks.json`）。因此，若未来在 FlowDeck 引入 Ponytail 能力，**跨 Agent 唯一可靠且合规的承载面是 L2 技能投影（Canonical Skill Root + Skill Projection）和/或受控的 Explicit Rule Opt-in / Role Brief 注入，而非复制 Ponytail 的 L3 宿主外部 Hook 脚本**。

---

## 4. 领域四：FlowDeck 上游同步、技能投影与 ADR-0010 预算门禁接缝分析

逐文件核查 `packages/flowdeck/` 与 `plugins/flowdeck/` 后，若要引入第二个上游技能源（`DietrichGebert/ponytail`）、维护双语译本（`skills-zh/`）、或增加可选的 Ponytail 模块，会精确触及以下 **8 处代码与门禁边界**：

### 4.1 上游清单与校验脚本接缝（单上游强耦合）

| 接缝文件与行号 | 现状实现 | 新增第二上游源（Ponytail）需改动的边界 |
| --- | --- | --- |
| **`packages/flowdeck/skills-source.json:1-249`** | `schemaVersion: 1`，顶层为单一 `upstreamRepo: "https://github.com/mattpocock/skills"`、`version: "v1.3.2"`、`expectedSkillCount: 27`、`trees.{en,zh}` 与 `combinedSha256`。 | 无法表达两个独立上游仓库各自的版本号/Commit SHA 与差异化同步周期。需升级为 `schemaVersion: 2`（例如 `sources: [{ id: "mattpocock", repo, version, skills: [...] }, { id: "ponytail", repo, commitSha, version, skills: [...] }]`）或拆出独立 `ponytail-skills-source.json`；否则每次上游更新一方都会破坏另一方的 `version` 与 `treeSha256`。 |
| **`packages/flowdeck/scripts/skills-manifest.mjs:46-58, 142-151, 250-353`** | ① 硬编码单源 `DEFAULT_UPSTREAM_REPO` 与 `TREES.{en,zh}`；<br>② `treeStructure()` 严禁 `skills/` 顶层出现除 `LICENSE`/`README.md`/`VERSION` 外的任何文件（Ponytail 的 `skills/plugin.json` 会直接报错）；<br>③ `verify()` 强制要求 `en` 与 `zh` 技能集合 **100% 相同**（`setProblems()`），且强制 `skills/VERSION === manifest.version`；<br>④ `checkSkillsTs()` 强制要求 `packages/flowdeck/src/shared/matt-skills.ts` 中的 `SKILLS_DATA` 与 `skills/` 目录名 **1:1 完全相等**（多一个或少一个技能均导致 `--verify` CI 失败）。 | ① 若直接将 Ponytail 技能混放进 `plugins/flowdeck/skills/` 与 `skills-zh/`，必须同时提供全部中文译本（满足 `en`/`zh` 1:1 校验）并同步更新 `SKILLS_DATA` 与 `skilldesc.yaml`；<br>② 更干净的方案是按源分区管理（或让 `skills-manifest.mjs` 支持多 `sources[]` 校验 + 独立可选包目录如 `plugins/flowdeck/skills-ponytail/`），避免每次 `--import` 更新 `mattpocock/skills` 时因为 `skills-manifest.mjs:517-520` 的**“删除上游不存在的文件”逻辑把 Ponytail 技能误删**！这是一个极易踩坑的高危接缝。 |
| **`packages/flowdeck/src/shared/matt-skills.ts:44-86`** + **`packages/flowdeck/config/copy/skilldesc.yaml:13-68`** | `SKILLS_DATA` 作为全仓单一真源，派生出 `MATT_SKILL_PROBE_NAMES`（被 `engine/assembly.ts:20,1461`、`engine/host/bootstrap.ts:234-241` 用于环境检查探测）与 `SKILLS`（供面板渲染）；`skilldesc.yaml` 要求中英两段每个 `skilldesc.<name>` 键成对齐全，否则 `scripts/gen-config.mjs` 构建失败。 | 若将 Ponytail 技能并入默认探测清单，未安装 Ponytail 的用户会被 **Onboarding Card** Stage 1 判为“技能缺失”。因此必须区分 **核心必装技能集（27 项）** 与 **可选扩展技能集（Ponytail）**，避免污染 `MATT_SKILL_PROBE_NAMES` 与 Onboarding 通过判定。 |

### 4.2 技能投影、安装与状态检查接缝

| 接缝文件与行号 | 现状实现 | 引入 Ponytail 技能 / 可选模块时的影响 |
| --- | --- | --- |
| **`plugins/flowdeck/src/migration/skill-projection.ts:49-125, 802-847, 1712-2722`** | ① `buildBundledCatalog()`（`L813-842`）直接扫描 `plugins/flowdeck/skills/` 与 `skills-zh/` 下全部合法子目录，缓存 `sha256`、`fileCount` 与 `disableModelInvocation`；<br>② **Canonical Skill Root**（`~/.agents/skills/`）使用单一 `.flowdeck-skills.json` 清单与 `.flowdeck-skills.lock` 写锁；<br>③ 4 类 **Skill Projection** 策略（`claude`/`claude-agent-teams` & `antigravity` 用 **Managed Symlink**，`dsh`/`codex`/`gemini` 直读真源，`hermes` 手工配置指引）；<br>④ 预留了 `RETIRED_SKILL_NAMES` + `KNOWN_RETIRED_SKILL_HASHES`（**Retired Skill Hash Guard**）。 | ① **命名安全**：`ponytail*` 7 个名称全部符合 `SKILL_NAME_PATTERN`（`/^[a-z0-9][a-z0-9-]{0,63}$/`）且与 11 个 `ORCA_RESERVED_SKILL_NAMES` 零冲突。<br>② **可选安装接缝**：当前 `listSkillStatuses()` 和 `installSkills()` 默认把 `loadBundledCatalog()` 扫描出的全部技能视为统一集合；若 Ponytail 是可选模块（默认关或按需装），需在 `ManagedSkillEntry` / `BundledCatalog` 中增加 `pack: 'core' | 'ponytail'`（或独立目录 `skills-packs/ponytail/`），以便用户关闭模块时仅清理未修改的 Ponytail 技能（可复用 `retireLegacySkills` 的哈希守卫模式），不误伤核心 27 项或用户自改版。<br>③ **外部 Ponytail 插件共存冲突**：若用户已自行通过 Claude `/plugin install ponytail@ponytail`、Codex 插件或 `npx skills add DietrichGebert/ponytail` 安装了原版 Ponytail，~/.agents/skills/ponytail* 或 ~/.claude/skills/ponytail* 会存在非 FlowDeck 托管目录，触发 `skill-projection.ts` 的 `conflict` / `unmanaged-symlink` 保护（绝不覆盖，但会在状态中报警），需要在检测层识别共存。 |
| **`plugins/flowdeck/src/onboarding.ts:340-416`** | Stage 1（`skills:installed`）遍历 `listSkillStatuses()` 返回的**全部**技能，要求 `missingNames.length === 0 && outdatedNames.length === 0 && unacceptedConflicts.length === 0` 才通过。 | 若直接把 Ponytail 技能塞进 `plugins/flowdeck/skills/` 而未在 `onboarding.ts` 区分必选/可选包，则会强制要求所有用户在首次 Onboarding 阶段全部安装 Ponytail 技能，违背按需启用原则。 |
| **`plugins/flowdeck/src/migration/rules-opt-in.ts:25-44`** & **`packages/flowdeck/src/shared/token-budgets.ts:44-49, 163-176`** | `Explicit Rule Opt-in` 仅管理 `<!-- flowdeck:rules:start v1 -->` 块，并由 CI 强制门禁：**ON `<= 600 chars`**（当前 `546 c`，仅余 **`54 chars`**），**OFF `<= 400 chars`**（当前 `279 c`，余 `121 chars`），且 OFF 态静态断言禁止匹配 `/routing\|cooldown\|fallback\|tar_/i`。 | **硬阻断**：Ponytail 精简规则正文 `2,623 chars`（`AGENTS.md` `2,721 chars`），比 FlowDeck `AGENTS.md` 剩余预算（`54 c`）大 **48 倍**！若要支持可选写入 Ponytail 规则到工作区 `AGENTS.md`，绝不可并入 `flowdeck:rules` 块，必须使用**独立命名标记块**（如 `<!-- flowdeck:ponytail:start v1 -->`）并保持默认关闭、由用户显式 opt-in，同时避免破坏 `rules-opt-in.test.ts` 与 `acceptance-v10.test.ts` 对 `flowdeck:rules` 的既有门禁。 |
| **`plugins/flowdeck/src/workspace-sync.ts`** | 只负责同步 Orca 宿主工作区列表与聚焦状态到 `host-workspace.json`，不触碰仓库 `AGENTS.md` 或技能文件。 | 无直接耦合；Explicit Rule Opt-in 实际位于 `plugins/flowdeck/src/migration/rules-opt-in.ts`（而非 `workspace-sync.ts`）。 |

### 4.3 CI 门禁与打包预算余量核查（ADR-0010 + `inspect-gate.mjs` + `release-audit.test.ts`）

| CI 门禁项 | 源码出处 | 当前硬上限 | 当前实测值 | 引入 Ponytail 7 项双语技能后的余量评估 |
| --- | --- | ---: | ---: | --- |
| **总技能数与模型可见数断言** | `plugins/flowdeck/src/__tests__/retired-skills.test.ts:51-65` | 精确 `27` 项（`11` visible + `16` user-only） | `27`（`11` + `16`） | **必触发失败** — 需同步更新断言以区分核心 `27` 项与可选包，且新增技能应保持 `disable-model-invocation: true` 以守住 `11` 项模型可见基线（`<= 580 tok`） |
| **包内技能文件数与体积** | `packages/flowdeck/scripts/inspect-gate.mjs:23-34`、`plugins/flowdeck/src/__tests__/release-audit.test.ts:535-565` | `<= 200` 文件 / `<= 2,097,152 B` (`2 MiB`) | `135` 文件 / `475,809 B` (`464.7 KiB`) | **充裕** — 7 项 EN (`7` 文件 `29.2 KiB`) + 7 项 ZH (`7` 文件 `~28 KiB`) 共 `+14` 文件 / `+~57 KiB`，合计 `149` 文件 / `~522 KiB`（占比 `74.5%` / `25.5%`） |
| **插件整体文件数与体积** | `inspect-gate.mjs:24-25`、`release-audit.test.ts:583-601` | `<= 320` 文件 / `<= 8,388,608 B` (`8 MiB`) | `215` 文件 / `5,971,857 B` (`5.70 MiB`) | **充裕** — `+14` 文件 / `+~57 KiB` 后为 `229` 文件 / `~5.75 MiB` |
| **Manifest 权限 / Hook / Settings 零增量红线** | `plugins/flowdeck/orca-plugin.json`、`release-audit.test.ts:127-244` | 精确 `8` capabilities、`4` events、`1` observe-only hook (`agent.tool.after`)、`4` host settings；**严禁 `agent.prompt.before`** | 完全匹配 | **硬红线** — 任何可选 Ponytail 开关必须放入 `<dataDir>/config.json`（`Unified Config` 的 `modules` 对象），**绝不可**加到 `orca-plugin.json` 的 `settings` 或新增 `agent.prompt.before` hook |
| **`node:child_process` 单边界红线** | `release-audit.test.ts:355-393` | 全仓仅允许 `plugins/flowdeck/src/orca-compat/cli-transport.ts` 1 个文件导入 `node:child_process` | `1` 文件 | **硬红线** — 严禁引入 Ponytail 的 `ponytail-activate.js` / `ponytail-map.js` / `ponytail-config.js` 等直接调 `child_process` 的脚本到 `plugins/flowdeck/src/` |
| **MCP 工具面预算** | `packages/flowdeck/src/shared/token-budgets.ts:13-19`、`mcp-budget.test.ts` | `ON <= 10,500 c / 3,200 t`；`OFF <= 9,500 c / 2,900 t` | `ON: 8,611 c / 2,583 t`；`OFF: 7,720 c / 2,324 t` | 只要不新增 `ponytail_*` MCP 工具即零影响；Ponytail 本身亦无 MCP 工具 |
| **Role Brief & `--spec-file` 体积门禁** | `token-budgets.ts:31-42`、`brief-budget.test.ts` | `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B`；`SPEC_FILE_MAX_BYTES = 12,288 B` | 内置 7 个 Role Persona 均 `817–888 B` | 若未来考虑将 Ponytail 规则作为可选编程纪律段落注入 Worker `--spec-file` 或 Role Persona，**整份 `2,623 B` 规则会直接吞掉 85% 的 `3,072 B` Persona 预算**，必须另作高密度提炼（如 `<= 400–600 B` 摘要或仅按需以技能引用） |
| **`AGENTS.md` 规则块门禁** | `token-budgets.ts:44-49`、`rules-opt-in.test.ts`、`acceptance-v10.test.ts:931-932` | `ON <= 600 c`、`OFF <= 400 c` | `ON: 546 c`、`OFF: 279 c` | 如 §4.2 所述，不可混入 `flowdeck:rules` 块 |

---

## 5. 面向后续决策工单的关键事实支撑汇总

本调研不替代后续裁决，仅将上述一手事实沉淀为 4 条可供父地图 `#121` 下游决策工单直接引用的硬约束：

1. **防触发抢占硬前提**：Ponytail 7 项技能中除 `ponytail-task-to-pr` 外其余 6 项均未设 `disable-model-invocation: true`。若原样投影到 FlowDeck 的 **Canonical Skill Root**，不仅会把模型可见 `<skills>` 开销从 `579 tok` 推高至 `1,002 tok`（`+73.0%`），还会直接触发 `ponytail` 劫持 `tdd`/`diagnosing-bugs`/`codebase-design` 及 `ponytail-review` 劫持 `code-review` 的路由冲突。**任何进入 FlowDeck 托管的 Ponytail 技能（至多除触发词极窄的 `ponytail-debt` 外）均应考虑加注 `disable-model-invocation: true` 或作为显式 opt-in 可选技能包管理**。
2. **能力筛选参考基线**：
   - **高价值低冲突互补**：`ponytail-debt`（`shortcut:` 台账）、`ponytail-audit`（全仓安全/并发负载/Bug/精简度六维审计，标 `disable-model-invocation: true`）。
   - **高重叠/需明确边界或改写**：`ponytail`（与 `tdd`/`codebase-design`/`diagnosing-bugs` 规则张力大）、`ponytail-review`（与 `code-review` 触发词冲突但审查维度互补，需显式调用隔离）。
   - **不建议直接原样捆绑**：`ponytail-task-to-pr`（强绑 GitHub `gh` CLI + 旁路 FlowDeck Ticket Worktree / `pr` 模板 / Orchestration Run）、`ponytail-gain`（静态基准宣传卡）、`ponytail-help`（硬编码外部 `/plugin` 与 `band` 命令说明，会误导 Orca 用户）。
3. **跨 Agent L3 边界结论**：Ponytail 的 L3 Hooks 在 Antigravity / Gemini / DSH 上为 0 支持、在 Codex/Cursor/CodeBuddy/Copilot 上均缺 Subagent 注入、在 Claude Code 同仓多会话下存在 flag 并发覆写；且 FlowDeck 已锁定 `<= 8` capabilities、禁用 `agent.prompt.before` 与单 `orca-compat/` `child_process` 边界。故 **Orca 生态内不应移植 Ponytail 的 L3 Hook 脚本栈**。
4. **双上游同步硬防线**：`packages/flowdeck/scripts/skills-manifest.mjs` 的 `--import` 会删除上游不存在的文件且校验 `en`/`zh` 1:1 及 `SKILLS_DATA` 相等。引入第二上游技能源前，必须先改造 manifest 架构（按上游源分区或独立 pack 目录），并使 `onboarding.ts` 与 `retired-skills.test.ts` 解耦“核心 27 项”与“可选技能包”。

---

## 一手信源索引

- **Ponytail 上游仓库 (`DietrichGebert/ponytail@c01848810e995f356b91dfcf5d1d24fa8c5dda67`, `v5.4.0`)**：
  - `package.json:1-40`、`README.md:1-250`、`INSTALL.md:1-240`、`docs/agent-portability.md:1-63`、`docs/cursor-hooks.md:1-200`
  - `AGENTS.md:1-32`、`.agents/rules/ponytail.md:1-30`、`.cursor/rules/ponytail.mdc:1-36`、`scripts/check-rule-copies.js:1-74`
  - `skills/plugin.json`、`skills/{ponytail,ponytail-review,ponytail-audit,ponytail-debt,ponytail-gain,ponytail-help,ponytail-task-to-pr}/SKILL.md`
  - `hooks/{ponytail-activate,ponytail-mode-tracker,ponytail-subagent,ponytail-config,ponytail-instructions,ponytail-map,ponytail-runtime}.js`
  - `hooks/{claude-codex-hooks,cursor-hooks,copilot-hooks,qoder-hooks,claude-band}.json`、`hooks/ponytail-statusline.sh`
  - `.claude-plugin/plugin.json`、`.codex-plugin/plugin.json`、`gemini-extension.json`、`plugin.yaml`、`__init__.py`、`.opencode/plugins/ponytail.mjs`、`pi-extension/index.js`、`commands/ponytail*.toml`
- **Orca FlowDeck 本仓 (`mm-zcx/Orca-plugin@9308bd6`, `v1.0.0`)**：
  - `GLOSSARY.md:1-331`、`docs/adr/0008-unified-plugin-identity-config-and-migration.md`、`docs/adr/0010-mcp-surface-convergence-and-token-budget.md`
  - `packages/flowdeck/skills-source.json:1-249`、`packages/flowdeck/src/shared/token-budgets.ts:1-176`、`packages/flowdeck/src/shared/matt-skills.ts:1-86`、`packages/flowdeck/config/copy/skilldesc.yaml:1-68`
  - `packages/flowdeck/scripts/skills-manifest.mjs:1-617`、`packages/flowdeck/scripts/inspect-gate.mjs:1-226`、`packages/flowdeck/scripts/build.mjs:1-254`
  - `plugins/flowdeck/orca-plugin.json:1-149`、`plugins/flowdeck/src/migration/skill-projection.ts`、`plugins/flowdeck/src/migration/rules-opt-in.ts`、`plugins/flowdeck/src/migration/coexistence-guard.ts`、`plugins/flowdeck/src/onboarding.ts`、`plugins/flowdeck/src/workspace-sync.ts`
  - `plugins/flowdeck/src/__tests__/retired-skills.test.ts`、`plugins/flowdeck/src/__tests__/release-audit.test.ts`
  - `plugins/flowdeck/skills/*/SKILL.md`（27 项 EN）与 `plugins/flowdeck/skills-zh/*/SKILL.md`（27 项 ZH）
