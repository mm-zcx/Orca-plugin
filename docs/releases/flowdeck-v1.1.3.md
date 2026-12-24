# Orca FlowDeck v1.1.3 Release Notes & Closeout Summary

> **发布身份**：Display Name `Orca FlowDeck` · Panel Title `FlowDeck` · Plugin ID `flowdeck` · Catalog ID `mm-zcx.flowdeck` · Version **`1.1.3`**（向后兼容 Patch 升级，基线 `1.1.2` @ `348c294`）
> **目标宿主**：Orca `>=1.4.314`（`pluginApi: 1`，`execution: "trusted-worker"`）
> **插件内容哈希（`contentHash`）**：`f5d6669f66a80e607e018ebd347f702c9f794e5cd7e9edf8b6e8e03e1cf5fde6`（合回 `main` 后已同步写入 `orca-catalog.json`）
> **关联地图与子票**：规划地图 `#181` · 子票 `W3-1`–`W3-6`（`#184`、`#182`、`#183`、`#187`、`#186`、`#185`）
> **发布日期**：2026-12-24

---

## 1. 核心改进摘要（运行复盘第三波 `#181`）

1. **单票派发统一走 Path B 角色简报并修复轨道 Ticket Worktree 隔离丢失（`W3-1 #184`）**：
   - `App.ts` / `store.ts` / `ConfirmDispatchView.ts`：`submitConfirmDispatch` 统一切换至 `flowdeck.demand.dispatch`（`runQuickSkill` 保持不变），始终传 `title` 并从 `ticketDetailCache` 补齐薄行字段；`ConfirmDraftState.isolation` 默认改为 `''`，未手动修改时不覆盖轨道隔离；严格保留 `agent`、`model`、`effort`、`surface`、`roleKey`、`workspaceIsolation`、`leanCodingLevel`、`bypassAutoFailover: true`。
   - `routing-preview.ts` / `demand-planner.ts` / `delivery.ts` / `orca-types.ts`：统一隔离优先级（单次覆盖 > 工作区预设 > 轨道 `workspaceIsolation` > `dispatch.workspaceIsolation` > Q2=A 避撞），非碰撞场景下 `execution -> new-child` 在本地 Git 仓库也正确走 Ticket Worktree。
   - `rpc-router.ts`：在 `planDemand` 前 fail-open 补齐空薄行正文（`services.tickets.detail`），并透传确认页参数至 `executeDelivery`。
   - 重新生成 `plugins/flowdeck/panel/app.js`（`636,506 B`）。
2. **统一 Chat Session 派发的 WorkRoute 会话键并恢复并发避撞（`W3-2 #182`）**：
   - `work-route-engine.ts` / `work-route-fusion.ts`：新增 `orcaSessionId?` / `sessionKey?` 并统一规范为 `orca-session:<cleanSid>`（兼容 `orca-session:` / `orca_session_id:` / `structured-agent-session-` / `chat:` 前缀），不再把 Chat `chatRef` 误拼为 `orca-term:`；Terminal 派发保持 `orca-term:<terminalId>`；`activeRecordPairs()` 与 `note()` 在 `release`/`dismiss` 前跨无标题 report 保留工单 `title` 与元信息。
   - `delivery.ts`、`worktree.ts`（一并修复 Ticket Worktree Chat 派发同源 bug）、`worker.ts`、`core-facade.ts`：显式区分 `terminalId` 与 `orcaSessionId`/`sessionKey`，透传真实工单 `title`。
   - `work-route-runtime.ts`：`getActiveWorkingTicketsInWorkspace` 立即并入 `chatRegistry` 中同工作区刚注册的 `working` Chat，恢复 1 秒内连续派发时的 Q2=A 并发避撞。
3. **MCP 票号前导 `#` 归一与 `preflight.gate` 正常日志降级节流（`W3-3 #183`）**：
   - 新增 `packages/flowdeck/src/engine/deck/rules/issue-key.ts`（`normalizeIssueKey`），剥离前导 `#` 并保留本地 Markdown 非数字 slug（如 `#w3-1` → `w3-1`），接入 `issue-get.ts`、`issue-patch.ts`、`map-snapshot.ts`、`map-link.ts`（覆盖 `key`、`parentKey`、`blockedBy[]` 与 `edges[]`）。
   - `log-event-list.ts` 登记 `'preflight.gate'` 为 `info` / `resident`；`log-emit.ts` 新增 5 分钟冷却节流（按 `room\0cwd\0gate` 隔离、防时钟回拨）；`{github,gitlab,gitea}/support/read-log.ts` 将 `emitPreflightGatePass` 从 `warn` 降为 `info` 并接入节流，`emitReadDegraded` 在 `op === 'preflight'` 时重置冷却且保持 `warn`。
   - 重新生成 `plugins/flowdeck/bundle/core.mjs`（`3,221,870 B`）。
4. **修复两项 Flaky 测试与 `inspect-gate` 防 `.orca/` 哈希污染（`W3-4 #187`）**：
   - `rules-opt-in.ts`：`writeRules` 与 `removeRules` 改为同步按规范化 `path.resolve` 路径入队，若 `realpath` 与之不同再安全链式串行，消除并发乱序；`rules-opt-in.test.ts` 升级为连续 10 轮严格断言调用顺序并覆盖 `ON->OFF`、`write->remove` 与符号链接父目录场景。
   - `smart-routing-zero-token.test.ts`：用同步读取、`flowdeck-ipc.json` `ENOENT`（前后核对 0 IPC）与 `< 25ms` 防回归上限替代脆性 `< 1.0ms` 墙钟门槛。
   - `inspect-gate.mjs` / `inspect-gate.test.mjs`：新增 `.orca/ absent` 检查项（`lstatSync` 捕获目录/软链/文件，失败提示清理命令），检查总数升为 **`14/14`**。
