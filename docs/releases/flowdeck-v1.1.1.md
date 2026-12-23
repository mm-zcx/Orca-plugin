# Orca FlowDeck v1.1.1 Release Notes & Closeout Summary

> **发布身份**：Display Name `Orca FlowDeck` · Panel Title `FlowDeck` · Plugin ID `flowdeck` · Catalog ID `mm-zcx.flowdeck` · Version **`1.1.1`**（向后兼容 Patch 升级，基线 `1.1.0`）
> **目标宿主**：Orca `>=1.4.314`（本机实测基线 `1.4.318`，Host API `1.10`，`pluginApi: 1`，`execution: "trusted-worker"`）
> **插件内容哈希（`contentHash`）**：`519cca5eb5d5644805845c5154c37478c838bf0831e6d81d07866feffa162e7d`（基于集成分支 T10 工作树实测；合回 `main` 后需在 `orca-catalog.json` 中刷新最终 `commit` 与 `contentHash`）
> **关联规格与决策**：规划地图 `#150` · 实施规格 [docs/specs/flowdeck-orchestration-reliability.md](../specs/flowdeck-orchestration-reliability.md)（`#161`）· 切片 `T1`–`T10`（`#162`–`#171`）· `ADR-0014` / `ADR-0015` / `ADR-0016` · `ADR-0009`（§2.2、§3.3 修订）· `ADR-0010`（Q5、§4.1 与 §4.3 修订）
> **发布日期**：2026-12-23

---

## 1. 核心改进摘要（编排可靠性 T1–T10）

1. **默认优先的三层角色结构与两项双语技能（`T3 #164`、`T5 #166`，`ADR-0016`）**：
   - 角色名录收敛为 3 个轨道默认角色（`builtin/architect`、`builtin/researcher`、`builtin/implementer`），移除 `debugger`、`reviewer`、`tester`、`writer` 4 份内置角色；导入角色以成员 skill（Member Skill）存在插件自有索引 `<dataDir>/prompts/departments.json` 中，按 3 个以上同类不同功能聚合成部门角色（Department Role），其余留在 `other`。
   - 工作区可写权限改由票本身（规格票 / 地图标签）决定，不再从角色继承；计划启动链路补全工单正文（目标段提取）与标签，面板预览匹配器与 Worker 共用同一确定性匹配函数（0 次模型调用）。
   - 新增两项 `disable-model-invocation: true` 双语技能 `role-classification` 与 `role-selection`（核心技能数由 27 增至 29，模型可见技能数仍恒定为 11，`+0 tok`），并完成两轮真实历史计划正文校准（`docs/research/flowdeck-department-scope-calibration.md`，14/14 命中预期）。
2. **只读工作区地图（`T4 #165`，规格 §3）**：
   - 替换原有的根级广度优先文件抽样，按范围根生成深度 2 的目录图与递归文件数（公共前缀只写一次），余下字节填充票面提及的真实文件与入口文件，超预算时去掉最弱范围根并附省略规则行；显式文件路标全存在时保留精确清单快路径；护栏改为先定位再检索、禁止凭记忆臆造路径。
3. **计划原则清单、集成分支前沿与协调者手册（`T6 #167`、`T7 #168`，`ADR-0015`）**：
   - 在 `flowdeck.orchestration.launch` 内置 7 条确定性计划原则自检（P1–P7：5 条阻止、2 条提示），有阻止项不写包、不启动；`coordinator-pack.md` 固化四节结构（第 1 节自检结果、第 2 节集成分支与 `--base-branch` 启动命令及六步前沿、第 3 节容灾 5 步铁律、第 4 节 15 条协调者手册 `<= 2,400` 字），基础预算常量 `COORDINATOR_PACK_BASE_CHARS` 由 `1,500` 调至 `4,200`（每票 `850` 与总上限 `16,000` 不变），超预算时先裁备用链细节、最后裁手册、铁律永不裁；启动提示写明「手册在包的第 4 节」。
   - 建立 `run.json` 与专用不派发的「等待裁决」任务，实现任务与地图票一一对应并同步阻塞边。
