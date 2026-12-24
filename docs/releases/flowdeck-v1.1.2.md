# Orca FlowDeck v1.1.2 Release Notes & Closeout Summary

> **发布身份**：Display Name `Orca FlowDeck` · Panel Title `FlowDeck` · Plugin ID `flowdeck` · Catalog ID `mm-zcx.flowdeck` · Version **`1.1.2`**（向后兼容 Patch 升级，基线 `1.1.1` @ `3ebb130`）
> **目标宿主**：Orca `>=1.4.314`（`pluginApi: 1`，`execution: "trusted-worker"`）
> **插件内容哈希（`contentHash`）**：`f77fbf2090dfaaef555c54b5089e2dd859224d2043af84ddeb64aa9d78c781dd`（合回 `main` 后已同步写入 `orca-catalog.json`）
> **关联地图与规格**：规划地图 `#174` · 实施规格 [docs/specs/flowdeck-orchestration-reliability.md](../specs/flowdeck-orchestration-reliability.md) · 调研笔记 [docs/research/flowdeck-failover-controls-discoverability.md](../research/flowdeck-failover-controls-discoverability.md) · 子票 `W2-1`–`W2-6`（`#175`–`#180`）
> **发布日期**：2026-12-24

---

## 1. 核心改进摘要（编排可靠性第二波 `#174`）

1. **「立即接替」按钮与协调者横幅可见性调研（`W2-4 #176`）**：
   - 产出 [flowdeck-failover-controls-discoverability.md](../research/flowdeck-failover-controls-discoverability.md)，查明 4 个叠加原因：按钮仅在「运行态」运行卡片内且看板无待处理区；系统通知正文缺页签名字且无点击跳转；存在两处快照新鲜度缺陷；4 种需人处理状态仅存内存、进程重启后会丢失。
   - 同步收口规格文档更新：补充主动 80% 用量检测说明（§5.1），移除 H1–H7 Orca 宿主要求草稿（§7.1–§7.2，不再提给上游）。
2. **周期限额冷却不再被 24 小时截断（`W2-3 #177`）**：
   - 新增 `MAX_PROVIDER_RESET_COOLDOWN_TTL_MS`（31 天）；提供方给出重置时间的 `usage_limit` 冷却不再受 24 小时上限截断，避免 1310 周/月限额提前重试。其余条目（1302/1305 阶梯、无时间戳 60 分钟、`auth_or_billing`）保持不变。
3. **部门管辖用词双语化与设置页编辑（`W2-2 #175`）**：
   - 部门索引新增可选 `scopeTermsEn`，中英文用词按相同词面规则匹配（任一组命中即归属对应部门，无 `scopeTermsEn` 时完全向后兼容）；更新中英 `role-classification` skill 并重算 `skills-source.json`。
   - 新增 `flowdeck.roster.manage` 的 `set_department_scope` 动作及设置页「编辑管辖用词」编辑器，保存后写盘 `departments.json` 并重新预览（不改任何角色文件）。
4. **大计划溢出协调者包时拦住启动（`W2-1 #179`）**：
   - 将协调者包渲染抽入零 Node 依赖的 `plugins/flowdeck/src/routing/coordinator-pack.ts`；计划原则清单新增阻止项 `P8`「协调者包在上限内」，按探测清单与 `maxCoordinatorPackChars` 逐字比对，超限返回 `plan_blocked` 并提示把地图拆小或减少票数。
   - `MapOrchestrationView` 改为动态 `${passedCount}/${items.length} 通过` 并展示 `quickFixHint`；`plugins/flowdeck/src/routing/budgets.ts` 预算常量未动。
5. **GLM 用量达 80% 时主动提前交接给反重力协调者（`W2-6 #180`）**：
   - 新增 5 分钟主动用量轮询器 `plugins/flowdeck/src/usage-quota.ts`（固定白名单 `https://open.bigmodel.cn/api/monitor/usage/quota/limit` 与 10s 超时），API Key 仅存 `0600` 权限的 `usage-key.json`（不回退读取 `ANTHROPIC_AUTH_TOKEN`、不写日志/快照/交接记录）。
   - 仅在已配置密钥、协调者在 `claude`/GLM 上且有未完成工作时轮询；任一 `TOKENS_LIMIT` 达到 `>= 80%` 先写入 Agent 级 `usage_limit` 冷却（协同 `W2-3` 享受 31 天封顶），再复用协调者故障转移链交接给反重力备用。
   - 在 `WorkerState` 管理 `usageQuotaPoller` 并在 `teardown()` 与 `deactivate()` 中停止定时器、接入 worker logger，消除重载泄漏；同步更新 `routing-preview.ts`、`store.ts` 与 `panel/app.js` 的 `gemini-helium` 离线清单与默认模板。
