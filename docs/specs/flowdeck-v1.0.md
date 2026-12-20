# Orca FlowDeck v1.0 统一插件实施规格书

> **文档状态**：已锁定、可直接移交实施（2026-12-20，规划地图 `#105` 全部子票及总定稿 `#106` 均已由维护者逐项拍板）
> **插件身份**：Display Name `Orca FlowDeck` · Panel Title `FlowDeck` · Plugin ID `flowdeck` · Catalog ID `mm-zcx.flowdeck` · Initial Version `1.0.0`
> **目标宿主**：本机桌面 Orca `>=1.4.314`（实测基线 `1.4.315`，Host API `1.10`，`pluginApi: 1`，`execution: "trusted-worker"`）
> **替代对象**：统一替代既有 `mm-zcx.mattpocock-deck`（v0.3.0）与 `mm-zcx.team-agent-router`（v0.5.0）
> **上游决策与实测依据**：
> - 规划地图：[#105 Orca 统一插件合并与编排并发降本规划地图](https://github.com/mm-zcx/Orca-plugin/issues/105)
> - 一手基线实测：[#110 实测 Orca 1.4.315 原生编排兼容面、双 CLI 重叠清单与合并 Token 基线](https://github.com/mm-zcx/Orca-plugin/issues/110)（`research/orca-1.4.315-compat-and-token-baseline:docs/research/orca-1.4.315-compat-and-token-baseline.md`）
> - 身份、模块化、单头配置与零损迁移：[ADR-0008](../adr/0008-unified-plugin-identity-config-and-migration.md)（`#107`：`Q1=A / Q2=C / Q3=A / Q4=A / Q5=A`）
> - 单一 Orca 编排兼容层、需求自动分配与确定性预计算：[ADR-0009](../adr/0009-unified-orca-orchestration-compat-and-auto-dispatch.md)（`#111`：`Q1=B / Q2=A / Q3=A / Q4=A / Q5=A`）
> - MCP 收敛、启动态零 Token 裁剪与硬体积门禁：[ADR-0010](../adr/0010-mcp-surface-convergence-and-token-budget.md)（`#109`：`Q1=A / Q2=A / Q3=A / Q4=A / Q5=A`）
> - 窄侧栏合并信息架构交互原型：[docs/prototype/unified-narrow-pane/](../prototype/unified-narrow-pane/README.md)（`#108`：`Q1=A / Q2=A / Q3=A`，114/114 无头 Chrome CDP 验证 0 溢出/0 报错）
> - 总定稿与双构建体系融合裁决：[#106 统一插件实施规格、双构建体系融合与零冲突切片总定稿](https://github.com/mm-zcx/Orca-plugin/issues/106)（`Q1=C / Q2=A / Q3=A / Q4=A`）
> - 共享领域词汇表：根目录 [GLOSSARY.md](../../GLOSSARY.md)

---

## 0. 系统边界、不可违背红线与跨文档一致性审计

### 0.1 产品定位与核心目标

**Orca FlowDeck** 是面向 Orca 原生生态的统一工程工作台与需求驱动多 Agent 编排插件，围绕「**在需求里提需求 → 系统确定性自动分配解决**」主工作流，将工单/地图/技能工作台与三轨智能路由、4 跳备用链、跨工作区并发溢出分流、双粒度冷却熔断及角色名录融合于单一插件与单一持久化 Worker 中，核心量化收益（经 `#110` / `ADR-0010` 实测验证）：

- **常驻上下文降本**：MCP 工具面由 `16` 工具（`22,300 c / 8,028 tok [分段]`）收敛至 `11` 工具（`smartRouting=true`：`8,611 c / 2,583 tok`，**`-67.8%`**）与 `10` 工具（`smartRouting=false`：`7,720 c / 2,324 tok`，**`-71.1%`**，**0 路由 Token**）；退役 `/team-router` 与 `/team-role`（省 `206 tok` 常驻 + `3,358 tok` 按需）。
- **编排启动降本提速**：5 票 3 波次 Map 由「Coordinator 调 TAR MCP 多轮规划」切换为「Worker Node 代码确定性预计算」，领队启动载荷由 `34,879 c / 9,885 tok` 降至 `4,992 c / 1,377 tok`（**`-86.1%`**），消除 `2–3` 轮 LLM↔MCP 空转往返；首轮输入总计从 `20,756 tok` 降至 `4,540 tok`（**`-78.1%`**）。
- **零 React 极速窄栏面板（`#106 Q1=C`）**：整套面板采用零框架依赖的轻量 `h()` TSX DOM 运行时，`panel/app.js` 体积上限由 `2.5 MiB` 骤降至 **`<= 768 KiB`**（>3.2× 瘦身），彻底消灭双前端栈维护成本。

### 0.2 明确非目标（Out of Scope for v1.0）

1. **不含 `SkillLens / SkillOpt`**：已在 TAR v0.5 剥离，留给未来独立插件（本规格 §8.2 仅预留整洁的只读观测文件边界）。
2. **严禁自研非 Orca 调度器或伪造 `--from`**：所有多 Worker 并发、依赖解锁、邮箱通信、3 次 `circuit_broken` 与 Decision Gate 均 100% 依托 Orca 原生 `orchestration`。
3. **不向下兼容 Orca `<1.4.314`**：统一基线为 Orca `>=1.4.314`（`1.4.315` 实测通过）。
4. **不引入 React / ReactDOM / Vite**：前端面板统一使用自研零依赖 `h()` DOM 运行时 + 单链 `esbuild` 经典 IIFE 打包。
5. **过渡期内不修改或删除两旧插件目录**：`plugins/mattpocock-deck`、`packages/mattpocock-deck` 与 `plugins/team-agent-router` 在首个稳定周期内保持冻结零改动（`#106 Q2=A` + `ADR-0008 Q5=A`）。

### 0.3 七条不可违背的 Orca `>=1.4.314 / 1.4.315` 宿主红线

1. **单一 `node:child_process` 边界**：全插件（除 MCP stdio 启动与测试桩外）只有 `plugins/flowdeck/src/orca-compat/` 允许导入 `node:child_process`，由静态审计测试强制阻断越界调用。
2. **剥离 6 项 `ORCA_*` 环境变量 + 强制 `--environment local`**：子进程一律剥离 `ORCA_AGENT_SESSION_ID`、`ORCA_AGENT_SESSION_SPAWN_TOKEN`、`ORCA_TERMINAL_HANDLE`、`ORCA_STRUCTURED_SESSION`、`ORCA_ENVIRONMENT`、`ORCA_PAIRING_CODE`，本机命令显式附 `--environment local` 并固定 `{ shell: false }`。
3. **零 `--from` 伪造**：Worker 永不代调 `run-create`、`task-create`、`worker-start`、`send`、`gate-resolve`、`deny`；所有写编排命令均由真实 Coordinator Chat/Terminal 亲自执行。
4. **零 WSL 唤醒 & 禁止 `history:read`**：永不声明 `history:read`，永不调用 `agent.listSessions`，永不对 `wsl:` / `relayed-wsl:` 执行 `agent installed` / `agent models` / 本地扫描；仅用内存态 `orca agent list --json` 并透传 `omittedHostIds`。
5. **5 级宿主分类 + 补齐 `relayed-wsl:` Fail-Closed**：按 `local` → `^relayed-wsl:` → `^wsl(?::|$)` → `paired-server` → `ssh` 顺序判定；`relayed-wsl:` / `wsl` / `ssh` 严格 fail-closed 拒单，绝不误归为 `ssh` 或降级扫描本机。
6. **`uncertain` 硬停 & 跨 Agent `failure_count >= 3` 硬门控**：凡 `outcome_unknown`、`agent_session_operation_unknown`/`expired`、`worktreeCreateOutcome: "unknown"`、`starting`、`unverifiable`、`replayed === true`、`providerRetrying`、`modelWait` 或带 `hasLaunchHandle`/`hasResidualResources` 的失败回执，一律硬停禁重禁冷；Orca 跨 Agent `failure_count >= 3`（`circuit_broken`）与备用链耗尽必须硬切人工 Decision Gate，严禁新建替代 Task 绕过或切往未配置随机 Agent。
7. **零权限增量与只观测 Hook 纪律**：严格维持 `<= 8` Capabilities、`4` Events、`1` 只观测 Hook（`agent.tool.after`，`onError: "pass"`，同步执行 `< 5 ms`、0 宿主/磁盘/面板同步调用，永不注册 `agent.prompt.before`）。

### 0.4 跨文档一致性审计收口记录（`#106 Q4=A`）

本总规格书与已签字上游产物已完成逐项交叉核对并同步落盘行内勘误，达成 **100% 零矛盾**：

| 审计项 | 上游原状 | 收口后统一规范 | 同步文件 |
| --- | --- | --- | --- |
| **MCP 工具命名** | `ADR-0009` 仍含旧 `deck_context`/`deck_issue_get`/`deck_issue_report` 与占位符 `#109 冷却入口 / routing_health` | 全面统一为 `ADR-0010 Q2=A` 锁定命名：`flowdeck_context`、`flowdeck_issue_*`、`flowdeck_map_*`、`flowdeck_work_route`、`flowdeck_routing(action="health" \| "cooldown_set" \| "cooldown_clear")`（Hook 同时兼容归一化旧 `deck_*`） | `ADR-0009`、本规格 §5 |
| **Role Persona 体积上限** | `ADR-0009` §2.2 标为 provisional `3,072 B` | 正式锁定为 `ADR-0010 Q5=A` 常量 `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072`（位于 `SPEC_FILE_MAX_BYTES = 12,288` 之内） | `ADR-0009`、本规格 §5.4 |
| **状态栏 P0 优先级** | `ADR-0008` §1.4 将 Gate 与 Cooldown 并列为 P0 | 明确对齐 `ADR-0009 Q5=A` 决胜序：`P0a (Pending Gate) > P0b (Active Cooldown)`，并存时 tooltip 并列计数 | `ADR-0008`、本规格 §4.4 |
| **`smartRouting=false` MCP 行为** | `ADR-0008` §2.3 仅提调用期拒绝 | 升级对齐 `ADR-0010 Q3=A` 三层门控（`tools/list` 启动态同步裁剪至 10 工具/0 路由 Token + `listChanged` + 陈旧/单仓调用结构化拒绝） | `ADR-0008`、本规格 §5.2 |
| **`ui-prefs.json` 迁移键全量** | `ADR-0008` §4.2 仅列 `dispatch:ws` 与 `skill-lang` | 补齐实际源码 `pref-keys.ts` 中 `matt-deck:onboarding:proj:*`、`matt-deck:onboarding:ws:*` 与 `matt-deck:locale`，防迁移丢失引导与语言偏好 | `ADR-0008`、本规格 §7.2 |
| **面板运行时与语言栈** | `ADR-0008` §1.2 原注释为 React TSX | 对齐 `#106 Q1=C` 锁定为零 React 依赖的轻量 `h()` TSX DOM 运行时 + 全仓严格 TypeScript（去 `allowJs`） | `ADR-0008`、本规格 §1 & §6 |
| **领域词汇表增量** | `ADR-0010` 附录 A 4 词条待合入；`Skill Overlay` 仍写 `TAR-owned` | 已合入 `GLOSSARY.md`（`Context and token governance` 分组）并轻修 `Skill Overlay` 措辞 | `GLOSSARY.md` |
| **交互原型命名增量** | `docs/prototype/unified-narrow-pane/` 早于 `#109` 定稿 | 生产实现（`S7`）严格沿用原型 114 格验证通过的 IA/样式/交互，同时工具名与 RPC 全部采用 `flowdeck_*` / `flowdeck.*` 锁定命名 | 本规格 §6 |

---

## 1. 统一插件身份、Manifest 契约与双构建体系融合（`Q1=C`, `Q2=A`）

### 1.1 规范标识与 Manifest 精确计数（`plugins/flowdeck/orca-plugin.json`）

| 维度 | 锁定契约值 |
| --- | --- |
| `manifestVersion` / `pluginApi` / `execution` | `2` / `1` / `"trusted-worker"` |
| `id` / `name` / `version` | `"flowdeck"` / `"Orca FlowDeck"` / **`"1.0.0"`**（`#106 Q2=A`） |
| `engines.orca` | `">=1.4.314"` |
| `main` | `"src/worker.ts"` |
| `capabilities`（**精确 8 项**） | `workspace:read`, `workspace:write`, `workspace:create`, `agent:read`, `agent:launch`, `terminal:send`, `settings:own`, `notifications:show`（硬禁 `history:read`、`storage:own`、`terminal:read`、`secrets:own`、`automation:*`） |
| `contributes.events`（**精确 4 项**） | `workspace.changed`, `workspace.created`, `workspace.removed`, `agent.status.changed` |
| `contributes.hooks`（**精确 1 项**） | `[{ "event": "agent.tool.after", "onError": "pass" }]`（严禁 `agent.prompt.before`） |
| `contributes.panels`（**精确 1 项**） | `[{ "id": "flowdeck", "title": "FlowDeck", "icon": "layers", "entry": "panel/index.html", "ui": "html", "whenHidden": "keep" }]` |
| `contributes.statusBarItems`（**精确 2 项**） | 右对齐：`flowdeck-work`（command: `flowdeck.open-status-target`）+ `flowdeck-env`（command: `flowdeck.refresh-status`） |
| `contributes.commands`（**精确 8 项，全带 `when: "workspace"`**） | `flowdeck.open-status-target`, `flowdeck.new-demand`, `flowdeck.refresh-status`, `flowdeck.focus-active-ticket`, `flowdeck.run-skill`, `flowdeck.run-checks`, `flowdeck.sync-skills`, `flowdeck.reload-roster` |
| `contributes.settings`（**精确 4 项宿主基础设施键**） | `dataDir` (`""`, placeholder `"~/.orca/flowdeck"`), `notificationsEnabled` (`true`), `dispatchAutoFocus` (`true`), `deliveryAutoEnter` (`true`) |
| `contributes.mcpServers`（**精确 1 项**） | `name: "flowdeck"`；`node -e` 启动器按 `ORCA_FLOWDECK_DATA_DIR` → `~/.orca/flowdeck/data-dir.json` → `~/.orca/flowdeck/` 解析目录并调用 `mcp-server.mjs` 的 `runThinMcpCli(['--plugin-root', d, '--data-dir', d])`（同时认 `ORCA_FLOWDECK_REAL_HOME`） |

### 1.2 统一仓库目录结构（开发包 + 自包含安装插件双目录边界）

为保证 `orca plugin inspect plugins/flowdeck` 产出的 `contentHash` 精简确定、不含构建工具或开发依赖，同时支持完整的源码生成、契约校验与无头浏览器测试，采用锁定双目录结构：

```text
mm-zcx/Orca-plugin/
├── package.json                        # 根脚本主线指向 flowdeck，保留 *:legacy 别名
├── orca-catalog.json                   # 新增 mm-zcx.flowdeck (1.0.0)；双旧条目加 [Deprecated] 前缀冻结
├── GLOSSARY.md                         # 统一领域词汇表
├── scripts/validate-all.mjs            # 校验 catalog + plugins/* manifests
├── packages/flowdeck/                  # 【开发工作区：不进入插件安装 contentHash，零 React/Vite】
│   ├── package.json                    # 仅依赖 @modelcontextprotocol/sdk, dsh-log, yaml, zod; devDeps: esbuild, typescript, @types/node
│   ├── skills-source.json              # 27 项中英双语技能 SHA-256 真源清单
│   ├── config/                         # YAML 真源（timeouts/intervals/ttl/languages/copy/prompts）
│   ├── scripts/
│   │   ├── build.mjs                   # 统一单链 esbuild 入口 (--target core,mcp,panel / --all)
│   │   ├── build-panel.mjs             # 轻量 h() TSX 经典 IIFE 面板打包 + 合并门禁
│   │   ├── gen-config.mjs              # YAML -> TS 时间/格式/词表/提示词生成器 (--check)
│   │   ├── gen-contract.mjs            # API 契约 -> flowdeck-contract.d.ts + protocol.ts (--check)
│   │   ├── skills-manifest.mjs         # 27 项双语技能树 --verify / --import / --rehash
│   │   ├── inspect-gate.mjs            # orca plugin inspect 体积与文件数门禁
│   │   ├── ts-hook.mts                 # Node 24 原生 TS 测试钩子
│   │   └── lib/                        # gates.mjs, web-bundle.mts, copy/prompt/time/md-format 生成器
│   ├── src/
│   │   ├── shared/                     # 前后端/Worker 共享纯类型、config schema、pref-keys、token-budgets.ts、api-contract/
│   │   ├── engine/                     # 4 后端 Issue Tracker、Map V2、WorkRoute 账本核心、IPC Server
│   │   ├── mcp/                        # 11/10 工具 flowdeck_* 薄 MCP 代理源码（含启动态 sync 裁剪）
│   │   └── panel/                      # 零 React 轻量 h() TSX 窄侧栏面板源码（ui-runtime.ts, store.ts, rpc/, components/, views/, styles/）
│   └── tests/                          # 面板 VNode/DOM 单测、Token/MCP/脚本门禁、无头 Chrome CDP 114 格验收
├── plugins/flowdeck/                   # 【自包含可安装 Orca 插件：`orca-catalog.json` source.path】
│   ├── orca-plugin.json                # v2 Manifest (version 1.0.0)
│   ├── package.json                    # version 1.0.0, type: module
│   ├── tsconfig.json                   # 严格 TS（严禁 allowJs: true）
│   ├── src/
│   │   ├── worker.ts                   # 唯一持久化 Trusted Worker 入口
│   │   ├── flowdeck-contract.d.ts      # gen-contract.mjs 生成（SHA-256 锚定）
│   │   ├── protocol.ts                 # gen-contract.mjs 生成（唯一 PluginRequests / PluginPanelEvents）
│   │   ├── orca-types.ts               # FlowDeck 扩展 RPC/事件/路由/容灾类型定义
│   │   ├── orca-compat/                # ★ 全仓唯一允许 import node:child_process 的 5 模块兼容层
│   │   │   ├── cli-transport.ts
│   │   │   ├── catalog-and-concurrency.ts
│   │   │   ├── session-actions.ts
│   │   │   ├── orchestration-observer.ts
│   │   │   └── orchestration-templates.ts
│   │   ├── routing/                    # ★ 全严格 TS 智能路由与 0-Token 预计算纯核（去 allowJs）
│   │   │   ├── config-store.ts         # <dataDir>/config.json v1 读写、校验与 5 级解析
│   │   │   ├── classifier.ts           # 0-Token 3 级分轨 + Q1=B 无门槛 BM25F Top-1 角色匹配
│   │   │   ├── fallback-router.ts      # 三层 4 跳备用链编译、跨跳保真与 auto_recommend
│   │   │   ├── failover-classifier.ts  # 唯一共享 classifyFailureForCooldown() 纯分类器
│   │   │   ├── cooldown-store.ts       # 双粒度冷却持久化 (0600)、阶梯退避、幂等去重与自愈
│   │   │   ├── concurrency-tracker.ts  # 跨工作区活跃水位与同波 deep>balanced>execution 扣减/溢出
│   │   │   ├── dag-planner.ts          # Kahn 拓扑分层、环检测、写冲突矩阵与合成串行边
│   │   │   ├── workspace-manifest.ts   # 只读工作区清单 (<=80 文件 / 2 KiB, .gitignore 安全)
│   │   │   ├── roster-index.ts         # 分层 Role Roster 索引与 CJK/BM25F 检索
│   │   │   ├── prompt-registry.ts      # 外部角色包导入/快照/链接管理
│   │   │   ├── brief-builder.ts        # 离线 specs/<key>.md (FLOWDECK-META v3)、plan.json v3、coordinator-pack.md 编译与截断
│   │   │   └── demand-planner.ts       # 7 阶段 0-Token 预计算总入口与 Path A/B 决策
│   │   ├── migration/                  # 双旧插件零损迁移、共存防撞检测、异构技能清单合并与 AGENTS.md 规则块
│   │   │   ├── legacy-migrator.ts
│   │   │   ├── coexistence-guard.ts
│   │   │   ├── skill-projection.ts     # ~/.agents/skills/.flowdeck-skills.json 统一投影 + 退役技能哈希清理
│   │   │   └── rules-opt-in.ts         # <!-- flowdeck:rules:start v1 --> 生成/迁移/清理
│   │   ├── core-facade.ts              # 加载 bundle/core.mjs
│   │   ├── data-dir.ts                 # dataDir 与 data-dir.json 指针同步
│   │   ├── delivery.ts                 # Path B 派发与故障转移状态机（含 Q2=A WT 避撞）
│   │   ├── worktree.ts                 # Ticket Worktree 建仓与 --reference 挂接
│   │   ├── orchestration.ts            # Path A 编排发起（含 Q4=A 领队容灾）、观测与转向
│   │   ├── work-route-runtime.ts       # 5 源 WorkRoute 融合、M7 只观测 Hook (<5ms) 与 agent.resume
│   │   ├── passive-cooldown-probe.ts   # 6 门控被动 Structured Chat 冷却探针
│   │   ├── notifications.ts            # 唯一 NotificationController (30s/key, 60s<=3)
│   │   ├── status-bar.ts               # flowdeck-work (P0a>P0b>P1>P2>P3) + flowdeck-env
│   │   ├── navigation-intent.ts        # 15s TTL / 300ms ACK 导航意图控制器
│   │   ├── onboarding.ts               # 渐进式引导卡 + 迁移后 1 步设置确认
│   │   ├── rpc-router.ts               # 统一 flowdeck.* RPC 路由与分片传输
│   │   ├── flowdeck-log.ts             # 精简结构化事件流 (2 MiB x 3 轮转)
│   │   └── __tests__/                  # orca plugin test 沙箱单测、release-audit、legacy-coexistence-migration、A1-A10
│   ├── bundle/                         # 构建产物：core.mjs (<=3.5 MiB), mcp-server.mjs (<=350 KiB)
│   ├── panel/                          # 构建产物：index.html (<=6 KiB), app.js (<=768 KiB), app.css (<=120 KiB)
│   ├── skills/                         # 27 项英文捆绑技能（与 upstream mattpocock/skills 1:1 零漂移）
│   ├── skills-zh/                      # 27 项中文捆绑技能
│   └── prompts/default/                # 7 份内置兜底 Role Personas (architect/debugger/implementer/researcher/reviewer/tester/writer)
├── packages/mattpocock-deck/           # [冻结保留一个稳定周期，零改动]
├── plugins/mattpocock-deck/            # [冻结保留一个稳定周期，零改动]
└── plugins/team-agent-router/          # [冻结保留一个稳定周期，零改动]
```

### 1.3 双构建体系融合方案（单链 `esbuild` + 全严格 TS + 零 React，无 Vite）

经一手源码核查，旧 `mattpocock-deck` 与 `team-agent-router` **实际均已采用 `esbuild`**（仓库中并不存在 Vite），二者真正差异在于前端运行时（React 19 vs 轻量 `h()` DOM 运行时）与代码生成/契约门禁的完整度。按维护者 **`Q1=C`** 拍板，融合后的唯一构建体系具备以下 5 条硬规则：

1. **彻底移除 React 依赖，零框架构建**：`packages/flowdeck/package.json` 不再声明 `react`、`react-dom`、`@types/react`、`@types/react-dom`；`build-panel.mjs` 使用 `esbuild` 的 `jsx: 'transform'`, `jsxFactory: 'h'`, `jsxFragment: 'Fragment'`, `format: 'iife'`, `platform: 'browser'`, `target: ['es2020', 'chrome114']`, `splitting: false`，产物为自包含经典脚本（兼容 Orca 隔离 HTML iframe）。
2. **全仓严格 TypeScript（去 `allowJs`）**：`plugins/flowdeck/tsconfig.json` 继承 `./.orca/types/tsconfig.json` 并启用 `strict: true`、`noEmit: true`，**禁用 `allowJs`**；所有从 TAR 迁移的纯核模块统一改写为 `.ts` 并共享 `packages/flowdeck/src/shared/` 的类型与常量。
3. **单一配置与契约生成链**：
   - `gen-config.mjs`：由 YAML 生成时间参数、Markdown 格式映射、双语词表与提示词模板（`--check` 零漂移门禁）。
   - `gen-contract.mjs`：从单一契约真源 `packages/flowdeck/src/shared/api-contract/index.ts` 发出 `plugins/flowdeck/src/flowdeck-contract.d.ts` 与 `plugins/flowdeck/src/protocol.ts`（统一声明 `flowdeck.*` 全部引擎 + 路由 + 编排 + 迁移 + 分片 RPC 与 `flowdeck.*` 面板事件，附 SHA-256 源码指纹校验）。
4. **单入口三目标构建 + 合并静态门禁（`packages/flowdeck/scripts/build.mjs`）**：

| 目标 | 入口 | 产物 | 体积硬限 | 必过门禁 |
| --- | --- | --- | ---: | --- |
| `core` | `packages/flowdeck/src/engine/index.ts` | `plugins/flowdeck/bundle/core.mjs` | **`<= 3.5 MiB`** (`3,670,016 B`) | `node --check`、esbuild metafile 必出导出表、禁 `sidecar_sdk`/信号处理/`@modelcontextprotocol/ext-apps`、禁遗留字面量 |
| `mcp` | `packages/flowdeck/src/mcp/server.ts` | `plugins/flowdeck/bundle/mcp-server.mjs` | **`<= 350 KiB`** (`358,400 B`) | `node --check`、minified ESM、静态内联 10+1 工具 schema JSON、`runThinMcpCli`/`createThinMcpServer` 导出检查、禁遗留字面量 |
| `panel` | `packages/flowdeck/src/panel/main.tsx` | `plugins/flowdeck/panel/{index.html,app.js,app.css}` | `app.js` **`<= 768 KiB`** (`786,432 B`)<br>`app.css` **`<= 120 KiB`** (`122,880 B`)<br>`index.html` **`<= 6 KiB`** (`6,144 B`) | `node --check`、经典 IIFE 自包含（无顶层 ESM/动态 `import()`/`/preload.js`/`type=module`/`/assets/chunks/`）、**合并 TAR 宿主门禁**（必含 6 项核心 `--orca-*` CSS 变量、禁外部 CDN URL、禁硬编码明暗背景十六进制色、禁 `approvalToken`/`Team: ON|OFF`）、禁 `T1–T4` 可见传输代号、禁 `▶/▾/▸/■` 字形、零 `react`/`react-dom` 打包残留 |

5. **插件整包检验门禁（`packages/flowdeck/scripts/inspect-gate.mjs`）**：
   - 运行 `orca plugin inspect plugins/flowdeck --json`，强制：`valid === true`、`errors.length === 0`、`fileCount <= 320`、`totalBytes <= 8,388,608 B`（`8 MiB`，较旧 Deck `10 MiB` 下降 `20%`）、`skills/ + skills-zh/` 常规文件 `<= 200` 且 `<= 2,097,152 B`（零软链）。

### 1.4 根 `package.json` 脚本切换与旧测试清理计划（`#106 Q2=A`）

1. **两旧插件完全冻结不动**：过渡期内不修改 `plugins/mattpocock-deck/src/__tests__/{release-audit.test.ts,coexistence.test.ts}` 或旧插件源码（避免破坏已发布基线）。
2. **新建 FlowDeck 专属审计与共存迁移测试（`plugins/flowdeck/src/__tests__/`）**：
   - `release-audit.test.ts`：校验 FlowDeck `1.0.0` Manifest 精确计数（8 权限 / 4 事件 / 1 只观测 Hook / 4 宿主设置 / 8 命令 / 2 状态栏 / 1 面板 / 1 MCP）、每项已声明权限活跃调用点审计（零闲置/零越权）、`orca-compat/` 唯一 `node:child_process` 静态门禁、零 `localStorage`/`node:*` 面板禁令、零旧插件代码引用与 `T1–T4`/禁用字形扫描。
   - `legacy-coexistence-migration.test.ts`：取代过时的旧 `coexistence.test.ts`（其仍断言已废弃的 TAR v0.3 `agent.prompt.before`），专门测试：FlowDeck 与冻结版 Deck/TAR 同宿主共存时的非阻断横幅、零命名空间冲突、技能写锁防撞、以及双旧插件全量资产（含自定义 `data-dir.json` 指针）零损幂等迁移。
   - `mcp-budget.test.ts`、`smart-routing-zero-token.test.ts`、`brief-budget.test.ts`、`retired-skills.test.ts`：`ADR-0010` §4.4 强制 4 份 CI 预算门禁。
3. **根 `package.json` 主线切向 FlowDeck**：
   - 主线命令：`npm run build`（`build.mjs --all`）、`npm run build:core|mcp|panel`、`npm run gen:config`、`npm run gen:contract`、`npm run skills:verify`、`npm run test`（`orca plugin test plugins/flowdeck` + `packages/flowdeck/tests/*.test.mts` + 脚本门禁）、`npm run check`（`orca plugin check plugins/flowdeck`）、`npm run inspect`（`inspect-gate.mjs`）、`npm run validate`（`validate-all.mjs`）。
   - 过渡兼容别名：`test:legacy:deck`、`test:legacy:tar`、`build:legacy:deck`、`build:legacy:tar`（待一个稳定周期归档两旧插件目录时统一删除）。

---

## 2. 单开关模块化、统一单头配置与 5 级解析优先级（`ADR-0008`）

### 2.1 单总开关 `modules.smartRouting`（默认 `true`，无损退化）

- 唯一主开关位于 `<dataDir>/config.json`：`modules.smartRouting: boolean`（默认 `true`），同时控制三轨自动路由、4 跳备用链、跨工作区并发溢出分流、双粒度冷却熔断与 Role Roster；允许单工作区在 `ui-prefs.json` 中通过 `smartRouting?: boolean` 独立关闭（如 SSH 或纯单 Agent 仓）。
- **开启且未配置时的零打扰静默基线**：新装或纯 Deck 迁移用户未配备用链/并发上限/角色包时，不弹阻断式设置向导，静默按本机默认 Agent 运行，提供一键「智能推荐三轨（`auto_recommend`）」按需填充。
- **关闭（`false`）时的完全纯净退化与无损保证**：
  - 彻底关闭并发水位轮询与 6 门控被动冷却探针（零路由开销，盘上 `cooldowns.json` 与 `routing`/`prompts` 配置原样保留不删）；
  - MCP `tools/list` 启动态仅暴露 `10` 个核心工单/地图工具（0 路由 Token）；`AGENTS.md` 与简报零路由词条；
  - 面板隐藏全部路由/冷却/水位/角色名录入口，「环境与设置」收拢为精确 `3` 分区（`环境 | 技能 | 设置`）；`flowdeck-work` 静默忽略冷却分支。

### 2.2 四层存储分工与 `<dataDir>/config.json` v1

| 层级 | 文件 / 宿主存储 | 职责边界（零重叠键） |
| --- | --- | --- |
| **宿主基础设施设置** | `orca.settings`（精确 4 键） | `dataDir`, `notificationsEnabled`, `dispatchAutoFocus`, `deliveryAutoEnter`（严禁存任何 Agent/Model/Effort/Surface/Isolation 派发键） |
| **统一配置真源** | `<dataDir>/config.json`（`version: 1`, `0600` 原子写） | `modules.smartRouting`, 全局 `dispatch`（`agent`, `model`, `effort`, `launchSurface`, `deliveryMode`, `workspaceIsolation`）, `routing`（`autoInitialized`, `tracks.{deep,balanced,execution}`, `divisions`, `agents`, `agentPolicies`, `concurrency.{overflowPolicy,countWaitingAsActive}`）, `prompts.{fallbackMode,sources}` |
| **工作区派发预设** | `<dataDir>/ui-prefs.json`（键 `flowdeck:ws:<wsHash16>`，LRU-64） | 单仓覆写：`smartRouting?`, `agent?`, `model?`, `effort?`, `launchSurface?`, `deliveryMode?`, `workspaceIsolation?`, `autoFocus?`, `baseBranch?`, `updatedAt` |
| **运行态私有状态** | `<dataDir>/{cooldowns.json, work-route/*.jsonl, plans/, home/, migration-state.json, logs/flowdeck.ndjson}` | 双粒度冷却、v4 WorkRoute 账本、7 天/200 份 TTL 预计算计划、引擎沙箱 Home、幂等迁移锚点、精简事件日志 |

### 2.3 五级确定性解析优先级（Path A 与 Path B 共用）

1. **Level 1 — One-off / Confirm Dispatch**：本次动作人工显式选择（Confirm Dispatch 附 `bypassAutoFailover: true`），永不回写配置。
2. **Level 2 — Workspace Dispatch Preset（`ui-prefs.json`）**：若 `workspacePreset.smartRouting === false` 则本仓跳过 Level 3；单票 Path B 中若本仓显式锁定 `agent` 则直接生效（多票自动编排不锁死单 Agent）。
3. **Level 3 — Smart Routing Effective Hop（仅当生效 `smartRouting === true`）**：按 `Hop 0 Primary → Role Override → Track → Agent Policy`（BFS 防环深度 ≤3，按 `${agent}::${model}::${effort}` 去重，上限 4 跳）编译备用链，叠加实时并发扣减、双粒度冷却跳过与跨跳 Surface 保真；轨道字段为 `"inherit"` 时透传 Level 4。
4. **Level 4 — Global Dispatch Default（`config.json` `dispatch`）**：纯工单模式主路径与 `"inherit"` 兜底。
5. **Level 5 — Machine Fallback**：本机 `orca agent installed --json` 中首个 `default: true` 项，否则 `'claude'`；`model: ''`, `effort: ''`, `launchSurface: 'auto'`, `deliveryMode: 'auto'`, `workspaceIsolation: 'current'`。

---

## 3. 单一 Orca 编排兼容层规格（`plugins/flowdeck/src/orca-compat/`，`ADR-0009`）

### 3.1 五模块职责与接口边界

| 模块 | 核心职责 | 关键导出契约 |
| --- | --- | --- |
| **`cli-transport.ts`** | CLI 二进制发现（`ORCA_CLI_COMMAND`→`ORCA_DEV_REPO_ROOT`→`PATH`→内置绝对路径 + `X_OK` + 10 min TTL 缓存 + `ENOENT` 失效）、UTF-8 字节上限（POSIX `65,536 B` / Win `16,384 B`，超限原子落盘 `0600` 改发短指引）、`.cmd` `CMD_UNSAFE_RE` 护栏 + 强制 `shell: false`、剥离 6 项 `ORCA_*` 环境变量 + `--environment local`、分级超时（查 `8s`/模型&读 `15s`/启动 `30s`/建仓 `120s`）与 `8 MiB` `maxBuffer`、展示层 stderr 脱敏 (`sanitizeCliErrorText`)、5 级宿主分类与 Runtime Capabilities 探测 | `resolveOrcaCliPath`, `invalidateOrcaCliCache`, `checkCliTextGuard`, `runOrcaCliJson`, `sanitizeCliErrorText`, `classifyEnvironmentCapability`, `probeRuntimeCapabilities` |
| **`catalog-and-concurrency.ts`** | Agent/模型目录缓存（5 min TTL + 单飞合流 + `--worktree` 拒单回退宿主全局 + 过滤 `claude-agent-teams`）与跨工作区活跃并发快照（`<= 2s` 单飞缓存：`agent list` 本机 `working` + `worker-list --terminal-state active --full` 仅补盲 `starting`，按 `structured:<orcaSessionId>`/`paneKey` 精确去重，透传 `omittedHostIds`） | `getAgentCatalog`, `invalidateAgentCatalog`, `getConcurrencySnapshot`, `invalidateConcurrencySnapshot` |
| **`session-actions.ts`** | Path B 本机受控启动/建仓、Chat/Terminal 续写、Chat 命名（best-effort ≤48 字）、`reference add/list`、`worktree ps`、`vm env doctor`、双故障分类器（保留 `errorClass`, `effectsApplied`, `replayed`, `worktreeCreateOutcome`, `hasLaunchHandle`, `hasResidualResources`） | `launchAgent`, `createWorktree`, `sendChatMessage`, `sendTerminalPrompt`, `renameChatTab`, `attachReference`, `listWorktreePs`, `runVmEnvDoctor`, `classifyOrcaDispatchFailure`, `classifyPathBPreLaunchFailure` |
| **`orchestration-observer.ts`** | Path A 严格只读编排观测与无 `--from` 安全停机/回收 | `listRuns`, `showRun`, `listTasks`, `listWorkers`, `listGates`, `readWorker`, `readStructuredAgentSession`, `getBrief`, `stopWorker`, `releaseWorker` |
| **`orchestration-templates.ts`** | 纯函数零副作用命令编译器（含跨跳保真评估与 `--retry-of` 复用/重建模板） | `evaluateRouteFidelity`, `buildRunCreateCommand`, `buildTaskCreateCommand`, `buildWorkerStartCommand`, `buildRetryCommand`, `buildRetryRecreateWorktreeCommand` |

### 3.2 五级宿主分类（修补 Orca `1.4.315` `relayed-wsl:` 漂移）与跨跳保真

- **5 级宿主判定（按优先顺序首次命中即定）**：
  1. 空 / `'local'` → **`local`**（允许 Path B、本地探测、`new-child` Git worktree）；
  2. **`/^relayed-wsl:/i`** → **`relayed-wsl`**（Path B 硬禁、Path A `--on` 硬禁、`new-child` 禁用、零 WSL 唤醒）；
  3. `/^wsl(?::|$)/i` → **`wsl`**（同上全部硬禁、零 WSL 唤醒）；
  4. `/^(?:paired|server|env|environment|orca-server):/i` → **`paired-server`**（Path B 硬禁 `Q4=B`；Path A 仅允许 `--on <server>` + 远端 `--repo id:<repoId>`，禁 `--worktree current`，远端重试剥 `--model`/`--effort`）；
  5. 其余非空 `hostId` → **`ssh`**（Path B & Path A `--on` & `new-child` 全部硬禁，绝不降级扫本机）。
- **跨跳 Surface 保真（`evaluateRouteFidelity`，每跳独立执行）**：
  - `dsh`：Path A（首次与 `--retry-of`）主动剥 `--model`/`--effort`；Path B 保真并强制 `--surface chat`。
  - `opencode`/`opencode2`：`createsWorktree === true`（首次 `new-child` 或 `worker_workspace_gone` 重建）剥 `--model`/`--effort`；Path A `--retry-of` 复用既有工作树（`createsWorktree === false`）**保留 `--model`/`--effort`**（`#variant` 仍剥 `--effort`）。
  - `claude`（`chatEfforts`）：Path A 降档至终端安全 `efforts[]` 最高值；Path B 保留 `chatEffort` 并强制 `--surface chat`。
  - `antigravity`：`effortsKnown === false` 时剥 `--effort`；`pi`/`omp` 校验目录后按需剥离；`zcode` / `supportsModel: false` 剥 `--model`/`--effort`。
- **Runtime Capabilities 探测（`probeRuntimeCapabilities`）**：10 min TTL 单飞调用 `orca status --json`（超时 `8s`），瞬时失败按 `>=1.4.314` 基线 **fail-open** 并记 1 条诊断告警；显式检出 `<1.4.314` 时在环境检查页给出升级横幅。

---

## 4. 需求自动分配、Worker 确定性预计算与单 Worker 运行时自愈（`ADR-0009`）

### 4.1 0-Token 三级分轨与无门槛最高分角色匹配（`Q1=B`）

当生效 `smartRouting === true` 时，完全在 Worker Node 代码内确定性完成（`0` LLM Token）：

1. **三级分轨（`deep` / `balanced` / `execution`）**：
   - **Tier 1（标签优先）**：`track:*` 显式标签（兼容 `heavy/carbon`, `standard/neon`, `fast/light/hydrogen`）或规范流程标签（`deep`: `wayfinder:grilling`/`wayfinder:map`/`adr`/`architecture`/`security`/`incident`/`perf-regression`/`diagnosis`；`balanced`: `wayfinder:research`/`wayfinder:prototype`/`spec`/`design`/`review`/`audit`/`triage`/`planning`；`execution`: `wayfinder:impl`/`implementation`/`bug`/`fix`/`test`/`docs`/`chore`/`refactor`/`migration`）；多标签并存按 `deep > balanced > execution` 取高。
   - **Tier 2（标题 + 正文前 1,000 字关键词打分）**：标题权重 `2.0` + 正文前 `1,000` 字权重 `1.0`；平分按 `deep > balanced > execution` 决胜。
   - **Tier 3（上下文默认）**：含 `parentKey` 或非空 `blockedBy`/`deps` 的子实施票 → `execution`；其余独立需求 → `balanced`。
2. **无门槛 Top-1 角色匹配（`Q1=B`）**：不设 `>=0.55` 丢弃门槛：
   - 显式 `roleKey` 参数或 `role:<key>` 标签优先（`explicit`）；
   - 否则在活动 Role Roster 上做 BM25F 打分（标题 2× + 标签 + 正文前 1,000 字），取严格正分最高项（`bm25f_top1`）；
   - `1e-6` 容差内平分按 **轨道对齐 → 层级优先级（`workspace-override > global-override > user-pack > builtin`）→ `roleKey` ASCII 字典序** 三级决胜；
   - 全表 `0` 分时确定性落入轨道映射内置角色（`deep → builtin/architect`, `balanced → builtin/researcher`, `execution → builtin/implementer`，`track_default_fallback`）。

### 4.2 Path B（单票直跑 + 碰撞升格）vs Path A（Coordinator 编排）裁决（`Q2=A`, `Q4=A`）

- **Path B（零领队开销单票直跑）触发条件**：`hostKind === 'local'` **且** 单张独立票（非 `wayfinder:map`、未关子票 `< 2`）**且** 用户未勾选编排/多角色/人工 Gate。
  - **工作区活跃碰撞自动升格 Ticket Worktree（`Q2=A`）**：若当前工作区已有另一 `working` 工单且隔离策略为 `current`，本机 Git 仓自动升格为 `new-child`（分支 `ticket-<key>-<slug>` + 自动 `--reference <url>`）并内联披露；非 Git 目录保持 `current` 并给出非阻断提示。
  - **Path B 容灾状态机**：预检跳过 `unavailable`/`cooled`/`cap_full(spillover)`；Agent 级确定性 `pre-launch` 拒单自动顺延并按需写 `auto_prelaunch` 冷却；工作区级错误中止；`uncertain` 硬停；全满/全冷返回 `requiresConfirmation: true` 严禁盲派；Confirm Dispatch 遵循 `bypassAutoFailover: true`；`hopIndex > 0` 展示面板横幅 + 发 **1** 条节流桌面通知。
- **Path A（Coordinator Chat 驱动 Orca 原生编排）触发条件**：选定工单 `>= 2`、Map 或含 `>= 2` 未关子票的父票、`hostKind === 'paired-server'`、或用户显式请求编排/多角色/Gate。
  - **领队启动自动容灾（`Q4=A`）**：`smartRouting === true` 时 Coordinator Chat 走 **`balanced`** 轨道 4 跳备用链（`surface: 'chat'` 保真 + pre-flight/pre-launch 自动顺延 + `uncertain` 硬停），`hopIndex > 0` 诚实披露（面板横幅 + 1 条节流桌面通知），并记入 `ChatRegistry` + 15 min TTL `pendingLaunches`。

### 4.3 七阶段 0-Token 离线预计算与紧凑 `coordinator-pack.md`（`Q3=A`）

1. **Kahn DAG 拓扑分层 + 环检测**（`1..20` 票，遇环立拒 `cycle_detected`）。
2. **0-Token 分轨与 `Q1=B` 必选角色匹配**。
3. **写冲突矩阵**：同波写目标路径交集 → 本机 Git 仓自动升格 `new-child`（写披露）；非 Git/`ssh`/锁定 `current` 时注入合成串行边 `writeConflictSerializationEdges[]`。
4. **跨波次并发扣减与双粒度冷却过滤**：波内按 `deep > balanced > execution` + 输入序确定性分配；Wave 0 扣除 `liveSnapshot.active + 波内预留`，Wave `k > 0` 按 `cap` 限流；默认 `spillover` 溢出下一健康跳，`serial` 或 `serialized_all_full` 注入 `concurrencySerializationEdges[]`；跳过活跃 `agent:<id>` / `model:<id>:<m>` 冷却项。
5. **只读工作区清单**：仅对只读任务收集 `.gitignore`/软链安全清单，硬上限 `80` 文件 / `2,048 B` / 深度 `5` / `200` 目录（`15s` 缓存，fail-open）。
6. **原子落盘 `<dataDir>/plans/<planId>/`（目录 `0700`、文件 `0600`，纯 7 天 TTL + 200 份上限）**：
   - `specs/<ticketKey>.md`：首行 `[#<key>]` 标题（保 WorkRoute 绑定）、第 2 行 `<!-- FLOWDECK-META: {"v":3,...} -->`（`<= 1,024 B`，解析器兼容历史 `TAR-META v1|v2`）、任务上下文、受 `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B` 约束的角色指令、只读清单与 `flowdeck_context`/`flowdeck_issue_get`/`flowdeck_issue_report`/`worker_done` 护栏。
   - `plan.json`（`schemaVersion: 3`）：完整 4 跳链、`retry-1..3`、冲突/并发边、保真调整记录。
   - `coordinator-pack.md`：头部摘要 + 预编译 `run-create` + 分波次 `task-create --spec-file` / `worker-start` + **仅内联每票 `retry-1`**（`new-child` 非 SSH 额外 1 行 `retry-recreate` 专供 `worker_workspace_gone`）+ **内嵌 650 字 5 步故障转移铁律**（含 `flowdeck_routing(action="cooldown_set"|"health")` 与 `Q3=A` 耗尽/3 次 `circuit_broken` 强制人工 Decision Gate 硬门控）。**领队包内 `0` 字节 Role Persona 正文。**
7. **极简领队启动词（`<= 512 c / 768 B`）**：只给角色声明、绝对路径 `coordinator-pack.md`、波次/票数及反应式唤醒纪律，实现 **`0` 路由 MCP 往返**。

### 4.4 单 Worker 运行时自愈、5 源 WorkRoute、双状态栏与防双弹窗（`Q5=A`）

- **单 `agent.status.changed` 分发器 + 共享缓存**：同一 `<= 2s` 单飞 CLI 快照同时供给 `WorkRoute` 与 `ConcurrencyTracker`；`smartRouting === false` 时跳过并发与冷却探针分支。
- **6 门控被动 Structured Chat 冷却探针**：仅 `outcome === 'failure' && effectiveSmartRouting` → 仅 `hostKind === 'local'` → 仅 `entry.kind === 'chat'`（绝不扫 Terminal PTY 文本）→ `500ms/paneKey` 防抖单飞只读 `readWorker`/`readStructuredAgentSession(limit=5)` → 过唯一共享 `classifyFailureForCooldown()` → 幂等写入 `cooldowns.json`（按 `dispatchId`/`orcaSessionId` 15s 去重）+ 最早到期 `unref()` 定时器 + 刷新 `flowdeck-work` P0b 徽标，**零自动重派、零桌面弹窗**。
- **5 源 WorkRoute 实时控制台**：① v4 JSONL 账本 → ② Host `agents.list`/`agent.status.changed` → ③ 只观测 `agent.tool.after`（M7 `< 5ms` 纯队列，兼容 `flowdeck_*` 与 `deck_*`）→ ④ `ticket-<n>-*` Worktree 命名 → ⑤ 统一 `orca-compat` 快照（`agent list` + `worker-list` + `worktree ps` + `reference list` + `run-list` + `gate-list`），支持 `[#<n>]` 自动归并、T3c Chat 续写、已退出终端 `agent.resume` 恢复、PR/Issue `reference add` 与一键切换 Orca Checks。
- **双状态栏与 `P0a > P0b` 决胜（`Q5=A`）**：
  - `flowdeck-work`：`P0a` 待裁决 Gate（`danger` → `workroute#gates`）> `P0b` 活跃冷却（`warning` → `routing#cooldowns`，`smartRouting=false` 隐藏）> `P1` 阻塞/待输入（`warning` → `workroute#active`）> `P2` 编排中/运行中（`accent` → `workroute#active`）> `P3` 就绪（`neutral` → `board`）。Gate 与冷却并存时 tooltip 并列展示两项计数，Gate 清零即刻瞬降 P0b。
  - `flowdeck-env`：后端健康与技能投影态（点击 `flowdeck.refresh-status`）。
- **唯一 `NotificationController`**：受 `orca.settings.notificationsEnabled` 控制，硬节流 `30s/(kind, key)` 与全局 `60s <= 3` 突发上限；覆盖 8 类显式事件（`orchestration_{completed,failed,gate,waiting,worker_exited}`、`ticket_{blocked(45s),waiting(90s)}`（编排覆盖时静默抑制防双弹）、`routing_failover_switched`（仅 `hopIndex > 0` 发 1 条））；被动冷却探测永不弹桌面通知。

---

## 5. MCP 工具面收敛、零路由 Token 门控、技能治理与硬体积预算（`ADR-0010`）

### 5.1 11 / 10 工具 `flowdeck_*` 规范名空间

| 类别 | 工具名（Server `flowdeck` / `serverInfo.name: "orca-flowdeck"`） | 可见条件 | 实测基线体积 |
| --- | --- | :---: | ---: |
| **10 个核心工单/地图/WorkRoute 工具** | `flowdeck_context`, `flowdeck_issue_get`, `flowdeck_issue_list`, `flowdeck_issue_create`, `flowdeck_issue_patch`, `flowdeck_issue_report`, `flowdeck_map_snapshot`, `flowdeck_map_plan_create`, `flowdeck_map_link`, `flowdeck_work_route` | 始终注册 | `7,720 c` / `2,324 tok (分段)` |
| **1 个条件运行期容灾工具** | `flowdeck_routing`（`action: "health" \| "cooldown_set" \| "cooldown_clear"`；`isWriteCall` 对 `health` 为 `false`，其余为 `true`；`cooldown_set` 必过服务端 `classifyFailureForCooldown`） | **仅 `modules.smartRouting === true`** | `891 c` / `259 tok (分段)` |
| **已永久退役（4 工具）** | `suggest_next_steps`, `tar_plan_team`, `tar_catalog_search`, `tar_prompt_manage` | 永久移除 | `0` |

### 5.2 三层零路由 Token MCP 门控（`modules.smartRouting === false`）

1. **Layer 1（启动态同步裁剪，`<1 ms`，0 IPC）**：`mcp-server.mjs` 在 `tools/list` 时同步读取 `<dataDir>/config.json`；若 `modules.smartRouting === false`，直接省略 `flowdeck_routing`，所有新会话仅获 10 工具与 **0 路由 MCP Token**。
2. **Layer 2（渐进式热通知）**：声明 `capabilities.tools.listChanged: true`，防抖 `500 ms` 监听 `config.json` 翻转时发出 `notifications/tools/list_changed`（监听失败静默降级）。
3. **Layer 3（陈旧会话与单仓关闭结构化拒绝）**：已开旧会话或单仓 `ui-prefs.json` 置 `smartRouting: false` 调用 `flowdeck_routing` 时，零状态写入并返回 `{ ok: false, disabled: true, module: "smartRouting", scope: "global" | "workspace", message }`；面板切换关闭时给出简洁提示「新开启的会话将不再加载路由工具」。

### 5.3 27 项双语技能保留与 `/team-router`、`/team-role` 哈希安全退役

- **保留 27 项上游 `mattpocock/skills`（EN/ZH）**：其中 16 项已带 `disable-model-invocation: true`（模型上下文 `0 tok`），仅 11 项模型可见（`580 tok` EN / `519 tok` ZH），与 `skills-source.json` 1:1 校验零漂移。
- **哈希安全退役 5 项旧技能**：`RETIRED_SKILL_NAMES = ['skillopt-review', 'team-off', 'team-on', 'team-role', 'team-router']`，登记 v0.5.0 LF/CRLF `treeSha256` 哈希（`ADR-0010` §3.2）。**共存护栏**：仅在未检测到旧 `team-agent-router` 仍安装时执行 `team-router`/`team-role` 自动清理；命中哈希即清目录与托管软链，用户手改版原样保留。

### 5.4 六项 CI 强制上下文体积门禁（`packages/flowdeck/src/shared/token-budgets.ts`）

| # | 产物 | 导出常量与硬上限 | 越界截断 / 门禁规则 |
| :---: | --- | --- | --- |
| **1a** | MCP Schemas（`smartRouting=true`, 11 工具） | `MCP_SCHEMA_MAX_CHARS_ON = 10_500`, `MCP_SCHEMA_MAX_SEG_TOKENS_ON = 3_200` | CI 硬阻断（实测 `8,611 c / 2,583 tok`） |
| **1b** | MCP Schemas（`smartRouting=false`, 10 工具） | `MCP_SCHEMA_MAX_CHARS_OFF = 9_500`, `MCP_SCHEMA_MAX_SEG_TOKENS_OFF = 2_900` | CI 硬阻断 + 静态零 `/routing\|cooldown\|fallback\|tar_/i` 断言 |
| **2** | Coordinator 启动提示词 | `COORDINATOR_PROMPT_MAX_CHARS = 512`, `COORDINATOR_PROMPT_MAX_BYTES = 768` | 目标摘要截断至 `<= 120 c`，永不截断 `coordinator-pack.md` 绝对路径 |
| **3** | `coordinator-pack.md` | `min(16_000, 1_500 + 850 * N) chars`（5 票 `<= 5,750 c`） | 3 步确定性裁剪（禁含 Persona 正文；必要时非 Wave-1 `retry-1` 指向 `plan.json`；永不截断命令与 5 步铁律） |
| **4** | 离线 `--spec-file`（`specs/<key>.md`） | `SPEC_FILE_MAX_BYTES = 12_288`（`FLOWDECK-META <= 1,024 B` + `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B` + `READONLY_MANIFEST <= 80 files / 2,048 B` + `SPEC_TICKET_CONTEXT <= 6,144 B`） | 角色按 Markdown 标题边界 UTF-8 安全截断并附 `Full persona: <path>`；工单正文先保护栏与验收，超限按前 65% + 后 25% 中间省略并附 `flowdeck_issue_get(body="full")` 指针 |
| **5** | Path B 单票 Role Brief | `PATH_B_ROLE_BRIEF_MAX_BYTES = 8_192`（复用 `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B`） | 超平台 argv 字节阈时由 `orca-compat` 自动落盘 `0600` 改发短指引 |
| **6** | `AGENTS.md` 显式规则块 | `AGENTS_RULES_MAX_CHARS_ON = 600`, `AGENTS_RULES_MAX_CHARS_OFF = 400` | CI 硬阻断 + `OFF` 模板（`279 c`）零路由关键词静态断言 |

---

## 6. 窄侧栏轻量 `h()` DOM UI 架构与交互规格（`#106 Q1=C` + `#108` 原型定案）

### 6.1 零 React 轻量 `h()` DOM 运行时架构（`packages/flowdeck/src/panel/`）

承接 `plugins/team-agent-router/src/panel-web/ui-runtime.ts` 的零依赖设计并做 4 项面向全功能工作台的定向增强，彻底消除 React 19 体积税（`1.9 MiB → <= 768 KiB`）：

1. **增强型增量 DOM 协调器（`src/panel/ui-runtime.ts`）**：
   - **SVG 命名空间支持**：创建 `<svg>` 及其子标签（`path`, `circle`, `rect`, `line`, `polyline`, `polygon`, `g`）时自动切换 `document.createElementNS('http://www.w3.org/2000/svg', tag)`，完整承载全部内联 Lucide 24-grid 图标（严禁 `▶/▾/▸/■` 字符字形）。
   - **Keyed 列表就地复用（`vnode.key`）**：`patchChildList` 对含 `key` 的同级节点执行键匹配复用与最小移动，确保看板工单卡、Map 波次节点、WorkRoute 活跃行与备用链 4 跳编辑器在轮询刷新/排序/过滤时**零焦点丢失、零滚动跳动、零输入法打断**。
   - **微任务 / `rAF` 合并渲染**：同一同步事件周期内的多次 `store.setState()` 合并为单次 DOM patch，倒计时（`1s` 冷却/耗时刷新）仅在存在可见活跃倒计时节点时触发，面板隐藏态（`document.visibilityState === 'hidden'`）自动暂停时钟刷新。
   - **纯 Node 单元测试零 DOM 依赖**：保留 `renderToHtml`、`textOfVNode`、`findAllVNodes`、`findByTestId`，使全量 UI 状态/交互单测直接运行于原生 `node --test`（无需 jsdom/happy-dom）。
2. **分区轻量状态 Store（`src/panel/store.ts`）与双向分片 RPC 桥（`src/panel/rpc/`）**：
   - 按领域切分为 6 个只读切片（`workspace`, `board`, `map`, `workroute`, `routing`, `ui`），通过 `FlowDeckRpcClient` 对接 `flowdeck.*` RPC（复用 Deck 的 `chunk.read`/`chunk.begin`/`chunk.append` 双向分片，防大快照/大正文越过 Orca 帧上限）与 `flowdeck.intent.ack`（300ms 存活握手）。
   - 宿主主题与窄栏响应：严格消费 `--orca-*` 语义 CSS 变量与 `@container fd-pane`（`280px–380px` 深浅双色零硬编码背景色、零横向溢出、单容器纵向滚动）。

### 6.2 窄侧栏信息架构与核心交互契约（对齐 `#108` 114 格定案）

| 界面层次 | 结构与交互定案 | `smartRouting === false` 退化行为 |
| --- | --- | --- |
| **顶栏（36px 恒定 4 件）** | `[工作区切换(状态点/锁)]` + `[本仓派发预设/智能路由胶囊]`（`≤295px` 收窄为 `Auto`）+ `[快捷技能浮层 ✨]` + `[环境与设置 ⚙]`；存在旧插件时在下方挂可关闭非阻断共存横幅 | 胶囊仅显示生效单 Agent（如 `claude`），隐藏路由态圆点 |
| **一级工作台（36px 恒定 3 Tab）** | `看板` \| `地图` \| `运行态 [徽章]`（绝不增设第 4/5 一级 Tab，280px 下每项 ~88px 清晰点击区） | 看板去除轨道/角色/Agent 路由胶囊；运行态隐藏顶部并发/冷却态势条 |
| **环境与设置次级全页** | `环境 \| 路由 \| 技能 \| 设置`（4 等分 2 字中文零溢出）；「路由」页承载总开关、智能推荐三轨、1 行折叠 `Q3=B` 保真说明、完整水位与冷却管理（`routing#cooldowns` 锚点 + 2 步防误触熔断表）、三轨 4 跳原地编辑、Agent 并发/溢出策略及底部折叠式 **Role Roster** | 精准退化为 **3 分区**（`环境 \| 技能 \| 设置`），所有路由/冷却/并发/角色名录 UI 完全隐藏 |
| **需求自动分配与单票派发** | `NewDemandView` / `ConfirmDispatchView`：0-Token 实时展示 3 级分轨、Top-1 角色（`Q1=B`）、4 跳健康胶囊与 `Q2=A` **WT 避撞**徽标；Confirm 顶部嵌 4 跳快选卡（`bypassAutoFailover: true`，全界面零 `T1–T4` 代号）；切备用展示黄色诚实披露横幅；全冷却与 `uncertain` 显式红/黄 `Callout` 硬阻断 | 仅展示单 Agent 派发预设与 Confirm 确认，无分轨/角色/备用链胶囊 |
| **Map 一键编排视图** | `MapOrchestrationView`：顶部高亮 Worker 预计算降本证据（`0 路由 MCP 往返`、`领队载荷 -85.9%`）；若领队切备用显式展示 `Q4=A` 披露；纵向堆叠波次卡标出轨道、角色、生效跳、写冲突 WT 升格、冷却/溢出边与只读清单（`<=80` 文件），支持逐票覆盖后一键启动领队 | 展示单 Agent 拓扑波次预览，无轨道/角色/备用跳/冷却边 |
| **WorkRoute 态势条 + 4 档单流** | 顶部默认单行折叠 `冷却 N · 并发 X/Y` + `熔断/水位`（展开显 `working+starting/cap`、`waiting (不计入)`、`omittedHostIds`、倒计时、立即恢复与 2 步防误触熔断表）；下方 4 档单流：Pending Decision Gates（经领队 `steer`）→ 阻塞/待输入 → 活跃工单/Chat 续写 → 编排运行（`worker-read` 预览 / 安全停机 / 释放 / `agent.resume` / PR Checks） | 隐藏顶部并发/冷却折叠条，保留完整工单会话与编排运行控制台 |

> **与 `#108` 原型差异声明**：`docs/prototype/unified-narrow-pane/` 早于 `#109` 产出，生产实现（`S7`）100% 沿用其 114 格验证通过的布局、CSS token 与状态流转，同时将面板内部 RPC 与提示文案中的 MCP 工具引用统一升级为 `flowdeck.*` 与 `flowdeck_*`（`ADR-0010 Q2=A`）。

---

## 7. 双旧插件零损迁移、本地共存与 `orca-catalog.json` 退场契约（`ADR-0008`, `Q2=A`）

### 7.1 指针发现与幂等锚点（严格只读旧目录）

1. **只读指针发现**：先读 `~/.orca/{mattpocock-deck,team-agent-router}/data-dir.json` 解析 `{ dataDir }`（校验绝对/可解析路径、防逃逸），缺失或损坏回退 `~/.orca/{mattpocock-deck,team-agent-router}/`。
2. **只复制不改删红线**：首次激活按 `<flowdeckDataDir>/migration-state.json`（`schemaVersion: 1`, `0600` 原子写）幂等执行复制，**绝不删除、重命名或修改任何旧插件目录文件**；二次激活检测到 `schemaVersion >= 1` 直接跳过数据迁移。

### 7.2 全量资产迁移与规范化映射表

| 来源 | 资产 | 迁移策略 |
| --- | --- | --- |
| **旧 Deck** | `work-route/*.jsonl`, `home/`, `deck-plans/` | 原样复制（含引擎后端选择 `settings.yaml` 与 `flowdeck_map_plan_create` 幂等锚） |
| **旧 Deck** | `ui-prefs.json` | 键名规范化复制：`matt-deck:dispatch:ws:<h>` → `flowdeck:ws:<h>`、`matt-deck:onboarding:proj:<h>` → `flowdeck:onboarding:proj:<h>`、`matt-deck:onboarding:ws:<h>` → `flowdeck:onboarding:ws:<h>`、`matt-deck:locale` → `flowdeck:locale`、`matt-deck:skill-lang` → `flowdeck:skill-lang`，未知键透传保留 |
| **旧 TAR** | `config.json` (v4/v5) | 转换映射至 `<flowdeckDataDir>/config.json` v1（完整保留 `tracks`/`fallbacks`/`divisions`/`agents`/`agentPolicies`/`concurrency`/`prompts.sources`，映射 `defaultWorkspaceIsolation` → `dispatch.workspaceIsolation`、`routing.defaultAgent` → `dispatch.agent`） |
| **旧 TAR** | `prompts/` | 递归复制并仅重写指向 `<legacyTarDir>/prompts` 的 `snapshotDir` 为 `<flowdeckDataDir>/prompts`（外部 `mode: "link"` 路径不动） |
| **旧 TAR** | `cooldowns.json` | 仅过滤复制仍活跃项（`expiresAt > now` 或 `manual`）至 `0600` 新文件 |
| **旧 Deck & TAR** | `sidecar-ipc.json`, `worker-ipc.json`, `mcp-server.mjs`, `data-dir.json`, `snapshots/`, `cache/`, `plans/`, `tmp/` | **严禁迁移**（运行态凭证/薄代理/临时缓存由 FlowDeck 全新生成） |
| **两旧 `orca.settings`** | 因 `settings:own` 跨插件隔离不可直读 | 从旧 TAR `config.json` 与最近更新的旧 Deck 工作区预设预填全局 `dispatch`，并在首次打开面板的 Onboarding Card 展示「1 步迁移摘要与默认派发确认」 |
| **异构技能清单** | `~/.agents/skills/.matt-deck-skills.json`（Object）+ `.tar-skills.json`（Array） | 只读合并两份 `treeSha256` 基线至统一 Object 形态的 `~/.agents/skills/.flowdeck-skills.json`（不修改/不删除旧清单；待两旧插件均卸载后在设置页提供一键「清理旧插件残留清单」） |
| **`AGENTS.md` 规则块** | `<!-- team-agent-router:rules:* -->` | 解析器双识新旧标记（保持畸形标记硬拒不改）；应用 FlowDeck 规则时原子替换为 `<!-- flowdeck:rules:start v1 -->`，清理动作同步支持移除旧 TAR 块 |

### 7.3 本地共存防撞与 `orca-catalog.json` 退场计划

- **非阻断共存检测**：只读探测 `<orcaAppData>/plugins/plugins.lock.json`（辅以旧 IPC 活跃探测），发现任一旧插件在装时**绝不阻断激活**，在面板顶部挂出可本会话收起的共存告警横幅（披露重复 MCP Token 开销并附一键可复制 `orca plugin uninstall mattpocock-deck` / `orca plugin uninstall team-agent-router`）；共存期间禁止后台静默重写 `~/.agents/skills/`，显式同步使用 `.flowdeck-skills.lock` 串行化防竞态，暂停 `team-router`/`team-role` 自动清理。
- **`orca-catalog.json` 发布与退场**：
  1. 在 `plugins[]` 首位新增 **`mm-zcx.flowdeck`**（`version: "1.0.0"`, `source.path: "plugins/flowdeck"`, `minimumOrca: "1.4.314"`, `execution: "trusted-worker"`, 精确 8 权限与完整 `contributes`）。
  2. 保留 `mm-zcx.mattpocock-deck` 与 `mm-zcx.team-agent-router` 历史发布条目，在两者 `description` 头部统一加上 `[Deprecated — 已合并至 Orca FlowDeck (mm-zcx.flowdeck)] `，冻结新特性（仅接受关键安全/回归热修）。
  3. **归档门禁**：待 `Orca FlowDeck v1.0.x` 完成至少一个完整稳定发布周期及维护者 Experience Pass 后，再另起工单评估归档删除两旧目录与旧 catalog 条目。

---

## 8. 前瞻演进挂点（克制预留、零过度设计）

### 8.1 Orca 未来原生 Host API 演进（`stablyai/orca#71063` 与原生 Orchestration Host API）

- 在 `plugins/flowdeck/src/orca-compat/cli-transport.ts` 的 `OrcaRuntimeCapabilities.features` 中保留两项运行时能力探测位：
  - `hostChatLaunchApi: boolean`（`orca.host.has('chat.launch')` / 未来 `agent.launch` 原生支持 `surface: 'chat'` 及 Chat 精确聚焦）；
  - `hostOrchestrationApi: boolean`（未来 Host API `>1.10` 开放原生编排只读/事件订阅接口）。
- `session-actions.ts` 与 `orchestration-observer.ts` 保持**传输无关的 TypeScript 返回类型契约**；未来宿主上线对应 Host API 时，仅需在 `src/orca-compat/` 内部按 `features.*` 切换优先走 Host API、旧宿主自动回退 CLI，上层 Worker/路由/面板/MCP **零调用点改动**。

### 8.2 未来独立 `SkillLens / SkillOpt` 插件只读观测边界

为保证未来立项的独立 `SkillLens / SkillOpt` 插件无需耦合或侵入 FlowDeck 私有实现，FlowDeck v1.0 承诺稳定维持以下 4 项只读文件契约（不新增任何权限或运行期采集开销）：

1. **结构化事件流（`<dataDir>/logs/flowdeck.ndjson`，2 MiB × 3 轮转）**：固定记录 8 类低频路由事件（`plan_created`, `quick_dispatch`, `quick_dispatch_failed`, `failover_switched`, `cooldown_set`, `cooldown_cleared`, `cooldown_auto_healed`, `config_updated`），严禁写入 `orcaSessionId` 或 token/secret。
2. **离线编排计划元数据（`<dataDir>/plans/<planId>/plan.json` `schemaVersion: 3` + `specs/<key>.md` `FLOWDECK-META v3`）**：稳定保留 `planId`, `ticketKey`, `roleKey`, `track`, `isolation`, `plannedPrimary`, `selectedAgent`, `selectedModel`, `selectedEffort`, `routingDecision`, `hopIndex` 字段供外部离线关联归因。
3. **冷却快照（`<dataDir>/cooldowns.json`）**：标准 JSON 导出双粒度冷却键、`reasonKind`、`source` 与 `expiresAt`。
4. **技能清单隔离边界（`~/.agents/skills/.flowdeck-skills.json`）**：未来独立 SkillOpt 遵循 `GLOSSARY.md` 中 **Skill Overlay** 契约，所有覆写备份与提案均存放在独立插件私有目录，永不直接改写 `.flowdeck-skills.json`。

---

## 9. 零冲突实施切片清单（8 垂直切片 / 5 DAG 波次，`#106 Q3=A`）

### 9.1 并发拓扑图

```mermaid
flowchart LR
    S1["Wave 1: S1\n脚手架·单链构建·引擎·27技能·共享契约"] --> S2["Wave 2: S2\norca-compat 5模块\n(唯一 child_process)"]
    S1 --> S3["Wave 2: S3\nSmart Routing 纯核\n+ 0-Token 预计算"]
    S1 --> S4["Wave 2: S4\n双旧迁移·共存护栏\n·技能清单·AGENTS规则"]
    S2 --> S5["Wave 3: S5\n11/10 工具 MCP 融合\n+ 启动裁剪 + 预算门禁"]
    S3 --> S5
    S2 --> S6["Wave 3: S6\n单 Worker 运行时融合\n·WorkRoute·状态栏·通知"]
    S3 --> S6
    S4 --> S6
    S5 --> S7["Wave 4: S7\n轻量 h() DOM 窄侧栏 UI\n+ 114 格无头 Chrome 验收"]
    S6 --> S7
    S7 --> S8["Wave 5: S8\nA1-A10 验收·Audit\n·Catalog 1.0.0·真机安装"]
```

> **里程碑说明**：Wave 3（`S5 + S6`）合龙后即形成**首个完整无头可运行后端里程碑**（Worker + 11/10 工具 MCP + 迁移 + Path A/B 自动分配与编排全链路端到端可测），Wave 4 专注 UI 落地，Wave 5 专注全量验收与上架。

### 9.2 逐切片零写冲突边界与验收契约

| 波次 | 切片 | 前置依赖 | 独占写目录 / 文件边界（同波零重叠保证） | 核心交付内容 | 验收标准与建议验证命令 |
| :---: | :---: | :---: | --- | --- | --- |
| **W1** | **`S1` 脚手架、单链构建、引擎迁入与共享契约** | 无 | `packages/flowdeck/{package.json,config/,scripts/,skills-source.json,src/shared/,src/engine/,tests/scripts/}`、`plugins/flowdeck/{orca-plugin.json,package.json,tsconfig.json,skills/,skills-zh/,prompts/default/,src/flowdeck-contract.d.ts,src/protocol.ts,src/orca-types.ts,src/core-facade.ts,src/data-dir.ts}`、根 `package.json` | 搭建双目录与零 React `package.json`；迁入 4 后端 Engine + 27 双语技能 + 7 内置 Role Personas；落地 `token-budgets.ts`、统一 `api-contract`、`gen-config.mjs`、`gen-contract.mjs`、`skills-manifest.mjs`、`inspect-gate.mjs` 与单链 `build.mjs`（含 `build-panel.mjs` 骨架与合并门禁）；落地 `orca-plugin.json` v1.0.0（8 权限/4 事件/1 Hook/4 设置/8 命令/2 状态栏）。 | `npm run gen:config -- --check`、`npm run gen:contract -- --check`、`npm run build:core`、`npm run skills:verify`、`orca plugin validate plugins/flowdeck` 全绿；`core.mjs <= 3.5 MiB`。 |
| **W2** | **`S2` 单一 Orca 编排兼容层（5 模块）** | `S1` | `plugins/flowdeck/src/orca-compat/**`、`plugins/flowdeck/src/__tests__/orca-compat.test.ts` | 完整实现 `cli-transport.ts`、`catalog-and-concurrency.ts`、`session-actions.ts`、`orchestration-observer.ts`、`orchestration-templates.ts`：6 项 `ORCA_*` 剥离 + `--environment local` + `shell: false` + UTF-8/CMD 护栏 + 10 min CLI 缓存 + `8 MiB` buffer + `relayed-wsl:` 5 级宿主分类 + `probeRuntimeCapabilities()` + 跨跳保真矩阵 + 双错误分类器 + 未来 Host API 探测挂点。 | `orca plugin test plugins/flowdeck -- --test-name-pattern orca-compat` 全绿；覆盖 `relayed-wsl:`/`wsl`/`ssh`/`paired-server`、UTF-8 越界落盘、`uncertain` 判定与 `dsh`/`opencode`/`claude`/`antigravity` 跨跳保真。 |
| **W2** | **`S3` Smart Routing 纯核与 0-Token 预计算引擎** | `S1` | `plugins/flowdeck/src/routing/**`、`plugins/flowdeck/src/__tests__/{routing-core,demand-planner,brief-budget}.test.ts` | 全严格 TS 实现 `config-store.ts`（v1 schema + 5 级解析）、`classifier.ts`（3 级分轨 + `Q1=B` 无门槛 BM25F Top-1 + 3 级平分决胜 + 0 分内置兜底）、`fallback-router.ts`（3 层 4 跳 + `auto_recommend`）、`failover-classifier.ts`（唯一共享冷却分类器）、`cooldown-store.ts`（双粒度 + 退避 + `dispatchId` 幂等）、`concurrency-tracker.ts`（同波扣减/溢出/串行边）、`dag-planner.ts`（Kahn + 写冲突矩阵）、`workspace-manifest.ts`（≤80 文件/2 KiB）、`roster-index.ts`、`prompt-registry.ts`、`brief-builder.ts`（`FLOWDECK-META v3`、`plan.json` v3、`coordinator-pack.md` 仅 `retry-1` + 5 步铁律 + Markdown/中间截断）与 `demand-planner.ts`。 | `orca plugin test plugins/flowdeck -- --test-name-pattern "routing-core\|demand-planner\|brief-budget"` 全绿；1/5/10/20 票压力测试验证全部 `ADR-0010` 简报体积上限与 0 Persona 正文进领队包。 |
| **W2** | **`S4` 双旧迁移、共存护栏、技能清单合并与 `AGENTS.md` 规则** | `S1` | `plugins/flowdeck/src/migration/**`、`plugins/flowdeck/src/__tests__/{migration,retired-skills,rules-opt-in}.test.ts` | 实现 `legacy-migrator.ts`（`data-dir.json` 指针发现 + 幂等 `migration-state.json` + 只读复制 Deck/TAR 全量资产含 `onboarding:*`/`locale` 键转换）、`coexistence-guard.ts`（只读检测旧插件在装态 + `.flowdeck-skills.lock` 写锁）、`skill-projection.ts`（异构 `.matt-deck-skills.json` Object + `.tar-skills.json` Array 合并至 `.flowdeck-skills.json` + `team-router`/`team-role` v0.5.0 LF/CRLF 哈希安全退役）与 `rules-opt-in.ts`（`flowdeck:rules:start v1` ON≤600c / OFF≤400c 零路由词 + 旧 TAR 规则块原子迁移/清理）。 | `orca plugin test plugins/flowdeck -- --test-name-pattern "migration\|retired-skills\|rules-opt-in"` 全绿；旧目录字节零改动断言通过；共存期禁自动清旧技能、卸载后清未改版保留手改版。 |
| **W3** | **`S5` 11/10 工具 `flowdeck_*` MCP 融合与 Token 门禁** | `S1, S2, S3` | `packages/flowdeck/src/mcp/**`、`plugins/flowdeck/src/mcp-sync.ts`、`plugins/flowdeck/bundle/mcp-server.mjs`、`plugins/flowdeck/src/__tests__/{mcp-budget,smart-routing-zero-token,mcp-surface}.test.ts` | 实现 10 核心工具瘦身 schema + 1 条件工具 `flowdeck_routing(health\|cooldown_set\|cooldown_clear)`；彻底移除 4 旧工具；实现三层零路由 Token 门控（`tools/list` `<1ms` 同步读 `config.json` 裁剪、`listChanged` 监听、陈旧/单仓关闭结构化拒绝）；接入服务端 `classifyFailureForCooldown` 防投毒；编译 `bundle/mcp-server.mjs`。 | `npm run build:mcp` + `orca plugin test plugins/flowdeck -- --test-name-pattern "mcp-budget\|smart-routing-zero-token\|mcp-surface"` 全绿；`ON <= 10,500 c / 3,200 t`、`OFF <= 9,500 c / 2,900 t` 且 0 路由关键词、`mcp-server.mjs <= 350 KiB`。 |
| **W3** | **`S6` 单 Worker 运行时融合、5 源 WorkRoute、双状态栏与通知** | `S1, S2, S3, S4` | `plugins/flowdeck/src/{worker.ts,delivery.ts,worktree.ts,orchestration.ts,work-route-runtime.ts,passive-cooldown-probe.ts,notifications.ts,status-bar.ts,navigation-intent.ts,onboarding.ts,rpc-router.ts,rpc-chunk.ts,chat-registry.ts,workspace-sync.ts,flowdeck-log.ts}`、`plugins/flowdeck/src/__tests__/{worker-runtime,work-route,delivery-orchestration,notifications-statusbar}.test.ts` | 融合单 Worker 入口与 `agent.status.changed` 单分发器；接入 Path B 故障转移 + `Q2=A` 碰撞自动升格 Ticket Worktree + Path A `Q4=A` 领队 `balanced` 容灾；实现 6 门控被动 Structured Chat 冷却探针（零 Terminal 文本、零桌面弹窗）；融合 5 源 WorkRoute（M7 Hook `<5ms` 兼容 `flowdeck_*`/`deck_*` + `agent.resume` + `reference`/`Checks`）；实现 `flowdeck-work` (`P0a>P0b>P1>P2>P3`) + `flowdeck-env`、单 `NotificationController` 与 8 类精简日志。 | `orca plugin test plugins/flowdeck` 后端测试全绿；`orca plugin check plugins/flowdeck` 0 错误；单 Worker 无头里程碑闭环通过（含 Hook `<5ms` 基准与防双弹窗变异测试）。 |
| **W4** | **`S7` 轻量 `h()` DOM 窄侧栏 UI 与 114 格无头 Chrome 验收** | `S5, S6` | `packages/flowdeck/src/panel/**`、`packages/flowdeck/tests/{panel-*.test.mts,verify-panel.mjs}`、`plugins/flowdeck/panel/**` | 实现增强版 `ui-runtime.ts`（SVG 命名空间 + keyed 列表保焦 + microtask/rAF 合并）与分区 `store.ts` / 分片 `rpc/`；按 `#108` 原型全量落地顶栏 4 件、3 Tab 工作台（`看板`/`地图`/`运行态`）、自适应 3/4 分区「环境与设置」（含路由/水位/双粒度冷却/2 步防误触熔断/角色名录）、快捷技能浮层、`NewDemandView`、`ConfirmDispatchView`（4 跳快选）、`MapOrchestrationView` 与共存/迁移引导横幅；编译 `plugins/flowdeck/panel/*`。 | `npm run build:panel` 产物 `app.js <= 768 KiB`、`app.css <= 120 KiB`、`index.html <= 6 KiB`（零 React/CDN/硬编码色/T1-T4/禁用字形）；面板 VNode 单测 + `node packages/flowdeck/tests/verify-panel.mjs` **114/114 格 0 溢出 0 报错**。 |
| **W5** | **`S8` A1–A10 端到端验收、发布审计、Catalog `1.0.0` 与真机安装** | `S7` | `plugins/flowdeck/src/__tests__/{release-audit,legacy-coexistence-migration,acceptance-v10}.test.ts`、`orca-catalog.json`、`docs/releases/flowdeck-v1.0.0.md` | 补齐 A1–A10 自动化验收套件、`release-audit.test.ts`（8 权限调用点审计 + `orca-compat` 唯一 `child_process` 门禁）与 `legacy-coexistence-migration.test.ts`；计算 `plugins/flowdeck` 最终 `contentHash` 写入 `orca-catalog.json` `mm-zcx.flowdeck` `1.0.0` 并为两旧插件加 `[Deprecated]` 描述前缀；在本机 Orca `>=1.4.314 / 1.4.315` 完成真实插件安装、迁移、共存横幅与 280–380px 双色真机验视。 | `npm run build && npm run test && npm run check && npm run inspect && npm run validate && npm run skills:verify` 全绿；本机 `orca plugin install` + 窄侧栏深浅双色验收签字。 |

---

## 10. 端到端验收矩阵（`A1`–`A10`）与发布硬门禁

### 10.1 自动化发布硬门禁（全绿方可提交 `orca-catalog.json` `1.0.0`）

```sh
npm run gen:config -- --check
npm run gen:contract -- --check
npm run build
npm run skills:verify
npm run test
npm run check
npm run inspect
npm run validate
node packages/flowdeck/tests/verify-panel.mjs
```

### 10.2 端到端验收矩阵（`A1`–`A10`）

| 编号 | 验收维度 | 必须通过的自动化 / 实测判定标准 | 对应切片 |
| :---: | --- | --- | :---: |
| **`A1`** | **Orca `>=1.4.314`/`1.4.315` 编排兼容与唯一 `child_process` 边界** | 静态扫描 `plugins/flowdeck/src/` 与 `packages/flowdeck/src/`：`node:child_process` 仅出现在 `plugins/flowdeck/src/orca-compat/`；子进程剥离 6 项 `ORCA_*` 并附 `--environment local` + `shell: false`；`probeRuntimeCapabilities` 在 `1.4.315` 正确识别 31 项编排能力并在瞬时失败时 fail-open；跨跳 `dsh`/`opencode`/`claude`/`antigravity` 保真单测全绿；零 `--from` 伪造。 | `S2`, `S8` |
| **`A2`** | **非本机宿主（含 `relayed-wsl:`）Fail-Closed 与零 WSL 唤醒** | `classifyEnvironmentCapability` 精确区分 `local` / `relayed-wsl` / `wsl` / `paired-server` / `ssh`；`relayed-wsl:Ubuntu` 不误归为 `ssh`；`relayed-wsl`/`wsl`/`ssh` 拒绝 Path B、拒绝 `--on`、拒绝本地目录/模型探测；`paired-server` 禁 Path B 与 `--worktree current`；全仓零 `history:read` 与 `agent.listSessions` 调用。 | `S2`, `S6`, `S8` |
| **`A3`** | **单总开关 `modules.smartRouting` 无损退化与 5 级解析** | `smartRouting: true → false → true` 来回切换不删任何已配轨道、备用链、`agentPolicies`、`prompts.sources` 或 `cooldowns.json`；关闭态下并发轮询与被动探针调用次数 = `0`、面板退化为 3 分区、状态栏忽略冷却；5 级优先级（One-off > Workspace Preset > Smart Routing > Global `dispatch` > Machine Fallback）逐级覆写断言全绿。 | `S3`, `S6`, `S7` |
| **`A4`** | **需求自动分配、`Q1=B` 角色匹配、`Q2=A` 碰撞升格与 `Q4=A` 领队容灾** | 0-Token 3 级分轨准确；无门槛 BM25F Top-1 + 3 级平分决胜 + 0 分兜底（`architect`/`researcher`/`implementer`）永不返回空角色；本地 Git 仓存在活跃 `working` 票时 Path B 单票自动升格 `new-child` Ticket Worktree 并挂 `--reference`（非 Git 目录维持 `current` + 提示）；领队 `balanced` 主跳冷却/满载时自动切备用并披露，`uncertain` 硬停。 | `S3`, `S6`, `S8` |
| **`A5`** | **Worker 确定性预计算、并发溢出、双粒度冷却与 `Q3=A` 硬门控** | 5 票 3 波次 Map 预计算产 `0` 路由 MCP 往返、`coordinator-pack.md <= 5,750 c`（含 0 字节 Persona 正文、仅内联 `retry-1`、`new-child` 附 `retry-recreate`、内嵌 5 步铁律）；`specs/<key>.md <= 12,288 B`（`FLOWDECK-META v3 <= 1,024 B`，兼容读 `TAR-META v1|v2`）；写冲突自动升格 WT 或注串行边；同波 `deep>balanced>execution` 扣减与 `spillover`/`serial`/`serialized_all_full`/`degraded_all_cooled` 全绿；双粒度冷却退避、`dispatchId` 15s 幂等与 `uncertain`/业务失败硬拒；备用链耗尽与 3 次 `circuit_broken` 强制人工 Gate。 | `S3`, `S6`, `S8` |
| **`A6`** | **双旧插件零损迁移、异构技能清单合并与共存护栏** | 预置自定义 `data-dir.json` 指针 + 旧 Deck（`work-route/*.jsonl`、`ui-prefs.json` 含 `onboarding:*`/`locale`、`home/`、`deck-plans/`）+ 旧 TAR（v5 `config.json`、`prompts/`、活跃+过期 `cooldowns.json`）+ 异构 `.matt-deck-skills.json`(Object)/`.tar-skills.json`(Array) + 旧 `team-agent-router:rules` `AGENTS.md`：激活后零报错迁移，旧目录字节 100% 未动，二次激活幂等跳过；共存期展示非阻断横幅与卸载命令并护锁技能写；卸载旧 TAR 后自动清未改 `team-router`/`team-role`、保留手改版。 | `S4`, `S8` |
| **`A7`** | **MCP 11/10 收敛、启动态零 Token 裁剪与 6 项 CI 预算门禁** | `tools/list`：`smartRouting=true` 精确 11 个 `flowdeck_*` 工具（`<= 10,500 c / 3,200 tok`），`smartRouting=false` 精确 10 个工具（`<= 9,500 c / 2,900 tok`，`0` 路由关键词，`0` IPC、`<1 ms`）；陈旧会话与单仓禁用调 `flowdeck_routing` 返回结构化拒绝且 0 写入；6 项预算测试（MCP、启动词、领队包、`--spec-file`、Path B Brief、`AGENTS.md` ON≤600c/OFF≤400c）全绿。 | `S5`, `S8` |
| **`A8`** | **权限 `<=8`、Hook `=1`（`<5ms`）、零 React 体积与 `inspect-gate` 审计** | `orca-plugin.json` 精确 8 权限（全有活跃调用点、0 闲置/越权）、4 事件、1 Hook（`agent.tool.after` 200 次基准平均与 P95 `< 5 ms`、0 同步宿主/面板调用）、4 设置、8 命令、2 状态栏；`panel/app.js <= 768 KiB`（0 `react`/`react-dom`/CDN/硬编码色/T1-T4/禁用字形）、`app.css <= 120 KiB`、`core.mjs <= 3.5 MiB`、`mcp-server.mjs <= 350 KiB`；`inspect-gate` 整包 `<= 320` 文件且 `<= 8 MiB`。 | `S1`, `S7`, `S8` |
| **`A9`** | **单 Worker 运行时自愈、5 源 WorkRoute、`P0a>P0b` 状态栏与防双弹窗** | 6 门控被动探针仅读本机 Structured Chat（绝不读 Terminal PTY 文本），命中后静默写冷却、刷新 P0b 且发 **0** 条桌面弹窗；Gate 与冷却并存时 `flowdeck-work` 显示 `P0a` 且 tooltip 双计数，Gate 清零瞬降 `P0b`；WorkRoute 5 源融合 + `agent.resume` + `reference`/`Checks` 联动通过；`NotificationController` `30s/key`、`60s <= 3` 与编排态单票驻留抑制全绿。 | `S6`, `S8` |
| **`A10`** | **窄侧栏 `280–380px` 深浅双色视觉验收与真机安装** | `verify-panel.mjs` 跑通 `280/320/380px × Dark/Light × 4 场景 × 3 主页签 + 4 子视图 + 2 轻浮层 = 114/114` 检查格，`overflowFailures = 0`、`consoleErrors = 0`、`pageErrors = 0`；交互流（关闭/开启开关、2 步防误触熔断/恢复、需求自动分配 WT 避撞、Map 编排启动）全绿；本机 Orca `>=1.4.314 / 1.4.315` 真机安装并人工验视无异常。 | `S7`, `S8` |