4. **归错部门停报、改归属重派、skill 加载不对补充与关票解锁（`T8 #169`，规格 §4.3–§4.4）**：
   - 任务说明第一行固定停止指令；面板与 RPC 支持维护者下令改归属重派（`redispatch_assignment`，取消旧任务、新建任务且不放宽只读权限、遵守 P7）与同 Worker 单句补充（`skill_followup`）；关闭上游票后下游自动出现在 `flowdeck_map_snapshot(frontierOnly=true)`。
5. **识别链路归一、重置时间冷却与协调者故障转移（`T1 #162`、`T2 #163`、`T9 #170`，`ADR-0014`）**：
   - T1 在一次性工作区完成 Antigravity 五项真实启动验证（`docs/research/flowdeck-real-launch-verification.md`），通过上线门槛。
   - 探针与分类器统一归一 `role: "system"`、`kind: "error"` 与助手消息；支持智谱错误码（`1308`/`1310` → `usage_limit` 冷却到重置时间 + 30 秒，上限 24 小时，无时间戳 60 分钟；`1302`/`1305` → `rate_limit_429` 阶梯；`1309`/`1316`/`1317`/`1113` → `auth_or_billing`）。
   - 登记协调者遇到额度/账号耗尽或引擎不可用时先写冷却，再沿备用链新开接替对话（首条命令 `run-use`，单次 `check --json`），追加 `handoff.json`，旧对话标为「已故障转移」且不自动关闭；WorkRoute 面板提供故障转移横幅与「钉住当前引擎」「立即接替」「选一个引擎接替」控制。
6. **文档收口与 `AGENTS.md` 规则块更新（`T10 #171`）**：
   - 同步更新 `plugins/flowdeck/src/migration/rules-opt-in.ts` 与 `packages/flowdeck/src/shared/token-budgets.ts` 的 `ON` 规则块（保留 `v1` 标记，`580 / 600 chars`），反映第 4 节手册、合回并关票解锁下一批、协调者故障转移。
   - 核对并收口 `GLOSSARY.md`、`ADR-0009`（§2.2、§3.3）、`ADR-0010`（Q5、§4.1、§4.3）、`ADR-0014`、`ADR-0015`、`ADR-0016` 与规格 §7.2 全部 11 条遗留问题去向。
   - **构建产物核对**：核心引擎产物 `plugins/flowdeck/bundle/core.mjs` 与源码一致（已在集成分支 `f9b2916` 上用 `npm run build` 核对逐字节相同）；`plugins/flowdeck/bundle/mcp-server.mjs` 已在 `MCP_DEFAULT_VERSION` 升至 `1.1.1` 后通过 `npm run build:mcp` 同步重新生成。

---

## 2. 声明的检查实跑结果

实测环境：macOS · 工作树分支 `mm-zcx/t10-docs-closeout`（起点 `integrate/orchestration-reliability` `f9b2916`）。

| # | 检查命令 | 实测结果 | 关键指标 |
| :---: | --- | :---: | --- |
| **1** | `npm run check` | **PASS** | `plugins/flowdeck/orca-plugin.json`: `ok`（严格 TS，`allowJs` 禁用） |
| **2** | `npm test` | **PASS** | `test:scripts` **`28/28`** + `orca plugin test plugins/flowdeck` **`224/224`**（29 个测试文件、0 失败） |
| **3** | `npm run test:panel` | **PASS** | Panel 单测 **`47/47`** |
| **4** | `npm run inspect` | **PASS** | **`13/13`** 全过：`valid=true`, `errors=0`, `fileCount=244/320`, `totalBytes=7,232,275 B / 8,388,608 B`, `bundle/core.mjs=3,215,663 B`, `bundle/mcp-server.mjs=274,834 B`, `panel/app.js=586,479 B`, `skills=139 files / 490,004 B`, `skills-packs=8 files / 35,292 B`, `contentHash=519cca5eb5d5644805845c5154c37478c838bf0831e6d81d07866feffa162e7d` |
| **5** | `npm run gen:contract -- --check` | **PASS** | `35` contract routes + `59` FlowDeck additions，SHA-256 `e231ff6b65f444f0f4478700430cfd96ac11adc02cba554fbf6d85f827743110` 零漂移 |
| **6** | `npm run skills:verify` | **PASS** | `schemaVersion: 2`：core `29` 技能（`11` 模型可见）+ `ponytail` 包 `4` 技能（`0` 可见），`matt-skills.ts` 29/29 对齐 |

