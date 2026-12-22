# Orca 宿主视觉规范、既有贴合基线（地图 #39）与 FlowDeck 硬质感根因调研

- **调研票**: [调研 Orca 宿主视觉规范、既有贴合基线（地图 #39）与 FlowDeck 硬质感根因](https://github.com/mm-zcx/Orca-plugin/issues/137)（父地图：[Orca FlowDeck 工作台全链路动线重构与宿主贴合视觉升级规划地图](https://github.com/mm-zcx/Orca-plugin/issues/136)）
- **调研日期**: 2026-12-22
- **基线快照**: `main` @ `983748c`（`Orca FlowDeck` v1.1.0）；本机实测 Orca 宿主版本 **`1.4.318`**（`/Applications/Orca.app`）
- **下游消费票**: [裁决 FlowDeck 视觉贴合令牌映射表（Token Map）、柔和化层级与结构候选](https://github.com/mm-zcx/Orca-plugin/issues/140)
- **术语基准**: 严格沿用根目录 `GLOSSARY.md`（**贴合 (UI fit)**、**令牌映射表**、**同屏验收矩阵**、**信得过**、**例外清单**、**结构候选**、**Workbench**、**WorkRoute**、**Quick Dispatch**、**Confirm Dispatch**、**Workspace Dispatch Preset**、**Quick Skill Float**、**Environment & Settings**）

---

## 0. 核心结论（Executive Summary）

1. **最大隐藏根因——验证台架与真实 Orca 宿主令牌严重错位（Harness-vs-Host Drift）**：
   本机实测 Orca **`1.4.318`** 渲染层（`plugin-panel-design-tokens-D_4IkLkS.js` 与 `client-DQYEU2-j.css`）向 HTML 面板注入的仍是精确 **22 个 `--orca-*` 变量**，且宿主是**中性无彩设计**（主色 `--orca-primary` 为近黑 `#171717` / 暗 `#e5e5e5`，浅色下 `--orca-background` 与 `--orca-card` 同为 `#fff`，暗色下画布 `#0a0a0a` 而侧栏面板面为 `#171717`，`--orca-radius` 为 `0.625rem` = `10px`）。
   但 FlowDeck 的无头验证台架 `packages/flowdeck/tests/verify-panel.mjs:58-99` 注入的却是一套**伪造的 GitHub Primer 风格令牌**（`--orca-primary: #0969da / #2f81f7`、`--orca-card: #f6f8fa / #161b22`、`--orca-border: #d0d7de / #30363d`、`--orca-radius: 8px`）。这导致 `packages/flowdeck/src/panel/styles/panel.css` 在真实 Orca 宿主中出现四大视觉崩塌：
   - **浅色卡片零分层**：`--orca-card` 与 `--orca-background` 同为 `#fff`，而 `.fd-card` 无阴影、仅靠实线 `1px solid #e5e5e5` 框出，沦为白底铁丝网；
   - **暗色面板跌入黑槽**：`--fd-bg: var(--orca-background)`（`panel.css:10`）在暗色下渲染为 `#0a0a0a`，低于宿主侧栏 `#171717` 面板面，重演了地图 #39 已修复的 `S-04` 暗色台阶缺陷；
   - **所有 `info` 语义色在真实宿主中退化为黑/灰**：`panel.css:49,74` 将 `--fd-info-accent` 错绑到 `var(--orca-primary, rgb(9, 105, 218))`，在真实 Orca 浅色中解析为 `#171717`（近黑），暗色中解析为 `#e5e5e5`（浅灰），令所有 `#key`、`is-info` 徽章/圆点/Callout/Toast 左条丢失链接蓝；
   - **圆角整体偏小一档**：`panel.css:27-29` 以 `8px` 为兜底基数且未设 `14px` 卡片圆角，卡片停留在 `10px`（宿主为 `14px`），按钮/输入框仅 `6–8px`。
2. **「硬邦邦」质感可追溯为 12 项精确的 CSS/DOM 根因（`FD-R01`–`FD-R12`）**：
   包括 3–4 层嵌套 `1px solid` 硬框（全表 30 处 `border: 1px solid`）、全表仅 3 处 `box-shadow` 且卡片/控件零阴影、浮层零 `backdrop-filter`、2 处未定义失效 CSS 变量（`--fd-success` 令 Map 进度条填充**完全隐形**，`--fd-info` 令标题悬停色**静默失效**）、浅色 Warning 语义色对比度实测 **`4.07:1`（未达 WCAG AA 4.5:1）**、每张工单卡都放实心主 CTA 按钮配 4–5 枚彩框胶囊（圣诞树噪点）、原生未样式化 `<select>`、`<pre>` 工单正文纯文本墙叠加 `max-height: 420px` 嵌套滚动条、34 处 `<12px` 碎片化小数点字号、`20px/22px` 按钮低于 WCAG 2.2 AA `24×24px` 目标尺寸、零 `:focus-visible` 与零 `prefers-reduced-motion`。
3. **地图 #39 已验证的成熟基线可直接继承并针对 280–380px 窄栏演进**：
   `docs/specs/orca-mattpocock-deck-ui-fit.md` 与 `packages/mattpocock-deck/src/panel/styles/` 已给出经过 448 格三联图实测验证的宿主贴合解法（`border/50` + `shadow-sm` + `14px` 卡片、`var(--orca-card)` 暗色底面、凹槽无框胶囊 Tab、中性 `secondary` 徽标 + `6px` 色点、`28/32/36px` 三档控件高、`150ms` 统一动效、`3px ring/50` 焦点环）。结合 `/ui-ux-pro-max` 本地设计库（`App Shell` + `Minimalism & Swiss Style` + `Dense/Dashboard` 密度档），本文在第 5 节为裁决票 `#140` 准备了可直接逐项拍板的**令牌映射表草案**、**例外清单草案**与 **7 项结构候选（`FD-SC1`–`FD-SC7`）**。

---

## 1. Orca 宿主视觉规范与约束盘点（实测 Orca 1.4.318）

### 1.1 一手实测来源

| 代号 | 一手路径 | 核实结论 |
| --- | --- | --- |
| **ORCA-TOKENS** | `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets/plugin-panel-design-tokens-D_4IkLkS.js` | Orca **`1.4.318`** 仍精确注入 **22 个 `--orca-*` 变量**（20 色 + 1 圆角 + 2 字体栈，其中颜色与圆角/字体合计 22 键），与 `1.4.313`（`docs/research/ui-fit/host-visual-language.md`）逐字节一致。 |
| **ORCA-CSS** | `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets/client-DQYEU2-j.css` | 核实了 `:root` 与 `.dark` 全部 22 个变量的真实默认值（与 `1.4.313` 完全一致）。 |
| **MAP39-SPEC** | `docs/specs/orca-mattpocock-deck-ui-fit.md` + `docs/research/ui-fit/host-visual-language.md` | 地图 #39 定稿规格、六条贴合标准、例外清单、实测控件表（`§8.3`）。 |
| **FD-GATES** | `packages/flowdeck/scripts/lib/gates.mjs`、`packages/flowdeck/scripts/build-panel.mjs` | FlowDeck 构建期硬门禁（零外部 CDN、零浅/深背景裸 hex、零 `▶/▾/▸/■`、6 个必消费 `--orca-*` 变量、`app.css ≤ 120 KiB`、`app.js ≤ 768 KiB`、`index.html ≤ 6 KiB`）。 |
| **ADR-0008** | `docs/adr/0008-unified-plugin-identity-config-and-migration.md` | 信息架构红线：恒定 3 主 Tab、4 顶栏控件、2 状态栏项、8 权限、1 只观测 Hook、零 React 轻量 `h()` TSX 运行时。 |

### 1.2 宿主 22 个 `--orca-*` 变量全量核对表（真实 Orca 1.4.318 vs 台架 vs FlowDeck 消费现状）

| # | 宿主变量 | Orca 1.4.318 明值 | Orca 1.4.318 暗值 | `verify-panel.mjs` 假值（明 / 暗） | Map #39 `mattpocock-deck` 接法 | 当前 `FlowDeck` `panel.css` 接法与问题 |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | `--orca-background` | `#fff` | `#0a0a0a` | `#ffffff` / `#0d1117` | 明 `--ms-bg`；暗仅给激活 Tab/输入底 | `panel.css:10` 明暗皆作 `--fd-bg` → **暗色跌入 `#0a0a0a` 黑槽** |
| 2 | `--orca-foreground` | `#0a0a0a` | `#f0f0f0` | `#1f2328` / `#e6edf3` | `--ms-fg` | `panel.css:11` `--fd-fg`（已接） |
| 3 | `--orca-card` | `#fff` | `#171717` | **`#f6f8fa` / `#161b22`**（伪造色差！） | `--ms-card`；**暗色覆盖 `--ms-bg`**（`orca.css:97`） | `panel.css:12` `--fd-card`；浅色与 `--fd-bg` 同为 `#fff`，卡片无阴影变平框 |
| 4 | `--orca-card-foreground` | `#0a0a0a` | `#f0f0f0` | `#1f2328` / `#e6edf3` | `--ms-card-fg` | **未引用（漏接 1/4）** |
| 5 | `--orca-popover` | `#fff` | `#171717` | `#ffffff` / `#1c2128` | `--ms-popover` + `color-mix 95%` + blur | `panel.css:13` `--fd-popover`（不透明实底，无 blur） |
| 6 | `--orca-popover-foreground` | `#0a0a0a` | `#f0f0f0` | `#1f2328` / `#e6edf3` | `--ms-popover-fg` | **未引用（漏接 2/4）** |
| 7 | `--orca-primary` | **`#171717`** | **`#e5e5e5`** | **`#0969da` / `#2f81f7`**（伪造蓝！） | `--ms-primary`（仅主按钮/进度填充/单点） | `panel.css:14` `--fd-primary`；**误绑 `--fd-info-accent`（`:49,74`）致蓝变黑/灰** |
| 8 | `--orca-primary-foreground` | `#fafafa` | `#171717` | `#ffffff` / `#ffffff` | `--ms-primary-fg` | `panel.css:15` `--fd-primary-fg`（已接） |
| 9 | `--orca-secondary` | `#f5f5f5` | `#262626` | `#eef1f4` / `#21262d` | `--ms-secondary`（Badge/Callout 统一底） | `panel.css:16` `--fd-secondary`（已接） |
| 10 | `--orca-secondary-foreground` | `#171717` | `#f0f0f0` | `#1f2328` / `#e6edf3` | `--ms-secondary-fg` | **未引用（漏接 3/4）** |
| 11 | `--orca-muted` | `#f5f5f5` | `#262626` | `#f3f4f6` / `#161b22` | `--ms-muted`（Tabbar/Segmented 凹槽底） | `panel.css:17` `--fd-muted`（已接） |
| 12 | `--orca-muted-foreground` | `#696969` | `#acacac` | `#59636e` / `#8b949e` | `--ms-muted-fg` | `panel.css:18` `--fd-muted-fg`（已接） |
| 13 | `--orca-accent` | `#f5f5f5` | `#404040` | `#e7ebef` / `#262c36` | `--ms-interactive-hover`（全站统一 hover） | `panel.css:19` `--fd-accent`（已接） |
| 14 | `--orca-accent-foreground` | `#171717` | `#f0f0f0` | `#1f2328` / `#e6edf3` | `--ms-accent-fg`（hover/选中文字） | **未引用（漏接 4/4）** |
| 15 | `--orca-destructive` | `#e40014` | `#ff6568` | `#cf222e` / `#f85149` | `--ms-danger` / `--ms-danger-accent` | `panel.css:23,34` `--fd-danger`（已接） |
| 16 | `--orca-destructive-foreground` | `#450a0a` | `#fff` | `#ffffff` / `#ffffff` | `--ms-on-destructive` | `panel.css:24` `--fd-danger-fg`（已接） |
| 17 | `--orca-border` | `#e5e5e5` | `#ffffff12` | **`#d0d7de` / `#30363d`** | 卡片用 `border/50`，控件/分隔用 `100%` | `panel.css:20` 全站 30 处 `1px solid var(--fd-border)`，无弱化 |
| 18 | `--orca-input` | `#e5e5e5` | `#ffffff26` | `#d0d7de` / `#30363d` | 专供输入类控件边框 | `panel.css:21` `--fd-input-border`（已接） |
| 19 | `--orca-ring` | `#a1a1a1` | `#737373` | **`#0969da` / `#2f81f7`** | `3px solid color-mix(ring 50%, transparent)` | `panel.css:22` 仅在 `:focus` 上 `2px solid`，无 `:focus-visible` |
| 20 | `--orca-radius` | `.625rem` (`10px`) | `.625rem` (`10px`) | **`8px` / `8px`** | `sm/md: r-2 (8)`、`lg: r (10)`、`xl: r+4 (14)` | `panel.css:27-29` `sm: r-4 (6)`、`md: r-2 (8)`、`lg: r (10)`，**无 14px 档** |
| 21 | `--orca-font-sans` | `Geist` → `-apple-system` | 同明 | `system-ui, ...` | `--ms-font-sans`（正文与全部数字/Key） | `panel.css:25` `--fd-font-sans`（已接） |
| 22 | `--orca-font-mono` | `SF Mono, ...` | 同明 | `ui-monospace, ...` | 仅限代码/路径/命令 | `panel.css:26` 过度用于 Key/Tab 计数/跳序 |

> **宿主未暴露但已实测固定的非变量规范**（来源：`docs/research/ui-fit/host-visual-language.md` §3–§4、`docs/specs/orca-mattpocock-deck-ui-fit.md` §3.1–§3.3）：
> - 链接强调色（`--text-link`）：明 `#0969da` / 暗 `#4493f8`（不可用 `--orca-primary` 替代）
> - 状态语义色：警告 `#ca8a04` / `#eab308`；成功 `#16a34a` / `#4ade80`；AI/Map 紫 `#8b5cf6` / `#a78bfa`（`violet-500/400`）
> - 阴影四档（明暗一致）：`xs: 0 1px 2px #0000000d`（输入框/描边按钮）、`sm: 0 1px 3px #0000001a, 0 1px 2px -1px #0000001a`（卡片）、`floating: 0 10px 24px #0000002e`（菜单/浮层）、`notice: 0 16px 40px -8px #00000047, 0 3px 8px #0000001f`（Toast）
> - 动效：`150ms cubic-bezier(.4, 0, .2, 1)`；Lucide 图标：`viewBox="0 0 24 24"`、`stroke-width: 2`、钮内 `16px` / 徽标 `12px` / 标签栏 `14px`
> - 间距常量：`--card-gutter: 6px`、`--pane-card-gap: 6px`、`--shell-card-inset: 6px`

### 1.3 FlowDeck 既有构建门禁约束（`gates.mjs`）

所有后续令牌与样式升级必须通过 `packages/flowdeck/scripts/lib/gates.mjs` 与 `build-panel.mjs` 的静态门禁：
1. `FORBIDDEN_IN_PANEL_CSS`（`gates.mjs:62-67`）：严禁 `@import url(https://...)`、外部 `url(https://...)`、硬编码浅/深背景 hex（`background(-color): #(fff|ffffff|000|000000|0d1117|161b22|f6f8fa|151517|1c1e24)`）以及禁用字形 `▶ / ▾ / ▸ / ■`。
2. `REQUIRED_HOST_CSS_VARS`（`gates.mjs:31-38`）：`app.css` 必须消费 `--orca-background`、`--orca-foreground`、`--orca-card`、`--orca-border`、`--orca-primary`、`--orca-destructive`。
3. 体积预算（`build-panel.mjs:28`）：`plugins/flowdeck/panel/app.css ≤ 120 KiB`（当前仅 `24.3 KiB`，余量充足）。

---

## 2. 逐项令牌与控件精确对比：Orca 宿主 / 地图 #39 基线 vs FlowDeck 现状

### 2.1 核心令牌维度对比表

| 维度 | Orca 宿主实测 | 地图 #39 `mattpocock-deck` 基线（源码位置） | 当前 `FlowDeck` `panel.css`（源码位置） | 差异定性 |
| --- | --- | --- | --- | --- |
| **暗色面板底面** | 侧栏面 `#171717`（`--orca-card`） | `:root[data-theme="dark"] { --ms-bg: var(--orca-card); }`（`orca.css:97`） | `--fd-bg: var(--orca-background, Canvas)`（`:10`，无暗色覆写） | **回归**：暗色出现 `#0a0a0a` 凹槽台阶（Map #39 `S-04`） |
| **圆角体系** | 控件 `8px` / 凹槽 `10px` / 卡片 `14px` / 复选框 `4px` | `xs 4` / `sm,md calc(r-2)=8` / `lg r=10` / `xl calc(r+4)=14` / `pill 999`（`tokens.css:60-66`） | `sm calc(r-4)=6` / `md calc(r-2)=8` / `lg r=10`（兜底 `8px`，`:27-29`）；写死 `4px`（`:935,1142,1293,1387`） | 整体小 1 档，卡片缺少 `14px` 柔和圆角 |
| **卡片边框与阴影** | `1px border/50` + `shadow-sm` | `border: 1px solid color-mix(in srgb, var(--orca-border) 50%, transparent); box-shadow: var(--ms-shadow-sm);`（`pixel-cards.css:3,11`） | `border: 1px solid var(--fd-border);` 无阴影（`.fd-card:426-435`、`.fd-wave-box:1149`、`.fd-wave-item:1160`） | **硬质感核心**：100% 实线边框 + 零阴影 + 浅色同色底 |
| **嵌套边框层数** | 1 层（卡片内靠留白和字重分层） | 最多 1 层（`checks-settings.css` 去内框 `3-25g`，`workroute.css:154` 去手风琴外框） | 常见 **3–4 层** `1px solid` 嵌套（如 `.fd-wave-box` > `.fd-card` > `.fd-pill`/`btn`；`.fd-hygiene-card` > `.fd-hygiene-section` > `.fd-caller-btn`） | **硬质感核心**：全表 30 处 `border: 1px solid` 叠出网格笼感 |
| **浮层 & Toast** | `bg-popover/95` + `blur(8px)` + `shadow-floating` / `notice` | `color-mix(popover 95%)` + `backdrop-filter: blur(8px)` + `--ms-shadow-floating/notice`（`base.css:143-155`、`orca.css` `2-16a/2-17a`） | 实心 `--fd-popover`，**0 处 `backdrop-filter`**，自定义阴影 `rgba(15,23,42,.16)` / `rgba(0,0,0,.55)`（`:59,89,1245,1360`）；Toast 撑满全宽 `left:8px;right:8px`（`:1341-1365`） | 浮层偏死板厚重，与宿主玻璃通透感割裂 |
| **间距与留白** | 卡距 `6px`、页边距 `6px`、4px 步长 | 页边距 `6px`（`base.css:375`）、卡内 `6px 8px`、卡内行距 `4px`、卡距 `6px`（`pixel-cards.css:7,10`、`board.css:8`） | `.fd-main` `padding: 8px 8px 14px; gap: 8px`（`:411,414`）；`.fd-card` `padding: 8px; gap: 6px`（`:430,433`）；`≤295px` 压至 `6px 7px`（`:1439`） | 外距略散而内部控件字小紧挤，呼吸感失衡 |
| **顶栏（TopBar）** | `36px`、`gap 6px`、钮 `28px` | `height: 36px; gap: 6px; padding: 4px 8px; background: var(--ms-card);`（`base.css:55-64`） | `height: 36px; gap: 4px; padding: 4px 6px; background: var(--fd-bg);`（`:136-146`）；预设钮带硬框 `.has-border`（`:206`） | 顶栏背景与暗色卡片割裂；预设胶囊额外加硬框 |
| **主 Tab 行** | `36px` 凹槽无框胶囊，`3px` 内距，`rounded-lg (10)` | `height: 36px; padding: 3px; border: 0; border-radius: 10px; background: var(--orca-muted);` 激活白底+1px边无阴影（`base.css:327-366`） | 外壳 `.fd-tabbar-wrap` 带 `border-bottom`（`:274-279`）+ `.fd-tabbar` `height: 30px; border: 1px solid`（`:281-290`）+ `.fd-tab.is-active` `height: 24px; border: 1px solid; box-shadow` + `font-weight: 600`（`:315-321`） | **三层边框叠加**（wrap 下线 + bar 框 + tab 框）+ 偏矮 6px |
| **分段控件** | `28px` 凹槽无框 | `height: 28px; padding: 3px; border: 0; border-radius: 10px;` 段 `22px`、字重 `500`（`base.css:202-235`） | `.fd-segbar` 带 `1px solid` 硬框 + `border-radius: 8px`（`:363-372`）；`.fd-seg` `24px`、`11.5px`、激活 `600`（`:374-403`） | 多余外框 + 字号偏小 |
| **按钮高度与层级** | 默认 `36` / 小 `32` / 工具条 `28` / 图标小 `24`；一屏至多 1 个实心主钮 | 工具条 `28px`（透明 ghost 默认）、独立主钮 `32px`、Confirm `36px`、描边次钮 `is-outline` 带 `shadow-xs`（`base.css:103-170`） | 默认 `.fd-btn` **`26px` 全站带硬框**（`:649-667`）；`.is-sm` **`22px`**（`:718`）；`.is-xs` **`20px`**（`:724` **< 24px WCAG AA!**）；`.is-lg` `32px`（`:730`）；**每张票卡都有实心主钮**（`BoardView.ts:285`） | 尺寸过矮且默认按钮全带硬框；主钮泛滥无主次 |
| **输入框与 `<select>`** | 高 `36`（紧凑 `32`）、`r8`、`1px --orca-input`、透明底 + `shadow-xs`、自绘 chevron | 高 `32`（工具条 `28`）、`r8`、`var(--input)`、`shadow-xs`、`appearance: none` + 16px Lucide chevron（`base.css:77-90`、`map-v2.css:17-24`） | `.fd-input`/`.fd-select` `28px`（搜索框 `26px:854`、`compact` `22px:763`）、实心 `--fd-bg`、无 `shadow-xs`、**`<select>` 无 `appearance: none` 暴露系统丑下拉**（`:741-767`） | 原生下拉与现代面板视觉断层，控件高度偏矮 |
| **字号 / 字重 / 等宽** | `12 / 14 / 16px`；`400/500/600`（600 仅标题）；等宽仅代码/路径 | `--ms-text-xs/sm: 12px`、`base/md: 14px`、`lg: 16px`；非标题 600/700 全部降 `500`；`#key` 和计数全部 `sans + tabular-nums`（`tokens.css:68-73,212`） | **7 档碎片字号**：`10 / 10.5 / 11 / 11.5 / 12 / 12.5 / 14`（34 处 `<12px`）；多处非标题用 `600/700`（`:319,332,401,519,682,1141`）；`#key`、Tab 计数、跳序全用 `mono` | 排版噪点重、小数点字号在 1×/2× 屏易发虚 |
| **徽标 / Pill 与用色** | 中性 `secondary` 底、透明边、`12/500`；类型色仅限 `6px` 圆点 | 胶囊高 `22px`、`border: 1px solid transparent`、`var(--orca-secondary)` 底 + `6px` `.ms-badge-dot`（`pixel-cards.css:20-70`） | 高 `18px`、`10.5px`、**默认全带 `1px solid` 边框**，5 套彩色全涂底+彩边+彩字（`.fd-pill:536-596`、`.fd-hchip:930-976`） | 视觉过花（圣诞树），边框密度翻倍 |
| **Callout 提示条** | `r8`、`1px 语义色 50%`、`--orca-secondary` 底、`12/400`、左 `16px` 图标 | `.ms-callout` 中性底 + 半透明语义边 + 左图标，去淡彩底（`2-16c`） | `.fd-callout`（`:598-647`）满涂彩底（`13%–15%`）+ 45% 重彩边 + 全文染彩字；浅色 `is-warning` 对比度仅 **`4.07:1`（FAIL AA）** | 告警块厚重刺眼且浅色黄字不达 AA |
| **焦点环与动效** | `3px ring/50`、`offset 0`、`150ms cubic-bezier(.4,0,.2,1)` | 全站 `:focus-visible` 统一 `3px` 半透明环（`base.css:32-39`）；统一 `--ms-motion: 150ms`（31 处引用） | **0 处 `:focus-visible`**；仅输入类有 `:focus`（`2px solid` 硬线，`:774-776`）；仅 6 处 `transition`，`140ms` 与写死 `160ms` 混用；**0 处 `prefers-reduced-motion`** | 键盘无障碍缺口；Tab/卡片/浮层切换生硬跳变 |
| **图标规格** | Lucide `stroke-width: 2`、`16px`（钮内）/`12px`（小） | Lucide `stroke-width: 2`、`16px`（`shared/icons.tsx`） | `.fd-svg` `14px / 12px`、`stroke-width: 1.8`（`:1391-1405`） | 略偏细小，与宿主顶栏/侧栏图标粗细微差 |

### 2.2 失效 CSS 变量与实测 WCAG AA 对比度审计

通过静态解析 `packages/flowdeck/src/panel/styles/panel.css`（共定义 43 个 `--fd-*` 变量）并针对 **Orca 1.4.318 真实浅/深背景值** 计算 WCAG 2.1 相对亮度对比度，发现以下硬缺陷：

#### (A) 2 处未定义失效 CSS 变量（直接导致功能性视觉缺失）

| 失效变量 | 引用位置 | 所在规则 | 实际渲染后果 |
| --- | --- | --- | --- |
| `var(--fd-success)` | `panel.css:1182` | `.fd-progress-fill { background: var(--fd-success); }` | 变量从未定义（定义的是 `--fd-success-accent`），计算值为无效/透明 → **Map V2 完成度进度条（`MapView.ts:395`）填充完全不可见！** |
| `var(--fd-info)` | `panel.css:1205` | `.fd-link-title:hover { color: var(--fd-info); }` | 变量从未定义（定义的是 `--fd-info-accent` / `--fd-info-text`）→ **Board 与 Map 工单标题悬停时仅出现下划线，无法呈现链接蓝！** |

#### (B) WCAG 2.1 AA（≥ 4.5:1）实测对比度表（基于 Orca 1.4.318 真实明/暗底色）

| 场景 / 令牌组合 | 前景色（解析值） | 背景色（解析值） | 实测对比度 | AA 结果 |
| --- | --- | --- | :---: | :---: |
| **当前 FlowDeck 浅色 `--fd-warning-text` / `--fd-warning-bg`**（`panel.css:39-41`） | `rgb(151,108,2)` | `rgb(246,238,219)` | **`4.07:1`** | **FAIL AA (<4.5)** |
| **当前 FlowDeck 浅色 `--fd-info-text` / `--fd-info-bg`**（`panel.css:49-51`，因 `--orca-primary=#171717`） | `rgb(21,21,21)`（变黑！） | `rgb(225,225,225)`（变灰！） | `13.96:1` | **语义失效（蓝变黑灰）** |
| 当前 FlowDeck 浅色 `--fd-success-text` / `--fd-success-bg` | `rgb(23,104,46)` | `rgb(225,238,229)` | `5.75:1` | PASS AA |
| 当前 FlowDeck 浅色 `--fd-danger-text` / `--fd-danger-bg` | `rgb(189,2,18)` | `rgb(251,222,224)` | `5.23:1` | PASS AA |
| 宿主浅色 `--orca-muted-foreground` (`#696969`) on `#fff` / `#f5f5f5` | `#696969` | `#fff` / `#f5f5f5` | `5.49:1` / `5.04:1` | PASS AA |
| 宿主浅色 `--text-link` (`#0969da`) on `#fff` / `#f5f5f5` | `#0969da` | `#fff` / `#f5f5f5` | `5.19:1` / `4.76:1` | PASS AA |
| 宿主暗色 `--orca-muted-foreground` (`#acacac`) on `#171717` / `#262626` | `#acacac` | `#171717` / `#262626` | `7.90:1` / `6.67:1` | PASS AA |
| 宿主暗色 `--text-link` (`#4493f8`) on `#171717` / `#262626` | `#4493f8` | `#171717` / `#262626` | `5.78:1` / `4.88:1` | PASS AA |
| **建议（Map #39）浅色语义字 on `--orca-secondary` (`#f5f5f5`)**：warning `#b45309` / success `#15803d` / danger `#b91c1c` / purple `#7e22ce` | 见左 | `#f5f5f5` | `4.61` / `4.60` / `5.93` / `6.41:1` | **全员 PASS AA** |
| **建议（Map #39）暗色语义字 on `--orca-secondary` (`#262626`)**：warning `#fbbf24` / success `#86efac` / danger `#fca5a5` / purple `#d8b4fe` | 见左 | `#262626` | `9.07` / `10.78` / `7.97` / `8.56:1` | **全员 PASS AA** |

---

## 3. FlowDeck「硬邦邦」质感的 12 项根因清单（带源码位置）

以下每条根因编号 `FD-R01`–`FD-R12`，供裁决票 `#140` 逐条销项：

| 编号 | 根因归类 | 精确源码位置 | 视觉/体验症状说明 |
| --- | --- | --- | --- |
| **FD-R01** | **台架假令牌与 `--orca-primary` 误绑 `info`** | `packages/flowdeck/tests/verify-panel.mjs:58-99`；`panel.css:10,49,74` | 开发与 264 格截图验证一直跑在伪造的 GitHub 蓝/灰主题上；进入真实 Orca（`primary=#171717/#e5e5e5`）后，`#key`（`:516`）、`is-info` 徽章/圆点/Callout/选中跳卡全部失去蓝调变黑灰，浅色卡片与背景失去色差。 |
| **FD-R02** | **多层 `1px solid` 硬框嵌套（笼格感）** | `panel.css:274-321,363-403,426-435,543,654,880,899,980,996,1112,1150,1161`；`MapView.ts:520`；`MapOrchestrationView.ts:127`；`CodeHygieneStrip.ts:146-248`；`EnvSettingsView.ts:138,257,891` | 全表共 30 处 `border: 1px solid`。典型 4 层嵌套：`MapOrchestrationView` 中 `.fd-wave-box`(1px) > `.fd-wave-item`(1px) > `.fd-pill` / `.fd-select`(1px)；`CodeHygieneStrip` 中 `.fd-hygiene-card`(1px+左3px) > `.fd-hygiene-section`(1px) > `.fd-caller-btn` / `.fd-meter`(1px)；顶部 `.fd-tabbar-wrap` 下线 + `.fd-tabbar` 外框 + `.fd-tab.is-active` 框三线重叠。 |
| **FD-R03** | **零阴影平面卡片与无毛玻璃浮层** | `panel.css:426-435,649-667,741-752,1236-1253,1353-1365` | 卡片、按钮、输入框全部无阴影（全表仅 3 处 `box-shadow`），在 Orca 浅色（`card == background == #fff`）下毫无 Z 轴层次；Popover 和 Toast 既未做 `95%` 半透明+`blur(8px)` 也未使用宿主测量阴影，像生硬贴纸。 |
| **FD-R04** | **暗色面板 `#0a0a0a` 黑槽台阶** | `panel.css:10,62-91,143` | 未继承 Map #39 `W-06`（暗色 `--ms-bg: var(--orca-card)` `#171717`），导致 FlowDeck 暗色顶栏与内容底比宿主侧栏深一档，同时 `.fd-wave-box`（`#0a0a0a`）与 `.fd-card`（`#171717`）反复明暗交替，割裂感极强。 |
| **FD-R05** | **圆角整体偏小、卡片无 `14px` 档** | `panel.css:27-29,935,1142,1293,1387` | `--fd-radius-lg` 仅为 `10px`（兜底 `8px`），卡片比宿主原生 `rounded-xl (14px)` 锐利生硬；`.fd-hchip`、`.fd-hop-rank`、`.fd-code-chip` 写死 `4px` 硬直角小方块。 |
| **FD-R06** | **双失效 CSS 变量破坏进度条与链接悬停** | `panel.css:1182`（`--fd-success`）、`:1205`（`--fd-info`） | Map V2 顶部完成进度条填充不可见；Board/Map 工单标题悬停不显示链接色。 |
| **FD-R07** | **彩框胶囊泛滥 + 多实心主按钮竞争 + 浅色黄字不达 AA** | `panel.css:39-41,536-647,930-976`；`BoardView.ts:218-295`；`MapView.ts:140-190` | 单张工单卡同时叠加 3–5 枚带框彩色 `.fd-pill` + 一颗实心 `.fd-btn.is-primary`（「自动派发」），满屏黑块与彩框抢焦点；浅色 `warning-text` on `warning-bg` 实测 `4.07:1` 未达 WCAG AA。 |
| **FD-R08** | **原生 `<select>` 未自绘下拉样式** | `panel.css:741-767`；`Popovers.ts:127-205`；`MapView.ts:278`；`ConfirmDispatchView.ts:164-242`；`NewDemandView.ts:109-135`；`EnvSettingsView.ts:163,290-355,950-990` | 超过 16 处 `<select>` 未设 `appearance: none` 与 Lucide `chevronDown`，在 macOS Chromium/Electron 下呈现系统默认阴影按钮与蓝灰箭头，在 `280px` 窄栏下尤为突兀。 |
| **FD-R09** | **`TicketDetailView` `<pre>` 文本墙 + 嵌套滚动条违规** | `TicketDetailView.ts:154-160`；`panel.css:1209-1223` | 工单正文直接塞进 `<pre className="fd-detail-body">`：一是暴露原始 Markdown 语法符号（`##`、`**`、`- `），阅读性差；二是带 `max-height: 420px; overflow-y: auto` 与独立 `1px` 边框，违背 `panel.css:6` 单一纵滚契约并产生「框中框+双滚动条」。 |
| **FD-R10** | **碎片化 `<12px` 字号 + 非标题重字重 + 滥用等宽字体** | `panel.css:108,331-333,456,506-519,546,727,939,1022,1068,1139-1141,1297,1384,1442` | 存在 `10/10.5/11/11.5/12/12.5/14` 七档不规范字号（34 处 `<12px`），Tab/分段/按钮/徽标普遍用 `600/700` 显拥挤发黑，`#key`/Tab 计数/跳序用等宽字体显得像命令行日志而非原生工作台。 |
| **FD-R11** | **过矮按钮违反 24px 触控底线 + 零 `:focus-visible` 与零微动效** | `panel.css:136-403,649-738,774-776` | `.fd-btn.is-xs`（`20px`）与 `.is-sm`（`22px`）以及 `.fd-select-compact`（`22px`）低于 WCAG 2.2 AA `web-target-size`（`24×24 CSS px`）；全表无 `:focus-visible`，按钮/Tab/卡片缺少过渡动效，无 `@media (prefers-reduced-motion: reduce)`；`BoardView.ts:81-118` 用 3 颗 `is-xs is-primary/is-ghost` 按钮拼接筛选条，而非统一凹槽分段控件。 |
| **FD-R12** | **错误态/空态混绘 + 纯文本加载卡（信得过项）** | `BoardView.ts:137-190`；`MapView.ts:498-516`；`App.ts:48-55`（Toast） | `BoardView` 把 `loading`、`error`、`empty` 混在同一张 `.fd-card`（`board-empty-state`）中，缺少红条 Error Callout + 重试与空态分离；加载态为单行纯文字卡无骨架屏；`pushAutoToast` 对 `danger` Toast 也在 `3200ms` 自动消失（违反 `persistent-errors` 与 Map #39 `W-26`）。 |

---

## 4. `/ui-ux-pro-max` 设计智能检索与 Orca 窄侧栏适配建议

本次遵循 `/ui-ux-pro-max` Query Contract 对本地设计数据库执行了 `--design-system`（`--variance 2 --motion 2 --density 8`）、`--domain style`、`--domain ux`、`--domain typography` 及 `references/quick-reference.md` 检索。下方严格区分**直接采纳的数据库规则**与**因 Orca 宿主约束必须改写/驳回的通用输出**：

### 4.1 检索命中与宿主约束裁剪对照

| `/ui-ux-pro-max` 检索结果（来源） | 原始通用建议 | 针对 Orca 280–380px 侧栏 + `--orca-*` 的适配裁决 |
| --- | --- | --- |
| **Design System Pattern**（`--design-system --density 8`） | `App Shell (Sidebar + Filterable Data Table + Detail Panel)`；`Minimalism & Swiss Style`；聚焦扫视速度、键盘导航、信息密度 | **采纳核心原则**：优化扫视层级（字重+留白取代硬框）、toolbar CTA 置顶、零营销装饰。单栏窄侧栏用卡片流替代宽表格。 |
| **Colors**（`--design-system`） | 硬编码 `#0F172A` / `#1B2336` / `#22C55E` 面板色表 | **严禁照搬裸 hex**（违反 `gates.mjs` 与宿主贴合）：改用 Orca 真实 22 个 `--orca-*` 变量驱动明暗双模，语义色走 WCAG AA 校验的柔和双模令牌。 |
| **Typography**（`typography.csv`） | 推荐 Google Fonts CDN `@import`（IBM Plex Sans / JetBrains Mono / Inter），body `16px` | **严禁外部 CDN**（`gates.mjs` 禁止 `fonts.googleapis.com`）且 `16px` 在 `280px` 窄侧栏过于稀疏；改用宿主 `--orca-font-sans`（macOS 落到 SF Pro）+ `--orca-font-mono`（仅代码/路径），字阶收敛为 **`12 / 14 / 16px`**（例外：紧凑 280px 窄栏次要信息 `12px`，正文/标题 `13–14px`，行高 `1.45–1.55`），数字统一 `font-variant-numeric: tabular-nums`（`number-tabular`）。 |
| **Elevation & Borders**（`quick-reference.md` §4 `elevation-consistent`、`blur-purpose`、`primary-action`） | 统一阴影阶梯；毛玻璃仅用于浮层/遮罩；每屏仅 1 个主 CTA | **全部采纳**：卡片改 `1px border/50` + `shadow-sm`（弱边框 + 轻阴影 + 底色微差）；Popover/Toast 用 `popover 95%` + `blur(8px)` + `shadow-floating/notice`；每屏仅保留 1 处实心主 CTA（Board 顶栏「新建需求」/ Map 头卡「编排预览」/ 子视图底栏主提交），卡片动作统一降为描边次按钮。 |
| **Dark Mode & Contrast**（`ux-guidelines.csv` `color-dark-mode`、`color-contrast`、`color-not-only`） | 暗色用低饱和色调变体而非反色；正文对比度 `≥4.5:1`；不可仅靠颜色传递状态 | **全部采纳**：暗色面板锚定 `--orca-card (#171717)`，内嵌分组用 `color-mix(in srgb, var(--orca-secondary) 55%, transparent)` 柔和色调分层（tonal elevation）而非再画 `1px` 硬框；修正浅色 Warning 至 `≥4.6:1`；状态徽章一律「圆点/图标 + 文字」。 |
| **Accessibility & Compact Controls**（`ux-guidelines.csv` `web-target-size`、`focus-states`、`focus-not-obscured`、`compact-label-overflow`、`chip-collection-reflow`、`persistent-errors`） | Web 指针目标 `≥24×24px`；全站可见焦点环；粘性底栏不遮挡焦点（`scroll-padding`）；badge 单行防折行+可操作溢出披露；错误提示常驻不自动消失 | **全部采纳**：彻底消灭 `20px/22px` 按钮，所有可点击控件最低 `24px`（工具条 `28px`、表单 `32px`、主提交 `36px`）；全站统一 `:focus-visible` `3px ring/50`；`.fd-main` 增加 `scroll-padding-bottom` 避免粘性操作栏遮挡聚焦元素；`danger` Toast 改为常驻可关闭。 |
| **Motion & Reduced Motion**（`ux-guidelines.csv` `duration-timing`、`easing`、`state-transition`、`reduced-motion`） | 共享动效令牌；抵达减速/离开加速；状态切换顺滑不跳变；尊重 `prefers-reduced-motion`（不引入 GSAP 依赖） | **适配轻量零依赖实现**：统一 `--fd-motion: 150ms cubic-bezier(0.4, 0, 0.2, 1)`（对齐 Orca 宿主），覆盖 Tab、分段、按钮、输入框、卡片悬停与 Popover 入场微动效（`opacity + translateY(4px)` 140ms `ease-out`）；增加 `@media (prefers-reduced-motion: reduce)` 禁用非必要过渡。 |
| **Scroll & Progressive Loading**（`quick-reference.md` §3 `progressive-loading`、§5 `scroll-behavior`、§8 `empty-states`） | 禁止主内容嵌套滚动区；`>1s` 加载用骨架屏而非静态文字卡；空态给出明确标题+行动按钮 | **全部采纳**：移除 `.fd-detail-body` 的 `max-height: 420px; overflow-y: auto`，让工单正文随 `.fd-main` 自然纵滚；Board/Map 加载态改为纯 CSS 骨架卡片（零 JS 负担）；错误态与空态彻底拆离。 |

---

## 5. 为裁决票 #140 准备的候选输入（Token Map / 柔和层级 / 例外清单 / 结构候选）

以下内容可直接作为 [裁决 FlowDeck 视觉贴合令牌映射表（Token Map）、柔和化层级与结构候选](https://github.com/mm-zcx/Orca-plugin/issues/140) 的决策底座。

### 5.1 候选令牌映射表（Token Map Draft）

| 令牌 | 现值（`panel.css` 行） | 建议新值（明 / 暗，均基于真实 Orca 1.4.318） | 销项根因 |
| --- | --- | --- | --- |
| `--fd-bg`（暗色） | `:10` `var(--orca-background)`（`#0a0a0a`） | 明保持 `var(--orca-background)`（`#fff`）；暗色覆写为 **`var(--orca-card)`（`#171717`）** | `FD-R04` |
| `--fd-surface-subtle`（新） | 无（内层只能再画 1px 硬框） | `color-mix(in srgb, var(--orca-secondary) 55%, transparent)`（明 `#f9f9f9` / 暗 `~#1f1f1f`），用于波次内嵌、4 跳行、代码卫生子块底色，替代内层 `1px` 边框 | `FD-R02` |
| `--fd-card-fg` / `--fd-popover-fg` / `--fd-secondary-fg` / `--fd-accent-fg`（补齐 4 枚宿主变量） | 缺失 | 分别桥接 `--orca-card-foreground`、`--orca-popover-foreground`、`--orca-secondary-foreground`、`--orca-accent-foreground` | §1.2 漏接 |
| `--fd-border-subtle`（新） | 全站 30 处 `1px solid var(--fd-border)` | `color-mix(in srgb, var(--orca-border) 55%, transparent)`（卡片外框与弱分隔），`var(--orca-border)` 仅留给顶栏下线、描边按钮、Popover/Toast 轮廓 | `FD-R02`、`FD-R03` |
| `--fd-radius-xs/sm/md/lg/xl` | `:27-29` `r-4 (6)` / `r-2 (8)` / `r (10)`（兜底 `8px`） | `xs: 4px`（代码芯片/复选框）；`sm/md: calc(var(--orca-radius, 10px) - 2px)`（`8px`，控件/按钮/输入框/内嵌行）；`lg: var(--orca-radius, 10px)`（`10px`，Tab 凹槽/分段/Popover）；`xl: calc(var(--orca-radius, 10px) + 4px)`（`14px`，主卡片 `.fd-card` / `.fd-hygiene-card` / `.fd-wave-box`） | `FD-R05` |
| `--fd-shadow-xs/sm/floating/notice` | 仅 `:59,89` `--fd-shadow-floating` | 对齐宿主四档：`xs: 0 1px 2px #0000000d`（描边按钮/输入框）；`sm: 0 1px 3px #0000001a, 0 1px 2px -1px #0000001a`（卡片）；`floating: 0 10px 24px #0000002e`（Popover + `backdrop-filter: blur(8px)`）；`notice: 0 16px 40px -8px #00000047, 0 3px 8px #0000001f`（Toast） | `FD-R03` |
| `--fd-control-h-sm/md/lg`（新） | 写死 `20 / 22 / 26 / 28 / 32px` | `sm: 28px`（工具条/卡片动作/分段容器）；`md: 32px`（输入框/选择器/独立主按钮/列表菜单项）；`lg: 36px`（Confirm Dispatch / NewDemand / MapOrchestration 粘性底栏主按钮）；图标极小按钮下限 **`24px`**（守住 WCAG 2.2 AA `web-target-size`） | `FD-R11` |
| `--fd-text-xs/sm/base/lg`（新） | 7 档碎片字号 `10–12.5px` | 收敛为 **`12px`（次要/Badge/Meta/控件 ≤380px）**、**`13–14px`（卡标题/正文/子视图标题）**、**`16px`（Map 头部主标题）**；600 仅给标题，非标题一律 `400/500`；`#key`、计数、跳序改 `--fd-font-sans` + `font-variant-numeric: tabular-nums` | `FD-R10` |
| `--fd-link` / `--fd-info-*` 修复 | `:49,74` 误绑 `var(--orca-primary)`；`:1205` 失效 `--fd-info` | 与 `--orca-primary` 彻底解耦！明 `rgb(9, 105, 218)` (`#0969da`) / 暗 `rgb(68, 147, 248)` (`#4493f8`)；同时定义 `--fd-info: var(--fd-info-accent)` 消除悬停失效 | `FD-R01`、`FD-R06` |
| `--fd-success` 修复 | `:1182` 未定义 | 补齐 `--fd-success: var(--fd-success-accent)`（明 `#16a34a` / 暗 `#4ade80`），进度条恢复可见（或对齐宿主用 `var(--orca-primary)` / `--fd-success-accent` 由 `#140` 裁决） | `FD-R06` |
| `--fd-warning-*`（AA 修复） | `:39-41` 浅色对比度 **`4.07:1` FAIL** | 浅色 `--fd-warning-accent: #ca8a04`、`--fd-warning-text: #b45309`（在 `--orca-secondary #f5f5f5` 上实测 **`4.61:1` PASS AA**）；暗色 `--fd-warning-accent: #eab308`、`--fd-warning-text: #fbbf24`（`9.07:1`） | `FD-R07` |
| `--fd-motion` & 焦点环 | `:31` `140ms`；0 处 `:focus-visible`；0 处 reduced-motion | `--fd-motion: 150ms cubic-bezier(0.4, 0, 0.2, 1)`（清理 `:887,1183` 硬编码 `160ms`）；全站 `:focus-visible { outline: 3px solid color-mix(in srgb, var(--fd-ring) 50%, transparent); outline-offset: 0; }`；补充 `@media (prefers-reduced-motion: reduce)` | `FD-R11` |

### 5.2 四层柔和表面与去硬框层级方案（Tonal Elevation）

用「**底色微差 + `border/50` + 轻阴影**」取代「**1px 实线框套框**」：

1. **L0 面板底面**：明 `#fff`（`--orca-background`）/ 暗 `#171717`（`--orca-card`），顶栏与主内容区无缝一体，仅在顶栏底保留 1 条 `border/50` 细分隔线。
2. **L1 一级卡片（`.fd-card` / `.fd-hygiene-card` / `.fd-wave-box`）**：圆角 `14px`、`border: 1px solid var(--fd-border-subtle)`、`box-shadow: var(--fd-shadow-sm)`；暗色下使用 `color-mix(in srgb, var(--orca-secondary) 42%, var(--orca-card))` 产生微妙抬升（避免暗色卡片与 `#171717` 底面融成一片）。
3. **L2 卡片内嵌分组（`.fd-hop-row` / `.fd-hygiene-section` / `.fd-wave-item`）**：**默认去掉 `1px` 实线边框**，改用 `background: var(--fd-surface-subtle)` + `border-radius: 8px` + `padding: 6px 8px`；仅在选中（`.is-selected`）或交互悬停时浮现轻边框/背景高亮。
4. **L3 浮层与提示（`.fd-popover` / `.fd-toast`）**：`color-mix(in srgb, var(--orca-popover) 95%, transparent)` + `backdrop-filter: blur(8px)` + `1px solid var(--orca-border)` + `--fd-shadow-floating` / `--fd-shadow-notice`；Toast 改为 `width: fit-content; max-width: calc(100% - 16px)` 居中或右下轻浮，而非贴边横条。

### 5.3 候选例外清单（Exception List Draft）

供 `#140` 确认是否全部沿用地图 #39 并增加 `280px` 窄栏适配项：
1. **类型/轨道色点例外**：保留 3 轨 / 状态语义辨识，但将色彩收敛至 **`6px` 圆点** 或中性底上的语义文字，禁止给整张卡片或普通徽章画彩色实线边框。
2. **三档控件高度例外**：工具条与卡片行 `28px`、表单与页面主按钮 `32px`、仅 Confirm/NewDemand/MapOrchestration 粘性提交栏用 `36px`；极紧凑图标按钮（关闭 `×`、折叠箭头）允许 `24×24px`（满足 WCAG 2.2 AA 最小目标），严禁 `<24px`。
3. **窄栏字号例外（280–380px）**：正文与卡片标题 `13–14px`，辅助元信息与紧凑徽标 `12px`（不再出现 `<12px` 小数点字号，极窄 `≤295px` 下仅通过精简内边距/隐藏次要后缀适配，不缩小字号至 `10px`）。
4. **边框对比度跟宿主例外（继承 Map #39 例外 5）**：普通容器边框跟随 `--orca-border` / `border/50` 保持柔和贴合（不强求 3:1 边框对比度），键盘可见性由 `3px` 焦点环保证，文字对比度严格守住 `≥4.5:1`（AA）。

### 5.4 候选结构候选（Structure Candidates Draft，待 `#140` 裁决与原型验证）

以下 7 项涉及 DOM/组件或测试夹具改动（超出纯 CSS 令牌改值），建议 `#140` 逐项拍板并纳入后续原型票验证：

| 编号 | 结构候选 | 涉及文件 | 收益与取舍 |
| --- | --- | --- | --- |
| **FD-SC1** | **自绘 `<select>` 外观（`appearance: none` + 右侧 Lucide `chevronDown`）** | `panel.css` + 各视图 `<select>` 外包容器（或内联 SVG `background-image` data-URI，零 DOM 改动） | 彻底消除 16+ 处原生 macOS 丑下拉；若用 `background-image` data-URI + `appearance: none`，零 JSX 改动、风险最低。 |
| **FD-SC2** | **`TicketDetailView` 轻量安全 Markdown 结构化渲染 + 移除 420px 嵌套滚动** | `TicketDetailView.ts:154`、`panel.css:1209-1223` | 在零外部依赖 `h()` 运行时下解析标题/段落/列表/代码块/行内代码/安全链接，取消 `<pre>` 内滚动，彻底解决「纯文本墙 + 双滚动条」。 |
| **FD-SC3** | **Board 顶部状态筛选改凹槽 `.fd-segbar` + 卡片主按钮降级为描边次按钮** | `BoardView.ts:72-125,280-300` | 消灭 Board 顶部 3 颗零散 `is-xs` 按钮与一屏多颗黑主按钮；全屏仅保留「+ 新建需求」为唯一实心主 CTA，扫描节奏立降噪。 |
| **FD-SC4** | **全站徽章降噪为「中性 `secondary` 底 + 透明边 + `6px` 语义圆点」** | `BoardView.ts`、`MapView.ts`、`WorkRouteView.ts`、`CodeHygieneStrip.ts`、`panel.css:536-596,930-976` | 继承 Map #39 最核心的去割裂经验，让高密度 280–380px 卡片瞬间清爽；关键状态（Gate / 冷却 / 阻塞）保留语义色点+文字或 Callout 左色条。 |
| **FD-SC5** | **无缝凹槽 3-Tab 行（去 `.fd-tabbar-wrap` 下线与 `.fd-tabbar` 外框，高度 `34–36px`）** | `PrimaryTabs.ts`、`EnvSettingsView.ts`、`panel.css:274-403` | 直接消除三层边框叠加，视觉上与 Orca 原生 Tabs 控件完全同形。 |
| **FD-SC6** | **错误态与空态分离 + CSS 骨架屏 + `danger` Toast 常驻可关闭（信得过搭车）** | `BoardView.ts:137-190`、`MapView.ts:498-516`、`App.ts:48-55,1630-1636` | 落实 Map #136「零假状态硬底线」与 Map #39 `W-26/W-27`：读取失败呈现红条 Callout + 重试按钮，不混为空态；加载用骨架卡；危险 Toast 不自动消失且带关闭按钮。 |
| **FD-SC7** | **同步 `verify-panel.mjs` 与 `index.html` 宿主令牌为真实 Orca 1.4.318 值** | `packages/flowdeck/tests/verify-panel.mjs:58-99`、`packages/flowdeck/scripts/build-panel.mjs:58-99` | 拔除伪造 GitHub Primer 令牌的根因，确保后续 `280/320/380px × 明/暗` **同屏验收矩阵**真实反映 Orca 宿主渲染效果。 |

### 5.5 建议 `#140` 重点裁决的 4 个开放问题

1. **暗色一级卡片分层策略**：在暗色底面切到 `--orca-card (#171717)` 后，卡片是走「与底面同 `#171717` + `border/50` + `shadow-sm`」（与 Map #39 完全一致），还是走「`color-mix(secondary 35%, card)` 微提亮底色 + `border/40`」（在低亮度屏幕下卡片边界更清晰）？
2. **Board/Map 卡片的「智能路由元信息」收敛深度**：当前每张票卡展示 3–4 枚胶囊（轨道 + 角色 + Agent/切备 + WT 避撞），在 `FD-SC4` 去彩框后，是否进一步将「轨道 + 角色 + Agent」合为单行 `6px 色点 + 轻文字元信息`，仅把「切备 / 全冷却 / WT 避撞」异常态保留为胶囊，以彻底释放 `280px` 纵向与视觉压力？
3. **Map V2 进度条与高亮色的选择**：修复 `--fd-success` 后，Map 进度条填充应跟随 Map #39 走中性 `--orca-primary`（克制），还是保持成功绿 `--fd-success-accent`（进度语义更直观）？
4. **原生 `<select>` 改造边界（`FD-SC1`）**：纯 CSS `appearance: none` + 内联 data-URI Lucide chevron 即可统一静态外观（点击后仍弹出系统原生菜单，零键盘无障碍回归），是否足够作为本波终态，还是需要对高频选择器（如 Map 容器切换）改为自绘 Popover 列表？
