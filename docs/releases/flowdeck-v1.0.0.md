# Orca FlowDeck v1.0.0 Release Notes & Acceptance Report

> **发布身份**：Display Name `Orca FlowDeck` · Panel Title `FlowDeck` · Plugin ID `flowdeck` · Catalog ID `mm-zcx.flowdeck` · Version `1.0.0`
> **目标宿主**：Orca `>=1.4.314`（本机实测基线 `1.4.315`，Host API `1.10`，`pluginApi: 1`，`execution: "trusted-worker"`）
> **插件内容哈希（`contentHash`）**：`e522582e750213e56df59fbde7c00824975ab0a9d87aa9c8efd413b6ffff9ffa`（对应提交 `e8440605095b9b9dee9a651b129860aadab02ad8`）
> **替代对象**：统一合并并替代既有 `mm-zcx.mattpocock-deck`（v0.3.0）与 `mm-zcx.team-agent-router`（v0.5.0）；过渡期内两旧插件目录与旧测试保持零改动冻结。
> **关联工单与规格**：总规格 [docs/specs/flowdeck-v1.0.md](../specs/flowdeck-v1.0.md) · 父实施规格 `#112` · 终局验收票 `#120`（`S8`）
> **发布日期**：2026-12-21

---

## 1. 核心特性与架构收敛亮点

1. **单一持久化 Trusted Worker + 单一 `orca-compat/` 边界**：
   - 将工单/地图/27 双语技能/5 源 WorkRoute 与 3 轨智能路由、4 跳备用链、跨工作区并发溢出分流、双粒度冷却熔断和分层 Role Roster 融合至单一插件（`plugins/flowdeck`）。
   - 全插件（非测试源码）仅 `plugins/flowdeck/src/orca-compat/cli-transport.ts` 导入 `node:child_process`；子进程强制剥离 6 项 `ORCA_*` 环境变量、固定 `--environment local` 与 `{ shell: false }`；完整实现 5 级宿主分类（`local` / `relayed-wsl` / `wsl` / `paired-server` / `ssh`），对 `relayed-wsl:`/`wsl`/`ssh` 严格 fail-closed 拒单且零 WSL 唤醒。
2. **零 React 极速窄侧栏 UI（`280px–380px` 深浅双色）**：
   - 彻底移除 React / ReactDOM / Vite 依赖，采用自研轻量 `h()` TSX DOM 运行时（SVG 命名空间支持 + keyed 列表保焦 + microtask/rAF 合并）与单链 `esbuild` 经典 IIFE 构建。
   - `panel/app.js` 实测仅 **`236,196 B`（`230.7 KiB`）**，较 `768 KiB` 预算留有 `70%` 余量；无头 Chrome CDP 验证 **`114/114`** 检查格 `0` 溢出、`0` 控制台报错、`0` 页面报错。
3. **MCP 工具面收敛与启动态零路由 Token 门控**：
   - MCP 工具面由双插件 `16` 工具收敛为统一 `flowdeck_*` 规范名空间：`modules.smartRouting === true` 暴露精确 `11` 工具（10 核心 + `flowdeck_routing`），`modules.smartRouting === false` 启动态同步裁剪为精确 `10` 工具（`0` 路由关键词、`0` IPC、`<1 ms` 配置读取），同时支持 `notifications/tools/list_changed` 热通知与陈旧/单仓禁用的结构化零写入拒绝。
   - 永久退役 `suggest_next_steps`、`tar_plan_team`、`tar_catalog_search`、`tar_prompt_manage`；7 阶段 0-Token 离线预计算直接产出 `specs/<key>.md`（`FLOWDECK-META v3`）、`plan.json` v3 与紧凑 `coordinator-pack.md`（`0` 字节 Role Persona 正文）。
