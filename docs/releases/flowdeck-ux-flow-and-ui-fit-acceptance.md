# Orca FlowDeck 工作台全链路动线重构与宿主贴合视觉升级 — U5 验收报告与真机 Experience Pass 清单

> **裁决状态（Release Verdict）**：**自动化全绿，待维护者真机 4 步 Experience Pass 签字放行（`READY FOR MAINTAINER EXPERIENCE PASS`）**
> **验收对象**：`plugins/flowdeck`（`Orca FlowDeck` `1.1.0`，`pluginApi: 1`，`execution: "trusted-worker"`），基线分支 `integrate/flowdeck-ui-fit` + U5 分支 `mm-zcx/feat-149-u5-matrix`
> **插件内容哈希（`contentHash`）**：`d736b324692ce17b92b9d79d781d6d724b6a66877b89c0277bfd28d6b1d06e68`
> **实测环境**：macOS · Node.js `v24.16.0` · Orca CLI `1.4.318` · 无头 Google Chrome CDP · 宿主令牌单真源 `ORCA_HOST_TOKENS_VERSION = 1.4.318`（22 项 `--orca-*` 变量）
> **关联地图与规格**：规划地图 `#136` · 父实施规格 `#144` · 最终规格 [docs/specs/flowdeck-ux-flow-and-ui-fit.md](../specs/flowdeck-ux-flow-and-ui-fit.md)（§7、§8） · 切片 `#145`（U1）/ `#146`（U2）/ `#147`（U3）/ `#148`（U4）/ `#149`（U5）
> **仓库外截图与证据包**：`/tmp/flowdeck-u5-acceptance/`（含 `index.html` 浏览器画廊、`metrics.json`、`matrix/` 78 张三联图 PNG、`widescreen/` 4 张 720px 宽屏卡片墙 PNG；图片未入仓）
> **验收日期**：2026-12-22

---

## 1. U5 实测发现并即时闭环的三处真实 UI 缺陷

在无头 Chrome 中运行真实渲染 DOM 的 78 格硬指标审计与截图人工核查期间，共捕获并即时修复 **3 处真实缺陷**（修复后已重新构建 `plugins/flowdeck/panel/app.css` 并全量复跑通过）：

1. **暗色模式选中跳行对比度不达标（WCAG 2.1 < 4.5:1）**：`confirm` 与 `demand` 子视图暗色模式下 `.fd-hop-row.is-selected` 使用 `color: var(--fd-link)`（`#4493f8`）叠加 `--fd-accent`（`#404040`），实测对比度仅 `3.34:1`。已改为 `color: var(--fd-accent-fg)` + `box-shadow: inset 2px 0 0 var(--fd-info-accent)`，暗色对比度提升至 `9.16:1`（浅色 `16.4:1`），全 78 格最低文本对比度升至 **`4.57:1`**。
2. **窄栏新建需求输入框内嵌纵向滚动**：`demand` 在 `280 / 320px` 下 `.fd-textarea`（`min-height: 72px`）默认多行说明产生 `5px` 内嵌滚动（`scrollHeight=75 > clientHeight=70`）。已调整为 `min-height: 96px`，实现 `.fd-main` 内全 78 格 **`0` 嵌套纵向滚动**。
3. **320px 候选跳行状态胶囊轻度挤压截断**：人工审阅 `confirm--w320--dark.png` 与 `demand--w320--dark.png` 发现长模型名挤压右侧冷却/满并发胶囊；已增加 `.fd-hop-row .fd-pill, .fd-hop-row strong.fd-mono { flex-shrink: 0; }`，确保状态胶囊完整可读且 `role_roster_open` 长角色键 `0px` 溢出。

---

## 2. 78 格同屏验收矩阵（`13 场景 × 280/320/380px × 明/暗`）实测汇总

由 `node packages/flowdeck/tests/acceptance-matrix.mjs --shots /tmp/flowdeck-u5-acceptance` 生成 **78/78 格**「贴合前 (`main@fb39172`) | 改后 (U1–U4) | 宿主参照 (`Orca 1.4.318`)」三联图并逐格实测渲染 DOM：

