# Orca FlowDeck v1.1（Ponytail 集成）最终实施规格书

> **文档状态**：已锁定、可直接交棒 `/to-tickets` 实施（2026-12-21，规划地图 `#121` 全部上游裁决 `#124` / `#125` / `#126` 及本总规格 `#127` 均已由维护者逐项拍板）
> **插件身份**：Display Name `Orca FlowDeck` · Panel Title `FlowDeck` · Plugin ID `flowdeck` · Catalog ID `mm-zcx.flowdeck` · Target Version **`1.1.0`**（向后兼容 minor 增量升级，基线 `1.0.0`）
> **目标宿主**：本机桌面 Orca `>=1.4.314`（实测基线 `1.4.315`，Host API `1.10`，`pluginApi: 1`，`execution: "trusted-worker"`）
> **上游决策与实测依据**：
> - 规划地图：[#121 Orca FlowDeck 下一版本升级：Ponytail（L1–L4）集成规划地图](https://github.com/mm-zcx/Orca-plugin/issues/121)
> - 一手源码调研（L1–L3）：[#122 调研 Ponytail v5.4 完整架构、7 项技能与 FlowDeck 27 技能冲突面](https://github.com/mm-zcx/Orca-plugin/issues/122)（`DietrichGebert/ponytail@c018488` / `v5.4.0`）
> - 一手宿主观测调研（L4）：[#123 调研 Ponytail Band & Board 遥测实现与 Orca FlowDeck 宿主观测面](https://github.com/mm-zcx/Orca-plugin/issues/123)
> - L1/L2 模块化与可选技能包裁决：[ADR-0011](../adr/0011-lean-coding-module-and-optional-skill-packs.md)（`#124`：`Q1=A .. Q8=A`）
> - L3 运行态档位与跨 Agent 双通道注入裁决：[ADR-0012](../adr/0012-lean-coding-runtime-levels-and-injection.md)（`#125`：`Q1=A .. Q7=A`）
> - L4 双轨观测、`Observation Coverage` 与 `SkillLens` 边界裁决：[ADR-0013](../adr/0013-lean-coding-l4-observability-and-skilllens-boundary.md)（`#126`：`Q1=A .. Q5=A`）
> - v1.0 架构与基线规格：[flowdeck-v1.0.md](./flowdeck-v1.0.md)、[ADR-0008](../adr/0008-unified-plugin-identity-config-and-migration.md)、[ADR-0009](../adr/0009-unified-orca-orchestration-compat-and-auto-dispatch.md)、[ADR-0010](../adr/0010-mcp-surface-convergence-and-token-budget.md)
> - 窄侧栏 L4 编码卫生条交互原型（`wayfinder:prototype` `#128`）：[docs/prototype/v1.1-lean-coding-narrow-pane/](../prototype/v1.1-lean-coding-narrow-pane/README.md)（150/150 无头 Chrome CDP 矩阵 + 5 项交互流全绿，0 溢出 / 0 报错）
> - 共享领域词汇表：根目录 [GLOSSARY.md](../../GLOSSARY.md)

---

## 0. 系统边界、不可违背红线与 `ADR-0008..0013` 跨文档一致性审计

### 0.1 产品定位与核心增量目标

**Orca FlowDeck v1.1.0** 在严格保持 v1.0 全部架构契约、零常驻上下文回退与零权限膨胀的前提下，通过默认关闭（`modules.leanCoding: false`，支持单工作区显式开启）的 **`Lean Coding Module`（精简编码模块）** 渐进引入源自 `DietrichGebert/ponytail@v5.4.0` 的四层工程纪律能力：

- **L1/L2 隔离可选技能包（`ADR-0011`）**：在独立物理目录 `plugins/flowdeck/skills-packs/ponytail/{en,zh}` 维护 4 项精选双语技能（`ponytail`、`ponytail-review`、`ponytail-audit`、`ponytail-debt`），全量强制 `disable-model-invocation: true`，确保模型可见 `<skills>` 集合仍锁定为既有 `11` 项核心技能（**`+0 tok`**）；关闭态零投影、卸载/全关时经 SHA-256 哈希安全回收。
- **L3 零 Hook 跨 Agent 运行态纪律（`ADR-0012`）**：摒弃外部 Agent 私有脚本 Hook 与并发易脏的 `.ponytail-active` 标志文件，以 **Dispatch 链确定性注入**（100% 跨 Agent 与 **Orchestration Run** **Worker** 生效，**Coordinator Execution Pack** 零正文开销）+ **独立 `AGENTS.md` `Explicit Rule Opt-in` 块**（`<= 900 chars`，非静默漂移同步）覆盖全部 Orca Agent，并按 7 份内置 **Role Persona** 职责差分注入且显式保护 `tdd` 红绿优先与 `codebase-design` 深度模块设计自由。
- **L4 双轨代码卫生观测与诚实覆盖面（`ADR-0013`）**：FlowDeck 原生在唯一 `orca-compat/` 子进程边界内按需计算本机 Git **Code Hygiene Snapshot**（`reuse_pct`/`reused`/`new`、`callers_open`、post-edit `tests`、`shortcut:` 技术债），辅以默认关闭的只读 **`External Band Bridge`**（解析外部 Claude Code Ponytail 账本并显式标注来源），以严格三态 **`Observation Coverage`**（`observed | partial | unobserved` + 7 原因码）彻底杜绝虚假零值与虚假全绿，并死守与独立 **`SkillLens`** 的 `#93` / `ADR-0005` 边界。

### 0.2 明确非目标（Out of Scope for v1.1）

1. **永久剔除 3 项冲突或非工程 Ponytail 技能**：不收录 `ponytail-task-to-pr`（硬绑 GitHub `gh` CLI、绕过 **Ticket Worktree** / **Orchestration Run** / `pr` 三段模板）、`ponytail-gain`（静态营销图）、`ponytail-help`（指向外部 `/plugin`、`$ponytail:*`、`band` CLI）。
2. **不移植任何外部 L3 Hook 脚本或标志文件**：不注册 `agent.prompt.before`，不改写 `~/.claude/settings.json` / Codex / Cursor / Copilot 外部宿主配置，不创建 `.ponytail-active` 磁盘标志文件。
3. **不新增任何写账本/定价表/JSONL 抓取能力**：严禁向 `~/.config/ponytail/band/` 写入 CSV、移植 `ledger.js` 双锁（`.ponytail-writer` / `.agy-band.lock`）、维护多厂商模型定价表或解析 `~/.claude/projects/*.jsonl`。
4. **严禁回流 `SkillLens` 30 天跨会话遥测**：严禁声明 `history:read`、调用 `agent.listSessions`、写入 `watermark.json` / `session-index.json` 或在 FlowDeck 中引入 `S_obs` / **Post-Adopt Baseline** / P1–P3 归因引擎（严格保留给未来独立 `SkillLens` 插件）。
5. **不打破现有顶栏、工作台页签与状态栏收敛**：不增设第 4 个 **Workbench** 一级页签、不增设第 3 个状态栏项（无 `flowdeck-band`）、不增设顶栏常驻按钮、不新增 MCP 工具。

### 0.3 相对 v1.0 实测基线的零回归量化守恒表

下表以 `repo-verifier` 在本仓实测的 v1.0.0 代码库基线为锚点，锁定 v1.1.0 全维度预算与零膨胀承诺：

| 守恒维度 | v1.0.0 实测基线 | v1.1.0 增量（Delta） | v1.1.0 硬上限（CI 阻断） | 依据 |
| --- | --- | :---: | --- | --- |
| **Manifest Capabilities** | 精确 `8` 项（禁 `history:read`） | **`+0`** | 精确 `8` 项（禁 `history:read`） | `ADR-0008`, `ADR-0013` |
| **Manifest Hooks** | 精确 `1` 项（`agent.tool.after`, `onError: "pass"`, 实测 `avg=0.0019ms`, `p95=0.0019ms`） | **`+0`** | 精确 `1` 项（禁 `agent.prompt.before`；同步栈 `avg/P95 < 5 ms`） | `ADR-0008`, `ADR-0012`, `ADR-0013` |
| **Manifest Events / Settings / Commands** | `4` Events / `4` Settings / `8` Commands | **`+0` / `+0` / `+0`** | `4` / `4` / `8` | `ADR-0008`, `flowdeck-v1.0.md` |
| **Status Bar Items** | 精确 `2` 项（`flowdeck-work`, `flowdeck-env`） | **`+0`** | 精确 `2` 项 | `ADR-0008`, `ADR-0013` |
| **MCP Tools (`tools/list`)** | `11`（ON） / `10`（OFF） | **`+0` 工具 / `+0 tok`** | `ON <= 10,500 c / 3,200 tok`；`OFF <= 9,500 c / 2,900 tok` | `ADR-0010`, `ADR-0011`, `ADR-0013` |
| **模型可见 `<skills>` 技能** | 精确 `11` 项（核心 `27`：`11` 可见 + `16` 仅用户显式调用） | **`+0` 项 / `+0 tok`** | 核心 `11` 可见 + 可选包 `0` 可见（4 项全 `disable-model-invocation: true`） | `ADR-0010`, `ADR-0011` |
| **一级 Workbench 页签** | 精确 `3` 页签（`看板`, `地图`, `运行态`） | **`+0`** | 精确 `3` 页签 | `ADR-0008`, `ADR-0013` |
| **`node:child_process` 唯一边界** | 仅 `plugins/flowdeck/src/orca-compat/`（当前 `cli-transport.ts`） | 仅同目录内新增 `git-hygiene.ts` | 全插件生产源码禁止目录外导入 `node:child_process` | `ADR-0009`, `ADR-0013` |
| **`bundle/core.mjs`** | `3,213,901 B`（`3.06 MiB`） | `~0 B` | **`<= 3,670,016 B`**（`3.5 MiB`） | `inspect-gate.mjs` |
| **`bundle/mcp-server.mjs`** | `274,834 B`（`268.4 KiB`） | `0 B` | **`<= 358,400 B`**（`350 KiB`） | `inspect-gate.mjs` |
| **`panel/app.js` / `app.css` / `index.html`** | `236,196 B` / `19,782 B` / `4,959 B` | 预计 `+18–35 KiB` / `+3–6 KiB` / `~0 B` | **`<= 786,432 B`**（`768 KiB`） / `<= 122,880 B` / `<= 6,144 B` | `inspect-gate.mjs`（富余 `>500 KiB`） |
| **核心技能树 `skills/ + skills-zh/`** | `135` 文件 / `475,809 B` | **`+0` 文件 / `+0 B`** | `<= 200` 文件 / `<= 2,097,152 B`（零软链） | `ADR-0011`, `inspect-gate.mjs` |
| **可选技能包 `skills-packs/ponytail/`** | `0` 文件 / `0 B` | `+8` 文件 / `~35 KiB` | 新增门禁：`<= 32` 文件 / `<= 524,288 B`（零软链） | `ADR-0011`, §2.1 |
| **整包 `orca plugin inspect`** | `215` 文件 / `5,971,857 B`（`5.69 MiB`） | 预计 `+12–16` 文件 / `+60–100 KiB` | **`<= 320` 文件 / `<= 8,388,608 B`**（`8 MiB`） | `inspect-gate.mjs` |

### 0.4 `ADR-0008..0013`、`GLOSSARY.md` 与 `flowdeck-v1.0.md` 跨文档一致性审计

本规格对全部 6 份已接纳 ADR、根目录 [GLOSSARY.md](../../GLOSSARY.md) 与 [flowdeck-v1.0.md](./flowdeck-v1.0.md) 完成逐条交叉审校，**核心架构裁决 0 矛盾**，并将 4 处细节边界在本规格中一次性收口锁定：

| 审计项 | 关联文档 | 审计结论与本规格统一收口 |
| --- | --- | --- |
| **权限 / Hook / 状态栏 / MCP / 页签红线** | `ADR-0008`, `ADR-0010`, `ADR-0011`, `ADR-0012`, `ADR-0013` | **0 矛盾**：全部维持 `8` Capabilities（禁 `history:read`）、`1` 只观测 Hook（`agent.tool.after` `<5ms`）、`2` 状态栏、`11/10` MCP 工具、`3` 工作台页签。 |
| **`Unified Config` `version: 1` 叠加扩展** | `ADR-0008`, `ADR-0011`, `ADR-0012`, `ADR-0013` | **0 矛盾，合并收口**：3 份新 ADR 均在 `version: 1` 内做纯可选增量（`modules.leanCoding?`、`leanCoding.defaultLevel?`、`leanCoding.bandBridge?`；`ui-prefs.json` 的 `leanCoding?`、`leanCodingLevel?`）；§1.2 给出完整 TypeScript 合并契约。 |
| **`AGENTS.md` 精简编码标记精确文法** | `ADR-0010`, `ADR-0012` | **细节收口**：`ADR-0012` 决策表简写 `<!-- flowdeck:lean-coding:start v1 -->`，正文 §2.2 给出带档位参数形式 `<!-- flowdeck:lean-coding:start v1 level=full -->`。本规格 §3.3 正式锁定写入文法为 `<!-- flowdeck:lean-coding:start v1 level=(lite|full|ultra) -->` 与 `<!-- flowdeck:lean-coding:end -->`，解析器同时容错识别无参数 `v1` 起始标记并判为 `outdated` 提示一键同步，畸形/未闭合/嵌套标记一律硬拒不写；`<!-- flowdeck:rules:start v1 -->`（`600c/400c`）100% 不受影响。 |
| **`inspect-gate.mjs` 与 `skills-packs/` 计数范围** | `flowdeck-v1.0.md`, `ADR-0011`, `inspect-gate.mjs` | **细节收口**：v1.0 `inspect-gate.mjs` 仅扫描 `skills/` + `skills-zh/`（`<= 200` 文件 / `<= 2 MiB`）。v1.1 保持核心技能目录独立门禁不变，额外在 `inspect-gate.mjs` 新增 `skills-packs/` 常规文件（零软链）子门禁（`<= 32` 文件 / `<= 512 KiB`），并保持整包 `fileCount <= 320` / `totalBytes <= 8 MiB` 总额度不变。 |
| **共享词汇与 `Experience Pass` 语义边界** | `GLOSSARY.md` | **0 漂移**：严格使用 `Lean Coding Module`、`Lean Coding Level`、`Optional Skill Pack`、`Code Hygiene Snapshot`、`External Band Bridge`、`Observation Coverage`、`Explicit Rule Opt-in`、`Workspace Dispatch Preset`、`Coordinator Chat`、`Orchestration Run`、`Worker`、`Decision Gate`；§8 严格区分本仓库实证对照基准测试、**Acceptance**、**Audit** 与维护者 **Experience Pass**（绝不将 dogfooding 混作 **Experience Pass** 同义词）。 |

---

## 1. 版本定级（`1.1.0`）、`1.0.0 → 1.1.0` 平滑升级与安全回滚契约

### 1.1 SemVer 定级依据（`1.1.0`）

将本次发布定级为 **`1.1.0`**（SemVer Minor，而非 `1.0.1` 或 `2.0.0`）：

1. **严格向后兼容**：无任何破坏性契约变更——`config.json` 保持 `version: 1`、`FLOWDECK-META` 保持 `v: 3`、`.flowdeck-skills.json` 保持 `schemaVersion: 1`、`orca-plugin.json` 保持 `manifestVersion: 2` / `pluginApi: 1` / `engines.orca: ">=1.4.314"` / 精确 8 权限（宿主升级不会触发任何二次权限重审批）。
2. **默认零行为变更（Zero-Surprise Upgrade）**：既有 `1.0.0` 用户升至 `1.1.0` 后，`modules.leanCoding` 缺省即视为 `false`；工作区无新增 DOM、无新增投影技能、无规则/简报改写、无 Git 卫生扫描、无外部账本读取，行为与 `1.0.0` 逐字节等价。
3. **成体系新增用户可见能力**：引入完整 L1–L4 `Lean Coding Module`、多上游 `Optional Skill Pack` 架构、L3 跨 Agent 差分注入与 L4 `Code Hygiene Snapshot`，构成标准的 Minor 特性升级。

### 1.2 全量持久化契约精确 Schema Diff（纯可选增量）

#### (1) `<dataDir>/config.json`（`version: 1` 不升版）

```ts
export type LeanCodingLevel = 'off' | 'lite' | 'full' | 'ultra'

export interface FlowDeckLeanCodingConfig {
  defaultLevel?: LeanCodingLevel  // 缺省 'full'（仅在有效 leanCoding === true 时生效）
  bandBridge?: boolean            // 缺省 false（显式 opt-in 只读外部 Ponytail 账本）
}

export interface FlowDeckConfigV1 {
  version: 1
  modules: {
    smartRouting: boolean         // v1.0 既有，缺省 true
    leanCoding?: boolean          // [v1.1 增量] 缺省 false（显式 opt-in）
  }
  leanCoding?: FlowDeckLeanCodingConfig // [v1.1 增量] 缺省 { defaultLevel: 'full', bandBridge: false }
  dispatch: { /* v1.0 既有字段零变更 */ }
  routing:  { /* v1.0 既有字段零变更 */ }
  prompts:  { /* v1.0 既有字段零变更 */ }
}
```

- **解析规范**：`config-store.ts` 对未知或非法 `leanCoding.defaultLevel` 安全回退 `'full'`，非法 `modules.leanCoding` / `leanCoding.bandBridge` 回退 `false`；切开关 `true → false → true` 绝不清空用户已保存的 `leanCoding.defaultLevel` 与 `leanCoding.bandBridge`。

#### (2) `<dataDir>/ui-prefs.json`（工作区派发预设 `flowdeck:ws:<wsHash16>`）

```ts
export interface WorkspaceDispatchPresetV1 {
  workspacePath: string
  smartRouting?: boolean          // v1.0 既有
  leanCoding?: boolean            // [v1.1 增量] 单工作区开关覆写（支持全局关 + 单仓开）
  leanCodingLevel?: LeanCodingLevel // [v1.1 增量] 单工作区档位覆写
  // agent?, model?, effort?, launchSurface?, deliveryMode?, workspaceIsolation?, autoFocus?, baseBranch?, updatedAt 零变更
}
```

#### (3) `~/.agents/skills/.flowdeck-skills.json`（`schemaVersion: 1` 不升版）

```ts
export interface ManagedSkillEntry {
  treeSha256: string
  fileCount: number
  ownership?: 'bundled' | 'user-opted-in' | 'optional-pack' // [v1.1 扩展枚举]
  packId?: string                 // [v1.1 增量] 例如 'ponytail'；核心 27 技能省略此字段
  version?: string
  lang?: SkillLang
  migratedFrom?: 'deck' | 'tar'
}
```

#### (4) 离线 `--spec-file` 首部 `FLOWDECK-META v3`（保持 `v: 3` 与 `<= 1,024 B`）

```ts
export interface FlowDeckSpecMetaV3 {
  v: 3
  // 既有字段：planId, ticketKey, roleKey, track, isolation, plannedPrimary, selectedAgent,
  // selectedModel, selectedEffort, routingDecision, hopIndex, ...
  leanLevel?: 'lite' | 'full' | 'ultra' // [v1.1 增量] 仅生效档位非 'off' 时写入；'off' 时省略
}
```

### 1.3 无损升级与 `1.1.0 → 1.0.0` 安全回滚契约

| 场景 | 必须保证的行为与回滚不变量 |
| --- | --- |
| **`1.0.0 → 1.1.0` 就地升级** | 零数据迁移脚本需求；`config.json` 与 `ui-prefs.json` 原样可读，省略 `modules.leanCoding` 视为 `false`；`migration-state.json` 不重跑双旧插件迁移；宿主不弹权限变更提示。 |
| **用户关闭 `Lean Coding Module`（全局 `false` 且无工作区覆写 `true`）** | 立即停止所有 L3 注入与 L4 扫描；对 `~/.agents/skills/` 中 `packId === 'ponytail'` 且目录 `treeSha256` 匹配未修改基线的技能目录与 **Managed Symlink** 执行哈希安全回收（用户手改副本原样保留并给出非阻断提示）；若仓内 `AGENTS.md` 存在 `flowdeck:lean-coding` 块，**绝不静默改写仓库文件**，在 **Environment & Settings** 挂出 1 键「清理精简编码规则块」动作（100% 不碰 `flowdeck:rules`）。 |
| **`1.1.0 → 1.0.0` 紧急降级回滚** | v1.0 的 `config-store.ts`、`ui-prefs.json` 读取器与 `parseSpecMeta` 均安全忽略未知可选键（`modules.leanCoding`、`leanCoding`、`leanCodingLevel`、`packId`、`leanLevel`）；降级前若曾开启模块，用户只需先在 v1.1 关闭模块（或卸载后清理未修改的 `ponytail*` 目录与可选 `AGENTS.md` 块），其余工单账本、智能路由、冷却与 27 项核心技能 **0 字节受损**。 |

---

## 2. `Lean Coding Module` 与多上游 `Optional Skill Pack`（L1/L2，`ADR-0011`）

### 2.1 物理目录隔离布局与核心 27 技能完全解耦

核心 27 项 `mattpocock/skills` 与可选包在物理目录、类型真源和就绪度探测上实现完全隔离：

```text
plugins/flowdeck/
├── skills/                             # [锁定不动] 27 项核心英文技能（83 files，11 模型可见 / 16 仅显式调用）
├── skills-zh/                          # [锁定不动] 27 项核心中文技能（52 files）
└── skills-packs/                       # [v1.1 新增] 物理隔离的多上游 Optional Skill Pack 根目录
    └── ponytail/
        ├── en/
        │   ├── ponytail/SKILL.md
        │   ├── ponytail-review/SKILL.md
        │   ├── ponytail-audit/SKILL.md
        │   └── ponytail-debt/SKILL.md
        └── zh/
            ├── ponytail/SKILL.md
            ├── ponytail-review/SKILL.md
            ├── ponytail-audit/SKILL.md
            └── ponytail-debt/SKILL.md
```

- **核心 27 技能就绪度冻结**：`packages/flowdeck/src/shared/matt-skills.ts` 保持导出精确 27 项 `MATT_SKILL_PROBE_NAMES` 与 `SKILLS`；**Onboarding Card**（`onboarding.ts`）与 **Deck Checks** 的技能就绪判定仅锚定此 27 项，绝不将可选包是否安装计入未就绪或阻塞项。
- **可选包独立元信息模块**：新增 `packages/flowdeck/src/shared/optional-skill-packs.ts`，定义 `OptionalSkillPackMeta`、`OPTIONAL_SKILL_PACKS`（当前含 `id: 'ponytail'`，`moduleKey: 'leanCoding'`，4 项技能名及 `importance` 标注），并在 `packages/flowdeck/config/copy/skilldesc.yaml` 补齐 4 项技能的中英文说明词条（由 `gen-config.mjs` 生成，仅在 `effectiveLeanCoding(W) === true` 时展示于 **Quick Skill Float**）。

### 2.2 `skills-source.json` Schema v2 与 `skills-manifest.mjs` 多上游 CLI

升级 `packages/flowdeck/skills-source.json` 为 **`schemaVersion: 2`**（顶层保留 `core` 对应 `mattpocock/skills`，新增 `optionalPacks[]` 数组容纳多上游包）：

```json
{
  "schemaVersion": 2,
  "updatedAt": "2026-12-21",
  "core": {
    "id": "mattpocock",
    "upstreamRepo": "https://github.com/mattpocock/skills",
    "version": "v1.3.2",
    "expectedSkillCount": 27,
    "expectedModelVisibleCount": 11,
    "trees": {
      "en": { "dir": "plugins/flowdeck/skills", "metaFiles": ["VERSION"], "fileCount": 83, "treeSha256": "...", "skills": {} },
      "zh": { "dir": "plugins/flowdeck/skills-zh", "metaFiles": ["VERSION"], "fileCount": 52, "treeSha256": "...", "skills": {} }
    },
    "combinedSha256": "..."
  },
  "optionalPacks": [
    {
      "id": "ponytail",
      "moduleKey": "leanCoding",
      "upstreamRepo": "https://github.com/DietrichGebert/ponytail",
      "version": "v5.4.0",
      "commitSha": "c018488",
      "expectedSkillCount": 4,
      "expectedModelVisibleCount": 0,
      "includedSkills": ["ponytail", "ponytail-review", "ponytail-audit", "ponytail-debt"],
      "excludedSkills": ["ponytail-task-to-pr", "ponytail-gain", "ponytail-help"],
      "overlaySpecSha256": "...",
      "trees": {
        "en": { "dir": "plugins/flowdeck/skills-packs/ponytail/en", "fileCount": 4, "treeSha256": "...", "skills": {} },
        "zh": { "dir": "plugins/flowdeck/skills-packs/ponytail/zh", "fileCount": 4, "treeSha256": "...", "skills": {} }
      },
      "combinedSha256": "..."
    }
  ]
}
```

- **`skills-manifest.mjs` 多源 CLI 契约**：
  - `--verify`（默认校验全部 `core` + 所有 `optionalPacks[]`）：校验 `core` 27 项（`11` 可见 / `16` 仅用户调用、`matt-skills.ts` 27/27 对齐），并逐包校验每个 `optionalPacks[i]` 的文件完整性、`en`/`zh` 1:1 技能名对齐、`expectedSkillCount`、`expectedModelVisibleCount === 0`（每份 `SKILL.md` frontmatter 必须含 `disable-model-invocation: true`）、无 `excludedSkills` 残余、`overlaySpecSha256` 与确定性边界声明存在性。
  - `--import <dir> [--pack <packId>] [--lang en|zh|both] [--version <tag>] [--commit <sha>]`：不传 `--pack` 时仅更新 `core`（**绝不触碰或删除 `plugins/flowdeck/skills-packs/`**）；传 `--pack ponytail` 时仅从上游目录筛选 `includedSkills`、自动剔除上游 `plugin.json` 与 `excludedSkills`、重放确定性薄 **Overlay** 并更新该 pack 哈希。
  - `--rehash [--pack <packId>]`：按目标重算 `treeSha256`、`combinedSha256` 与 `overlaySpecSha256`。

### 2.3 7 项技能取舍与确定性薄 Overlay 规范

| 上游技能（`ponytail@v5.4.0`） | 处置 | 模型可见性（frontmatter） | 确定性薄 Overlay 规则（`--import --pack ponytail` 重放 + CI 审计） |
| --- | :---: | :---: | --- |
| **`ponytail`** | **保留** | `disable-model-invocation: true`（`+0 tok`） | ① 注入 frontmatter `disable-model-invocation: true`；② 正文顶部注入 3 行 FlowDeck 优先级声明（显式调用 `/tdd` 时红绿测试先行优先、显式调用 `/codebase-design` 时深度模块/接缝优先，精简编码纪律作用于绿灯与常规实现）；③ 剥离/替换对已剔除 `/ponytail-help`、外部 `/plugin` 与 `band` CLI 的失效指引，指向 FlowDeck **Environment & Settings**。 |
| **`ponytail-review`** | **保留** | `disable-model-invocation: true`（`+0 tok`） | ① 注入 frontmatter `disable-model-invocation: true`；② 正文顶部注入 2 行分工声明：`ponytail-review` 专注六维生产风险/跨调用点回归/过度设计单轴审计；仓库规范 + 需求 Spec 双轴并行评审请用 `code-review`。 |
| **`ponytail-audit`** | **保留** | `disable-model-invocation: true`（`+0 tok`） | 仅注入 frontmatter `disable-model-invocation: true`（与 `improve-codebase-architecture` 互补，聚焦生产缺陷、安全、并发/扩展性、缺失高风险测试、热点与死代码）。 |
| **`ponytail-debt`** | **保留** | `disable-model-invocation: true`（`+0 tok`） | 仅注入 frontmatter `disable-model-invocation: true`（纯只读盘点 `shortcut:` 注释并标记缺少复审触发条件的 `no-trigger` 条目）。 |
| **`ponytail-task-to-pr`** | **剔除** | — | 硬绑 GitHub `gh` CLI（不兼容 GitLab/Gitea/Local），绕过 **Ticket Worktree** / **Orchestration Run** / `pr` 模板。 |
| **`ponytail-gain`** | **剔除** | — | 静态基准营销图表，明确禁止测量当前仓库。 |
| **`ponytail-help`** | **剔除** | — | 硬编码外部 Claude `/plugin`、Codex `$ponytail:*` 与 `band` 命令，误导 FlowDeck 用户。 |

### 2.4 全局 `Canonical Skill Root` 投影触发与 SHA-256 哈希安全清理

因 **Canonical Skill Root**（`~/.agents/skills/`）为机器全局路径，而 `Lean Coding Module` 支持单工作区覆写，**Skill Projection**（`plugins/flowdeck/src/migration/skill-projection.ts`）执行以下确定性规则：

1. **生效判断**：
   - 单工作区生效态：`effectiveLeanCoding(W) = workspacePreset(W)?.leanCoding ?? config.modules.leanCoding ?? false`。
   - 全局投影触发器：`shouldProjectPonytailPack = (config.modules.leanCoding === true) || anyWorkspacePresetHas(p => p.leanCoding === true)`。
   - **兄弟工作区零 Token 隔离证明**：4 项技能全量强制 `disable-model-invocation: true`，故即使仅为一个工作区开启 `leanCoding: true` 而将其投影至 `~/.agents/skills/`，其余未开启工作区的模型可见 `<skills>` 仍严格增加 **`0 tok`**；同时 **Quick Skill Float**、L3 注入与 L4 观测均严格按 `effectiveLeanCoding(W)` 做单工作区隔离。
2. **受保护写入与来源追踪**：
   - 所有写入经 `.flowdeck-skills.lock` 串行化、过 **Coexistence Guard** 与 `ORCA_RESERVED_SKILL_NAMES`（11 项保留名）拦截；若目标目录已存在未登记于 `.flowdeck-skills.json` 的外部 `ponytail*` 技能（如用户独立安装的 Ponytail），**绝不静默覆盖**，记入冲突/共存提示。
   - 投影成功后在 `.flowdeck-skills.json` 写入 `ownership: 'optional-pack'`、`packId: 'ponytail'`、`version`、`lang` 与 `treeSha256`。
3. **全关态 SHA-256 哈希安全回收**：
   - 当 `shouldProjectPonytailPack` 为 `false`（全局为 `false` 且所有工作区覆写均非 `true`）时，投影协调器扫描 `.flowdeck-skills.json` 中 `packId === 'ponytail'` 条目：
     - 用 `hashTree` 重算盘上技能目录哈希，与清单 `treeSha256`（或捆绑 EN/ZH LF/CRLF 已知基线哈希）比对；
     - **完全一致（未手改）**：安全删除 `~/.agents/skills/ponytail*` 目录、移除各 Agent 目录指向该目录的 **Managed Symlink**，并清理 `.flowdeck-skills.json` 对应条目；
     - **哈希不匹配（用户已手改）**：**100% 保留不动**，从托管条目移除并标注保留记录，在 **Environment & Settings** 展示非阻断提示。

---

## 3. L3 运行态档位、跨 Agent 双通道确定性注入与 `Role Persona` 差分联动（`ADR-0012`）

### 3.1 四级档位解析优先级与无落盘会话指令

`Lean Coding Level` 取值集合为 `'off' | 'lite' | 'full' | 'ultra'`，由 `config-store.ts` 新增纯函数 `resolveEffectiveLeanCodingLevel()` 按严格 4 级优先级确定性解析：

1. **Level 1 — 生效模块门控（最高优先）**：若 `effectiveLeanCoding(W) === false`，结果无条件强制为 **`'off'`**（零注入、零元字段）。
2. **Level 2 — One-off / Confirm Dispatch 覆写**：单次派发请求显式传入 `leanCodingLevel` 时仅对本次派发生效，绝不回写 `config.json` 或 `ui-prefs.json`。
3. **Level 3 — Workspace Dispatch Preset**：读取 `ui-prefs.json` 中该工作区的 `leanCodingLevel`。
4. **Level 4 — Global Default**：读取 `config.json` 的 `leanCoding.defaultLevel`，缺省为 **`'full'`**。

- **临时会话指令 `/ponytail lite|full|ultra|off`**：用户在任意 **Chat Session** 或 **Terminal Session** 中手动输入 `/ponytail <level>` 仅作用于当前会话上下文（**ephemeral**），**0 磁盘写入、0 跨会话标志文件竞态、0 双头配置漂移**。

### 3.2 通道 1：Dispatch 链确定性注入与 7 份内置 `Role Persona` 差分预算

无需任何外部 Agent 私有脚本 Hook，Worker 在派发链路内确定性将精简编码纪律注入以下全部路径，覆盖 100% Orca Agent（`claude`、`codex`、`antigravity`、`gemini`、`dsh`、`opencode`、`hermes`）：

- **Path A（Orchestration Run）**：离线编译进每个 **Worker** 对应的 `specs/<ticketKey>.md`；**Coordinator Execution Pack**（`coordinator-pack.md`）内严格保持 **`0 B`** 精简编码纪律正文，零领队上下文税。
- **Path B（Quick Dispatch / Confirm Dispatch / Demand Auto-Dispatch 单票直跑）**：编译进单票 **Role Brief**，同样服从 `PATH_B_ROLE_BRIEF_MAX_BYTES = 8,192 B` 总上限。
- **零预算放宽不变量**：注入片段严格在既有 `ADR-0010` 预算天花板内扣减（`SPEC_FILE_MAX_BYTES = 12,288 B`、`PATH_B_ROLE_BRIEF_MAX_BYTES = 8,192 B`、`ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B`、`FLOWDECK_META_MAX_BYTES = 1,024 B`），从 Guardrails/Context 预算内划拨，绝不侵占 `ROLE_BRIEF_MAX_PERSONA_BYTES` 角色本体，且在 `brief-builder.ts` 截断流水线中受保护不被误截掉安全护栏。

#### 7 份内置 `Role Persona` 与自定义角色差分注入矩阵

| 角色分类 | 精确角色键 / 匹配条件 | `lite` 注入内容 | `full` 注入内容 | `ultra` 注入内容 | 硬字节上限（UTF-8） | 优先级与护栏条款 |
| --- | --- | --- | --- | --- | :---: | --- |
| **代码与测试编写类** | `builtin/implementer`、`builtin/tester`；自定义 `writeTools: true`（排除纯文档类 `writer`） | 最小必要实现、禁止无关重构、保留既有校验与测试、使用 `shortcut:` 标注妥协 | `lite` 全部 + 明确列出跳过的范围/未覆盖边界与风险、优先复用现有抽象 | `full` 全部 + 动手前质疑需求与新增抽象/依赖的必要性 | **`<= 600 B`**（`LEAN_CODING_BRIEF_MAX_BYTES_WRITER`） | **显式 TDD 红绿优先条款**：当角色为 `implementer`/`tester` 或工单要求 TDD 时，红→绿测试先行优先于“先写代码再补单测”，精简编码纪律管束绿灯实现最小化；绝不删减校验、错误处理或回归测试。 |
| **评审与诊断类** | `builtin/reviewer`、`builtin/debugger` | 轻量检查：标出过度抽象/膨胀代码及缺少复审触发条件的 `shortcut:` 注释 | 同左（覆盖六维最小必要代码与未清理死代码检查） | 同左 + 质疑本次变更的范围扩张与新增依赖 | **`<= 250 B`**（`LEAN_CODING_BRIEF_MAX_BYTES_REVIEWER`） | 绝不压制 `reviewer` 的 Standards + Spec 双轴评审，或 `debugger` 的根因实证排查。 |
| **架构设计类** | `builtin/architect` | **`0 B`**（不注入） | **`0 B`**（不注入） | 2 行范围质疑与防过早抽象提示 | **`0 B`**（`lite`/`full`）<br>**`<= 200 B`**（`ultra`，`LEAN_CODING_BRIEF_MAX_BYTES_ARCHITECT_ULTRA`） | 保护深度模块与接缝设计自由；显式 `/codebase-design` 优先于微观最少行数。 |
| **调研与文档类** | `builtin/researcher`、`builtin/writer` | **`0 B`** | **`0 B`** | **`0 B`** | **`0 B`** | 零干扰一手信源调研与文档清晰度。 |

- **`shortcut:` 注释契约**：所有编写类与评审类注入文本统一声明标准单行注释格式，与 `/ponytail-debt` 100% 兼容：
  ```text
  shortcut: <compromise> — revisit when <trigger>
  ```
- **`FLOWDECK-META v3` 溯源字段**：`brief-builder.ts` 的 `formatFlowDeckMetaComment` 在生效 `leanLevel !== 'off'` 时写入 `"leanLevel": "lite" | "full" | "ultra"`（约 `20 B`，严格在 `FLOWDECK_META_MAX_BYTES = 1,024 B` 之内）；`'off'` 时省略该键以保持与 v1.0 逐字节一致。

### 3.3 通道 2：独立 `AGENTS.md` `Explicit Rule Opt-in` 块与非静默漂移同步

为覆盖用户在 Orca 中直接发起的手动自由对话（非 FlowDeck 派发入口），`plugins/flowdeck/src/migration/rules-opt-in.ts` 新增与 `flowdeck:rules` 完全解耦的第二组独立标记块：

- **精确锁定标记文法**：
  ```html
  <!-- flowdeck:lean-coding:start v1 level=full -->
  ...高密度浓缩精简编码纪律...
  <!-- flowdeck:lean-coding:end -->
  ```
  - 合法 `level` 取值：`lite` | `full` | `ultra`（`off` 态严禁写入，仅提示清理）。
  - **独立硬体积门禁**：`AGENTS_LEAN_CODING_MAX_CHARS = 900`（实测浓缩至 `~650–850 chars / ~210–230 tok`，约为上游 `2,721 c` 的 1/3），对既有 `AGENTS_RULES_MAX_CHARS_ON = 600` 与 `AGENTS_RULES_MAX_CHARS_OFF = 400` **零侵占、零互相干扰**。
  - **必备浓缩条目**：当前生效档位（`lite`/`full`/`ultra`）行为定义、最小必要代码阶梯、不可突破的校验/错误处理/测试保护红线、`shortcut: <compromise> — revisit when <trigger>` 格式、以及 `/tdd` 与 `/codebase-design` 显式优先声明。
- **状态机与安全护栏**：
  - `getLeanCodingRulesStatus(workspacePath, effectiveEnabled, effectiveLevel)` 返回精确状态：
    - `'absent'`：未写入该块；
    - `'present'`：已写入且块内 `level` 与当前生效档位一致且 `effectiveEnabled === true`；
    - `'outdated'`：已写入，但 `level` 与当前生效档位不一致（或为无参数旧标记），需要用户点击「同步精简编码规则块」；
    - `'stale_disabled'`：已写入，但当前工作区 `effectiveLeanCoding(W) === false` 或 `effectiveLevel === 'off'`，需要用户点击「清理精简编码规则块」；
    - `'malformed'`：检测到未配对、重复、嵌套或乱序起止标记——**硬拒绝写入与清理**，原文件 0 字节改动并返回明确修复指引。
  - **严格非静默契约**：在面板切换 `modules.leanCoding` 或 `leanCodingLevel` 时，**永不静默修改仓库 `AGENTS.md`**（零污染 `git status`）；所有写入/同步/清理仅由用户显式点击按钮经 `flowdeck.rules.leanCoding.sync` / `remove` 触发，并复用原子文件事务锁与 `flowdeck:rules` 互不覆盖。

### 3.4 外部独立 Ponytail 只读共存探测（`coexistence-guard.ts`）

在环境探测与 **Environment & Settings** 打开时，新增严格只读的 `detectExternalPonytailCoexistence()`（**绝不修改任何外部文件**）：

1. 检查 `~/.agents/skills/ponytail*`（以及 `~/.claude/skills/ponytail*`）中是否存在**未登记在 `.flowdeck-skills.json`** 的独立安装目录或外部软链；
2. 只读解析 `~/.claude/settings.json`（缺失或非法 JSON 静默 fail-open），检测 `hooks` 中是否包含外部 `ponytail` 脚本引用；
3. 被动检查本地 `${XDG_CONFIG_HOME:-$HOME/.config}/ponytail/band/` 目录是否存在（仅 `stat` 目录存在性，在 `bandBridge === false` 时**绝不读取任何 CSV**）。
4. 当检出外部独立 Ponytail 且当前工作区 `effectiveLeanCoding(W) === true` 时，在 **Environment & Settings** 展示非阻断告警横幅，诚实披露可能出现重复指令注入，并给出双通道生效覆盖面摘要（Dispatch 100% 跨 Agent vs 自由对话 `AGENTS.md` 块状态 vs 外部 Ponytail 状态）。

---

## 4. L4 双轨观测规格、`Observation Coverage` 三态契约与 `SkillLens` 边界（`ADR-0013`）

### 4.1 FlowDeck 原生 `Code Hygiene Snapshot`（唯一 `orca-compat` 子进程边界）

#### (1) `plugins/flowdeck/src/orca-compat/git-hygiene.ts`（Git 子进程唯一落点）

严格遵守 `ADR-0009` 单一 `node:child_process` 边界——所有本地 `git` 命令（`git rev-parse --is-inside-work-tree`、`git diff --name-only`、`git diff -U0`、`git grep -I --untracked`）必须收口在 `plugins/flowdeck/src/orca-compat/git-hygiene.ts`，复用 `cli-transport.ts` 的安全子进程纪律：

- 强制 `{ shell: false }`；
- 剥离全部 6 项 `ORCA_*` 环境变量（`ORCA_AGENT_SESSION_ID`、`ORCA_AGENT_SESSION_SPAWN_TOKEN`、`ORCA_TERMINAL_HANDLE`、`ORCA_STRUCTURED_SESSION`、`ORCA_ENVIRONMENT`、`ORCA_PAIRING_CODE`），并注入 `GIT_LITERAL_PATHSPECS=0`、`GIT_ICASE_PATHSPECS=0`；
- 单条 `git` 命令硬超时 **`3,000 ms`**（`HYGIENE_GIT_TIMEOUT_MS`）、`maxBuffer = 4 MiB`（`HYGIENE_GIT_MAX_BUFFER_BYTES`）；
- **100% Fail-Open**：超时、非零退出码或输出解析异常时绝不抛出或阻塞 `WorkRoute`，安全降级为诚实的 `partial` / `unobserved` 快照。

#### (2) 四项原生代码卫生算法规格

| 指标 | 确定性算法与常量契约 | 边界与诚实展示规则 |
| --- | --- | --- |
| **符号复用率** (`reuse_pct`, `reused`, `new`) | 沿用 5 语言顶层定义正则（Python `.py`；JS/TS `.js/.jsx/.ts/.tsx/.mjs/.mjsx/.mts/.mtsx/.cjs/.cjsx/.cts/.ctsx`；Go `.go`；Rust `.rs`；Ruby `.rb`）；保留完整 `SKIP_DIR`（`node_modules`, `.git`, `dist`, `build`, `out`, `vendor`, `venv`/`.venv`, `__pycache__`, `coverage`, `.next`, `target`, `migrations`, `fixtures`, `test(s)`/`__tests__`/`spec`）、`SKIP_FILE`（`test_*`, `*_test.*`, `*.test.*`, `*.spec.*`, `*.gen.*`, `*.min.*`, `*.d.*`）与 24 词 `GENERIC` 过滤表（`main`, `init`, `run`, `get`, `set`, `test`, `setup`, `open`, `close`, `read`, `write`, `start`, `stop`, `load`, `save`, `update`, `create`, `delete`, `handle`, `render`, `index`, `new`, `call`, `apply`）；对比工作区 `git diff` 增删行与 `git grep -I --untracked -nE` 仓库既有顶层定义。 | `reused + created < 3`（`HYGIENE_MIN_REUSE_SYMBOLS`）时 `reusePct = null`（界面渲染 `—`，绝不显示虚假 `0%`）；否则 `Math.round((reused / (reused + created)) * 100)`。 |
| **悬空调用点** (`callers_open`) | 对本地 diff 中删除或重命名的顶层符号（旧定义存在、新定义缺失），执行 `git grep -I --untracked -nw -e <name>`；若全仓已无剩余定义但仍存在匹配 `(?<![\w$])<name>\s*\(` 的调用点，记录 `{ symbol, file, line }` 至 `locations[]`。 | 未观测时 `openCount = null`（渲染 `—`，绝不伪造 `0 issues`）；折叠态仅在 `openCount > 0` 时展示告警胶囊。 |
| **编辑后测试状态机** (`tests`: `none \| pass \| fail \| stale`) | **双源融合**：① 扩展 `work-route-runtime.ts` 只观测 Hook `handleToolAfterHook`（见下节 M7 纯度契约）；② 消费 **Orchestration Run** 已有只读 `worker-read` 轮询结果。异步排空层用 18 套件 `TEST_CMD` 正则识别测试命令、`testCounts` 提取通过/失败计数：成功测试 → `'pass'`，失败测试 → `'fail'`；此后任一次成功的 `Edit`/`Write` 触及 5 语言源码或测试文件，即刻将 `'pass' \| 'fail'` 翻转至 **`'stale'`**。 | 若工作区本周期既无 `agent.tool.after` 测试事件也无 `worker-read` 信号（如自由 ACP Chat 或 Codex CLI），`tests.state = null` 且覆盖面标 `partial`（`git_only_no_test_hook`），界面渲染 `—`，绝不伪造 `pass`。 |
| **`shortcut:` 技术债** (`shortcutCount`, `noTriggerCount`) | 只读扫描本地工作区/变更源码中的单行 `shortcut:` 注释，统计总数并校验是否含有效复审触发条件（`revisit when <trigger>`），缺失则计入 `noTriggerCount`（与 `/ponytail-debt` 规则一致）。 | 仅本机 Git 仓且 `effectiveLeanCoding(W) === true` 时运行；非本机/非 Git 时均为 `null`（`—`）。 |

#### (3) `agent.tool.after` O(1) 有界扩展（守卫 M7 `< 5 ms` 红线）

在 `plugins/flowdeck/src/work-route-runtime.ts` 的 `handleToolAfterHook`（v1.0 基线实测 `avg=0.0019ms`, `p95=0.0019ms`）内做严格受限的 O(1) 扩展：

- **内存态布尔快门**：维护由配置/预设变更异步刷新的内存 `Set<string>`（已开启 `Lean Coding Module` 的工作区路径/ID），同步回调内 0 磁盘读取、0 RPC、0 正则、0 日志。
- **白名单扩展**：除既有 5 项 `flowdeck_*` + 5 项兼容 `deck_*` 写工具外，仅当该工作区处于内存开启集合时，O(1) 放行 `Bash`、`Edit`、`Write`（含常见别名如 `run_command`/`edit_file`/`write_file` 经静态 `Map` O(1) 映射）。
- **有界原语提取（绝不克隆全量输出）**：压入既有 `HOOK_QUEUE_MAX = 500` 队列的条目仅拷贝受硬限截断的原始字段：
  - `tool`、`workspaceId`、`terminalId`、`agent`、`at`；
  - `command`：仅 `Bash` 类，截断 `<= 256 chars`（`HYGIENE_HOOK_COMMAND_MAX_CHARS`）；
  - `filePath`：仅 `Edit`/`Write` 类，截断 `<= 512 chars`（`HYGIENE_HOOK_FILEPATH_MAX_CHARS`）；
  - `isError`：`boolean`；
  - `outputTail`：仅 `Bash` 类，仅截取末尾 `<= 4,096 B`（`HYGIENE_HOOK_OUTPUT_TAIL_MAX_BYTES`）。
- 全部正则分类（`TEST_CMD`、`testCounts`）与状态机流转一律在 `queueMicrotask` 异步消费阶段执行，确保同步回调栈 **`avg < 5 ms` 且 `P95 < 5 ms`**（即使面对 `128 KiB` 超大工具输出）。

### 4.2 执行时机、非本机 Fail-Closed 与大 Diff 截断护栏

1. **严禁高频触发**：禁止在按键输入、`fs.watch` 抖动、TTL 内切页签或高频定时器中执行 Git 扫描。
2. **仅允许两类异步触发**：
   - 本机 `agent.status.changed` 落入 **`done`** 或 **`waiting`** 状态：按工作区防抖 **`>= 3,000 ms`**（`HYGIENE_DEBOUNCE_MS`），单飞合并（single-flight），结果缓存 **`15,000 ms`** TTL（`HYGIENE_CACHE_TTL_MS`）；
   - 用户在 `WorkRoute` 代码卫生条或 **Environment & Settings** 点击手动刷新（绕过 TTL，仍保单飞合并）。
3. **非本机与非 Git 严格 Fail-Closed**：调用 `classifyEnvironmentCapability(hostId)` 判定：凡 `relayed-wsl`、`wsl`、`ssh`、`paired-server` 或本机非 Git 目录，**执行 `0` 条子进程、触发 `0` 次 WSL 唤醒**，直接返回 `coverage.state = 'unobserved'`，原因码分别为 `'remote_host_skipped'` 或 `'non_git_workspace'`。
4. **大 Diff 有界截断护栏**：扫描前先检查变更文件数与 diff 字节数；若变更文件 **`> 50`**（`HYGIENE_DIFF_MAX_FILES`）或 diff **`> 500 KiB`**（`512,000 B`，`HYGIENE_DIFF_MAX_BYTES`），按字典序确定性截断至前 `50` 个源码文件 / `500 KiB` 切片内计算有界指标，并将覆盖面标记为 **`'partial'`**、原因码追加 **`'diff_truncated'`**。

### 4.3 可选只读 `External Band Bridge`（`leanCoding.bandBridge`，默认 `false`）

由独立模块 `plugins/flowdeck/src/hygiene/band-bridge.ts` 实现，受 `config.leanCoding?.bandBridge === true && effectiveLeanCoding(W) === true && hostKind === 'local'` 三重门控：

- **只读解析源**：仅用 Node `fs.readFile` 只读访问 `${XDG_CONFIG_HOME:-$HOME/.config}/ponytail/band/` 下的 `<project>.csv`（RFC 4180 17 列格式）与 `board-threads.json`，解析汇总 `costUsd`、`tokensTotal`、`tokensOutput`、`agentMinutes`、12 周会话/活跃周趋势以及本地 `board.html` 路径引用（仅做展示/复制路径，绝不通过仅支持 `http(s)` 的 `openExternal` 盲开）。
- **四项硬禁令**：① 绝不写 CSV 或创建任何文件；② 绝不创建或读取 `.ponytail-writer` / `.agy-band.lock` 锁文件；③ 绝不内嵌模型定价表；④ 绝不扫描 `~/.claude/projects/*.jsonl`。
- **Fail-Open 容错**：文件缺失、空表、坏行或上游升级新增列时一律静默降级返回 `externalBand: null`，不影响原生 `Code Hygiene Snapshot`。
- **强制外部归属标注**：只要返回非空 `externalBand`，必须在 `coverage.reasons` 附加 `'external_claude_band_only'`，并在字段与 UI 强制显示 **`External Ponytail Ledger (Claude Code only)`** / **`外部 Ponytail 账本（仅 Claude Code）`**，杜绝用户将 Claude 单 Agent 历史费用误认为跨 Agent 消耗。

### 4.4 三态 `Observation Coverage` 契约与 `SkillLens` 边界

`CodeHygieneSnapshot` 精确类型定义（落入 `packages/flowdeck/src/shared/lean-coding-types.ts` 并由 `orca-types.ts` 重导出）：

- **`ObservationCoverageState`（3 态）**：`'observed' | 'partial' | 'unobserved'`
- **`ObservationCoverageReason`（7 原因码）**：
  1. `'local_git_and_hook'`：本机 Git 扫描与测试态 Hook/`worker-read` 均已覆盖（`observed`）；
  2. `'git_only_no_test_hook'`：本机 Git 已观测，但无测试态 Hook/`worker-read` 信号（`partial`，`tests.state = null` 渲染 `—`）；
  3. `'diff_truncated'`：本地变更超 `50` 文件或 `500 KiB` 触发有界截断（`partial`）；
  4. `'non_git_workspace'`：本机目录非 Git 仓库（`unobserved`）；
  5. `'remote_host_skipped'`：`relayed-wsl`/`wsl`/`ssh`/`paired-server` 宿主页 fail-closed 跳过（`unobserved`）；
  6. `'module_disabled'`：`effectiveLeanCoding(W) === false`（`unobserved`）；
  7. `'external_claude_band_only'`：附加标示 `externalBand` 仅来自外部 Claude Code Ponytail 账本。
- **零虚假零值铁律**：`unobserved`（及 `< 3` 符号样本）下所有对应指标在数据层为 `null`、在展示层为 **`—`**，严禁渲染 `0%`、`0 issues`、`tests: pass` 或 `$0.00`。
- **`SkillLens` 不可逾越边界**：`Code Hygiene Snapshot` 仅保留当前工作区的即时状态（纯内存 TTL 缓存，**零持久化跨会话账本**）；30 天跨会话诊断（`S_obs`、**Post-Adopt Baseline**、P1 回归、`tokenGrowthRatio`、P2 模型错配、P3 缺陷摘录、`readBeforeEditRatio`、`verifyAfterEditRatio`）与 `history:read` 永久归属未来独立 `SkillLens` 插件。

---

## 5. 窄侧栏轻量 `h()` DOM UI 增量规格（承接 `#128` 原型）

### 5.1 既有五大界面增量落位（零新页签 / 零新顶栏项 / 零新状态栏项）

所有 v1.1 UI 严格复用现有零 React 轻量 `h()` DOM 运行时（`packages/flowdeck/src/panel/ui-runtime.ts`）、`--orca-*` 语义 CSS 变量与 `@container fd-pane`（`280px–380px` 深浅双色零横向溢出），**`panel/app.js <= 768 KiB`** 硬上限不变（v1.0 基线 `236 KiB`，余量充裕）：

| 既有界面 | `effectiveLeanCoding(W) === true` 增量呈现 | `effectiveLeanCoding(W) === false` 退化行为 |
| --- | --- | --- |
| **1. `WorkRoute` 顶部代码卫生条**（`#128` **结构候选**验证落点） | 紧邻 Smart Routing 并发/冷却态势条下方挂载 1 行可折叠 **Code Hygiene** 条：<br>• **折叠态（1 行）**：`Lean Coding Level` 胶囊（`lite`/`full`/`ultra`）+ `reuse_pct`（或 `—`）+ `tests` 状态胶囊（`pass`/`fail`/`stale`/`—`）+ `callers_open` 告警胶囊（**仅 `openCount > 0` 时出现**）+ `shortcut:` 计数（或 `—`）+ 展开箭头。<br>• **展开态**：悬空调用 `file:line` 列表、`shortcut:` 总数与 `no-trigger` 计数、手动刷新按钮、显式 `Observation Coverage` 状态胶囊与原因说明；若 `leanCoding.bandBridge === true` 且匹配到外部项目 CSV，条件展示 1 行只读摘要（`cost_usd` / tokens / `agent_minutes` / 12 周趋势 / `board.html` 本地路径），强制附 **`外部 Ponytail 账本（仅 Claude Code）`** 归属标签。 | **0 DOM 节点**（组件完全不挂载，零高度、零事件监听）。 |
| **2. `Quick Skill Float`（快捷技能浮层）** | 在核心 27 项技能下方分组展示 `可选技能包 · Ponytail`（4 项：`/ponytail`、`/ponytail-review`、`/ponytail-audit`、`/ponytail-debt`），支持搜索、双语文档阅读与 **Quick Dispatch**。 | **0 条目**（4 项完全隐藏）。 |
| **3. `Workspace Dispatch Preset`（本仓派发预设浮层）** | 增设 2 行紧凑控件：`精简编码模块`（`跟随全局 / 开启 / 关闭`）与 `精简编码档位`（`跟随全局 / off / lite / full / ultra`，仅当模块有效开启时激活）。 | 仅显示 `精简编码模块：跟随全局（关闭）`，可单仓一键覆写开启（支持本仓自用验证）。 |
| **4. `Confirm Dispatch`（确认派发抽屉/表单）** | 派发参数区新增可选单次 `Lean Coding Level` 下拉覆写（默认 `跟随当前档位`，永不回写预设）；预览中标注本次生效档位（若角色为 `researcher`/`writer` 或 `architect@lite|full` 则诚实提示 `0 B` 不注入）。 | 完全隐藏档位控件。 |
| **5. `Environment & Settings`（环境与设置 → `设置` 与 `环境` 子区）** | 集中承载：① 全局 `modules.leanCoding` 总开关 + 全局 `leanCoding.defaultLevel` 选择器；② 独立 `AGENTS.md` `flowdeck:lean-coding` 块状态卡与 1 键 **「写入 / 同步 / 清理精简编码规则块」**（零干扰既有 `flowdeck:rules` 卡片，畸形标记显式报错禁写）；③ 双通道生效覆盖面表（Dispatch 100% 跨 Agent vs 自由对话 `AGENTS.md` vs 外部 Ponytail 共存告警）；④ L4 `leanCoding.bandBridge` 开关（本机被动检测到 `~/.config/ponytail/band/` 时提示可一键开启）与逐信号 `Observation Coverage` 明细。 | 保留全局开关入口（默认关闭）与外部 Ponytail 共存/残留清理提示；隐藏运行态卫生明细与 `bandBridge` 扫描结果。 |

### 5.2 新增 `flowdeck.*` RPC 与面板推送事件契约

在 `packages/flowdeck/src/shared/api-contract/index.ts` 与 `plugins/flowdeck/src/orca-types.ts` 中新增 **5 项精确类型 RPC + 1 项推送事件**（经 `gen-contract.mjs` 生成至 `protocol.ts`，SHA-256 锚定），同时向后兼容扩展既有 `flowdeck.config.get|set`、`flowdeck.skills.list|readDoc`、`flowdeck.demand.plan|dispatch` 与 `flowdeck.deliver.send`：

| RPC / 事件名 | 方向 | 请求 / 载荷契约 | 返回 / 行为 |
| --- | :---: | --- | --- |
| **`flowdeck.hygiene.get`** | Panel → Worker | `{ cwd?: string; workspaceId?: string }` | 返回 `{ enabled, level, snapshot: CodeHygieneSnapshot, coexistence: ExternalPonytailCoexistenceStatus, bandDirDetected: boolean }`（关态零子进程，直接返回 `module_disabled` 快照）。 |
| **`flowdeck.hygiene.refresh`** | Panel → Worker | `{ cwd?: string; workspaceId?: string }` | 绕过 `15s` TTL（仍保单飞合并）立即刷新本机 Git `Code Hygiene Snapshot`（关态或非本机直接 fail-closed 返回诚实 `unobserved`）。 |
| **`flowdeck.rules.leanCoding.status`** | Panel → Worker | `{ cwd?: string; workspacePath?: string }` | 返回 `{ ok, status: 'present' \| 'absent' \| 'outdated' \| 'stale_disabled' \| 'malformed', filePath?, blockLevel?, effectiveLevel, effectiveEnabled, message? }`。 |
| **`flowdeck.rules.leanCoding.sync`** | Panel → Worker | `{ cwd?: string; workspacePath?: string }` | 按当前生效 `level`（`lite`/`full`/`ultra`）显式写入或更新 `<!-- flowdeck:lean-coding:start v1 level=... -->` 块（畸形标记或 `off` 态硬拒绝，0 静默改写）。 |
| **`flowdeck.rules.leanCoding.remove`** | Panel → Worker | `{ cwd?: string; workspacePath?: string }` | 安全移除 `flowdeck:lean-coding` 块，100% 保留 `flowdeck:rules` 与仓库其余 `AGENTS.md` 内容（畸形标记硬拒绝）。 |
| **`flowdeck.hygiene.changed`** | Worker → Panel (Event) | `{ workspacePath: string; snapshot: CodeHygieneSnapshot }` | 仅在 `effectiveLeanCoding(W) === true` 且异步 `Code Hygiene Snapshot` 或 `tests` 状态机变化时推送。 |

### 5.3 既有 RPC 增量扩展（完全向后兼容）

- `flowdeck.config.get` / `flowdeck.config.set`：透传 `modules.leanCoding`、`leanCoding.{defaultLevel, bandBridge}`；保存后触发 `shouldProjectPonytailPack` 投影/回收协调、刷新 `work-route-runtime.ts` 内存布尔快门，并推送 `flowdeck.routing.updated` / `flowdeck.changed`（**绝不静默编辑 `AGENTS.md`**）。
- `flowdeck.skills.list` / `flowdeck.skills.readDoc`：仅当请求工作区 `effectiveLeanCoding(W) === true` 时在列表追加 `packId: 'ponytail'` 的 4 项技能及双语文档读取支持；否则返回精确 27 项核心技能。
- `flowdeck.demand.plan` / `flowdeck.demand.dispatch` / `flowdeck.deliver.send`：支持可选 `leanCodingLevel?: LeanCodingLevel` 单次覆写参数，回执中透出 `effectiveLeanLevel` 与差分注入摘要。

### 5.4 `#128` 窄侧栏原型验收基线衔接

- 原型产物路径：`docs/prototype/v1.1-lean-coding-narrow-pane/`（`index.html`, `styles.css`, `app.js`, `verify.mjs`, `README.md`）。
- **无头 Chrome CDP 实测验收矩阵（`node docs/prototype/v1.1-lean-coding-narrow-pane/verify.mjs`）**：
  - **布局与完整度矩阵**：**`150 / 150 PASS`**（`3` 宽度 [`280 / 320 / 380px`] × `2` 主题 [`dark / light`] × `4` 预设 [`lean_off`, `lean_observed`, `lean_partial_drift`, `lean_band_bridge`] × `6` 视图/浮层 [`workroute-collapsed`, `workroute-expanded`, `quick-skill-float`, `preset-popover`, `confirm-dispatch`, `env-settings`] + `6` 项远端 `relayed-wsl` `unobserved` 专项校验）；
  - **零缺陷计数**：`overflowFailures = 0`、`consoleErrors = 0`、`pageErrors = 0`、`0` 禁用字形（`▶/▾/▸/■`）、`0` `T1–T4` 内部代号，恒定外壳校验全绿（`3` 一级页签、`4` 顶栏按钮、`2` 状态栏项）；
  - **5 项端到端交互流全绿**：Flow A（`lean_off` 0 DOM / 0 技能 / 隐藏档位）、Flow B（`modules.leanCoding` `off → on → off → on` 无损恢复 `ultra` + `bandBridge=true`）、Flow C（`lean_observed` 折叠/展开卫生条、4 项 `+0 tok` 技能与 Confirm 实时角色差分预算）、Flow D（`lean_partial_drift` 诚实降级 `—`、`relayed-wsl` 零唤醒、非静默 `AGENTS.md` 漂移同步与外部共存告警）、Flow E（`lean_band_bridge` 仅外部 Claude Code 只读归属与 `board.html` 路径复制）。
- `P5` 实施阶段将上述 `150` 格布局校验与 `5` 项交互流全部并入生产面板 `packages/flowdeck/tests/verify-panel.mjs`（与既有 v1.0 `114` 格共同构成全量窄侧栏回归门禁）。

---

## 6. 零冲突垂直实施切片清单（6 切片 / 4 波次 DAG，可直接交棒 `/to-tickets`）

### 6.1 并发拓扑图

```mermaid
flowchart LR
    P1["Wave 1: P1\nSchema·契约·配置·预算常量底座"] --> P2["Wave 2: P2\n多上游 Optional Skill Pack\n& 哈希安全投影清理 (L1/L2)"]
    P1 --> P3["Wave 2: P3\nL3 跨 Agent 差分注入\n& 独立 AGENTS.md 块"]
    P1 --> P4["Wave 2: P4\nL4 原生 Git 卫生·Hook/worker-read\n& 只读 Band Bridge"]
    P2 --> P5["Wave 3: P5\n窄侧栏 h() DOM UI 增量\n& Worker RPC 接线"]
    P3 --> P5
    P4 --> P5
    P5 --> P6["Wave 4: P6\nB1-B10 验收·Audit·Catalog 1.1.0\n& 本仓对照验证 + Experience Pass"]
```

> **并行安全证明**：Wave 2 的 `P2`、`P3`、`P4` 写文件边界 100% 互斥零重叠（`P2` 独占 `skills-packs/` + `skills-source.json` + `skills-manifest.mjs` + `skill-projection.ts`；`P3` 独占 `brief-builder.ts` + `demand-planner.ts` + `rules-opt-in.ts` + `coexistence-guard.ts`；`P4` 独占 `orca-compat/git-hygiene.ts` + `src/hygiene/**` + `work-route-runtime.ts`），可 3 路全速并行实施，合龙后即具备完整无头可测后端。

### 6.2 逐切片零写冲突边界与交付契约

| 波次 | 切片 | 前置依赖 | 独占写目录 / 文件边界（同波严格零重叠） | 核心交付内容 | 验收标准与建议验证命令 |
| :---: | :---: | :---: | --- | --- | --- |
| **W1** | **`P1` 契约、配置、预算常量与包体积门禁底座** | 无 | `packages/flowdeck/src/shared/{token-budgets.ts,lean-coding-types.ts,optional-skill-packs.ts,api-contract/index.ts}`、`packages/flowdeck/config/copy/skilldesc.yaml`、`packages/flowdeck/scripts/{gen-contract.mjs,inspect-gate.mjs}`、`plugins/flowdeck/src/{orca-types.ts,flowdeck-contract.d.ts,protocol.ts,routing/config-store.ts}` | 落盘 `FlowDeckConfigV1` / `WorkspaceDispatchPresetV1` / `ManagedSkillEntry.packId` / `FlowDeckSpecMetaV3.leanLevel` / `CodeHygieneSnapshot` 精确类型；在 `token-budgets.ts` 新增 v1.1 常量（`AGENTS_LEAN_CODING_MAX_CHARS = 900`、`LEAN_CODING_BRIEF_MAX_BYTES_*`、`HYGIENE_*`、`OPTIONAL_PACK_PONYTAIL_*`）；在 `config-store.ts` 实现 `resolveEffectiveLeanCoding` 与 4 级 `resolveEffectiveLeanCodingLevel`；注册 5 项新 RPC + 1 项事件并重新生成 `protocol.ts`；在 `inspect-gate.mjs` 增设 `skills-packs/` 子门禁（`<= 32` 文件 / `<= 512 KiB`，零软链）。 | `npm run gen:config -- --check && npm run gen:contract -- --check && npm run check && orca plugin test plugins/flowdeck -- --test-name-pattern routing-core` 全绿；既有 17 份测试 0 回归。 |
| **W2** | **`P2` 多上游 `Optional Skill Pack` 与哈希安全投影清理（L1/L2）** | `P1` | `plugins/flowdeck/skills-packs/ponytail/{en,zh}/**`、`packages/flowdeck/skills-source.json`、`packages/flowdeck/scripts/skills-manifest.mjs`、`plugins/flowdeck/src/migration/skill-projection.ts`、`plugins/flowdeck/src/__tests__/optional-skill-packs.test.ts`、`packages/flowdeck/tests/scripts/skills-manifest.test.mjs` | 导入 `DietrichGebert/ponytail@v5.4.0`（`c018488`）4 项精选双语技能并应用确定性薄 Overlay（全量 `disable-model-invocation: true`、`ponytail` 3 行优先声明、`ponytail-review` 2 行分工声明、零失效命令引用）；升级 `skills-source.json` v2 与 `skills-manifest.mjs`（`--verify`、`--import --pack ponytail`、`--rehash`，导入 `core` 绝不删 `skills-packs/`）；升级 `skill-projection.ts` 实现 `shouldProjectPonytailPack`、`packId` 追踪与全关态 SHA-256 哈希安全回收（保留用户手改版）。 | `npm run skills:verify && npm run test:scripts && orca plugin test plugins/flowdeck -- --test-name-pattern "optional-skill-packs\|retired-skills"` 全绿；验证 `+0 tok` 模型可见增量与全关态零残留。 |
| **W2** | **`P3` L3 跨 Agent 差分注入、独立 `AGENTS.md` 块与外部共存探测** | `P1` | `plugins/flowdeck/src/routing/{brief-builder.ts,demand-planner.ts}`、`plugins/flowdeck/src/delivery.ts`、`plugins/flowdeck/src/migration/{rules-opt-in.ts,coexistence-guard.ts}`、`plugins/flowdeck/src/__tests__/{lean-coding-rules-opt-in,lean-coding-brief-budget}.test.ts` | 实现 7 份内置 Role Persona + 自定义角色差分注入（`implementer`/`tester` `<= 600 B` 含 TDD 红绿优先条款、`reviewer`/`debugger` `<= 250 B`、`architect` `0 B` / `ultra <= 200 B`、`researcher`/`writer` `0 B`），写入 Path A `--spec-file` 与 Path B Role Brief（`coordinator-pack.md` `0 B`），透传 `FLOWDECK-META v3` `leanLevel?`；在 `rules-opt-in.ts` 实现独立 `<!-- flowdeck:lean-coding:start v1 level=... -->`（`<= 900 c`）、漂移检测与畸形标记硬拒；在 `coexistence-guard.ts` 实现只读外部 Ponytail 与 `~/.config/ponytail/band/` 被动存在探测。 | `orca plugin test plugins/flowdeck -- --test-name-pattern "lean-coding-rules-opt-in\|lean-coding-brief-budget\|brief-budget\|rules-opt-in\|demand-planner"` 全绿；所有 `ADR-0010` 体积上限零突破。 |
| **W2** | **`P4` L4 原生代码卫生快照、Hook/`worker-read` 测试态与只读 `External Band Bridge`** | `P1` | `plugins/flowdeck/src/orca-compat/git-hygiene.ts`、`plugins/flowdeck/src/hygiene/{hygiene-service.ts,test-state-tracker.ts,band-bridge.ts,index.ts}`、`plugins/flowdeck/src/work-route-runtime.ts`、`plugins/flowdeck/src/worker.ts`、`plugins/flowdeck/src/__tests__/lean-coding-l4-hygiene.test.ts` | 在唯一 `orca-compat/` 目录新增 `git-hygiene.ts`（`shell: false`、剥 6 项 `ORCA_*`、`3s` 超时 fail-open、5 语言正则 + `SKIP_DIR`/`SKIP_FILE`/`GENERIC`、`<3` → `null`、`callers_open`、`shortcut:` + `no-trigger`、`>50` 文件/`>500 KiB` 截断标 `partial`）；在 `work-route-runtime.ts` 做 O(1) 有界 Hook 扩展（`Bash`/`Edit`/`Write` 截断 `256 c`/`512 c`/`4 KiB`、`avg/P95 < 5 ms`）并融合 `worker-read` 更新 `tests`（`none\|pass\|fail\|stale`）；实现 `hygiene-service.ts`（`agent.status.changed` `done`/`waiting` `>=3s` 防抖、单飞、`15s` TTL、非本机 fail-closed 零 WSL 唤醒）与 `band-bridge.ts`（17 列 RFC 4180 CSV + `board-threads.json` 纯只读、零写/零锁/零定价表、强制 Claude-only 归属）。 | `orca plugin test plugins/flowdeck -- --test-name-pattern "lean-coding-l4-hygiene\|work-route\|orca-compat\|worker-runtime"` 全绿；200 次 128 KiB 合成 Hook 基准 `avg/P95 < 5 ms`；非本机 0 子进程断言通过。 |
| **W3** | **`P5` 窄侧栏轻量 `h()` DOM UI 增量与 Worker RPC 接线** | `P2, P3, P4` | `plugins/flowdeck/src/rpc-router.ts`、`packages/flowdeck/src/panel/**`、`packages/flowdeck/tests/{panel-*.test.mts,verify-panel.mjs}`、`plugins/flowdeck/panel/**` | 在 `rpc-router.ts` 接入 5 项新 RPC + `flowdeck.hygiene.changed` 推送 + 既有 RPC 增量参数；按 `#128` 定案在面板落地 `WorkRoute` 1 行可折叠代码卫生条（关态 0 DOM）、`Quick Skill Float` 4 项可选技能、`Workspace Dispatch Preset` 与 `Confirm Dispatch` 控件、`Environment & Settings` 开关/档位/独立 `AGENTS.md` 同步卡/双通道覆盖面/外部共存与 `bandBridge` 控件；扩展 `verify-panel.mjs` 纳入 v1.1 窄侧栏暗/亮双色矩阵并重新编译 `plugins/flowdeck/panel/*`。 | `npm run build:panel && npm run test:panel && node packages/flowdeck/tests/verify-panel.mjs` 全绿；`panel/app.js <= 768 KiB`、`app.css <= 120 KiB`、`index.html <= 6 KiB`；零 React/CDN/硬编码色/横向溢出。 |
| **W4** | **`P6` `B1`–`B10` 验收套件、发布审计、Catalog `1.1.0` 与本仓实证验证** | `P5` | `plugins/flowdeck/src/__tests__/{release-audit.test.ts,acceptance-v11.test.ts}`、`plugins/flowdeck/{orca-plugin.json,package.json}`、`packages/flowdeck/package.json`、`orca-catalog.json`、`docs/releases/flowdeck-v1.1.0.md` | 升级版本号至 `1.1.0` 并更新 `orca-catalog.json` `mm-zcx.flowdeck`（含新 `contentHash`）；更新 `release-audit.test.ts` 锁死 v1.1 全部零膨胀红线（8 权限/1 Hook/2 状态栏/11-10 MCP/`orca-compat` 唯一 `child_process`）；补齐 `acceptance-v11.test.ts` 覆盖 `B1`–`B10`；编写发布说明 `docs/releases/flowdeck-v1.1.0.md`；按 §8 方法学在本仓开启工作区覆写完成实证对照与维护者 **Experience Pass**。 | §7.1 全量 CI 命令全绿 + `acceptance-v11.test.ts` `B1`–`B10` 全绿 + 本机 Orca `>=1.4.314 / 1.4.315` 真机安装与 **Experience Pass** 签发 **Release Verdict**。 |

---

## 7. 完整 CI 自动化门禁与端到端验收矩阵（`B1`–`B10`）

### 7.1 自动化发布硬门禁命令清单

> **前置环境注意**：干净 Git worktree 需先确保根与 `packages/flowdeck` 依赖就绪（`npm ci` / `npm --prefix packages/flowdeck ci`），否则 `gen-config.mjs`（依赖 `yaml`）与 `gen-contract.mjs` / `build-gates.test.mjs`（依赖 `esbuild`）会报 `ERR_MODULE_NOT_FOUND`。

以下全部命令必须在 CI 与发布前 **100% 绿灯**，方可提交 `orca-catalog.json` `1.1.0`：

```sh
npm run gen:config -- --check
npm run gen:contract -- --check
npm run build
npm run skills:verify
npm run test
npm run test:panel
npm run check
npm run inspect
npm run validate
node packages/flowdeck/tests/verify-panel.mjs
```

### 7.2 既有 6 项 `ADR-0010` 门禁 + v1.1 新增 6 项强制 CI 门禁总览

| 门禁类别 | 门禁名称 | 强制判定条件 | 承载测试 / 脚本 |
| --- | --- | --- | --- |
| **v1.0 守恒（`ADR-0010` × 6）** | 1a/1b MCP Schema、2 Coordinator Prompt、3 `coordinator-pack.md`、4 `--spec-file`、5 Path B Brief、6 `AGENTS.md` `flowdeck:rules` | **全部原封不动守住**：`MCP ON <= 10,500c/3,200t`、`OFF <= 9,500c/2,900t`（0 路由词）、`Prompt <= 512c/768B`、`Pack <= min(16000, 1500+850N)`、`Spec <= 12,288B`、`Path B <= 8,192B`、`flowdeck:rules ON <= 600c / OFF <= 400c`。 | `mcp-budget.test.ts`, `smart-routing-zero-token.test.ts`, `brief-budget.test.ts`, `rules-opt-in.test.ts` |
| **v1.1 新增 #1** | `optional-skill-packs` 可选技能包与 `+0 tok` 门禁 | 核心 `27` 项（`11` 可见 / `16` 显式）；`ponytail` 包精确 `4` 项、EN/ZH 1:1 对齐、**4/4 含 `disable-model-invocation: true`（`0` 模型可见、`+0 tok`）**、0 剔除技能残留、确定性薄 Overlay 存在且零 `/ponytail-help` / `/plugin` 断链。 | `skills-manifest.mjs --verify`, `optional-skill-packs.test.ts` |
| **v1.1 新增 #2** | `off-state zero-leakage` 关态零泄漏与哈希安全回收门禁 | 全局与所有工作区均 `false` 时：`0` Ponytail 投影、`0` Quick Skill Float 条目、`0` 规则/简报注入、`0` Git 扫描、`0` Band 读取、`0` `WorkRoute` DOM；由开转全关时未手改 `ponytail*` 及 **Managed Symlink** 清除，手改版 100% 保留。 | `optional-skill-packs.test.ts`, `lean-coding-l4-hygiene.test.ts`, `verify-panel.mjs` |
| **v1.1 新增 #3** | `lean-coding-rules-opt-in` 独立 `AGENTS.md` 块门禁 | `lite`/`full`/`ultra` 三档块长均 `<= 900 chars`；与 `flowdeck:rules` 互零干扰；畸形/嵌套/未闭合标记硬拒不改；切换面板档位/开关不静默写盘且正确产出 `outdated`/`stale_disabled` 漂移状态。 | `lean-coding-rules-opt-in.test.ts` |
| **v1.1 新增 #4** | `lean-coding-brief-budget` 差分角色简报与 `FLOWDECK-META v3` 门禁 | 7 份内置 Role Persona 精确字节上限（`implementer`/`tester <= 600 B` 含 TDD 优先条款、`reviewer`/`debugger <= 250 B`、`architect 0 B / ultra <= 200 B`、`researcher`/`writer 0 B`）；`coordinator-pack.md` `0 B` 精简编码正文；`FLOWDECK-META v3` 仅非 `off` 写 `leanLevel` 且总长 `<= 1,024 B`；全量仍满足 `ADR-0010` 总天花板。 | `lean-coding-brief-budget.test.ts` |
| **v1.1 新增 #5** | `lean-coding-l4-hygiene` L4 代码卫生、M7 `<5ms` 与诚实覆盖面门禁 | 5 语言定义/`SKIP_DIR`/`SKIP_FILE`/`GENERIC`/`<3`→`null`/`callers_open`/`shortcut:` + `no-trigger`；`tests`（`none→pass/fail→stale`）跨 Hook 与 `worker-read`；200 次 `128 KiB` 合成 Hook `avg/P95 < 5 ms`；`git` 仅位于 `orca-compat/` 且 `shell: false`/剥 6 `ORCA_*`/`3s` fail-open；大 diff `>50` 文件/`>500 KiB` 标 `partial`；非本机/非 Git `0` 子进程标 `unobserved`；`External Band Bridge` 0 写盘/0 锁/Claude-only 归属/零虚假零值。 | `lean-coding-l4-hygiene.test.ts` |
| **v1.1 新增 #6** | `release-audit` 与 `inspect-gate` 零膨胀终审门禁 | Manifest 精确 `8` 权限（禁 `history:read`）、`1` Hook（禁 `agent.prompt.before`）、`2` 状态栏、`11/10` MCP、`3` 页签；全仓 `node:child_process` 仅在 `plugins/flowdeck/src/orca-compat/`；`inspect-gate` 含 `skills-packs/ <= 32 文件 / <= 512 KiB` 且整包 `<= 320` 文件 / `<= 8 MiB`；`panel/app.js <= 768 KiB`。 | `release-audit.test.ts`, `inspect-gate.mjs` |

### 7.3 端到端验收矩阵（`B1`–`B10`）

| 编号 | 验收维度 | 必须通过的自动化 / 实测判定标准 | 对应测试文件 | 对应切片 |
| :---: | --- | --- | --- | :---: |
| **`B1`** | **平滑升级、默认零行为变更与 `1.1.0 → 1.0.0` 安全回滚** | 预置真实 `1.0.0` `config.json`、`ui-prefs.json`、`.flowdeck-skills.json`、`migration-state.json` 升级至 `1.1.0`：`modules.leanCoding` 默认 `false`，0 投影、0 注入、0 扫描、0 弹窗、0 权限变更；开启后再全关或切回 v1.0 解析器，未知可选键安全忽略且核心数据 0 损。 | `acceptance-v11.test.ts`, `routing-core.test.ts` | `P1`, `P6` |
| **`B2`** | **多上游 `Optional Skill Pack` 隔离、`+0 tok` 与确定性薄 Overlay** | `skills-source.json` v2 校验核心 27 项 + `ponytail` 4 项（EN/ZH 1:1）；4 项全含 `disable-model-invocation: true`（模型可见集仍锁定 `11` 项，`+0 tok`）；`ponytail-task-to-pr`/`ponytail-gain`/`ponytail-help` 彻底缺席；`--import` 更新核心 `mattpocock/skills` 时 `skills-packs/ponytail/` 零变动；Overlay 含 `/tdd`、`/codebase-design`、`code-review` 边界声明且零断链。 | `optional-skill-packs.test.ts`, `packages/flowdeck/tests/scripts/skills-manifest.test.mjs` | `P2` |
| **`B3`** | **单仓覆写投影触发、核心 27 解耦与 SHA-256 哈希安全回收** | 全局 `false` + 仅工作区 A 置 `leanCoding: true`：触发全局 `~/.agents/skills/` 投影 `ponytail*` 并记 `packId: 'ponytail'`，工作区 B 的 **Quick Skill Float** 仍 0 Ponytail 条目且模型可见 `+0 tok`；**Onboarding Card** / **Deck Checks** 始终只锚定核心 27 项；关闭工作区 A 后未手改 `ponytail*` 与 **Managed Symlink** 清除，用户手改副本原样保留。 | `optional-skill-packs.test.ts`, `acceptance-v11.test.ts` | `P2`, `P5` |
| **`B4`** | **L3 四级档位解析、临时 `/ponytail` 无落盘与零新 Hook 约束** | 严格验证 `模块关→off` > `One-off` > `Workspace Preset` > `Global Default ('full')` 4 级解析；关→开→关保留既有 `defaultLevel`/`bandBridge`；会话内 `/ponytail <level>` 不产生任何磁盘写入或 `.ponytail-active` 文件；全仓无外部 Hook 脚本且不触碰 `~/.claude/settings.json`。 | `routing-core.test.ts`, `lean-coding-brief-budget.test.ts`, `release-audit.test.ts` | `P1`, `P3`, `P6` |
| **`B5`** | **Dispatch 链跨 Agent 差分注入、`ADR-0010` 预算守恒与 `FLOWDECK-META v3`** | Path A `--spec-file` 与 Path B Role Brief 按 7 份内置 Role Persona 精确差分注入（`implementer`/`tester <= 600 B` 含 TDD 红绿优先、`reviewer`/`debugger <= 250 B`、`architect 0 B / ultra <= 200 B`、`researcher`/`writer 0 B`）；`coordinator-pack.md` 精确 `0 B` 精简编码正文；`FLOWDECK-META v3` 正确写/省 `leanLevel`；`1/5/10/20` 票压力测试下全部 6 项 `ADR-0010` 预算门禁 100% 通过。 | `lean-coding-brief-budget.test.ts`, `brief-budget.test.ts`, `demand-planner.test.ts` | `P3` |
| **`B6`** | **独立 `AGENTS.md` `flowdeck:lean-coding` 块、非静默漂移同步与外部共存探测** | `lite`/`full`/`ultra` 块均 `<= 900 chars`；写入/同步/清理零影响既有 `flowdeck:rules` 块（`ON <= 600c` / `OFF <= 400c`）；切面板档位或关闭模块时不修改盘上 `AGENTS.md`，精确报告 `outdated` / `stale_disabled`；畸形/嵌套/未闭合标记硬拒不写；只读检出独立外部 Ponytail 技能或 `~/.claude/settings.json` Hook 时给出非阻断告警且外部文件 mtime 0 变。 | `lean-coding-rules-opt-in.test.ts`, `rules-opt-in.test.ts`, `legacy-coexistence-migration.test.ts` | `P3`, `P6` |
| **`B7`** | **L4 原生 `Code Hygiene Snapshot` 算法、M7 Hook `< 5 ms` 与 `worker-read` 融合** | 5 语言定义提取、`SKIP_DIR`/`SKIP_FILE`/`GENERIC` 过滤、`< 3` 符号输出 `reusePct = null`、`callers_open` 精确 `file:line`、`shortcut:` + `no-trigger` 统计全绿；`tests` 状态机在 `agent.tool.after`（`Bash` 测试 → `Edit`/`Write` 变 `stale`）与 `worker-read` 下准确流转；200 次含 `128 KiB` 载荷合成 Hook 压测同步耗时 `avg < 5 ms`、`P95 < 5 ms`、队列有界 `<= 500`。 | `lean-coding-l4-hygiene.test.ts`, `work-route.test.ts` | `P4` |
| **`B8`** | **唯一 `orca-compat` 子进程边界、非本机 Fail-Closed 与大 Diff 截断** | 静态审计证明 `git-hygiene.ts` 位于 `plugins/flowdeck/src/orca-compat/` 且目录外 `0` 处 `node:child_process` 导入；`git` 命令强制 `shell: false`、剥 6 项 `ORCA_*`、`3s` 超时 fail-open；`relayed-wsl` / `wsl` / `ssh` / `paired-server` / 非 Git 目录执行 `0` 次子进程、`0` 次 WSL 唤醒并返回 `unobserved` + 准确原因码；`> 50` 文件或 `> 500 KiB` diff 确定性截断并标 `partial`（`diff_truncated`）。 | `lean-coding-l4-hygiene.test.ts`, `orca-compat.test.ts`, `release-audit.test.ts` | `P4`, `P6` |
| **`B9`** | **可选只读 `External Band Bridge`、诚实三态 `Observation Coverage` 与 `SkillLens` 边界** | `bandBridge=false` 时 0 CSV 读取；`bandBridge=true` 正确解析 17 列 RFC 4180 CSV + `board-threads.json`、坏行/缺文件 fail-open、目标目录 0 写入（mtime 不变、无 `.ponytail-writer`/`.agy-band.lock`）、强制带 `external_claude_band_only` 与 Claude-only 归属标签；`unobserved` 与 `git_only_no_test_hook` 绝不渲染 `0%` / `0 issues` / `tests: pass` / `$0.00`；全仓 0 `history:read`、0 `agent.listSessions`、0 30 天遥测账本。 | `lean-coding-l4-hygiene.test.ts`, `release-audit.test.ts`, `acceptance-v11.test.ts` | `P4`, `P6` |
| **`B10`** | **窄侧栏 `280–380px` 双色 UI 验收、零膨胀终审与真机安装** | `verify-panel.mjs` 跑通既有 `114` 格 + `#128` 增量 `150` 格 + `5` 项交互流（`280/320/380px × Dark/Light`，含关态 0 DOM、无损开关回切、折叠/展开、`observed`/`partial`/`unobserved`、`relayed-wsl`、`openCount > 0`、`External Band Bridge` 行、`Quick Skill Float` 4 技能、`Environment & Settings` 全控件），`overflowFailures = 0`、`consoleErrors = 0`、`pageErrors = 0`；`panel/app.js <= 768 KiB`、`inspect-gate` 全绿；本机 Orca `>=1.4.314 / 1.4.315` 真机安装无回归。 | `packages/flowdeck/tests/panel-*.test.mts`, `packages/flowdeck/tests/verify-panel.mjs`, `acceptance-v11.test.ts` | `P5`, `P6` |

---

## 8. 本仓库（`mm-zcx/Orca-plugin`）实证对照基准测试与 `Experience Pass` 方法学

> **术语边界声明（严格遵守 [GLOSSARY.md](../../GLOSSARY.md)）**：本节由两项互相独立、目标清晰的验证活动组成——① **本仓库实证对照基准测试（Repository Self-Hosting Benchmark）**，用于采集启用 `Lean Coding Module` 前后的可量化工程效率与代码卫生证据；② 维护者亲自执行的 **`Experience Pass`**（以真实日常使用方式评估新版本是否值得信赖并产出最终 **`Release Verdict`**），二者均独立于逐条核验规格的 **`Acceptance`**（§7 `B1`–`B10`）与跨票一致性 **`Audit`**（§0.4）。

### 8.1 仓库级零干扰配置与成对对照实验设计

在 `mm-zcx/Orca-plugin` 本仓库中验证 `1.1.0` 时，**全局配置严格保持 `modules.leanCoding: false`**，仅通过 `<dataDir>/ui-prefs.json` 中本仓库对应的 **Workspace Dispatch Preset** 覆写 `leanCoding: true`、`leanCodingLevel: 'full'`，同步直接验证「全局关 + 单仓开」生产场景。

#### 成对对照分组（Paired Comparison on `mm-zcx/Orca-plugin` Tasks）

选取 `6–8` 项复杂度与领域相近的本仓真实工程任务（涵盖 TypeScript 纯核功能增量、Bug 修复、面板组件改动与测试补齐），按成对均衡分配执行两组对照：

| 对照组 | 配置状态 | 注入与观测覆盖 |
| --- | --- | --- |
| **Control（对照组）** | 本仓 `ui-prefs.json` 显式设 `leanCoding: false`（与 `1.0.0` 等价） | 0 Ponytail 技能入口、0 L3 纪律注入、0 `WorkRoute` 代码卫生条（对照组结束后用独立离线脚本一次性统计同等净 LOC / 复用率作为基线） |
| **Treatment（实验组）** | 本仓 `ui-prefs.json` 设 `leanCoding: true`、`leanCodingLevel: 'full'`（可选 opt-in 独立 `AGENTS.md` `flowdeck:lean-coding` 块） | 4 项 `/ponytail*` 技能可用 + L3 角色差分注入生效 + `WorkRoute` 实时 **Code Hygiene Snapshot** 全开 |

### 8.2 可量化 KPI 与通过 / 护栏阈值

| 指标类别 | 量化指标（KPI） | 采集口径 | 目标收益 / 硬护栏阈值 |
| --- | --- | --- | --- |
| **工程质量硬护栏（一票否决）** | **回归测试通过率** | `npm run test && npm run test:panel && npm run check && npm run inspect` | 必须保持 **`100%`**（零测试删减、零行为回归、零校验绕过） |
| **上下文预算硬护栏（一票否决）** | **常驻 `<skills>` 与 MCP Token 增量** | `skills-manifest.mjs --verify` + `mcp-budget.test.ts` | **`+0 tok`**（模型可见技能恒为 `11`，MCP 恒为 `11/10`） |
| **上下文预算硬护栏（一票否决）** | **Dispatch 简报与规则块字节数** | `brief-budget.test.ts` + `lean-coding-brief-budget.test.ts` + `lean-coding-rules-opt-in.test.ts` | 100% 落入既有 `ADR-0010` 天花板 + `AGENTS.md` 块 `<= 900 c`；`coordinator-pack.md` `0 B` 精简正文 |
| **精简编码实证 KPI #1** | **同量级任务净 LOC 增量（Net LOC Delta）** | 对比 Control vs Treatment 同类任务 `git diff --shortstat`（排除测试与生成文件） | 目标：实验组净增非测试代码行数相对对照组下降 **`>= 15%`**（且无可读性退化） |
| **精简编码实证 KPI #2** | **符号复用率趋势（`reuse_pct`）** | 对比样本数 `>= 3` 任务的 `Code Hygiene Snapshot` `reuse_pct` 中位数 | 目标：实验组 `reuse_pct` 中位数高于对照组（或绝对值 **`>= 40%`**），且无 `< 3` 符号误报 `0%` |
| **精简编码实证 KPI #3** | **PR 前悬空调用拦截率（`callers_open` Pre-PR Catch）** | 统计 `Code Hygiene Snapshot` 与 `/ponytail-review` 在提交 PR 前检出的 `callers_open` 命中率与误报率 | 目标：重构/重命名类任务中 **`100%`** 真实悬空调用在 PR 前由快照标出，误报率可控 |
| **精简编码实证 KPI #4** | **编辑后测试过期捕获率（Post-Edit `tests: stale` Catch）** | 在本机 Hooked Agent 与 **Orchestration Run** **Worker** 场景下，测试通过后再次编辑源码是否 100% 翻转 `stale` | 护栏：可观测会话下 **`100%`** 准确翻转 `stale`，自由未挂钩会话 **`100%`** 诚实显示 `—`（`git_only_no_test_hook`） |
| **交互体验护栏** | **窄侧栏操作摩擦（Friction）与 `贴合`（UI Fit）** | 维护者在 `280–380px` 深浅双色下执行 **Experience Pass** | 无额外强制弹窗、无非预期 `AGENTS.md` 脏文件、关态 0 视觉噪音；记录任何 **Friction** 进 **Must-fix List** 或 **推迟清单（Deferral List）** |

### 8.3 维护者 `Experience Pass` 签发流与 `/to-tickets` 交棒清单

1. **发布前执行顺序**：`P1..P5` 合并 → `P6` 完成 **`Acceptance`**（§7 `B1`–`B10` 全绿）与 **`Audit`**（核对 `ADR-0008..0013` 无漂移）→ 在 `mm-zcx/Orca-plugin` 完成本节实证对照基准采集 → 维护者亲自执行 **`Experience Pass`** 并签发 **`Release Verdict`**（直接发布 / 先修 **Must-fix List** / 暂缓）。
2. **`/to-tickets` 拆票交棒检查表（全部就绪）**：
   - [x] 6 垂直切片（`P1`–`P6`）与 4 波次 Mermaid DAG 已锁定，Wave 2 三路（`P2`/`P3`/`P4`）文件写边界 100% 互斥；
   - [x] 全部持久化契约（`config.json` v1、`ui-prefs.json`、`.flowdeck-skills.json`、`FLOWDECK-META v3`、`skills-source.json` v2）与 5+1 新 RPC/事件已精确定型；
   - [x] 既有 6 项 `ADR-0010` 门禁 + 新增 6 项 v1.1 CI 门禁 + `B1`–`B10` 验收矩阵与精确测试文件名一一映射；
   - [x] `#128` 窄侧栏原型 `150/150` CDP 矩阵与 `5` 项交互流已同步合入 §5.4 / §7.3，零遗留占位符，可直接运行 `/to-tickets` 派发 `P1`–`P6`。