5. **清零 `plugins/flowdeck` 69 项严格 `tsc` 错误并接入隔离式 `typecheck:plugin`（`W3-5 #186`）**：
   - 新增 `npm run typecheck:plugin`（`packages/flowdeck/scripts/typecheck-plugin.mjs` + `typecheck-plugin.test.mjs` 3 项单测）：在 `os.tmpdir()` 生成 Orca 类型声明并执行严格 `tsc --noEmit`，退出/异常/信号均清理临时目录，前后断言 `plugins/flowdeck/.orca` 不存在。
   - 保持 `plugins/flowdeck/tsconfig.json` 严格配置零放宽（新增行零 `@ts-ignore` / `@ts-nocheck` / `@ts-expect-error` / `as any` / `allowJs` / `skipLibCheck`），并将实测 **69** 项严格 `tsc` 错误清零。
   - 一并就地修复 7 项由类型检查暴露的真实生产字段错配 Bug：
     1. `chat-registry.ts:252` & `delivery.ts:435`：`fileMode: 0o600` → `mode: 0o600`（对齐 `routing/atomic-fs.ts`）。
     2. `onboarding.ts:390`：`item.status === 'installed'` → `item.status === 'ready'`。
     3. `onboarding.ts:499` & `rpc-router.ts:1136`：`assembly.runtime?.sqlite?.available !== false` → `assembly.runtime?.sqliteAvailable !== false`。
     4. `rpc-router.ts:597`：`res.source === 'workspace'` → `res.scope === 'workspace'`。
     5. `migration/legacy-migrator.ts:135,1054` & `rpc-router.ts:824`：`GetMigrationStatusOptions` 新增可选 `coexistence?: LegacyCoexistenceStatus` 并透传 `confirmationDismissed: confirmed`。
     6. `rpc-router.ts:1579,1585`：`res.raw` → `res.result`。
     7. `work-route-runtime.ts:1152,1155`：`wt.id` → `wt.worktreeId`、`wt.name` → `wt.displayName`。
6. **W2-6 智谱用量 Key 真机冒烟（`W3-6 #185`）**：
   - 确认 `~/.orca/flowdeck/usage-key.json` 权限为 `0600`（73 B），`flowdeck.ndjson` / `2026-12-24.log` / `config.json` 均零明文泄露。
   - 实测 `Authorization: Bearer <key>` 请求 `https://open.bigmodel.cn/api/monitor/usage/quota/limit` 返回 **HTTP 200**（`code: 200`、`success: true`）并被 `parseUsageQuotaResponse` 正常解析为 `below_threshold`（`0%`）；真实 `limits[]` 含 `TIME_LIMIT`（已跳过）与单条无 `nextResetTime` 的 `TOKENS_LIMIT`（安全回落 `null`）。维护者拍板不升格新修复票。

---

## 2. 声明的检查实跑结果

实测环境：macOS · 集成分支 `integrate/wave3-dispatch-hygiene`（版本号升至 `1.1.3` 并经 `npm run build:mcp` 重建 `plugins/flowdeck/bundle/mcp-server.mjs`）。

| # | 检查命令 | 实测结果 | 关键指标 |
| :---: | --- | --- | --- |
| **1** | `npm run typecheck:plugin` | **PASS** | `0 errors (temp dir cleaned, .orca/ absent)` |
| **2** | `npm run skills:verify` | **PASS** | `schemaVersion: 2`：core `29` 技能（`11` 模型可见）+ `ponytail` 包 `4` 技能（`0` 可见），`matt-skills.ts` 29/29 对齐 |
| **3** | `npm run check` | **PASS** | `plugins/flowdeck/orca-plugin.json`: `ok` |
| **4** | `npm test` | **PASS** | `test:scripts` **`32/32`** + `orca plugin test plugins/flowdeck` **`267/267`**（`81` suites、`0` 失败） |
| **5** | `npm run test:panel` | **PASS** | Panel 单测 **`65/65`**（`3` suites、`0` 失败） |
| **6** | `npm run inspect` | **PASS** | **`14/14`** 全过：`valid=true`, `errors=0`, `fileCount=253/320`, `totalBytes=7,513,343 B / 8,388,608 B`, `bundle/core.mjs=3,221,870 B`, `bundle/mcp-server.mjs=274,834 B`, `panel/app.js=636,506 B`, `panel/app.css=35,657 B`, `panel/index.html=4,959 B`, `skills=139 files / 491,925 B`, `skills-packs=8 files / 35,292 B`, `.orca/ absent=PASS`, `contentHash=f5d6669f66a80e607e018ebd347f702c9f794e5cd7e9edf8b6e8e03e1cf5fde6` |
| **7** | `npm run gen:contract -- --check` | **PASS** | `35` contract routes + `61` FlowDeck additions，SHA-256 `e231ff6b65f444f0f4478700430cfd96ac11adc02cba554fbf6d85f827743110` 零漂移 |
| **8** | `npm run validate` | **PASS** | **`4/4`** 全过：`orca-catalog.json`、`plugins/flowdeck` `1.1.3`、`plugins/mattpocock-deck` `0.3.0`、`plugins/team-agent-router` `0.5.0` |

---

## 3. 留待后续波次的非阻塞候选项

- `W2-5` 4 种协调者需人处理状态的重启落盘重建与 `formatRemaining` 超过 24 小时按天展示（仍为未立票候选）。
- `gitlab/preflight.ts` 当前未调用 `emitPreflightGatePass`（超出 `W3-3` 范围未改）。
- `W3-6` 实测维持现网 `usage-quota.ts` 逻辑（未升格多窗口 `nextResetTime` 与密码框清空修复票）。
