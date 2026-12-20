# Team Agent Router v0.5.0 备用路由容灾与架构瘦身实施规格

> **文档状态**：已锁定、可移交实施（2026-12-20，维护者已逐项拍板 `#93`、`#95`、`#96`、`#97`）
> **目标版本**：`0.5.0`（破坏性瘦身 + 增量式容灾能力升级；`v0.4 → v0.5` 严守零惊讶迁移，完整保留用户提示词源与现有三轨配置）
> **目标宿主**：本机桌面 Orca `>=1.4.314`（Host API `1.10` + 本机 `orca` CLI `1.4.314`）
> **范围聚焦**：仅改造 `plugins/team-agent-router` 与 `orca-catalog.json`（不改动兄弟插件 `plugins/mattpocock-deck`，不新建 SkillLens/SkillOpt 独立插件）
> **上游依据**：
> - 规划地图：[#92 Team Agent Router 备用路由容灾与架构瘦身规划地图（v0.5）](https://github.com/mm-zcx/Orca-plugin/issues/92)
> - 架构瘦身裁决：[#93 剥离 SkillLens / SkillOpt 后的 TAR v0.5 边界、数据留存与架构瘦身裁决](https://github.com/mm-zcx/Orca-plugin/issues/93)（`Q1=A / Q2=C / Q3=A / Q4=A`）
> - 一手实测调研：[#94 实测 Orca 1.4.314 跨 Agent 重试、额度/并发失败信号与跨工作区活跃计数边界](https://github.com/mm-zcx/Orca-plugin/issues/94)（完整报告见 `research/orca-1.4.314-fallback-and-concurrency:docs/research/orca-1.4.314-fallback-and-concurrency.md`）
> - 架构决策记录：[ADR-0006](../adr/0006-tar-fallback-chain-concurrency-cooldown.md)（`#95`，`Q1–Q5=A`）、[ADR-0007](../adr/0007-tar-dual-path-failover-contract.md)（`#97`，`Q1–Q5=A`）；承接 [ADR-0002](../adr/0002-team-agent-router-thin-enhancement-layer.md)、[ADR-0003](../adr/0003-tar-trigger-and-skill-projection.md)、[ADR-0004](../adr/0004-tar-orca-orchestration-contract.md)，并将 [ADR-0005](../adr/0005-skilllens-skillopt-orca-native-fusion.md) 标记为 `Superseded / Extracted`
> - 交互原型：[docs/prototype/v0.5-failover-narrow-pane/](../prototype/v0.5-failover-narrow-pane/README.md)（`#96`，24 格无头 Chrome CDP 验证 0 报错/0 溢出）
> - 领域词汇表：根目录 [GLOSSARY.md](../../GLOSSARY.md)

---

## 0. 背景与不可违背的 Orca 1.4.314 宿主红线

本版本解决两个核心目标：① 当主 Agent（如 Claude Code）遇到额度耗尽、429 限流或并发满载时，提供 **被动故障转移 + 主动并发溢出分流 + 双粒度临时冷却熔断** 三位一体容灾能力；② 将 SkillLens / SkillOpt 彻底从 `team-agent-router` 剥离（未来独立成插件，本次不做），实现权限、工具与 UI 的彻底瘦身。

所有实现须严格遵守 `#94` 一手实测确立的 6 条宿主红线：

1. **跨 Agent `circuit_broken` 跨跳累加（`failure_count >= 3`）**：Orca 按 Task 累加启动失败/崩溃/非停止态 `worker-abandon` 次数，**更换 `--agent` 不重置**；预检跳过（冷却/满并发/不可用）与预检拒单（`effectsApplied: false`）、`worker-stop`、`worker_done --outcome failed` 均 **`+0`**。
2. **同机 `--retry-of` 自动继承工作树与 `createsWorktree` 保真差异**：同机省略 `--worktree` 与 `--terminal` 自动复用 `id:<worktree_id>`（`createsWorktree === false`），此时 `opencode --model` 合法；仅当原尝试建仓前失败报 `worker_workspace_gone` 才重传 `--worktree new-child`（`createsWorktree === true`，须剥离 `opencode --model`/`--effort`）。`dsh` 在 Path A 无 `--surface` 仍须主动剥离 `--model`/`--effort`（`Q3=B`）。
3. **结构化失败信号 vs `uncertain` 硬禁边界**：Structured Chat `worker-read --json` / `orca agent read --json` 与 Run Mailbox `escalation` 保留 `blocks[].failure`（`failureKind`、`usageLimit.resetsAt`、`retry.status: 429`、`detail.text`）；`agent.status.changed` 显式剥离 `mainAgent.failure`。任何 `outcome_unknown`、`agent_session_operation_unknown`/`expired`、`worktreeCreateOutcome: "unknown"`、`starting`、`unverifiable`、`replayed === true`、`providerRetrying`、`modelWait`、无结构化佐证的 `agent.status.changed` 或活体 Terminal 纯文本均属 **`uncertain`**，**严禁自动重试或写入冷却**。
4. **跨工作区活跃并发零 WSL 唤醒**：唯一主源为 `orca agent list --json`（覆盖本机全部工作区/隐藏仓，上限 10,000，仅读内存快照绝不唤醒已停 WSL），活跃口径取 `state === "working"`（自然排除 `done` 与 2 分钟 `reclaimable`/`autoReleaseAt`，默认排除 `waiting`/`blocked`），并用 `orca orchestration worker-list --terminal-state active --json --full` 仅补盲 `starting` 窗口（以 `structured:<orcaSessionId>` / `paneKey` 精确去重）。严禁调用 `agent.listSessions`。
5. **严格 5 工具 / 5 权限 / 0 Hook 瘦身预算**：保留精确 5 个 MCP 工具、5 项 Manifest 权限与 0 个 Hook，不新增第 6 个容灾专用 MCP 工具。
6. **双执行面分离与非本机红线（`Q4=B`）**：Path A（Coordinator 原生编排）由 Coordinator 亲自执行 `orca orchestration` 命令（插件永不代调 `worker-start`）；Path B（本机面板 Quick/Confirm Dispatch）在非本机工作区（`paired-server`/`ssh`/`wsl`）继续硬禁。

---

## 1. 架构瘦身清单（承接 `#93` `Q1=A / Q2=C / Q3=A / Q4=A`）

### 1.1 彻底移除清单

- **核心模块删除**：物理删除 `src/core/skilllens/` 与 `src/core/skillopt/` 全部文件（含 `diagnostics.js`、`harvester.js`、`gate-evaluator.js`、`proposal-store.js`、`overlay-manager.js`、`session-index.js`、`noise-filter.js`、`skilllens-v04.test.ts`）。
- **面板 5 → 4 页签收敛**：物理删除 `src/panel-web/views/SkillOptView.tsx`、`src/panel-web/components/CoverageBanner.tsx`、`src/panel-web/components/DiffViewer.tsx`、`src/panel-web/diff.ts` 及对应的 state/bridge/RPC/导航分支；顶部页签收敛为 **角色（`roster`）/ 路由（`routing`）/ 技能（`skills`）/ 态势（`status`）**。
- **MCP 6 → 5 工具收敛**：从 `src/mcp/mcp-server.mjs` 删除 `tar_skillopt`，仅保留 `tar_catalog_search`、`tar_plan_team`、`tar_config`、`tar_prompt_manage`、`tar_status` 5 个工具；清理 `tar_status`、`tar_catalog_search` 与 `rules-opt-in.js` 中所有 SkillLens/SkillOpt 文案与字段。
- **捆绑技能 `skillopt-review` 安全退役**：删除 `skills/skillopt-review/`，从 `BUNDLED_SKILL_NAMES` 移入 `RETIRED_SKILL_NAMES`（附 v0.4.0 LF/CRLF `treeSha256`），激活同步时自动清理未改动的 `~/.agents/skills/skillopt-review` 及其托管软链，保留用户手改版，不留孤儿软链。

### 1.2 Manifest 最小权限（6 权限 1 Hook → 5 权限 0 Hook）

`plugins/team-agent-router/orca-plugin.json`（与 `plugins/team-agent-router/package.json`）升级至 **`0.5.0`**：

- **`capabilities`（精确 5 项）**：`workspace:read`、`workspace:write`、`agent:read`、`notifications:show`、`settings:own`（**移除 `history:read`**；静态与测试审校清零代码中对 `agent.listSessions` 的全部引用）。
- **`contributes.hooks`（精确 0 项）**：**移除 `contributes.hooks`**（移除 `agent.tool.after`；审校清零 `orca.hooks.on` 引用）。
- **`contributes.commands`（精确 3 项）**：保留 `team-router.openStatusTarget`、`team-router.syncSkills`、`team-router.reloadCatalog`（**移除 `team-router.runSkilloptHarvest`**）。
- **`contributes.events`**：保留 `workspace.changed`、`agent.status.changed`。
- **`contributes.statusBarItems`**：保留单条目 `tar-status`（保活 Worker），重排为 **4 级路由导向优先级**：
  1. **P0（`danger`/`warning`）**：路由冷却熔断告警（有主/活跃 Agent 处于 **Agent Cooldown** 时高亮提醒，点击跳 `status` 冷却区）；
  2. **P1（`warning`）**：技能投影异常（`TAR: 技能待处理`，点击跳 `skills`）；
  3. **P2（`accent`）**：活跃会话运行中（`TAR: 运行中(N)`，点击跳 `status` 并发区）；
  4. **P3（`neutral`）**：默认就绪（`TAR: 就绪`，点击跳 `roster`）。

### 1.3 `v0.4 → v0.5` 零惊讶幂等迁移（`src/core/migration.js`）

`MIGRATION_SCHEMA_VERSION` 升至 `5`，`runV05Migration` 在 Worker 启动时幂等执行：
1. 若 `< 4`，先链式跑既有 `v3 → v4` 迁移。
2. 升级 `config.json` v4 → v5（**零惊讶原则**）：完整保留全部现有 `prompts.sources`、`defaultWorkspaceIsolation`、三轨主路由、`divisions` 与 `agents`；仅初始化 `tracks.<t>.fallbacks = []`、`agentPolicies = {}`、`concurrency = { overflowPolicy: 'spillover', countWaitingAsActive: false }` 并写 `version: 5`（**升级期绝不私自探测写入备用链**）。
3. 递归删除 `<dataDir>/skillopt/`（目录不存在时安全跳过）。
4. 触发 `skillopt-review` 哈希安全退役；`plans/` 回收移除 `collectProtectedPlanIds`（`watermark`/`origin` 保护），改为纯 **7 天 TTL + 200 份上限**。
5. 惰性创建 `<dataDir>/cooldowns.json`（不预写空文件）；记录 `<dataDir>/migration-state.json`（`schemaVersion: 5`）。

---

## 2. 容灾核心领域模型（承接 ADR-0006 `Q1–Q5=A`）

### 2.1 `config.json` v5 三层备用链与智能推荐（`src/core/config.js`, `src/core/routing.js`）

- **三层结构**：
  - 轨道级：`routing.tracks.<deep|balanced|execution>.fallbacks: FallbackHop[]`（上限 3 项，去重且去除与主路由重复项）；
  - 角色覆写级：`routing.agents.<roleKey>.fallbacks?: FallbackHop[]`（上限 3 项）；
  - Agent 全局策略：`routing.agentPolicies.<agent>: { fallbacks: FallbackHop[], maxConcurrent: number | null, overflowPolicy?: 'spillover' | 'serial' }`（输入兼容单数 `fallback` 别名，禁同 Agent `model:'auto'` 自环）；
  - 并发全局配置：`routing.concurrency: { overflowPolicy: 'spillover' | 'serial', countWaitingAsActive: boolean }`（默认 `'spillover'`, `false`）。
- **合并与上限**：按 **Hop 0 主路由 → Layer 1 角色备用 → Layer 2 轨道备用 → Layer 3 Agent 全局兜底（BFS 防环，传递深度 ≤ 3）** 严格合并，按规范化 `${agent}::${model}::${effort}` 首次优先去重，合成池硬上限 **4 跳（1 主 + 3 备）**。
- **智能推荐三轨（`auto_recommend`）**：基于 `probeOrcaAgentCatalog()` 实时目录为每条轨道自动填充 **1..2 个跨 Agent 备用**（按 `PREFERRED_AGENT_ORDER` 与轨道档位选终端安全 `effort`，规避 `chatEfforts`）；仅当本机就绪 Agent `< 2` 时才降级填 1 个同 Agent 备选模型；绝不覆盖用户已配的 `agents`、`agentPolicies`、`concurrency`。

### 2.2 跨跳 Surface 保真（`evaluateRouteFidelity`）

每跳均独立校验并在 `fidelityAdjustments[]` 附带 `hopIndex` 与 `agent`：
- **`dsh`**：Path A（初始与 `--retry-of`）始终主动剥离 `--model`/`--effort`；Path B 自动附 `--surface chat` 全保真。
- **`opencode`**：`createsWorktree === true`（首次 `new-child` 或 `worker_workspace_gone` 重建）剥离 `--model`/`--effort`；Path A `--retry-of` 复用已建工作树（`createsWorktree === false`）**保留 `--model`/`--effort`**（含 `#variant` 仍剥离 `--effort`）。
- **`claude` `chatEfforts` / `antigravity` / `pi` / 非模型 Agent**：沿用 v0.4 规则并在每跳显式披露；不可用跳（`available === false`）不改配置，仅在实时选路标 `skipped_unavailable` 并跳过。

### 2.3 跨工作区活跃并发计数与同波溢出分流（`src/core/concurrency-tracker.js`）

- **实时快照（内存缓存 ≤ 2s + `agent.status.changed` 250–500ms 防抖）**：
  - 主源：`orca agent list --json`（`hostId === 'local'`，按 `paneKey` 去重，`working` 计入活跃，`waiting`/`blocked` 默认排除且受 `countWaitingAsActive` 控制，`done` 严格排除，透传 `omittedHostIds`）；
  - 补盲：`orca orchestration worker-list --terminal-state active --json --full`，仅补计尚未映射的本机 `starting` 窗口（Structured Chat 以 `structured:<orcaSessionId>` ↔ `orcaSessionId`/`paneKey` 精确去重）。
- **并发上限默认值**：未配置默认 `maxConcurrent: null`（不限并发）。
- **同波配额扣减（`tar_plan_team`）**：
  - 同波内按 `TRACK_PRIORITY (deep < balanced < execution)` + `inputIndex` 确定性排序；
  - Wave 0 扣除 `liveSnapshot.active(agent)` + 波内已预留数；Wave `k > 0` 仅按 `cap` 做波内限流；
  - 触达上限时默认 **`spillover`** 溢出至下一健康未满跳；配 **`serial`**（全局或单 Agent 覆写）则不换 Agent，在波内注入合成 `dependsOn` 拆子波并记录 `concurrencySerializationEdges[]`；
  - **全员耗尽分级兜底**：全满并发（存在健康 Agent）降级子波串行 `serialized_all_full`（Path B 弹等待/强派确认）；全冷却选最早解锁跳标 `degraded_all_cooled` 并披露 `earliestExpiresAt`/`remainingMs`（Path B 严禁自动盲派）；全不可用标 `unavailable_all`。

### 2.4 双粒度 Agent Cooldown 与统一分类器（`src/core/failover-classifier.js`, `src/core/cooldown-store.js`）

- **唯一共享纯分类器 `classifyFailureForCooldown`**：被 `tar_config(cooldown_set)`、Path B `pre-launch` 拒单与 Worker 被动探测三方共用，统一执行：
  - `modelUnavailable` 及带模型限流文案的 `usageLimitReached` → **`(agent, model)` 级**；
  - 账号级 `usageLimitReached`、`providerUnavailable`（429/overloaded）、带 429/并发/额度佐证的 `providerResponseFailed`/`providerFrame`、余额不足（DSH/ACP `KNe`）、`notSignedIn`/`antigravityAuthUnreachable`、`cliMissing`/`not_installed` → **`agent` 级**；
  - 业务失败与 `#94` 全部 `uncertain` 态 → **硬拒（`applied: false`）**。
- **持久化（`<dataDir>/cooldowns.json`，`0600` 原子写）**：
  - 查表优先级：`agent:<agent>` 覆盖该 Agent 全部模型 > `model:<agent>:<model>` 仅跳过单模型；
  - **TTL 策略**：有效未来 `resetsAt` 优先 `min(resetsAt + 30s, now + 24h)`；无 `resetsAt` 按类退避：`rate_limit_429` `2m→5m→15m`，`usage_limit` `15m→30m→60m`，`model_unavailable` 固定 `30m`，`auth_or_billing`/`cli_missing` 固定 `60m`（探针恢复 `available:true` 自动自愈 `cooldown_auto_healed`）；人工熔断默认 `30m`（可选 `15m`/`30m`/`60m`/`manual` 直至手动恢复）；
  - **`dispatchId` 幂等去重**（及同 `(key, reasonKind)` 15s 去重窗，防 Coordinator 与被动探测双重递增 `consecutiveHits`）；
  - 到点惰性过期 + Worker 单 `setTimeout` 对齐最早 `expiresAt` 自动清 `tar-status` P0 徽标；人工一键「立即恢复」即刻清除并重置 `backoffHistory`。

---

## 3. 双执行面故障转移与精简日志契约（承接 ADR-0007 `Q1–Q5=A`）

### 3.1 Path A：编排顾问、`--retry-of` 模板、5 工具 MCP 与捆绑技能

- **`tar_plan_team` 输出扩展**：`task.routing` 与 `orchestrationCommands` 继续指向生效跳；每任务新增紧凑 `task.failover`（`routingDecision`、`selectedHopIndex`、`plannedPrimary`、`skipReasons[]`、`concurrencyDeduction`、`degradedAllCooled`、`fallbackCandidates[<=3]`）；每条备用候选预编译：
  - `retryCommand`（同机省 `--worktree`/`--terminal`，配对机保留 `--on <server>`，按 `createsWorktree: false` 评估保真）；
  - `retryRecreateWorktreeCommand`（仅 `new-child` 非 SSH 任务提供，按 `createsWorktree: true` 评估保真，标注仅 `worker_workspace_gone` 时使用）；
  - 顶层附 `concurrencySerializationEdges[]` 与 `orchestrationRecipe.failoverPlaybook`（5 行精简操作单）。
- **5 工具 MCP 扩展**：
  - `tar_config` 新增 `cooldown_set` 与 `cooldown_clear`（均纳入 `isWriteCall` 写保护，`cooldown_set` 强制过服务端 `classifyFailureForCooldown`）；
  - `tar_status` 新增 `view: "full" | "routing_health"`（`routing_health` 仅返回 `concurrency`、`cooldowns`、`availableAgents`，极低 Token 供重试/下波前查询）。
- **捆绑技能 `/team-router` & `/team-role`**：清除全部 SkillOpt 引用，写入 **5 步故障转移铁律**（先 `worker-show`+`worker-read`/Mailbox 取证 → `uncertain` 禁重禁冷 → 业务失败不切 → 先 `tar_config(cooldown_set)` 再 `--retry-of` 且明确 `U0`/`W0` 与 `worker-abandon` 释放边界 → 尊重跨 Agent 3 次 `circuit_broken` 严禁自动 `task-create` 绕过；下波先查 `tar_status(view="routing_health")` 复用预编译备用跳）。

### 3.2 Path B：本机面板 Quick/Confirm Dispatch、被动冷却探测与显式披露

- **Quick Dispatch（`bypassAutoFailover: false`）**：
  - 预检跳过 `unavailable`/`cooled`/`cap_full(spillover)`；
  - 遇确定性 Agent 级 `pre-launch` 拒单自动顺延下一健康跳（并对 `cli_missing`/`auth` 写 `auto_prelaunch` 冷却）；
  - 遇工作区级错误（如 `NOT_A_GIT_REPO`）直接中止；遇任何 `uncertain`/超时立即停机不重派；非本机硬禁 `Q4=B`；绝不自动干预启动后的运行期退出；遇 `serialized_all_full` 或 `degraded_all_cooled` 返回 `requiresConfirmation: true` 绝不静默启动。
- **Confirm Dispatch（`bypassAutoFailover: true`）**：严格尊重人工选定/覆盖参数不静默改道，支持 `forceBypassConcurrency` 与 `clearCooldownBeforeLaunch`，面板内置 `router.cooldown.set` / `router.cooldown.clear` RPC。
- **显式披露**：仅当 `selectedHopIndex > 0`（实际切备用）时返回 `failoverDisclosure` 渲染面板可关闭横幅 + 发 **1 条** 简明桌面通知（防 `--focus` 切走焦点导致漏看）；主路由正常启动保持零桌面通知。
- **Worker 被动 Structured Chat 冷却探测（6 门控）**：监听本机 `agent.status.changed(outcome=failure)` → 仅本机（零 WSL 唤醒）→ 仅 `kind === "chat"`（绝不读活体 Terminal 文本）→ `500ms` 单飞防抖只读 `worker-read`/`orca agent read --limit 5` → 过统一 `classifyFailureForCooldown` → 命中则幂等写冷却、更新 P0 状态栏并推 `router.updated`，绝不自动重派。

### 3.3 精简 `TAR-META` v2、`plan.json` v2 与 8 类 `tar.ndjson` 事件

- **`TAR-META` v2**（第 2 行单行 ≤ 1 KiB）：去 `personaSha256`，新增 `plannedPrimaryAgent`/`selectedAgent`/`selectedModel`/`selectedEffort`/`routingDecision`/`hopIndex`；解析器兼容 `v: 1 | 2`。
- **`plan.json` `schemaVersion: 2`**：去 SkillOpt 字段，保留 `concurrencySerializationEdges` 与每任务容灾摘要；`plans/` 纯 7 天 TTL + 200 份上限；Path B 运行期关联改用 64 条有界内存 LRU（彻底移除 `skillopt/session-index.json`）。
- **`tar.ndjson`**：保留 2 MiB × 3 轮转，仅留 **8 类低频事件**：`plan_created`、`quick_dispatch`、`quick_dispatch_failed`、`failover_switched`、`cooldown_set`、`cooldown_cleared`、`cooldown_auto_healed`、`config_update`/`config_auto_recommend`。

---

## 4. 窄侧栏 4 页签 UI 落地规范（承接 `#96` 原型定稿）

严格落地 [docs/prototype/v0.5-failover-narrow-pane/](../prototype/v0.5-failover-narrow-pane/README.md) 验证通过的窄侧栏信息架构（`280px–380px`、深浅双色 `--orca-*` 变量、零横向溢出、单容器纵向滚动）：

1. **4 页签精简壳层**：`角色 / 路由 / 技能 / 态势`（4 等分网格 + 告警徽标）+ `router.navigate` 300ms ACK 握手（支持从状态栏直达 `status#cooldowns` / `status#concurrency` / `skills` / `roster`）。
2. **`RoutingView`**：顶部 1 行可折叠 `Q3=B` 披露条；三轨卡默认 1 行主路由摘要 + 双行紧凑编号备用链（备1–备3，原地展开编辑防长表单，附 `dsh`/`opencode`/`claude`/`antigravity` 就地上下文内联提示）+ 「智能推荐三轨」一键填充；底部折叠 Agent 策略区（`不限/1/2/3/5` 并发上限胶囊、全局/单 Agent 溢出 vs 串行切换、`countWaitingAsActive` 开关、全局兜底映射）。
3. **`StatusView`**：每 Agent 实时并发水位条（`working + starting / cap`，单列 `waiting` 与 `omittedHostIds` 提示）+ 双粒度冷却倒计时卡片（红底整 Agent / 黄底单模型）+ 2 步防误触手动熔断表（选目标/粒度/时长再确认）+ 一键「立即恢复」（全部恢复附二次确认）。
4. **`RosterView` & `ConfirmDispatchDrawer`**：Quick Dispatch 切备用黄态诚实横幅、全满/全冷却显式确认对话框、`uncertain` 红态硬停卡；Confirm 抽屉顶部嵌 4 跳候选实时健康胶囊快选 + 底部折叠式顺手上报冷却表单。

---

## 5. 实施票拆分与零冲突 DAG 波次（6 张垂直切片票）

为保障每波并发零文件冲突、每波完成后均可独立通过 `npm run build:tar && npm run test:tar && npm run check`，本规格拆分为 **6 张实施票（5 个串/并波次）**：

| 波次 | 票号 | 并发关系 | 独立文件边界与核心交付 |
| --- | --- | --- | --- |
| **Wave 1** | **T1** | 与 T2 并发（0 重叠） | **架构瘦身与 `v0.4→v0.5` 迁移**：删 `skilllens/`、`skillopt/`、`SkillOptView`、`CoverageBanner`、`DiffViewer`、`diff.ts`、`skills/skillopt-review/`；升级 `orca-plugin.json`/`package.json` 至 `0.5.0`（5 权限/0 Hook/3 命令）；`skill-projection.js` 退役 `skillopt-review`；`migration.js` v4→v5 + 清空 `<dataDir>/skillopt/`；`tar-log.js` 8 事件瘦身；清理 `worker.ts`/`router-service.js`/`mcp-server.mjs`/`protocol.ts`/`panel-web` 残留 SkillOpt 引用与 `collectProtectedPlanIds`，确保全仓编译与单测全绿。 |
| **Wave 1** | **T2** | 与 T1 并发（0 重叠） | **容灾领域纯核引擎**：升级 `src/core/config.js`（v5 schema）与 `src/core/routing.js`（三层备用链 4 跳编译、`auto_recommend` 跨 Agent 填 1..2 备、跨跳 `createsWorktree` 保真）；新建 `src/core/failover-classifier.js`、`src/core/cooldown-store.js`、`src/core/concurrency-tracker.js` 及完整纯核单测 `src/core/failover-core.test.ts`。 |
| **Wave 2** | **T3** | 依赖 T1, T2 | **Path A 编排契约、5 工具 MCP 与捆绑技能**：升级 `dag-planner.js`（同波扣减与 `concurrencySerializationEdges[]`）、`brief-builder.js`（`TAR-META` v2 兼容 v1/v2、`retryCommand`/`retryRecreateWorktreeCommand`/`failoverPlaybook`）、`orca-dispatcher.js`（`buildOrchestrationRetryCommand` + 只读 CLI 探测辅助）、`router-service.js`（`tar_plan_team` 容灾/`plan.json` v2、`tar_config` `cooldown_set/clear`、`tar_status` `routing_health`）、`mcp-server.mjs` 与 `skills/{team-router,team-role}/SKILL.md` 5 步铁律；补齐 Path A 单测。 |
| **Wave 3** | **T4** | 依赖 T3 | **Path B 故障转移状态机、Worker 被动探测与 4 级状态栏**：升级 `orca-dispatcher.js`（Path B 预检+Agent 级 `pre-launch` 自动顺延、`uncertain` 硬停、`bypassAutoFailover`、`failoverDisclosure`）、`router-service.js`（Path B 接线 + 64 条内存 LRU）、`protocol.ts`（`router.cooldown.set/clear` 与容灾载荷）、`worker.ts`（6 门控被动 Structured Chat 探测、最早到期定时器、4 级 `tar-status` P0–P3、仅切备用 1 条桌面通知）；补齐 `worker.test.ts` 与 Path B 单测。 |
| **Wave 4** | **T5** | 依赖 T4 | **窄侧栏 4 页签宿主贴合面板落地**：按 `#96` 原型改造 `src/panel-web/`（`App.tsx`、`state.ts`、`bridge.ts`、`styles.css`、`RosterView`、`RoutingView`、`SkillsView`、`StatusView`、`ConfirmDispatchDrawer`、`panel-web.test.tsx`），通过 `npm run build:tar` 生成 `panel/` 产物。 |
| **Wave 5** | **T6** | 依赖 T5 | **v0.5.0 端到端验收（A1–A8）、Catalog 发布条目与本机安装验证**：新建 `src/acceptance-v05.test.ts` 覆盖 A1–A8，更新 `orca-catalog.json` `0.5.0` 条目，全量跑通 `build:tar` / `test:tar` / `check` / `validate` / `skills:verify`，并完成本机 `orca plugin update` 与窄侧栏验收。 |

---

## 6. v0.5.0 验收门槛与 A1–A8 验收矩阵

### 6.1 自动化硬门槛（全绿方可结单发布）

- `npm run build:tar`：零报错输出 `plugins/team-agent-router/panel/{index.html,app.js,app.css}`。
- `npm run test:tar`：所有单元、集成与 A1–A8 验收测试全绿。
- `npm run check` & `npm run validate`：5 权限 / 0 Hook / 5 工具 Manifest 与 `orca-catalog.json` 零告警通过。
- `npm run skills:verify`：验证 `mattpocock-deck` 27 项托管技能 `hashTree` 零变动。
- 代码审计零残留：仓库 `plugins/team-agent-router/` 下零 `skilllens`、`skillopt`、`tar_skillopt`、`agent.listSessions`、`orca.hooks.on` 引用（迁移测试中显式模拟旧目录/退役技能名除外）。

### 6.2 核心验收场景（A1–A8）

| # | 验收场景 | 通过标准 |
| --- | --- | --- |
| **A1** | **架构瘦身与技能安全退役** | `orca-plugin.json` 精确 5 权限 0 Hook 3 命令；MCP 仅 5 工具；面板仅 4 页签；激活后未手改的 `~/.agents/skills/skillopt-review` 及其软链自动清理，用户手改版保留，`mattpocock-deck` 技能零损。 |
| **A2** | **`v0.4 → v0.5` 零惊讶迁移** | 预置 v0.4 `config.json` 与 `<dataDir>/skillopt/`，激活 v0.5 后升级至 `version: 5` 且不私自写入备用链、保留全部提示词源与主路由、清空 `<dataDir>/skillopt/`，`plans/` 仅按 7 天/200 份 TTL 清理。 |
| **A3** | **三层备用链、跨跳保真与 `auto_recommend`** | 验证 Primary→Role→Track→Agent 防环合并去重（≤4 跳）；`auto_recommend` 优先跨 Agent 填 1..2 备；`dsh` Path A 剥离/Path B `--surface chat`，`opencode` `createsWorktree=false` 保留模型、`true` 剥离模型。 |
| **A4** | **跨工作区活跃并发计数与溢出/串行** | 仅计 `working`+未映射 `starting`（排除 `done` 与默认排除 `waiting`/`blocked`，零 `agent.listSessions`/零 WSL 唤醒）；同波按 `deep>balanced>execution` 扣减；验证 `spillover`、`serial`、`serialized_all_full` 与 `degraded_all_cooled`。 |
| **A5** | **双粒度冷却、退避、自愈与 `uncertain` 硬拒** | 正确区分 `agent:<id>` 与 `model:<id>:<m>` 冷却；`resetsAt+30s`（上限 24h）优先，无 `resetsAt` 按分级阶梯退避；`dispatchId` 幂等去重；探针 `available:true` 自愈；全部 `uncertain` 与业务失败被分类器硬拒（`applied: false`）。 |
| **A6** | **Path A `--retry-of` 契约与 5 步技能铁律** | `tar_plan_team` 输出 `task.failover`、`retryCommand`（省 `--worktree`）与 `retryRecreateWorktreeCommand`、`failoverPlaybook` 及 `TAR-META` v2（兼容 v1）；`tar_status(view="routing_health")` 返回极简水位与冷却；技能含 5 步铁律与 3 次 `circuit_broken` 严禁新建替代 Task。 |
| **A7** | **Path B Quick/Confirm Dispatch 容灾与被动探测** | Quick Dispatch 预检跳过 + Agent 级 `pre-launch` 自动顺延，工作区错误中止、`uncertain` 硬停、非本机 `Q4=B` 硬禁、全满/全冷却需确认；Confirm Dispatch `bypassAutoFailover: true` 不静默改道；仅 `hopIndex>0` 切备用时横幅 + 1 条桌面通知；本机 Structured Chat 失败防抖探测自动写入冷却且绝不读 Terminal 文本。 |
| **A8** | **窄侧栏 4 页签 UI 拟合与 4 级状态栏** | `tar-status` 按 P0 冷却 > P1 技能 > P2 运行中 > P3 就绪展示且到期自动清 P0；面板 280/320/380px 深浅色 0 溢出、0 控制台报错，完整支持备用链编辑、并发/溢出设置、双粒度冷却与两步防误触熔断/一键恢复。 |