4. **严格零权限增量与超低延迟只观测 Hook**：
   - Manifest 精确保持 **`8` Capabilities**（零 `history:read` / `storage:own` / `terminal:read` / `secrets:own` / `automation:*`，每项均通过静态活跃调用点审计）、**`4` Events**、**`1` Observe-Only Hook**（`agent.tool.after`，200 次基准实测 `avg=0.0007ms`、`p95=0.0015ms`、`0` 同步宿主/面板调用）、**`4` 宿主设置**、**`8` 命令**、**`2` 状态栏**（`flowdeck-work` `P0a Gate > P0b Cooldown > P1 > P2 > P3` 与 `flowdeck-env`）、**`1` 面板**与 **`1` MCP Server**。
5. **双旧插件零损幂等迁移与本地非阻断共存**：
   - 首次激活自动通过 `~/.orca/{mattpocock-deck,team-agent-router}/data-dir.json` 指针只读发现并复制旧 Deck（`work-route/*.jsonl`、`home/`、`deck-plans/`、`ui-prefs.json` 规范化 5 键）与旧 TAR（v5 `config.json`、`prompts/`、`cooldowns.json` 仅活跃项）全量资产，以 `0600` `migration-state.json` 锚定幂等性，对两旧目录保持字节级只读零改动。
   - 本地检测到任一旧插件在装时绝不阻断激活，展示可收起共存横幅与卸载命令，经 `.flowdeck-skills.lock` 串行保护技能写入并暂停 `team-router`/`team-role` 自动清理；卸载旧 TAR 后自动清理未修改旧技能并保留用户手改版。

---

## 2. 发布硬门禁全量实跑结果（9/9 全绿 + 面板单测）

实测环境：macOS · Node.js `v24.16.0` · Orca CLI `1.4.315` · 工作树分支 `mm-zcx/flowdeck-s8-acceptance-release`。

| # | 门禁命令 | 实测结果 | 关键实测指标 |
| :---: | --- | :---: | --- |
| **1** | `npm run gen:config -- --check` | **PASS** | `[time]` / `[md-format]` / `[locale]` / `[prompt]` 4/4 与 YAML 真源一致 |
| **2** | `npm run gen:contract -- --check` | **PASS** | `35` contract routes + `52` FlowDeck additions，SHA-256 `e231ff6b...3110` 零漂移 |
| **3** | `npm run build` | **PASS** | `core.mjs` `3,213,901 B` (`<= 3.5 MiB`) · `mcp-server.mjs` `274,834 B` (`<= 350 KiB`) · `panel/app.js` `236,196 B` (`<= 768 KiB`) · `panel/app.css` `19,782 B` (`<= 120 KiB`) · `panel/index.html` `4,959 B` (`<= 6 KiB`)；全禁止字面量计数为 `0` |
| **4** | `npm run skills:verify` | **PASS** | EN `83` 文件 / `27` 技能 + ZH `52` 文件 / `27` 技能，`combinedSha256` `45a49806...03f9` 零漂移 |
| **5** | `npm run test` | **PASS** | `test:scripts` **`17/17`** + `orca plugin test plugins/flowdeck` **`110/110`**（`17` 测试文件、`44` 套件、`0` 失败）；`agent.tool.after` 200x `avg=0.0007ms` / `p95=0.0015ms` |
| **5b** | `npm run test:panel`（附加验证） | **PASS** | 轻量 `h()` 运行时、双向分片、Store 与视图单测 **`10/10`** |
| **6** | `npm run check` | **PASS** | `orca plugin check plugins/flowdeck`: `ok`（严格 TS，`allowJs` 禁用） |
| **7** | `npm run inspect` | **PASS** | **`11/11`** 检查全过：`valid=true`, `errors=0`, `fileCount=215/320`, `totalBytes=5,971,857 B / 8,388,608 B`, `skills=135 files / 475,809 B`, `contentHash=e522582e750213e56df59fbde7c00824975ab0a9d87aa9c8efd413b6ffff9ffa` |
| **8** | `npm run validate` | **PASS** | `orca-catalog.json`: `ok`；`plugins/flowdeck` (`1.0.0`): `ok`；`plugins/mattpocock-deck` (`0.3.0`): `ok`；`plugins/team-agent-router` (`0.5.0`): `ok` |
| **9** | `node packages/flowdeck/tests/verify-panel.mjs` | **PASS** | **`114/114`** 检查格（`280/320/380px × dark/light × 4 场景 × 3 Tab + 4 子视图 + 2 浮层`），`overflowFailures=0`, `consoleErrors=0`, `pageErrors=0`, `realIndexBooted=true`, `svgNamespaceVerified=9`, `intentAckWithin300ms=true`, `keyedFocusPreserved=true` |