| 验收维度 | 规格要求（§8.1） | 实测结果 | 状态 |
| --- | --- | --- | :---: |
| **矩阵覆盖率** | 13 场景（`board` / `map` / `map-archived` / `map-closed` / `detail` / `confirm` / `demand` / `workroute` / `wr-empty` / `empty` / `error` / `loading` / `pinned`）× `280/320/380px` × `light/dark` = 78 格 | **78 / 78 格**全部生成并 100% 通过（`matrix/*.png` 共 78 张） | **PASS** |
| **横向溢出** | 全场景 `0px`（含 `.fd-main`、`.fd-pills`、`.fd-card-meta`、`.fd-toolbar`、`.fd-seg` 与子元素右缘） | 最大实测溢出 **`0px`**（78/78） | **PASS** |
| **嵌套纵向滚动** | `.fd-main` 内 `0` 嵌套纵向滚动 | 实测 **`0`** 处（78/78） | **PASS** |
| **最小字号** | 全可见文本 `>= 12px` | 实测最小值 **`12px`**（78/78） | **PASS** |
| **最低文本对比度** | 真实合成背景 WCAG 2.1 `>= 4.5:1` | 全 78 格实测最低 **`4.57:1`**（静态 5 组语义令牌亦通过构建门禁） | **PASS** |
| **控件最小高度** | `>= 24px`（例外 6：`.fd-seg` `22px` 且宽 `>= 24px`） | 78/78 全部满足 | **PASS** |
| **P-2（看板紧凑度）** | `280px` 卡片标题 `<= 2` 行；`380px` 首张票卡距内容区顶部保持紧凑 | `280px` 最大标题 **`2` 行**；`380px` 改后首卡距 `.fd-main` 顶 **`74px`**（详见下方诚实差异说明） | **PASS**（附差异说明） |
| **P-3（FD-SC8 元信息）** | 单行不折行、单卡异常胶囊 `<= 2` 枚 | 折行 **`0`** 处，单卡最大异常胶囊 **`2`** 枚 | **PASS** |
| **P-4（FD-SC2 正文排版）** | `detail` 代码块与超长链接 `0px` 横向滚动 | 代码块溢出 **`0px`**、长链接溢出 **`0px`**、零嵌套滚动 | **PASS** |
| **P-5（骨架屏零跳动）** | `loading → board` 首块顶部坐标位移 `=== 0px` | 6/6 组合（`280/320/380px × light/dark`）均 `150px → 150px`，位移 **`0px`** | **PASS** |
| **P-8（280px 三段筛选）** | `280px` 看板三段无折行、无省略号吞计数 | 折行 **`0`**、裁切 **`0`**（`待派 4` / `已关 1` / `全部 5` 完整展示） | **PASS** |

> **P-2 `380px` 首卡距顶差异说明（诚实披露）**：`#141` 交互原型中实测为 `34px vs 70px`（因原型将工具栏置于外层或单行合并），而正式面板 `BoardView` 为保障滚动区最大化且按规格 §4.1/FD-SC3 将筛选条升级为 `28px` 凹槽分段容器，在 `.fd-main` 内保留「`28px` 搜索/新建栏 + `6px` 间距 + `28px` 凹槽筛选栏 + `6px` 顶距/间距 = `74px`」，较 `main@fb39172` 贴合前非标 `22px` 裸按钮（`70px`）多 `4px`；整体距面板顶恒定 `150px`，首屏仍稳定展示 3 张以上工单卡。

---

## 3. 宽屏（`>= 720px`）真实 Board 与 Map V2 卡片墙核验

实测真实渲染的 `BoardView` 与 `MapView`（证据 `/tmp/flowdeck-u5-acceptance/widescreen/*.png`，共 4 张）：

| 视图 | 宽度 | 主题 | 卡片数 | 实测列数 | 同行底栏最大偏差 | `.fd-wave-box` 嵌套框 | `.mrow` 扁平行 | 横向溢出 | 结果 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `Board` | `720px` | `light` | 4 | **3 列** | **`0px`** | `0` | `0` | `0px` | **PASS** |
| `Board` | `720px` | `dark` | 4 | **3 列** | **`0px`** | `0` | `0` | `0px` | **PASS** |
| `Map V2` | `720px` | `light` | 5（W1:2 / W2:2 / W3:1） | **2 列** | **`0px`** | `0` | `0` | `0px` | **PASS** |
| `Map V2` | `720px` | `dark` | 5（W1:2 / W2:2 / W3:1） | **2 列** | **`0px`** | `0` | `0` | `0px` | **PASS** |

---

## 4. 全仓自动化门禁、单测与零假状态 E2E 实跑汇总（11/11 全绿）

