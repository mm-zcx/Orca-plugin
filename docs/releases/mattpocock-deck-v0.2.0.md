# Orca MattPocock Deck v0.2.0 发布说明与验收报告

> **状态**：自动化验收（L1 / L2 / L3 + L4 自动化项）通过，其中变异矩阵 22 项有 4 项为 `PARTIAL`（见 §2.3）；**`orca-catalog.json` 尚未修改**，等待维护者完成真机桌面 GUI 回归（§3 中 11 项 `PENDING GUI`，人工清单见 #23）并确认发布提交后，再按 §4 草稿合入目录。
> **依据规格**：`docs/specs/orca-mattpocock-deck-v0.2.md`（修订 1）与 GitHub Issue [#23](https://github.com/mm-zcx/Orca-plugin/issues/23)。
> **验收日期**：2026-12-15。

---

## 1. v0.2.0 发布说明草稿（Release Notes）

### 1.1 核心亮点

1. **脱离上游、Orca 原生自有架构（ADR-0001）**：移除 `vendor/upstream/`、`UPSTREAM.json`、`scripts/sync-upstream.mjs` 与编译期 shim；引擎、MCP 薄代理、React 19 窄栏面板与 27 个双语技能清单（`skills-source.json` v1.3.2）全部转为本仓一等维护，三份构建产物遗留字面量清零。
2. **Quick Dispatch + 自动切焦 + 多行安全续写（T1 / T2 / T3a / T3b）**：
   - 就绪动作单击直达目标终端并自动切焦（`dispatchAutoFocus` 默认 `true`，支持单工作区覆写）；含 `【…】` 占位符、需编辑、运行中终端或降级场景自动进入内联 **Confirm Dispatch**，5 条红线强制守门。
   - 新增 T3b 受控本地中继（`orca terminal send --json`，独立实现于 `src/orca-cli.ts`），支持向已有空闲智能体会话安全发送多行/非聚焦工作区提示词；超 `64 KiB`（Windows `16 KiB`）自动原子落盘（`0600`）并发送短指引，任何失败 fail-closed 转 Confirm Dispatch，绝不回退裸 `terminal.sendText`。
3. **Ticket Worktree 并发工作流（T2）**：按票确定性命名 `ticket-<number>-<slug>`（支持纯数字、本地 Markdown 如 `ticket-md04-auth-flow`、中文标题 SHA-256 兜底与 `-c2` 副本后缀）；同票已有工作区一键直跳、`open: true` 原子切焦、未决 setup 脚本走内联 alertdialog 确认 `setup: "skip"`、`≥4` 并发软提醒不阻断。
4. **实时 WorkRoute 引擎与双状态栏**：
   - 零 `history:read` 四源融合（v4 JSONL 账本 + `agents.list` / `agent.status.changed` + 只观测 `agent.tool.after` Hook + Ticket Worktree 命名），5 态优先级排序（`blocked > waiting > working > done > stale`），支持存活终端一键聚焦与已退出工作区打开/新开会话。
   - 双状态栏项升级为 `deck-workroute`（点击打开 WorkRoute）与 `deck-env`（点击强制刷新快照与检查）；6 条工作区命令通过 15 s 导航意图 + 300 ms `deck.intent.ack` 握手与状态栏提示态兜底，零 `sidebar.right.toggle` 盲切换。
5. **Onboarding Card 与五态托管技能安装**：四阶段单步展开首次上手引导（可收起为顶栏 `引导 k/4` 胶囊，4 阶段全通过自动卸载）；技能目录引入 `.matt-deck-skills.json` 托管清单与五态判定（`missing` / `ready` / `outdated` / `conflict` / `symlink-blocked`），技能语言与 UI 语言彻底解耦。
6. **原生桌面联动与窄栏无障碍体验**：面板零权限同步手势 `orca.shell.openExternal` 打开链接；Worker 白名单 `editor.open` 打开工作区工单与文档；`320 / 380 / 460 px` 三档容器断点、新建需求内联双卡、技能速选浮层、Split Control 与 WCAG 2.1 AA（文本 `≥4.5:1` / 控件边框 `≥3.0:1`）。
7. **MCP 工具面精简与数据目录统一**：MCP 工具从 14 精简为 11（移除 `deck_status_*` 与 2 个内联 HTML Resources），握手名清洗为 `orca-mattpocock-deck`；Worker 与 MCP 进程按统一三级规则（`ORCA_MPD_DATA_DIR` → `settings.dataDir` 经指针文件传递 → `~/.orca/mattpocock-deck`）解析数据目录。

### 1.2 升级行为变化与注意事项（Breaking / Behavior Notes）

- **宿主最低版本升级**：`engines.orca` 由 `>=1.4.300` 升级至 **`>=1.4.308`**（保证 `agents.list({ workspaceId })` 与 Host API 1.10 契约可用）。
- **审批指纹变更与重新审批预期（§8.2）**：
  - Manifest 权限由 v0.1.0 的 4 项扩展为 **7 项 Capabilities**（新增 `workspace:write`、`workspace:create`、`agent:read`）并新增 **1 项只观测 Hook**（`agent.tool.after`，`onError: "pass"`）。
  - 从 v0.1.0 升级到 v0.2.0 时，Orca **预期**使旧审批失效并弹出重新审批提示；按设计，批准前宿主应将 Hook 强制降级为 `pass`、拒绝特权调用且不锁死宿主，批准后 Worker 正常启动。**这三点是设计预期：桌面重新审批弹窗与批准前行为尚未在真机观察。**
  - 本机实测（2026-12-15，宿主审计日志 `plugins-data/audit.log`、插件日志与 `orca plugin list`）：`0.2.0` 于 15:53:17 经 **CLI `--approve`（install）** 批准，1.3 s 后 Worker 就绪（`[deck] ready: plugin 0.2.0`），宿主记录为 `running`、`needsReconsent: false`，生效权限 7 项 + `agent.tool.after`。CLI 批准不经过桌面弹窗，所以弹窗文案与批准前降级行为仍待 L4-1 由维护者确认后回填。v0.1.0 未发布到 catalog（仅本机本地路径安装），没有外部用户会遇到这次升级。
- **面板内联条位置开关移除**：v0.1.0 的 3 个遗留偏好键（`matt-deck:antigravity-send-mode`、`matt-deck:auto-inline-bar`、`matt-deck:pane-bar-pos`）及其面板开关已移除；曾将状态条移至顶部或隐藏的用户升级后会统一回到底部固定位置。旧 `ui-prefs.json` 中的遗留键会静默忽略、零报错。
- **派发设置默认值与平滑迁移**：
  - `defaultDeliveryMode` 旧值读取时自动映射并写回一次：`launch → new-terminal`、`type → auto`；枚举外的未知值按 `auto` 读取且不覆盖。
  - `deliveryAutoEnter` 默认值由 `false` 调整为 `true`（仅未显式设置时生效，用户已显式设置的 `false` 原样保留）。
  - `dispatchAutoFocus` 新增，默认 `true`。
- **v0.1.0 手工安装技能首次判为 `conflict`**：因 v0.1.0 无 `.matt-deck-skills.json` 托管清单，若目录哈希与随包不一致会以 `conflict` 保护本地文件，点击「覆盖…」核对差异并确认后即可纳入托管。
- **数据迁移与只读兼容**：旧 v3 `work-path/<wsHash>.json` 首次读取时自动一次性导入 `<dataDir>/work-route/<wsHash>.jsonl`（原文件不改不删）；SQLite 快照路径 `<dataDir>/snapshots/` 不变；陈旧 `<dataDir>/mcp-server.mjs` 在激活时按 SHA-256 自动刷新（已运行的智能体会话需新开或重启会话以启用新 MCP 工具面）。

### 1.3 升级步骤

1. 确认本机 Orca 版本 `>= 1.4.308`，`node` 在 `PATH` 中。
2. 更新插件并按 Orca 提示审查并批准新增的 3 项 Capabilities 与 1 项只观测 Hook。
3. 如此前通过 v0.1.0 安装过本地技能，打开「技能」页签按需完成一次托管确认或更新；新开或重启已有智能体会话以加载精简后的 11 个 MCP 工具。

### 1.4 最小权限预算与源码调用点审计（7 Capabilities + 1 Hook）

已由 `plugins/mattpocock-deck/src/__tests__/release-audit.test.ts` 程序化扫描 `plugins/mattpocock-deck/src/`（排除 `__tests__` 与 `.d.ts`）逐项核实：**7 项声明权限均有活跃调用点、零闲置权限、零未声明 Host API 调用**。

| # | Capability / Hook | 状态 | 经审计的源码调用点（`plugins/mattpocock-deck/src/`） | 拒绝项 / 护栏 |
| --- | --- | --- | --- | --- |
| 1 | `workspace:read` | 保留 | `workspace.list`（`workspace-sync.ts`, `desktop-actions.ts`, `work-route-runtime.ts`, `worktree.ts`）；`workspace.readContext`（`workspace-sync.ts`）；`terminal.list`（`delivery.ts`, `worktree.ts`）；`events.on('workspace.{changed,created,removed}')`（`worker.ts`） | 零 `terminal:read` |
| 2 | `workspace:write` | v0.2 新增 | `terminal.focus`（`delivery.ts`, `work-route-runtime.ts`）；`workspace.open`（`work-route-runtime.ts`, `worktree.ts`）；`editor.open`（`desktop-actions.ts`） | 零 `commands.run`、零 `project.setHidden`；`editor.open` 仅限工作区相对路径白名单 |
| 3 | `workspace:create` | v0.2 新增 | `workspace.create`（`worktree.ts`） | 仅用户显式点击触发，拒绝非 Git 目录 |
| 4 | `agent:read` | v0.2 新增 | `agents.list`（`delivery.ts`, `work-route-runtime.ts`, `worktree.ts`）；`events.on('agent.status.changed')`（`worker.ts`） | 零 `history:read` |
| 5 | `agent:launch` | 保留 | `agent.launch`（`delivery.ts`, `work-route-runtime.ts`, `worktree.ts`） | 零 `agent.resume`；超 4,096 字本地落盘 |
| 6 | `terminal:send` | 保留 | `terminal.sendText`（`delivery.ts`） | 零 `terminal.close`；仅限单行、无占位符、≤2,048 字的当前聚焦工作区 |
| 7 | `settings:own` | 保留 | `settings.get`（`data-dir.ts`, `delivery-options.ts`）；`settings.set`（`delivery-options.ts`） | 仅自有 5 键；零 `storage:own` |
| Hook 1 | `agent.tool.after`（`onError: "pass"`） | v0.2 新增 | `orca.hooks.on('agent.tool.after', workRouteRuntime.handleToolAfterHook)`（`worker.ts`） | 纯同步内存观测；零 `agent.prompt.before`；回调体耗时基准（`mockHost`，不含宿主↔Worker 往返）avg `0.0007 ms` / max `0.0551 ms`，真机端到端时延未测（见 §2.4） |

明确未申请的 8 项枚举权限：`notifications:show`（延后 v0.3）、`history:read`、`storage:own`、`terminal:read`、`secrets:own`、`appearance:write`、`automation:read`、`automation:write`。

---

## 2. 自动化验收结果摘要（L1–L3）

### 2.1 全量自动化门禁执行记录

执行方式：下表读数来自 2026-12-15 的两次整表复跑（15:46 与 16:17），两次的退出码全部为 `0`、读数一致；16:17 那次跑在工作区的全新克隆上。**不要在正被 Orca 宿主加载的插件目录里直接跑**（宿主会热加载每一次改动）：先把工作区克隆到别处（macOS：`cp -Rc <工作区> /tmp/deck-gates/perch`），再在其中按序执行：

```sh
cd /tmp/deck-gates/perch
export SANDBOX='(version 1)(allow default)(deny file-write* (subpath "$HOME/.orca"))'
npm run gen:config && node packages/mattpocock-deck/scripts/gen-config.mjs --check
npm run gen:contract && npm run gen:contract -- --check
npm run build:deck && npm run skills:verify && npm run validate && npm run inspect:deck
npm run test:deck:scripts && npm run test:deck:panel
(cd packages/mattpocock-deck && node node_modules/typescript/bin/tsc --noEmit)
(cd plugins/mattpocock-deck && node ../../packages/mattpocock-deck/node_modules/typescript/bin/tsc --noEmit -p tsconfig.json --typeRoots .orca/types,../../packages/mattpocock-deck/node_modules/@types --types node,orca,orca-host,orca-frame,orca-worker,orca-services,orca-testing)
sandbox-exec -p "$SANDBOX" orca plugin test plugins/mattpocock-deck
sandbox-exec -p "$SANDBOX" npm run test:tar
node packages/mattpocock-deck/tests/browser-harness.mjs --verify
orca plugin validate --json plugins/mattpocock-deck && orca plugin inspect --json plugins/mattpocock-deck
```

浏览器 harness 把截图写到 `/tmp/orca-mattpocock-research/verify-shots`。插件侧的 `tsc --noEmit` 依赖被 gitignore 的 `.orca/types`，新克隆里先运行 `orca plugin types plugins/mattpocock-deck` 生成后再跑。

| 门禁 | 层级 | 退出码 | 实测结果 |
| --- | --- | ---: | --- |
| `npm run gen:config` & `gen-config.mjs --check` | L1 | `0` | 6 份生成物与 `config/**/*.yaml` 零漂移 |
| `npm run gen:contract` & `-- --check` | L1 | `0` | 35 契约路由 + 19 Orca 追加路由，零漂移 |
| `npm run build:deck`（`--all`） | L1 | `0` | 3 产物 `node --check` 通过；7 项遗留字面量 = `0`；`/assets/chunks/` = `0` |
| `npm run skills:verify` | L1 | `0` | 27 EN + 27 ZH 完整匹配 `skills-source.json`（v1.3.2）与 `matt-skills.ts`，零符号链接 |
| `npm run validate` | L1 | `0` | `orca-catalog.json`、`plugins/team-agent-router`、`plugins/mattpocock-deck` 全部 `valid: true, errors: []` |
| `npm run inspect:deck` | L1 | `0` | **11/11** 项预算门禁通过（明细见 §2.2） |
| `tsc --noEmit`（`packages/mattpocock-deck` & `plugins/mattpocock-deck`） | L1 | `0` | 零 TypeScript 编译错误 |
| `npm run test:deck:scripts` | L2 | `0` | **30 / 30** pass，0 fail |
| `npm run test:deck:panel` | L2 | `0` | **147 / 147** pass，0 fail |
| `sandbox-exec ... orca plugin test plugins/mattpocock-deck` | L2 | `0` | **207 / 207** pass，0 fail（14 个测试文件，含 `release-audit.test.ts` 与 `coexistence.test.ts`） |
| `sandbox-exec ... npm run test:tar` | L2 | `0` | **48 / 48** pass，0 fail（2 个测试文件，`plugins/team-agent-router/` 零修改） |
| `node packages/mattpocock-deck/tests/browser-harness.mjs --verify` | L3 | `0` | **40 / 40** 浏览器门禁通过（45 张确定性 2× 截图，536 次 RPC，0 oversize，80 次嵌套滚动审计 0 违规） |
| MCP 11 工具清单比对（`mcp-list.mjs`） | L2 | `0` | 与 `/tmp/orca-mattpocock-s1/baseline/mcp-tools-v0.2.json` **逐字节一致**（11 Tools / 0 Resources / `orca-mattpocock-deck`；基线是开发期的临时文件，不在仓库里，仓库内由 `mcp-surface.test.ts` 固定这 11 个工具面） |
| `orca-catalog.json` & `plugins/team-agent-router/` 完整性校验 | L1 | `0` | 均与基线树 **逐字节一致（零修改）** |

### 2.2 包体与产物体积预算复核（`orca plugin inspect --json` & `inspect:deck`）

`contentHash`: `30b8c7eca4f66dd1a30b242e1308bb70879637fcda9b1fcbe9a2654c024d5aeb`

| 指标 / 产物 | v0.2.0 实测值 | v0.2 硬预算上限（§2.5） | 结论 |
| --- | ---: | ---: | --- |
| `valid` / `errors` | `true` / `0` | `true` / `0` | PASS |
| `plugins/mattpocock-deck/` 总文件数 | `190` files | `≤ 300` files（Orca 限 `2,000`） | PASS |
| `plugins/mattpocock-deck/` 总字节数 | `6,864,471 B`（`6.55 MiB`） | `≤ 10,485,760 B`（`10.0 MiB`） | PASS |
| `bundle/core.mjs` | `3,209,341 B`（`3.06 MiB`） | `≤ 3,670,016 B`（`3.5 MiB`） | PASS |
| `bundle/mcp-server.mjs` | `302,730 B`（`295.6 KiB`） | `≤ 358,400 B`（`350 KiB`） | PASS |
| `panel/app.js` | `1,710,238 B`（`1.63 MiB`） | `≤ 2,621,440 B`（`2.5 MiB`） | PASS |
| `panel/app.css` | `99,089 B`（`96.8 KiB`） | `≤ 122,880 B`（`120 KiB`） | PASS |
| `panel/index.html` | `5,096 B`（`5.0 KiB`） | `≤ 6,144 B`（`6 KiB`） | PASS |
| `skills/` + `skills-zh/` 文件数 | `135` files | `≤ 200` files | PASS |
| `skills/` + `skills-zh/` 字节数 | `475,809 B`（`464.7 KiB`） | `≤ 2,097,152 B`（`2.0 MiB`） | PASS |

### 2.3 变异测试矩阵覆盖映射（Spec §10 M1–M22：22 个变异都有真实运行日志；18 个被指名用例全部杀死，4 个为 PARTIAL）

2026-12-15 在隔离副本里逐个重跑（`/tmp/orca-mattpocock-s1/m-A`、`m-B`，APFS 克隆自当日全绿的验收副本）：先跑基线确认指名用例全绿；对每个变异做单点精确替换（锚点均唯一命中）；只跑指名测试文件；跑完恢复，并用 `diff -rq` 对照证明副本零差异。每个变异留下一份日志与补丁（`logs/M<n>-<slug>.log`、`.patch`），结论汇总在两份 `mutation-report.md`。`/tmp` 里的日志是易失的，结论以本表为准。

结论口径：`KILLED` = 该变异的全部指名用例失败；`PARTIAL` = 变异被测试套件杀死，但不是每条指名用例、或不是每种形状都能杀死。22 个变异里没有在所有形状下都存活的。

| # | 变异场景 | 指名测试文件与用例 | 结论 | 说明 |
| --- | --- | --- | --- | --- |
| M1 | `safeForSendText` 阈值 `2,048 → 4,096` | `plugins/mattpocock-deck/src/__tests__/delivery.test.ts`（`kills M1 (3,000-char single-line false)...`）；`packages/mattpocock-deck/tests/quick-dispatch.test.mts` | KILLED | 2/2 指名用例失败 |
| M2 | `safeForSendText` 忽略 `hasPlaceholder` | `plugins/mattpocock-deck/src/__tests__/delivery.test.ts`（`kills M1 ... and M2 (【…】 false)...`）；`packages/mattpocock-deck/tests/quick-dispatch.test.mts` | KILLED | 2/2 指名用例失败 |
| M3 | T3b 移除 argv 阈值 | `plugins/mattpocock-deck/src/__tests__/orca-cli.test.ts`（`kills M3: rejects 70 KiB UTF-8 payload...`）；`delivery.test.ts`（`T3b kills M3...`） | KILLED | 2/2 指名用例失败 |
| M4 | T3b 不校验退出码 / 去 `--json` | `plugins/mattpocock-deck/src/__tests__/orca-cli.test.ts`（`kills M4: non-zero exit, timeout, malformed JSON...`）；`delivery.test.ts`（`T3b kills ... M4...`） | KILLED | 2/2 指名用例失败 |
| M5 | T3b 允许远端宿主 | `plugins/mattpocock-deck/src/__tests__/orca-cli.test.ts`（`kills M5: skips remote host...`）；`delivery.test.ts`（`T3b kills ... M5...`） | KILLED | 2/2 指名用例失败。两处闸门须同时放开：`orca-cli.ts` 的 `isLocalHostId` 与 `delivery.ts` 的 `isLocalWorkspace`；只放开前一处时 `delivery.test.ts` 的指名用例不会失败 |
| M6 | 识别正则回退 `^ticket-(\d+)-` | `plugins/mattpocock-deck/src/__tests__/worktree.test.ts`（`numeric & local Markdown keys normalize cleanly and kill M6`）；`work-route.test.ts`；`packages/mattpocock-deck/tests/ticket-worktree.test.mts` | KILLED | 3/3 指名用例失败。`work-route.test.ts` 经 `core-facade` 执行的是 `bundle/core.mjs`，bundle 内的同一处正则须一并变异 |
| M7 | Hook 回调同步 `panels.post` / 桥接 | `plugins/mattpocock-deck/src/__tests__/work-route.test.ts`（`M7: synchronous hook stack makes ZERO bridge, disk, RPC, panel post, or log calls`）；`coexistence.test.ts` | KILLED | 2/2 指名用例失败 |
| M8 | `agent.tool.after` 不绑定 `terminalId↔ticketKey` | `plugins/mattpocock-deck/src/__tests__/work-route.test.ts`（`M8: agent.tool.after binds deck_issue_report terminalId↔ticketKey...`）；`coexistence.test.ts` | KILLED | 2/2 指名用例失败 |
| M9 | 删除 `defaultDeliveryMode` 迁移 | `plugins/mattpocock-deck/src/__tests__/upgrade.test.ts`（`the v0.1 'launch' mode is read as new-terminal...` / `'type' mode is read as auto...`）；`release-audit.test.ts` | PARTIAL | 删除整条迁移映射后，`launch` 用例、写回用例与 `release-audit` 用例失败；`type` 用例不失败——未知值兜底为 `auto`，恰与 `type` 的期望结果相同。把映射改成 `type → new-terminal`（追加跑 M9b）时 `type` 用例失败，说明它有检测力，只是没有单一的删除形状能同时命中两条 |
| M10 | prefs 键直接拼绝对路径超 256 字 | `packages/mattpocock-deck/tests/pref-keys.test.mts`（`a 300-character path stays under the 256-character hard limit`） | KILLED | 1/1 指名用例失败 |
| M11 | `autoFocus=false` 仍调 `terminal.focus` | `plugins/mattpocock-deck/src/__tests__/delivery.test.ts`（`autoFocus=false makes ZERO terminal.focus calls (M11)`） | KILLED | 1/1 指名用例失败 |
| M12 | 对 `working` 终端盲注 | `plugins/mattpocock-deck/src/__tests__/delivery.test.ts`（`DTR Step 1 (M12): working/blocked live bound terminal ONLY calls terminal.focus and NEVER sends`） | KILLED | 1/1 指名用例失败 |
| M13 | 账本原始 `sessionKey` / 宿主会话标识泄露 | `plugins/mattpocock-deck/src/__tests__/work-route.test.ts`（`M13: deck_work_route output & logs NEVER leak raw sessionKey or host sessionId`） | PARTIAL | 变异落在 `packages/…/src` 时插件测试不执行它（见下方说明）。落到 bundle 上：回执条目直接取原始 `sessionKey`（M13c）被指名用例杀死；只让 `workPathSessionLabel` 的兜底返回原始标识（M13b）时存活——该用例的场景里账本记录已带非空标签，兜底分支不可达 |
| M14 | 两个 MCP 进程共享 `sessionKey` | `plugins/mattpocock-deck/src/__tests__/work-route.test.ts`（`M14: two createThinMcpServer() instances produce distinct processSessionIds...`） | KILLED | 取 bundle 等价形状（`bundle/mcp-server.mjs` 去掉随机后缀）：1/1 指名用例失败 |
| M15 | `conflict` 无确认即覆盖 | `plugins/mattpocock-deck/src/__tests__/skill-installer.test.ts`（`a locally modified skill is a conflict: kept unless overwrite is asked for`） | KILLED | 1/1 指名用例失败（另有 2 条非指名用例一并失败） |
| M16 | 导航命令 300 ms 无 ack 不进提示态 | `plugins/mattpocock-deck/src/__tests__/work-route.test.ts`（`M16: navigation intent controller...` / `M16 end-to-end...`）；`commands-nav.test.ts` | KILLED | 4/4 指名用例失败（`work-route.test.ts` 两条 + `commands-nav.test.ts` 两条） |
| M17 | `editor.open` 白名单绕过（`../.env`） | `plugins/mattpocock-deck/src/__tests__/rpc-router.test.ts`（`deck.desktop.openFile opens only whitelisted workspace files...`）；`worker.smoke.test.ts` | PARTIAL | 指名的 `opens only whitelisted workspace files...` 用例不失败——它的输入在变异下行为不变。杀死变异的是两条兄弟用例：`deck.desktop.openFile refuses traversal, absolute paths, dotfiles, symlink escapes...`（`rpc-router.test.ts`）与 `deck.desktop.openFile opens a whitelisted file as one editor.open, and refuses the rest before the host hears of it`（`worker.smoke.test.ts`） |
| M18 | `shell.openExternal` 接受 `javascript:` | `packages/mattpocock-deck/tests/panel-host.test.mts`（`openExternal opens http(s) links through orca.shell.openExternal synchronously and nothing else`） | KILLED | 1/1 指名用例失败 |
| M19 | 直接命令失败 `deck-env` 不进/不退 `danger` 提示态 | `plugins/mattpocock-deck/src/__tests__/work-route.test.ts`（`focus-active-ticket picks blocked > waiting > working... falls back to 15s deck-env danger hint` / `focus-active-ticket handles terminal.focus action_failed by setting deck-env danger hint`） | KILLED | 2/2 指名用例失败 |
| M20 | 状态栏文案超 64 字符 | `plugins/mattpocock-deck/src/__tests__/work-route.test.ts`（`M20: all deck-workroute and deck-env states (zh/en) stay <= 64 chars with valid icon & tone`） | PARTIAL | `truncateStatusBarText` 变为原样返回（M20b）：指名用例失败，断言信息 `long-key/zh deck-workroute len=73`。另外两种形状存活（M20a、M20c）：截断上限 `64 → 640`、`deck-env` 分支去掉截断——枚举文案里除 `long-key` 外都天然不超过 64。只把文案加长的原始形状也被截断防线挡住 |
| M21 | `symlink-blocked` 允许 `overwrite: true` | `plugins/mattpocock-deck/src/__tests__/skill-installer.test.ts`（`symlinks block a skill even with overwrite: true`） | KILLED | 1/1 指名用例失败（`refuses a symlinked skill directory even with overwrite: true` 一并失败） |
| M22 | `deck_issue_report` 不触发 `onWorkRouteMutated` | `plugins/mattpocock-deck/src/__tests__/work-route.test.ts`（`M22: core runtime fires onWorkRouteMutated (not onDeckToolMutated)...`） | KILLED | 取 bundle 等价形状（`bundle/core.mjs` 的 `deck_issue_report` 分支）：2/2 指名用例失败 |

**三点说明**

- **插件侧测试执行的是已构建的 bundle。** `plugins/mattpocock-deck/src/core-facade.ts` 动态导入 `bundle/core.mjs`，M14 的用例直接导入 `bundle/mcp-server.mjs`。只改 `packages/mattpocock-deck/src/**` 的变异对插件测试不可见——M13、M14、M22 落在 package 源码上的形状都是「未被执行」，上表对这三项取 bundle 等价形状的结论。改了 package 源码之后要先 `npm run build:deck` 再跑插件测试，否则测到的还是旧 bundle。
- **四项 `PARTIAL` 的加固建议**（不阻塞发布，可另开票）：M9 给 `type` 用例补一条「未知旧值不应被当作 `auto` 写回」的断言；M17 把 `../.env` 这类穿越路径放进指名用例的输入；M20 给 `deck-env` 的失败原因补一条超长输入；M13 让 `workPathSessionLabel` 的兜底分支在用例里可达。
- **矩阵之外的一个真实存活**（来自 #14 的附加变异，不在 Spec §10 编号内）：`MF-restore`——安装技能时替换失败后不再恢复备份，109 条用例全部通过。它说明「替换失败时原目录是否被还原」这条路径没有测试兜底，建议另开票处理。

### 2.4 双插件共存与 `agent.tool.after` 同步延迟实测（`coexistence.test.ts`）

- **双向加载共存（`deck-first` 与 `tar-first`）**：同一 `mockHost` 同时挂载 `mattpocock-deck` 与 `team-agent-router` Worker。Deck 不声明且不注册 `agent.prompt.before`；TAR 的 `agent.prompt.before` 在两种加载顺序下均正常工作（普通 Deck 提示词逐字节不变；`@default/reviewer` 裸提及与 Team Mode 开启时均精确注入 1 次）。
- **`agent.tool.after` 隔离**：`mcp__mattpocock-deck__deck_issue_report` 仅更新 Deck WorkRoute 绑定（不写入 TAR `tar.ndjson`）；`mcp__team-agent-router__tar_dispatch` 仅写入 TAR `tar.ndjson`（不污染 Deck WorkRoute）。
- **AUD-17 提示词扫描**：展开全部 27×2 = 54 份 Deck 提示词模板及全部片段（代入 `` `mm-zcx/Orca-plugin` `` 与真实 GitHub URL），经 TAR 精确 `MENTION_RE` 与 `extractDirectMentions` 扫描，**命中数 = 0**（负对照 `@mm-zcx/Orca-plugin` 正常命中 1 次）。
- **命名空间正交**：状态栏（`deck-workroute` / `deck-env` vs `team-mode`）、命令 ID、MCP 服务名（`mattpocock-deck` vs `team-agent-router`）、默认数据目录（`~/.orca/mattpocock-deck` vs `~/.orca/team-agent-router`）100% 正交。
- **同步 `agent.tool.after` 回调基准（200 次混合工具调用）**。以下读数是 `mockHost` 上的回调体耗时，不含宿主↔Worker IPC 往返与宿主调度开销；真机端到端 Hook 时延无法在不加插桩的前提下测量，未测：
  - 同步栈内宿主/面板调用数：**`0`**
  - `avg`: **`0.0007 ms`**，`p50`: **`0.0003 ms`**，`p95`: **`0.0015 ms`**，`max`: **`0.0551 ms`**（远低于 `< 5 ms` 目标与 `< 50 ms` 硬限）。

---

## 3. L4 真机回归清单（L4-1..L4-16）逐项结论表

> **说明**：严格区分「已在 CLI / 沙箱单测 / 真浏览器 harness 中直接实测通过（`PASS (CLI/Harness)`）」与「依赖真实交互式 Orca 桌面客户端 GUI 窗口，尚待维护者人工真机验证（`PENDING GUI`）」；**不编造任何桌面 GUI 实测结果**。

| # | 检查项 | 状态 | 实测证据 / 维护者桌面 GUI 复核步骤与通过标准 |
| --- | --- | --- | --- |
| L4-1 | 从 0.1.0 升级到 0.2.0（审批指纹重审） | **PENDING GUI** | **部分真机证据，余下待维护者确认**。已观察（宿主审计日志与 `orca plugin list`，2026-12-15）：`0.2.0` 于 15:53:17 经 CLI `--approve`（install）批准，1.3 s 后 Worker 就绪；宿主记录 `running`、`needsReconsent: false`，7 项权限 + `agent.tool.after`，`contentHash` 与 §2.2 一致（即步骤 (c)）。未观察：(a) 桌面重新审批弹窗及其所列权限、(b) 批准前的降级行为——CLI 批准路径不经过桌面弹窗。待维护者：确认 15:53:17 的批准出自本人；要补 (a)(b) 时按以下步骤在桌面重走一次升级。步骤：① 在 Orca `>=1.4.308` 桌面端先加载已批准的 `0.1.0` 版本；② 切换至 `0.2.0`（`orca plugin dev load plugins/mattpocock-deck` 或重新加载）；③ 记录并核验：(a) 是否弹出重新审批并列出新增 `workspace:write` / `workspace:create` / `agent:read` + `agent.tool.after`；(b) 批准前 Hook 强制降级 `pass`、特权调用被拒且宿主不锁死；(c) 批准后 Worker 正常启动且 `orca plugin inspect` 指纹更新。实测结论回填至发布说明 §1.2。 |
| L4-2 | `orca plugin inspect --json` / `validate --json` | **PASS (CLI)** | 已实测：`valid: true, errors: []`，`version: "0.2.0"`，`fileCount: 190`（≤300），`totalBytes: 6,864,471 B`（≤10 MiB），`contentHash: 30b8c7eca4f66dd1a30b242e1308bb70879637fcda9b1fcbe9a2654c024d5aeb`。 |
| L4-3 | 状态栏 `deck-workroute` 点击与 300 ms 提示态 | **PENDING GUI** *(Worker+Harness PASS)* | 自动化已通过 `work-route.test.ts`（M16）与 `browser-harness.mjs`（`workroute-nav-handshake`）。**待桌面 GUI 复核**：面板打开时点击状态栏 `deck-workroute` 在 300 ms 内切至 WorkRoute 页；关闭侧栏后点击进入 `点击打开 Deck · 打开 WorkRoute`（`accent`）提示态，点击打开面板落入 WorkRoute，或 15 s 无操作回落正常态。 |
| L4-4 | 6 条命令与 `focus-active-ticket` | **PENDING GUI** *(Worker+Harness PASS)* | 自动化已通过 `commands-nav.test.ts` 与 `work-route.test.ts`（M19）。已观察：宿主注册的命令恰为 6 条（`orca plugin list --json`）；6 条命令均未绑定快捷键（`keybindings: []`），本项按「命令面板可用」复核。**待桌面 GUI 复核**：在 Orca 命令面板确认 6 条命令全部可见；面板关闭时触发 `Focus Active Ticket Terminal` 直达存活终端；无存活终端时 `deck-env` 显示 `命令失败 · 无存活终端` 并在 15 s 后回落。 |
| L4-5 | Quick Dispatch T1（新终端 + 自动切焦） | **PENDING GUI** *(Worker+Harness PASS)* | 自动化已通过 `delivery.test.ts`（M11）与 `browser-harness.mjs`。已观察（宿主审计日志）：2026-12-15 15:55:12 与 16:28:52 两次由面板发起的 `agent.launch` 成功后 2 ms 内 `terminal.focus` 成功；15:55:12 那次的多行提示词完整送达新会话。未观察：桌面窗口焦点是否真的切换、自动切焦关闭时的软提示。**待桌面 GUI 复核**：在真实工作区单击工单主按钮，验证新终端启动、自动聚焦且多行提示词无损送达；关闭 `dispatchAutoFocus` 或模拟 `{ focused: false }` 时出现软提示不报错。 |
| L4-6 | T3a / T3b（单行 & 多行中继 + 断路保护） | **PENDING GUI** *(Worker+Harness PASS)* | 自动化已通过 `orca-cli.test.ts`（M3–M5）、`delivery.test.ts` 与 `browser-harness.mjs`（`multiline-relay-and-live-buttons`）。**待桌面 GUI 复核**：① 单行技能发送至聚焦空闲终端（T3a）；② 多行提示词经真实 `orca terminal send` 括号粘贴送达非聚焦本地工作区空闲终端（T3b）无提前换行；③ 破坏 `orca` 命令可用性（规格 §10 写的是「破坏 PATH」；`ORCA_CLI_COMMAND` 只从 Worker 进程环境读取，两种破坏单测都覆盖，见 `orca-cli.test.ts`）验证返回 `relay_failed` 转 Confirm Dispatch 且不退化裸 `terminal.sendText`。这一步要带环境变量重启 Orca，属可选项，自动化已覆盖。 |
| L4-7 | Ticket Worktree T2（建仓 / 直跳 / 并发 / setup） | **PENDING GUI** *(Worker+Harness PASS)* | 自动化已通过 `worktree.test.ts`（M6）与 `browser-harness.mjs`（`ticket-worktree`）。已观察（宿主审计日志，2026-12-15）：`workspace.open` 4 次全部成功（与 WorkRoute 的「打开工作区」相符，审计日志不记录来源）；`workspace.create` 0 次，真机上还没有建过 Ticket Worktree。**待桌面 GUI 复核**：在真实 Git 仓库中验证 `open: true` 原子切焦、同票显示 `跳转到 Worktree (#<n>)`、`≥4` 并发软横幅、非 Git 目录置灰、以及带未决 setup 脚本仓库弹出 inline alertdialog 并以 `setup: "skip"` 重试成功。 |
| L4-8 | WorkRoute 实时 5 态与 Hook 绑定 | **PENDING GUI** *(Worker+Harness PASS)* | 自动化已通过 `work-route.test.ts`（M7/M8/M22）与 `browser-harness.mjs`（`workroute-render` / `workroute-actions`）。已观察：真实会话上报 #23 后状态栏显示 `Deck #23 运行中 · 可接 1`；另有 3 次独立的 `terminal.focus` 成功（与 WorkRoute 的聚焦动作相符，审计日志不记录来源）。未观察：Hook 在真机上是否触发（审计日志与插件日志按设计都不记录它）、关闭终端与删除 worktree 后的行状态。**待桌面 GUI 复核**：在真实 Agent 会话调用 `deck_issue_report` 后观察 WorkRoute 实时绑定与点击直跳；关闭终端后行切换为 `[打开工作区]` + `[新开会话]`；删除 worktree 后显示 `[清理记录]` / `[新建 Ticket Worktree]`。 |
| L4-9 | Onboarding Card 全新机 4 阶段流转 | **PENDING GUI** *(Worker+Harness PASS)* | 自动化已通过 `onboarding.test.ts`、`skill-installer.test.ts`（M15/M21）与 `browser-harness.mjs`（`onboarding-card`）。**待桌面 GUI 复核**：隔离 `HOME` 下新开工作区依次通过技能安装（含冲突 inline alertdialog 与安装后 `[▶ 新开智能体会话]`）、选后端、初始化与自检；验证收起→顶栏 `引导 k/4` 胶囊→重开及毕业自动卸载。 |
| L4-10 | 桌面能力（`openExternal` / `editor.open` / headless） | **PENDING GUI** *(Worker+Panel PASS)* | 自动化已通过 `panel-host.test.mts`（M18）、`rpc-router.test.ts`（M17）与 `worker.smoke.test.ts`。**待桌面 GUI 复核**：同步点击远程 Issue URL 调起系统浏览器；点击本地工单/文档经 `editor.open` 在 Orca 编辑器打开；验证 `../.env` 被拒绝；在 `orca serve` headless 模式下确认降级只读预览与复制路径。 |
| L4-11 | 双状态栏提示态与 15 s 回落 | **PENDING GUI** *(Worker PASS)* | 自动化已通过 `work-route.test.ts`（M16/M19/M20）。已观察：正常态文案 `Deck #23 运行中 · 可接 1`（19 字）在 1920 px 亮色桌面状态栏完整显示，与 `✓ GitHub`、`Team: ON` 并排无重叠（`orca plugin shot local.mattpocock-deck --status-bar --out /tmp/deck-status.png --json`）。未观察：导航提示态与失败态。**待桌面 GUI 复核**：验证 `deck-workroute` 导航提示态与 `deck-env` `命令失败 · <短原因>` 在桌面状态栏展示完整（≤64 字）且 15 s 后准确回到正常状态机。 |
| L4-12 | 双插件共存（与 `team-agent-router`） | **PASS (Sandbox Harness)** *(桌面抽查建议)* | 已由 `coexistence.test.ts` 在同一 `mockHost` 双向加载实测通过 + `npm run test:tar` 48/48 通过 + 54 份模板 AUD-17 零命中；2026-12-15 真机抽查（亮色，1920 px）：两插件同时 `running`，状态栏 `Deck #23 运行中 · 可接 1`、`✓ GitHub`、`Team: ON` 三项并排无挤压；暗色未复核。 |
| L4-13 | SSH 远端工作区盲区降级 | **PENDING GUI** *(Worker PASS)* | 自动化已通过 `work-route.test.ts`（盲区 3 源闭环）与 `orca-cli.test.ts`（M5 远端跳过 T3b）。本机已登记 6 个 SSH 主机（`orb`、`gitee.com`、`github.com`、`gitea-80`、`manjaro`、`192.168.2.31`，验收时均未连接），能否作为 Orca 远端工作区未验证。**待桌面 GUI 复核**：连接真实 SSH 工作区确认 `agent.tool.after` 未触发时 WorkRoute 自动退化到账本 + `agents.list` + 命名三源且无谎报。 |
| L4-14 | v0.1.0 → v0.2.0 数据迁移 | **PASS (Sandbox Harness)** | 已由 `release-audit.test.ts`（L4-14 端到端用例）与 `upgrade.test.ts` 在隔离沙箱实测通过：自定义 `settings.dataDir` 经指针文件统一 Worker 与 MCP 进程、`defaultDeliveryMode:'launch'→'new-terminal'` 写回一次、`deliveryAutoEnter` 取新默认 `true`、3 遗留 `ui-prefs` 键零报错忽略、v3 `work-path` JSON 只读导入 v4 JSONL、快照路径不变、陈旧 `mcp-server.mjs` 自动同步且真实 MCP stdio 握手返回 11 工具。 |
| L4-15 | 亮/暗主题与 320 / 380 / 460 窄栏规则 | **PASS (Real Browser Harness)** *(桌面抽查建议)* | 已由 `browser-harness.mjs --verify` 在真实 Chromium 引擎下通过全部 **40/40** 门禁（`320/380/460 px × light/dark` 零横向溢出、零嵌套滚、AA 文本/控件边框对比度、Split Control、Dropdown 钳制、Sticky Footer、新建需求双卡单行标题与断链规则、键盘无障碍与 `prefers-reduced-motion`）；2026-12-15 真机抽查（亮色）：`orca plugin shot local.mattpocock-deck --panel deck --width 320/380/460` 三档均无页面级横向溢出，卡片边框与底部状态条完整，仅横向可滚动的筛选标签行右缘被裁切。暗色未在真机验证（截图时窗口可见，`--theme` 未生效）。 |
| L4-16 | 包体与预算复核 | **PASS (CLI)** | 已由 `npm run inspect:deck` 实测 11/11 通过（`190` files ≤ 300，`6,864,471 B` ≤ 10 MiB，全部单产物与技能目录均在 §2.5 预算内）。 |

---

## 4. `orca-catalog.json` 条目草稿（待维护者确认后写入）

> **重要提醒**：`orca-catalog.json` **尚未修改**（与基线逐字节一致）。按 Spec §8.3 发布前置门禁，必须在完成 L4 桌面 GUI 回归、提交 v0.2.0 插件代码并获取维护者明确确认后，用最终发布提交的真实 SHA 替换 `<RELEASE_COMMIT_SHA>`（或执行 `orca plugin release-entry plugins/mattpocock-deck` 重新核对 `contentHash`），再写入 `orca-catalog.json` 并运行 `npm run validate:catalog`。

```json
{
  "id": "mm-zcx.mattpocock-deck",
  "source": {
    "kind": "git",
    "url": "https://github.com/mm-zcx/Orca-plugin.git",
    "ref": "main",
    "path": "plugins/mattpocock-deck"
  },
  "ownerId": 23428120,
  "description": "Orca MattPocock Deck: 27 bilingual mattpocock/skills with managed installation, Quick Dispatch + auto-focus + T3b multiline relay, Ticket Worktree concurrency, live WorkRoute, Onboarding Card, 4-backend issue tracker (GitHub / GitLab / Gitea / local Markdown), Map V2 card wall, and 11-tool MCP server.",
  "releases": [
    {
      "version": "0.2.0",
      "commit": "<RELEASE_COMMIT_SHA>",
      "contentHash": "30b8c7eca4f66dd1a30b242e1308bb70879637fcda9b1fcbe9a2654c024d5aeb",
      "execution": "trusted-worker",
      "minimumOrca": "1.4.308",
      "name": "Orca MattPocock Deck",
      "contributes": [
        { "kind": "panels", "name": "MattPocock Deck" },
        { "kind": "commands", "name": "MattPocock Deck: Open WorkRoute" },
        { "kind": "commands", "name": "MattPocock Deck: New Demand (Explore / Implement)" },
        { "kind": "commands", "name": "MattPocock Deck: Force Refresh Snapshot & Checks" },
        { "kind": "commands", "name": "MattPocock Deck: Focus Active Ticket Terminal" },
        { "kind": "commands", "name": "MattPocock Deck: Run Skill Quick-Pick" },
        { "kind": "commands", "name": "MattPocock Deck: Run Environment Checks" },
        { "kind": "events", "name": "workspace.changed" },
        { "kind": "events", "name": "workspace.created" },
        { "kind": "events", "name": "workspace.removed" },
        { "kind": "events", "name": "agent.status.changed" },
        { "kind": "hooks", "name": "agent.tool.after" },
        { "kind": "statusBarItems", "name": "Deck: --" },
        { "kind": "statusBarItems", "name": "环境 --" },
        { "kind": "mcpServers", "name": "mattpocock-deck", "detail": "Node.js thin MCP proxy for MattPocock Deck (11 tools: deck_context, deck_issue_*, deck_map_*, deck_work_route, suggest_next_steps)." }
      ],
      "capabilities": [
        "workspace:read",
        "workspace:write",
        "workspace:create",
        "agent:read",
        "agent:launch",
        "terminal:send",
        "settings:own"
      ]
    }
  ]
}
```