> **冻结红线验证**：`git diff` 检查 `packages/mattpocock-deck/`、`plugins/mattpocock-deck/`、`plugins/team-agent-router/` 均为 **0 改动**。

---

## 3. A1–A10 端到端验收矩阵覆盖汇总

| 验收项 | 核心验证范围 | 自动化测试落点 | 结果 |
| :---: | --- | --- | :---: |
| **A1** | Orca `>=1.4.314/1.4.315` 兼容、唯一 `orca-compat/` `child_process`、6 项 `ORCA_*` 剥离、`--environment local`、fail-open 探测、跨跳保真、零 `--from` 伪造 | `acceptance-v10.test.ts`, `release-audit.test.ts`, `orca-compat.test.ts` | PASS |
| **A2** | 5 级宿主分类（`relayed-wsl:` 独立识别不误归 `ssh`）、非本机 fail-closed、零 WSL 唤醒、零 `history:read`/`agent.listSessions` | `acceptance-v10.test.ts`, `release-audit.test.ts`, `orca-compat.test.ts` | PASS |
| **A3** | 单开关 `modules.smartRouting` 无损 `ON → OFF → ON` 退化、关闭态 0 探针/0 冷却状态栏、5 级派发优先级 | `acceptance-v10.test.ts`, `routing-core.test.ts`, `panel-*.test.mts` | PASS |
| **A4** | 0-Token 3 级分轨、`Q1=B` 无门槛 BM25F Top-1 + 0 分兜底、`Q2=A` 本地 Git 碰撞升格 Ticket Worktree、`Q4=A` 领队 `balanced` 容灾 | `acceptance-v10.test.ts`, `delivery-orchestration.test.ts`, `demand-planner.test.ts` | PASS |
| **A5** | 5 票 3 波次预计算体积预算、`FLOWDECK-META v3` / `TAR-META v1\|v2` 兼容、写冲突升格/串行边、双粒度冷却 15s 幂等、`uncertain`/业务失败硬拒、`Q3=A` Gate 铁律 | `acceptance-v10.test.ts`, `brief-budget.test.ts`, `demand-planner.test.ts`, `routing-core.test.ts` | PASS |
| **A6** | 自定义 `data-dir.json` 双旧插件零损幂等迁移、旧目录字节零改动、异构技能清单合并、非阻断共存横幅、`.flowdeck-skills.lock` 锁、卸载后退役技能哈希安全清理、`AGENTS.md` 原子迁移 | `legacy-coexistence-migration.test.ts`, `acceptance-v10.test.ts`, `migration.test.ts`, `retired-skills.test.ts`, `rules-opt-in.test.ts` | PASS |
| **A7** | MCP 11/10 工具收敛、启动态 `<1 ms` 0-IPC 裁剪、`listChanged` 热通知、陈旧/单仓禁用零写入拒绝、6 项上下文体积预算 | `acceptance-v10.test.ts`, `mcp-budget.test.ts`, `smart-routing-zero-token.test.ts`, `mcp-surface.test.ts` | PASS |
| **A8** | 精确 8 权限活跃调用点审计、`1` Hook `<5 ms` 200 次基准、零 React/CDN/硬编码色/`T1–T4`/禁用字形、`inspect-gate` `<= 320` 文件 & `<= 8 MiB` | `release-audit.test.ts`, `acceptance-v10.test.ts`, `work-route.test.ts` | PASS |
| **A9** | 6 门控被动 Structured Chat 探针（0 PTY 读取、0 弹窗）、5 源 WorkRoute、`P0a Gate > P0b Cooldown` 双计数与瞬降、`NotificationController` `30s/key` & `60s <= 3` & 编排抑制防双弹 | `acceptance-v10.test.ts`, `notifications-statusbar.test.ts`, `work-route.test.ts` | PASS |
| **A10** | 窄侧栏 `280/320/380px` 深浅双色 `114/114` 无头 Chrome CDP 验证 + 本机 Orca `1.4.315` 安装预检与审批指纹校验 | `acceptance-v10.test.ts`, `packages/flowdeck/tests/verify-panel.mjs`, 下文 §5 实测记录 | PASS（待人工审批启用与 UI 终验） |