6. **协调者需要人处理的运行在看板与运行态双入口可见（`W2-5 #178`）**：
   - 修复两处快照新鲜度缺陷：`orchestration.ts` 在全部 10 处 `failoverStateByRunId.set` 后立即调用 `syncCachedSnapshotFailover` 并单调递增 `cachedSnapshot.at`；`worker.ts` 在 `computeOrchestrationSignature` 纳入 `coordinatorPinned` 与 `coordinatorFailover` 关键字段，并在 `onCoordinatorFailoverChanged` 同步刷新 watcher、推送和状态栏。
   - 共享紧急度（`work-route-urgency.ts`）仅计 4 种需人处理状态（`uncertain_attention`、`pinned_blocked`、`chain_exhausted`、`successor_start_failed`），排除 `active`/`succeeded`/`legacy`/`pending-coordinator:*`，无待裁决 Gate 时将状态栏提升至 `P0a -> workroute#gates`。
   - 新增 `CoordinatorAttentionCards` 并共用 `formatCoordinatorFailoverHeading`，同时挂载在 `BoardView` 与 `WorkRouteView`（`all`/`attention`/`orchestration`，防止 `wr-empty-attention` 误报）；扩展 `LocatedTargetState['kind']` 支持 `'run'` 并新增 `locateCoordinatorRun` 一键跳转高亮 `wr-run-<runId>`；三种需人处理系统通知正文明确写明「运行态」。

---

## 2. 声明的检查实跑结果

实测环境：macOS · 集成分支 `integrate/orchestration-reliability-wave2`（版本号升至 `1.1.2` 并经 `npm run build:mcp` 重建 `plugins/flowdeck/bundle/mcp-server.mjs`）。

| # | 检查命令 | 实测结果 | 关键指标 |
| :---: | --- | :---: | --- |
| **1** | `npm run skills:verify` | **PASS** | `schemaVersion: 2`：core `29` 技能（`11` 模型可见）+ `ponytail` 包 `4` 技能（`0` 可见），`matt-skills.ts` 29/29 对齐 |
| **2** | `npm run check` | **PASS** | `plugins/flowdeck/orca-plugin.json`: `ok` |
| **3** | `npm test` | **PASS** | `test:scripts` **`28/28`** + `orca plugin test plugins/flowdeck` **`261/261`**（`79` suites、`0` 失败） |
| **4** | `npm run test:panel` | **PASS** | Panel 单测 **`56/56`** |
| **5** | `npm run inspect` | **PASS** | **`13/13`** 全过：`valid=true`, `errors=0`, `fileCount=252/320`, `totalBytes=7,447,824 B / 8,388,608 B`, `bundle/core.mjs=3,215,663 B`, `bundle/mcp-server.mjs=274,834 B`, `panel/app.js=633,854 B`, `panel/app.css=35,657 B`, `panel/index.html=4,959 B`, `skills=139 files / 491,925 B`, `skills-packs=8 files / 35,292 B`, `contentHash=f77fbf2090dfaaef555c54b5089e2dd859224d2043af84ddeb64aa9d78c781dd` |
| **6** | `npm run gen:contract -- --check` | **PASS** | `35` contract routes + `61` FlowDeck additions，SHA-256 `e231ff6b65f444f0f4478700430cfd96ac11adc02cba554fbf6d85f827743110` 零漂移 |
| **7** | `npm run validate` | **PASS** | **`4/4`** 全过：`orca-catalog.json`、`plugins/flowdeck` `1.1.2`、`plugins/mattpocock-deck` `0.3.0`、`plugins/team-agent-router` `0.5.0` |

> **产物说明**：`plugins/flowdeck/bundle/mcp-server.mjs` 已在 `MCP_DEFAULT_VERSION` 升至 `1.1.2` 后通过 `npm run build:mcp` 同步重新生成；`plugins/flowdeck/bundle/core.mjs` 未改动；`plugins/flowdeck/panel/app.js` 已在合并 `W2-5` 时通过 `npm run build:panel` 重编（`633,854 B`）。

---

## 3. 非阻塞观察与后续候选小票

- **`W2-1 #179`**：多票计划原则清单由 `MapOrchestrationView.ts` 渲染（`ConfirmDispatchView.ts` 仅处理单票派发）；因 `dag-planner.ts` 限制单批 20 票，测试采用 20 票真实 `launch` 不变量与 `maxChars` vs `maxChars+40`（未单列 P8 专属 `plan_blocked` 无产物断言）。
- **`W2-6 #180`**：未做真实公网智谱 API 冒烟（需真机确认 `Authorization: Bearer` 请求头）；`cooldown-store.ts:607` 将 `auto_quota_poll` 归一化为 `auto_structured`；5h 与周限额同时 `>= 80%` 时取更高百分比窗口的 `nextResetTime`；未校验 `ANTHROPIC_BASE_URL`；设置页保存后未清空密码输入框且无专属面板单测。
- **`W2-3 #177`**：`formatRemaining` 超过 24 小时仍按小时显示，是否改成「天」级格式留待后续决定。
- **`W2-5 #178`**：4 种需人处理状态仅存内存、插件进程重启后会丢失，落盘重建留作后续候选票；`orchestration` 分段同时显示顶部提示卡与运行卡片（符合设计）；`syncCachedSnapshotFailover` 仅刷新已在缓存中的运行。
