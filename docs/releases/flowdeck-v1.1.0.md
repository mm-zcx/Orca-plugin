# Orca FlowDeck v1.1.0 Release Notes & Acceptance Report

> **发布身份**：Display Name `Orca FlowDeck` · Panel Title `FlowDeck` · Plugin ID `flowdeck` · Catalog ID `mm-zcx.flowdeck` · Version **`1.1.0`**（向后兼容 Minor 增量升级，基线 `1.0.0`）
> **目标宿主**：Orca `>=1.4.314`（本机实测基线 `1.4.315`，Host API `1.10`，`pluginApi: 1`，`execution: "trusted-worker"`）
> **插件内容哈希（`contentHash`）**：`1a5e83942a2a49196e605028d070d24f6cbc4c1d953f87ffdea83ad8cb6ae68f`（对应提交 `826922afd08ee81962c5d07978b7f524401740a0`）
> **关联规格与决策**：规划地图 `#121` · 总实施规格 [docs/specs/flowdeck-v1.1-ponytail.md](../specs/flowdeck-v1.1-ponytail.md) · 父实施规格 `#129` · 切片 `#130`–`#135` · `ADR-0011` / `ADR-0012` / `ADR-0013` · 窄侧栏原型 `#128`
> **发布日期**：2026-12-21

---

## 1. 核心特性与零膨胀守恒亮点

1. **可选 `Lean Coding Module`（默认关闭 `modules.leanCoding: false`，支持单仓覆写）**：
   - `config.json` 保持 `version: 1`、`ui-prefs.json` 保持向后兼容；既有 `1.0.0` 用户升至 `1.1.0` 默认零行为变化、零权限重审批、零额外 Token 开销，支持 `1.1.0 → 1.0.0` 安全回滚。
   - **严格零膨胀守恒**：精确 `8` 权限（硬禁 `history:read` / 零 WSL 唤醒）、精确 `1` 只观测 Hook（`agent.tool.after` `<5ms`）、精确 `2` 状态栏项、精确 `11/10` MCP 工具、模型可见 `<skills>` 恒定 `11` 项（**`+0 tok`**）、恒定 `3` 一级页签。
2. **L1/L2 多上游 `Optional Skill Pack` 与哈希安全回收（`ADR-0011`）**：
   - 物理隔离落盘 `plugins/flowdeck/skills-packs/ponytail/{en,zh}`（精选 `ponytail` / `ponytail-review` / `ponytail-audit` / `ponytail-debt` 4 项双语技能，全量 `disable-model-invocation: true` + 确定性薄 Overlay，剔除 `ponytail-task-to-pr` / `ponytail-gain` / `ponytail-help`）。
   - `skills-source.json` 升级 `schemaVersion: 2`，`skills-manifest.mjs` 支持多上游 `--verify` / `--rehash` / `--import --pack ponytail`；全关态经 SHA-256 `hashTree` 校验安全清理未手改托管技能与 **Managed Symlink**，100% 保留用户手改版与外部未托管目录。
3. **L3 零 Hook 跨 Agent 双通道确定性注入（`ADR-0012`）**：
   - 严格 4 级档位解析（模块关闭强制 `off` > 单次派发覆写 > 工作区预设 > 全局默认 `full`），对话内手敲 `/ponytail <level>` 仅当前会话即时生效、不写磁盘。
   - Dispatch 链按 7 份内置 Role Persona 精准差分注入（`implementer`/`tester` `<=600 B` 含 TDD 红绿优先、`reviewer`/`debugger` `<=250 B`、`architect` `0 B / ultra <=200 B`、`researcher`/`writer` `0 B`；`coordinator-pack.md` `0 B`；`FLOWDECK-META v3` `leanLevel?` 严守 `ADR-0010` 全部预算上限）。
   - 独立 `AGENTS.md` 标记块 `<!-- flowdeck:lean-coding:start v1 level=(lite|full|ultra) -->`（`<=900 chars`，零干扰 `flowdeck:rules`、`present|absent|outdated|stale_disabled|malformed` 非静默漂移状态机）+ 只读外部 Ponytail 共存探测。
4. **L4 原生代码卫生快照、只读 `External Band Bridge` 与诚实 `Observation Coverage`（`ADR-0013`）**：
   - 唯一 `orca-compat/` 子进程边界新增 `git-hygiene.ts`（`shell: false`、剥 6 项 `ORCA_*`、`3s` 超时 fail-open、5 语言符号复用 `<3→null`、悬空调用 `callers_open`、`shortcut:` + `no-trigger` 债务、`>50` 文件/`>500 KiB` 截断标 `partial`，非本机 `relayed-wsl`/`wsl`/`ssh`/`paired-server` 严格 fail-closed 零 WSL 唤醒）。
   - 扩展唯一 `agent.tool.after` O(1) 有界队列（200× `128 KiB` 压测 `avg=0.0008ms / p95=0.0017ms`）并融合 `worker-read` 维护 `tests`（`none|pass|fail|stale`）。
   - 可选纯只读 `External Band Bridge`（`leanCoding.bandBridge` 默认 `false`，0 写入 / 0 锁 / 0 定价表，强制标注 `External Ponytail Ledger (Claude Code only)`），严格三态 `Observation Coverage` 永不将未观测渲染为 `0%` 或 `$0.00`，严守与独立 `SkillLens` 边界。