---

## 4. `orca-catalog.json` 1.0.0 上架与两旧插件退场说明

- **新增首位条目**：`mm-zcx.flowdeck` `1.0.0`
  - `source.path`: `plugins/flowdeck`
  - `commit`: `e8440605095b9b9dee9a651b129860aadab02ad8`
  - `contentHash`: `e522582e750213e56df59fbde7c00824975ab0a9d87aa9c8efd413b6ffff9ffa`
  - `minimumOrca`: `1.4.314` · `execution`: `trusted-worker` · `capabilities`: 精确 8 项
- **旧条目冻结退场**：
  - 保留 `mm-zcx.team-agent-router`（v0.5.0）与 `mm-zcx.mattpocock-deck`（v0.3.0）全部历史发布记录；
  - 两者 `description` 首行统一追加 `[Deprecated — 已合并至 Orca FlowDeck (mm-zcx.flowdeck)] `；
  - 待 `Orca FlowDeck v1.0.x` 完成首个稳定周期与维护者 Experience Pass 后，再另起工单评估归档旧目录。

---

## 5. 本机 Orca `1.4.315` 真机安装预检与冒烟记录

### 5.1 宿主环境现状（2026-12-21 实测）

```text
$ orca --version
1.4.315

$ orca plugin list
stablyai.orca-github-vscode-theme 1.0.0  idle     data, official
stablyai.orca-vscode-default-themes 1.0.0  idle   data, official
local.mattpocock-deck 0.3.0              running  trusted-worker
local.team-agent-router 0.5.0            running  trusted-worker
```

### 5.2 安装命令校验（`orca plugin install plugins/flowdeck --json`）

- **退出码**：`3`（`approval_required` — Orca `trusted-worker` 插件标准人工授权门禁，未绕过授权，未修改宿主安装状态）
- **实测返回摘要**：
  - `pluginKey`: `local.flowdeck`
  - `name`: `Orca FlowDeck` · `version`: `1.0.0`
  - `contentIdentity`: `e522582e750213e56df59fbde7c00824975ab0a9d87aa9c8efd413b6ffff9ffa`（与 `orca plugin inspect` 及 `orca-catalog.json` 逐字节一致）
  - `approvalFingerprint`: `ap1-ef13889e1e92b371f6ae1bd4c7cc9d41`
  - `grants`: `execution: "trusted-worker"` + 精确 8 Capabilities + 1 Panel (`FlowDeck`) + 8 Commands + 4 Events + 1 Hook (`agent.tool.after`) + 2 StatusBarItems (`FlowDeck: 就绪`, `环境 --`) + 1 MCP Server (`flowdeck`)

### 5.3 维护者本机人工启用与真机验视步骤

1. 核对上述 `8` 项权限与指纹 `ap1-ef13889e1e92b371f6ae1bd4c7cc9d41` 后，在终端执行审批安装：
   ```sh
   orca plugin install plugins/flowdeck --approve ap1-ef13889e1e92b371f6ae1bd4c7cc9d41
   ```
2. 确认加载态与共存横幅：
   - 运行 `orca plugin list` 确认 `local.flowdeck 1.0.0 running trusted-worker`；
   - 打开右侧栏 `FlowDeck` 面板（280–380px 深/浅色主题），核对顶栏 4 件、3 主页签（`看板` / `地图` / `运行态`）、双旧插件共存告警横幅与 1 步迁移摘要卡片。
3. 确认迁移数据完好后，按共存横幅指引卸载旧插件释放重复 MCP Token：
   ```sh
   orca plugin uninstall mattpocock-deck
   orca plugin uninstall team-agent-router
   ```