| # | 验证命令 | 结果 | 关键实测输出 |
| :---: | --- | :---: | --- |
| **1** | `npm run gen:config -- --check` | **PASS** | `[time]` / `[md-format]` / `[locale]` / `[prompt]` 4/4 零漂移 |
| **2** | `npm run gen:contract -- --check` | **PASS** | `35` contract routes + `59` FlowDeck additions（94 RPCs），SHA-256 一致 |
| **3** | `npm run build` | **PASS** | `core.mjs` `3,215,370 B`（`3.07 / 3.5 MiB`）· `mcp-server.mjs` `274,834 B`（`268.4 / 350 KiB`）· `panel/app.js` `500,379 B`（`488.7 / 768 KiB`）· `panel/app.css` `35,657 B`（`34.8 / 120 KiB`）· `panel/index.html` `4,959 B`（`4.8 / 6 KiB`）；**U1 新增 4 条门禁全过**（`57` 定义 `--fd-*` 零缺口、`10` 必需 `--orca-*`、`WCAG AA >=4.5:1`、`host-tokens@1.4.318` 22 变量覆盖 `verify-panel.mjs` + `acceptance-matrix.mjs`） |
| **4** | `npm run skills:verify` | **PASS** | `schemaVersion: 2`：核心 `27` 技能（`11` 可见）+ `ponytail` 包 `4` 技能（`0` 可见 / `+0 tok`） |
| **5** | `npm run test:scripts` | **PASS** | **`28 / 28`**（含构建门禁、U1 四条新门禁、U5 矩阵评估器 6 项 TDD 单测） |
| **6** | `npm run test:panel` | **PASS** | **`42 / 42`**（含 U3 返回栈/零假状态派发/Preset RPC、U4 WorkRoute 同步守卫/跨视图 Takeover/诚实卡片操作） |
| **7** | `orca plugin test plugins/flowdeck` | **PASS** | **`167 / 167`**（`22` 测试文件、`60` 套件、`0` 失败；含共享紧急度、范围推送、看门狗唤醒与 Preset RPC） |
| **8** | `npm run check` | **PASS** | `orca plugin check plugins/flowdeck`: `ok`（严格 TS，`allowJs` 禁用） |
| **9** | `npm run validate` | **PASS** | `orca-catalog.json`、`plugins/flowdeck`、`plugins/mattpocock-deck`、`plugins/team-agent-router` 全过 |
| **10** | `npm run inspect` | **PASS** | **`13 / 13`**：`valid=true`, `errors=0`, `fileCount=234/320`, `totalBytes=6,664,171/8,388,608 B`, `contentHash=d736b324692ce17b92b9d79d781d6d724b6a66877b89c0277bfd28d6b1d06e68` |
| **11** | `verify-panel.mjs` + `acceptance-matrix.mjs` | **PASS** | `verify-panel.mjs` **`264 / 264`** + `acceptance-matrix.mjs` **`78 / 78`** 矩阵 + **`4 / 4`** 宽屏 + **`6 / 6`** P-5 + **`5 / 5`** 真实浏览器零假状态 E2E（返回栈深度 3/去重/Confirm 返回详情、NewDemand 建票成派发败诚实横幅、`requires_confirmation` 路由、Gate 待确认态、行内 `alertdialog` 零 `window.confirm`）；`consoleErrors=0`, `pageErrors=0` |

> **冻结红线验证**：`git diff main..HEAD -- packages/mattpocock-deck plugins/mattpocock-deck plugins/team-agent-router` 输出 **`0` 行**（零越界改动）。

---

## 5. 维护者真机 4 步 `Experience Pass` 验收清单（Spec §8.2）

> 说明：以下 4 步依赖真实 Orca 桌面宿主 GUI 视觉与真实终端/Chat 会话交互，无法由无头 Chrome 完全替代；请维护者在集成合并后就地安装 `plugins/flowdeck` 并逐项勾选，完成最终发布裁决。

- [ ] **步骤 1（外观贴合与宽窄自适应）**：在真实 Orca `1.4.318+` 右侧栏分别拉至 `280 / 320 / 380px` 与宽面板态（`>= 720px`），明暗双色各打开 `Board` / `Map` / `WorkRoute`，核验第一眼宿主贴合度、独立卡片式排布、同行底栏对齐与深色卡片提亮观感（可对照 `/tmp/flowdeck-u5-acceptance/index.html` 78 格画廊）。
- [ ] **步骤 2（全链路高频交互与诚实接管）**：实跑完整高频流：`Board 新建需求 → 查看详情 → 点前置依赖进二级详情 → 返回 → 确认派发切换 Agent → Map V2 单票派发留在原处 → 去 WorkRoute 接管（Terminal 切焦 & Chat 打开工作区定位）→ 触发停机行内 alertdialog 二次确认`。
- [ ] **步骤 3（固定工作区同步守卫）**：固定面板在工作区 A，切宿主焦点到工作区 B，验证 `WorkRoute` 不被 B 覆盖且点击 Chat 接管给出清晰固定提示；取消固定后核验立刻切换至 B 且无 A 残留。
- [ ] **步骤 4（失败分支零假状态验证）**：触发一次真实失败分支（断网或 Agent 冷却），确认零假工单号、零乐观伪造运行态、错误 Callout/横幅清晰可读且可原地重试恢复。

---

## 6. 未覆盖边界与已知推迟范围

- **未在自动化台架覆盖的真机项**：真实 Orca Electron 窗体内的 `backdrop-filter: blur(8px)` 合成观感、真实 macOS/SSH 宿主终端焦点切换与 15s 编排看门狗体感，已全部纳入第 5 节维护者真机 `Experience Pass` 清单。
- **按规格 §5.2 明确推迟（不计入验收债）**：自绘 `<select>` 弹出菜单、卡片入场交错动画、页签滑动条、正文表格/图片与外跳宿主浏览器、Chat 行内回复框、WorkRoute 批量清理、旧 10 个未引用 tint 令牌清理。
- **发布版本与目录清单**：本票仅交付验收矩阵、回归修复与验收报告，未修改 `orca-catalog.json` 或插件版本号（待维护者完成真机 `Experience Pass` 签字放行后再统一走发布流程）。