> **预算常量一致性核验**：`packages/flowdeck/src/shared/token-budgets.ts` 与 `plugins/flowdeck/src/routing/budgets.ts` 的三个协调者包常量保持一致：`COORDINATOR_PACK_BASE_CHARS = 4_200`、`COORDINATOR_PACK_PER_TICKET_CHARS = 850`、`COORDINATOR_PACK_ABS_MAX_CHARS = 16_000`。

---

## 3. 已知限制与未在宿主实点的事项

1. **超大计划上限未拦截（`#168`）**：60 张票的计划，协调者包裁完所有档位后仍超出 `16,000` 字上限，没有拦截。
2. **部门管辖用词的语言边界（`#166`）**：部门的管辖用词跟角色文件的语言走，英文写的票不会命中中文词表（仍走默认角色；要匹配英文票需提供英文管辖用词）。
3. **跨 24 小时周限额的冷却封顶（`#170`）**：周限额的重置时间在 24 小时之外时，冷却只写到 24 小时。
4. **宿主内 UI 交互尚未实点**：协调者包第 1 节的自检、面板里的重派和接替按钮、故障转移横幅，都没有在运行中的宿主里点过。

---

## 4. 规格 §7.2 遗留问题去向与发布后收尾

- **规格 §7.2 遗留问题**（共 11 条，逐条去向见 [docs/specs/flowdeck-orchestration-reliability.md](../specs/flowdeck-orchestration-reliability.md) §7.2）：
  - **已解决（4 条）**：#1（T1 五项真实启动验证）、#3（忙碌对话收到编排邮件行为）、#5（部门用词脚本复验与历史计划校准）、#11（4 个已移除内置角色的引用清点）。
  - **另行处理（2 条）**：#7（`--base-branch` 替代任意提交起点；依赖安装写进规格模板与手册第 11 条）、#8（未跟踪的 `docs/agents/workspace.yaml` 留给维护者本地处理）。
  - **仍开放（5 条）**：#2（`dsh` 对话模式接替未实测）、#4（手册在 GLM 上的真实计费 token 未量过）、#6（视觉验收 264/78 格无头 Chrome 未独立复跑）、#9（宿主侧 6 条要求 H1–H6 待决定是否提给上游）、#10（`role-classification` 归纳质量未用真实模型实测、24 小时兜底周期仍为暂定值）。
- **留给维护者的发布后收尾**：
  1. **刷新目录条目（`orca-catalog.json`）**：本次未改动 `orca-catalog.json`；合回 `main` 后需单独提交刷新 `mm-zcx.flowdeck` 的 `1.1.1` 发布条目（填入合回 `main` 后的 `commit` 与最终 `contentHash`，参考上一次提交 `983748c`），并记得把条目描述（及 `orca-plugin.json` 描述）中的 `27 bilingual skills` 更新为 **`29 bilingual skills`**。
  2. **真机验收安装与交互实点**：按手册第 13 条完成验收安装，并在运行中的宿主里实际点击核验第 1 节自检、重派按钮、接替按钮与故障转移横幅。
  3. **上游要求裁决**：决定是否将规格 §7.1 的 H1–H6 提交给 Orca 上游。