5. **窄侧栏轻量 `h()` DOM UI 增量（`264/264` CDP 全绿）**：
   - 复用现有 5 个界面（`WorkRoute` 顶部紧凑 1 行可折叠代码卫生条 [关态 0 DOM]、`Quick Skill Float` 4 项可选技能、`Workspace Dispatch Preset`、`Confirm Dispatch`、`Environment & Settings`），`panel/app.js` 仅 **`319,795 B`**（`312.3 KiB <= 768 KiB`）。

---

## 2. 十项 CI 发布硬门禁全量实跑结果（10/10 全绿）

实测环境：macOS · Node.js `v24.16.0` · Orca CLI `1.4.315` · 工作树分支 `mm-zcx/plugin-compatibility`。

| # | 门禁命令 | 实测结果 | 关键实测指标 |
| :---: | --- | :---: | --- |
| **1** | `npm run gen:config -- --check` | **PASS** | `[time]` / `[md-format]` / `[locale]` / `[prompt]` 4/4 一致（含 4 项 `/ponytail*` 双语词条） |
| **2** | `npm run gen:contract -- --check` | **PASS** | `35` contract routes + `57` FlowDeck additions（92 RPCs），SHA-256 零漂移 |
| **3** | `npm run build` | **PASS** | `core.mjs` `3,214,807 B` (`<= 3.5 MiB`) · `mcp-server.mjs` `274,834 B` (`<= 350 KiB`) · `panel/app.js` `319,795 B` (`<= 768 KiB`) · `panel/app.css` `23,506 B` (`<= 120 KiB`) · `panel/index.html` `4,959 B` (`<= 6 KiB`)；禁用字面量全 `0` |
| **4** | `npm run skills:verify` | **PASS** | `schemaVersion: 2`：核心 `27` 技能（`11` 可见 / `16` 显式）+ `ponytail` 包 `4` 技能（**`0` 可见 / `+0 tok`**），`matt-skills.ts` 27/27 对齐 |
| **5** | `npm run test` | **PASS** | `test:scripts` **`21/21`** + `orca plugin test plugins/flowdeck` **`163/163`**（`22` 测试文件、`59` 套件、`0` 失败）；`agent.tool.after` 200× 压测 `avg=0.0008ms / p95=0.0017ms` |
| **6** | `npm run test:panel` | **PASS** | 轻量 `h()` 运行时、双向分片、Store、v1.0 与 v1.1 Lean Coding VNode 单测 **`15/15`** |
| **7** | `npm run check` | **PASS** | `orca plugin check plugins/flowdeck`: `ok`（严格 TS，`allowJs` 禁用） |
| **8** | `npm run inspect` | **PASS** | **`13/13`** 检查全过：`valid=true`, `errors=0`, `fileCount=241/320`, `totalBytes=6,510,364 B / 8,388,608 B`, `skills=135 files / 475,809 B`, `skills-packs=8 files / 35,292 B`, `contentHash=1a5e83942a2a49196e605028d070d24f6cbc4c1d953f87ffdea83ad8cb6ae68f` |
| **9** | `npm run validate` | **PASS** | `orca-catalog.json`: `ok`；`plugins/flowdeck` (`1.1.0`): `ok`；两冻结旧插件: `ok` |
| **10** | `node packages/flowdeck/tests/verify-panel.mjs` | **PASS** | **`264/264`** 无头 Chrome CDP 检查格（`114` v1.0 + `150` v1.1，覆盖 `280/320/380px × dark/light` 与 `relayed-wsl`），`overflowFailures=0`, `consoleErrors=0`, `pageErrors=0`，S1–S3 与 Flow A–E 全部通过 |

> **冻结红线验证**：`git diff 9308bd6..HEAD -- packages/mattpocock-deck plugins/mattpocock-deck plugins/team-agent-router` 输出为空（**0 改动**）。

---

## 3. 本机 Orca `1.4.315` 真机升级实测与本仓 `Experience Pass` 指引

- **零权限重审批真机升级实测**：已在本机 Orca `1.4.315` 执行 `orca plugin install plugins/flowdeck --json`，因 `1.1.0` 严格保持 8 项权限 / 1 只观测 Hook / 2 状态栏零增量，宿主直接就地升级为 `local.flowdeck 1.1.0`（`contentHash: 1a5e83942a2a49196e605028d070d24f6cbc4c1d953f87ffdea83ad8cb6ae68f`），**未触发任何二次权限审批弹窗**。
- **本仓单仓覆写实证对照与 `Experience Pass`（见 [flowdeck-v1.1-ponytail.md](../specs/flowdeck-v1.1-ponytail.md) §8）**：
  1. 保持全局 `modules.leanCoding: false`；
  2. 在 `mm-zcx/Orca-plugin` 工作区打开顶栏「派发预设」浮层，将本仓 `精简编码模块` 覆写为 `开启`、档位设为 `full`；
  3. 验证 `WorkRoute` 1 行可折叠代码卫生条、`Quick Skill Float` 4 项 `/ponytail*` 技能、`Confirm Dispatch` 角色差分预算、`Environment & Settings` 非静默 `AGENTS.md` 同步与可选只读 `External Band Bridge`；
  4. 记录同量级任务的净 LOC 增量、`reuse_pct`、`callers_open` PR 前拦截与 `tests: stale` 捕获率，完成维护者 **`Experience Pass`** 并签发最终 **`Release Verdict`**。
