# Orca FlowDeck v1.1 — 精简编码（L3 控件 + L4 卫生条 & 只读 Band 桥接）窄侧栏交互原型（Issue `#128`）

> **定位声明**：本目录为 `wayfinder:prototype` 离线交互验证原型（隶属规划地图 `#121`），用于验收 **Orca FlowDeck v1.1** 在 **280px–380px 窄侧栏（Dark / Light 双色）** 下承载 **Lean Coding Module（ADR-0011 / ADR-0012 / ADR-0013）** 的完整信息架构、L3 二级面控件、L4 本机代码卫生折叠条、诚实降级口径与可选只读外部 Band 桥接，**零外部依赖、零 CDN、不修改生产代码**。

---

## 1. 快速运行与自动验收

- **离线直开**：直接用浏览器打开 [`index.html`](./index.html)，顶栏支持一键切换：
  - **宽度预设**：`280px` / `320px` / `380px`（基于 `@container fd-pane`）
  - **宿主主题**：`Dark` / `Light`（严格消费 Orca `--orca-*` 语义 CSS 变量）
  - **4 组验收场景**：`lean_off` / `lean_observed` / `lean_partial_drift` / `lean_band_bridge`
- **无头 Chrome CDP 全矩阵自动验收**（零 npm 依赖，Node 24+ + 本机 Google Chrome）：
  ```bash
  node docs/prototype/v1.1-lean-coding-narrow-pane/verify.mjs
  ```
  自动校验 **3 宽度 (`280/320/380px`) × 2 主题 (`dark/light`) × 4 场景 × 6 关键视图/浮层 + 6 格远端工作区降级视图 = 150 格布局与契约矩阵**，以及 5 组端到端交互流断言。

---

## 2. 恒定壳层不变量（Zero Chrome Creep）

严格守住 `ADR-0008` 与 `ADR-0010` 建立的窄侧栏壳层红线：

- **恒定 3 一级 Tab**：`看板` | `地图` | `运行态`（绝不新增第 4 Tab）
- **恒定 4 顶栏控件**：`工作区切换` + `派发预设胶囊` + `Quick Skill Float` + `环境与设置`（绝不新增顶栏按钮）
- **恒定 2 状态栏项**：`flowdeck-work` + `flowdeck-env`
- **视觉与文案纪律**：内联 Lucide 24-grid SVG 图标，零禁用几何字形，零内部传输代号。

---

## 3. 四组预设场景矩阵

| 场景 | `effectiveLeanCoding` | `effectiveLevel` | `coverageState` | 核心验证落点 |
| --- | :---: | :---: | :---: | --- |
| **`lean_off`**（v1.0 纯净基线） | `false` | `off` | `off` | WorkRoute **0** 精简编码卫生 DOM；Quick Skill Float **0** `/ponytail*`；Preset Popover & Confirm Dispatch 隐藏档位选择器；设置页仅保留总开关关闭态（零冗余噪音） |
| **`lean_observed`**（本机 Git 全覆盖·`full` 档） | `true` | `full` | `observed` | WorkRoute 紧凑折叠卫生条（`精简: full` / `复用 74%` / `测试 ✓ 18` / `⚠ 悬空 2` / `debt 3`）；展开见 `reuse_pct` (`14 reused / 5 new`)、可复制 `callers_open` (`file:line`)、`tests` (`pass/fail/stale` 切换)、`shortcut:` 债摘要与手动刷新；Quick Skill Float 展示 4 项 `/ponytail*`（`user-only · +0 tok`）；Preset Popover 含单仓 `leanCoding` / `leanCodingLevel`；Confirm Dispatch 实时展示角色差异化预算（`implementer <=600B (TDD 优先)` / `reviewer <=250B` / `architect 0B`） |
| **`lean_partial_drift`**（诚实降级 + `AGENTS.md` 漂移 + 外部共存） | `true` | `ultra` | `partial` / `unobserved` | Variant A（本地无 Hook / `<3` 定义）：`复用 —`、`测试 —`（绝不伪造 `0%` 或 `✓`）；Variant B（`relayed-wsl:Ubuntu` 远端工作区）：展示零 WSL 唤醒横幅，全部数值渲染 `—`；环境与设置展示非静默 `AGENTS.md` 漂移提醒（`lite` vs `ultra`）+ 一键「同步精简编码规则块」/「清理规则块」、外部 Ponytail 只读共存提醒与双通道覆盖说明 |
| **`lean_band_bridge`**（只读外部 Band 桥接） | `true` | `full` | `observed` | 展开代码卫生卡底部附加 1 行只读外部账本摘要（`$12.40 · 1.8M tok · 42m`），显式标注 **`仅外部 Claude Code 账本 (只读)`**，提供 `复制 board.html 路径` 按钮并诚实声明非 Claude 会话不计入且 FlowDeck 绝不写入 CSV |

---

## 4. 文件清单

- [`index.html`](./index.html) — 离线静态入口
- [`styles.css`](./styles.css) — Orca `--orca-*` 深浅双色变量与 `@container fd-pane` 280–380px 响应式样式
- [`app.js`](./app.js) — 纯领域逻辑（`LeanCodingLogic`）+ 窄侧栏交互视图 + 右侧实时契约透视台
- [`verify.mjs`](./verify.mjs) — 零依赖无头 Chrome CDP 150 格全矩阵与 5 组交互流验收脚本
- [`README.md`](./README.md) — 本原型场景矩阵与验收说明
