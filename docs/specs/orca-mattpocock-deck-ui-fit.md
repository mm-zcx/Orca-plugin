# Orca MattPocock Deck：与 Orca 界面贴合（实施规格）

- 状态：定稿（2026-12-19）。粗样 #46 已确认 C1、C2、暗主题面板底色与 320 px 下的自绘浮层，结论与看过的图在第 12 节；全部条目可开工，只剩英文抽查与真机暗主题补拍两项留给切片 4。
- 依据：地图 #39「Orca MattPocock Deck 界面贴合 Orca 宿主规划地图」的 Notes（六条贴合标准、尺度、范围）；裁决票 #40（已关闭，第一评论即裁决正文）；审查票 #41（外壳与通用控件，发现 S-01…S-41，笔记 `docs/research/ui-fit/review-shell-controls.md`）与 #45（六个功能页，发现 P-01…P-72，笔记 `docs/research/ui-fit/review-pages.md`）；宿主笔记 #44（`docs/research/ui-fit/host-visual-language.md`）；基线 #43（`docs/research/ui-fit/baseline.md`、`baseline/manifest.json`）。
- 基线：插件 `d051b25`（v0.3.0，与 perch 工作区 HEAD 一致）；台架分支 `baseline-shots` = `0868227`（= `d051b25` + 台架脚本）；宿主 Orca 1.4.313。
- 读者：四张实施票的工程师、维护者（最终核对）。本文件在笔记仓库本地分支 `research/ui-fit`，进主干由维护者合并。
- 路径约定：`panel/` 指 `packages/mattpocock-deck/src/panel/`，`styles/` 指 `panel/styles/`；两个状态栏与通知文件在 `plugins/mattpocock-deck/src/`（不在 `packages/…/src/`），写全路径。发现编号沿用两份审查；W 编号沿用裁决第八节。
- 范围档位：令牌加控件同形，页面结构只动裁决点名的三处（C1、C2、S-39）。

---

## 1. 目标与六条标准

维护者的要求（地图 #39）：「我的要求是和 orca 的界面贴合，现在看着有点割裂」。贴合的定义：把 Deck 放进 Orca 右侧栏（宽 320–460 px 为主，≥600 px 为辅；中英文、明暗主题同等），第一眼像 Orca 自带的页面。裁决第一节点出「割裂」的三个来源，本规格逐个收掉：

1. **线太重**：控件边框 `--ms-control-border` 混进 70% 的次级文字灰，实测 `#8e8e8e`，比宿主 `#e5e5e5` 深约三倍；蓝与紫被当成「选中 / 类型」色，整圈卡片边框、徽章三处上色（S-01、S-19、S-25、S-27、P-07、P-33）。
2. **尺度偏小**：字号 11 / 12 / 13 对宿主 12 / 14，控件高 18.5–26 对宿主 28 / 32 / 36，圆角 4 / 6 / 8 对宿主 8 / 10 / 14（S-02、S-06、S-14、P-16）。
3. **形状不同**：下划线页签对凹槽胶囊、文字当图标对 Lucide 线性图标、带框盒子对透明徽标（S-09、S-12、P-10）。

六条标准（地图 Notes，2026-12-18 定）与本规格的读法：

| 标准 | 本规格里的可量读法 |
| --- | --- |
| 令牌同源 | 颜色一律落到 22 个 `--orca-*` 变量；宿主没给变量的按实测值定（圆角 8 / 10 / 14 px、字号 12 / 14 / 16 px、字重 400 / 500 / 600、间距 4 px 一档、阴影 xs / sm / 浮层三档、动效 150 ms）。见第 3 节。 |
| 控件同形 | 按钮、输入框、分段控件、chip、页签、卡片、提示条按宿主的形状、尺寸、状态画。见第 4 节。 |
| 用色克制 | 强调色与语义色只在宿主也用色的地方出现；主操作用宿主的中性样式；类型色只在 6 px 圆点上（例外 1）。 |
| 字阶与图标一致 | 字号只留 12 / 14 / 16，600 只给标题；等宽字体只给代码与路径；图标用 Lucide 同名 SVG（viewBox 24、stroke 2、钮内 16 px）。 |
| 密度相近 | 卡片内边距 6 / 8 px，卡与卡 6 px，页边距 6 px；层级靠留白和字重而不是边框。 |
| 验收可量 | 每个界面在 320 / 380 / 460 / 600 px × 明 / 暗下重拍，与贴合前、宿主参照出三联图，逐条销项。见第 8 节。 |

**本规格目标**：一个工程师拿着第 3 至 7 节的表，不改任何流程，就能把上面三类差异收掉；改完后第 8 节的矩阵全绿，且第 2 节「不变红线」一项不碰。

## 2. 范围

### 2.1 本波做（W-01…W-28，细节在第 3 至 7 节）

| 切片 | 编号 | 发现编号 |
| --- | --- | --- |
| 1 令牌层 | W-01 控件边框色；W-02 字阶与字重；W-03 圆角；W-04 间距；W-05 动效与阴影；W-06 暗主题面板底色、链接色、两个未映射的宿主变量；W-07 等宽字体退出非代码文本；W-08 焦点环 | S-01、S-02、S-03、S-04、S-05、S-06、S-12、S-14、S-15、S-27、S-36、P-06、P-08、P-09、P-11、P-16、P-17、P-22、P-25、P-35、P-44、P-48、P-53、P-62、P-63、P-65、P-68 |
| 2 外壳与通用控件 | W-09 顶栏六件套；W-10 顶栏窄宽度收进「···」；W-11 页签行与计数；W-12 按钮族；W-13 输入框族与分段控件；W-14 chip 与徽标；W-15 卡片与容器；W-16 提示族改 Callout；W-17 菜单与浮层；W-18 去底部状态胶囊；W-19 状态栏项与通知文案 | S-05…S-13、S-16…S-35、S-37、S-38、S-39、P-12、P-22 |
| 3 六个功能页 | W-20 列表页（含 C1）；W-21 地图 V2；W-22 WorkRoute 票单与编排台；W-23 技能；W-24 环境检查；W-25 配置四个子页签 | P-01…P-71 |
| 信得过搭车（随切片 2、3） | W-26 `flashToast` 增加语气参数；W-27 错误态和空态分开画；W-28 成功条与宿主警告不同屏 | S-40、S-41、P-14、P-27、P-37、P-52、P-61、P-72 |
| 4 同屏验收 | 重拍全矩阵、三联图、逐条销项、英文抽查、更新推迟清单 | — |

结构三处（裁决第三节）：C1 列表顶部四行工具栏（在 W-20 里）、C2 列表底部状态胶囊（W-18）、S-39 顶栏 320 px 溢出（W-10）。三处都已由粗样 #46 确认（第 12 节），直接做。

### 2.2 信得过搭车项（第 7 节展开）

1. `flashToast` 增加语气参数，失败的地方传 danger，提示常驻可关闭（S-40、P-72；W-26）。
2. 错误态和空态分开画：读取失败用 Callout danger 加「重试」，不再把旧数据照常摆着（P-14、P-27、P-37、P-52、P-61；W-27）。
3. 收到宿主的「可能未送达」警告时，Quick Dispatch 的成功条不再同屏出现（S-41；W-28）。
4. 状态栏项三处小改：`可接7` 补空格；环境全通过时语气从 success 改成 neutral；去掉和图标重复的 `✓ ` 前缀（W-19）。
5. 桌面通知文案：标题去掉「MattPocock Deck · 」前缀；括号里的英文状态码换成中文；`dispatchId` 的兜底文案换成读得懂的一句话（W-19）。

### 2.3 推迟清单（本波不做，切片 4 更新后留在规格里）

- 结构候选里不动的 9 处：C3 行与卡内的动作行、C4 地图工具栏两行、C5 地图头卡动作行、C6 WorkRoute 计数与刷新、C7 技能页头两张提示卡的位置、C8 环境检查六卡竖叠与引导卡位置、C9 配置「全部」页签、S-34 Confirm Dispatch 整页、S-35 QuickSkillFloat 整页。本波只改它们的样式与控件。
- 导航、流程、用语：两颗「新建」按钮的文案（C1 改案保留两条路径，不并流程）；WorkRoute 页内计数与胶囊的信息重复（C6）；`review-pages.md` 第 10 节的 12 条（错误串含内部 API 名的根因、英文横幅的来源、内部词「存活」「仅 worktree」「显式绑定」「宿主联动」、括号计数、模板编辑无离开提示、「让智能体协助修复」三个按钮的关系、模板卡平铺密度等）。本波只在界面层遮住其中几条（横幅与错误串见 W-22、W-27），根因另起地图。
- 改完后不再被引用的令牌清理（第 3.6 节只列清单，本波不删；切片 4 整合分支复核：原清单余 4 个 + 预测 11 个中归零的 6 个共 10 个 0 引用令牌，以及 5 个残余引用令牌的清理统一推迟到下一波）。
- 被节流掉的桌面通知在面板里没有提示（`review-shell-controls.md` 第 6 节末条）。
- 状态栏项「有故障即整项变 danger」（审查建议降为 warning）：裁决第四节只采纳三小改，这一条不动。
- 地图 Out of scope 已有的四项：O6、F5、F7、F8。
- **切片 4 同屏验收确认的结构推迟项（2026-12-19）**：
  - 英文 320 / 380 px 页签行横向滚动与窄栏极限排版：英文六页签（`List / Map V2 / WorkRoute / Skills / Checks / Config`）固有总宽超出 320 / 380 px 容器，依赖 `.ms-tabbar` 横向滚动（`Config` 右缘被切）；Confirm Dispatch 英文长标题在 320 / 380 px 折成两行。缩短英文页签名或做页签溢出菜单属结构 / 用语重构，推迟。
  - QuickSkillFloat 两行列表项高度（44.8 px vs §8.3 32 px）：每行同时承载技能名与命令键 / 说明，压回单行属 S-35 整页结构范围，本波维持两行，推迟。
  - 词表内字符字形与括号计数残余：技能页标题「■ 技能 / ■ Skills」（`config/copy/skilldetail.yaml`）与配置页按钮文案「管理本地技能（27 个 · v1.3.2）」落在文案词表内，随本节第二条用语项推迟。

### 2.4 例外清单（故意和宿主不一样的地方）

1. **类型色点**：规格、地图、子票、需求四种类型色保留，但只出现在 6 px 的圆点上。宿主 Badge 没有任意色，而维护者是靠颜色找票的。由此，S-27 原建议「保留左 3 px 色条」也不作：色条和整圈描边一起去掉，以 P-07 为准。
2. **默认控件高度**：宿主默认 36 px，Deck 分三档，适用面如下（全波次统一）。**28 = 工具条档**：顶栏钮、工具栏钮（含 C1 拆分按钮的主段与 ▾）、chip 行钮（「标签配色」）、卡片动作行钮（票卡、地图子票卡、WorkRoute 行）、分段控件（容器 28）、toast 动作钮。**32**：工具条以外的独立按钮与表单按钮（页面级主钮，如地图头卡「推进地图」；搜索框、选择器等表单控件）、菜单项（宿主 dropdown-menuitem 32，`host-visual-language.md:89`，见 2-17a）。**36**：只给 Confirm Dispatch 表单。侧栏宽 320–460 px 是主战场，省下来的是纵向空间。
3. **卡片里的次要文字**：保留 12 px，不跟宿主列表的 13–14 px，理由同上。审查里建议改成 13 px 的几处（P-03、P-16、P-48、P-55）一律落到 12（次要）或 14（标题）。
4. **底部胶囊去掉后计数不挂页签**（粗样 #46 定）：宿主状态栏本来就有同样四个数（可接 / 故障 / 诊断、环境 p/t），挂到页签是第三次重复，且 380 px 下「配置」页签会被挤出可视区。页签不加任何新计数；WorkRoute 页签原有的「需处理」计数保留，是全界面唯一一处（16 px 中性小徽章）。

5. **控件边框不守 3:1 对比度**（切片 1 实施时定，2026-12-19）：控件边框按宿主取 `--orca-border` / `--orca-input`（明主题 `#e5e5e5`，对白底约 1.26:1）。这与 v0.2「#22 窄栏与无障碍闭合」里定的 WCAG 1.4.11 边框 ≥ 3:1 相反：那条要求是把边框调深到 `#8e8e8e` 的来源，也是面板看起来比宿主重的原因。以贴合为准——边框跟宿主走，焦点可见性由 3 px 焦点环（W-08）保证，文字对比度 ≥ 4.5:1 的要求不变。随之改写两处门禁（`packages/mattpocock-deck/tests/browser-harness.mjs`，归切片 2，见 2-13d）。维护者若更看重无障碍，可以只对输入类边界（输入框、文本域、选择器、单选卡、caret）恢复 3:1，代价是这几处比宿主显得重。

### 2.5 不变红线（全切片强制遵守）

1. 精确 8 项能力、1 个只观测 Hook、11 个 MCP 工具面与 v0.3.0 冻结契约逐字节一致；`plugins/mattpocock-deck/orca-plugin.json` 的 `capabilities`、`statusBarItems` 声明与 `settings` 不改。
2. RPC 契约、`~/.orca` 与工作区里落盘的数据、派发行为（Quick Dispatch、Confirm Dispatch、WorkRoute 的 CLI 调用）不变；`orca-cli.ts` 不碰。
3. `packages/mattpocock-deck/src` 的行为不改，除了本规格点名的界面文件（`panel/styles/*.css`、`panel/shell/*`、`panel/shared/*`、`panel/features/*`）和两个文案文件（`plugins/mattpocock-deck/src/status-bar.ts`、`notifications.ts`）。
4. 不新造语义令牌层，不删令牌，不做看不见的工程重构；不为 `ui: "components"` 做任何迁移。
5. 每个界面的 DOM 语义只增不减：`role`、`aria-selected`、`aria-expanded`、`data-testid` 保留；C2 删掉的胶囊除外，其 `data-testid="sidebar-status*"` 同步从测试里去掉。

## 3. 令牌映射表

只在现有两层里逐个改值：`styles/orca.css:7–60` 的别名层（`--background`、`--border`、`--input`、`--ring` 等接到 `--orca-*`）与 `styles/tokens.css` 的 `--ms-*` 取值。不新造语义层（裁决第二节）。「现值」一列的行号按克隆 `0868227` 核过；审查里偏差的行号已改正。明 / 暗两个值写成「明 / 暗」。

### 3.1 接宿主变量与改值

| 令牌 | 现值（文件:行） | 新值（明 / 暗） | 收掉的发现编号 |
| --- | --- | --- | --- |
| `--ms-control-border` | `styles/orca.css:71` 基值，`:85`（明）/ `:90`（暗）= `color-mix(in srgb, var(--orca-border) 30%, var(--orca-muted-foreground))`；`styles/tokens.css:37` / `:143` 的字面量被它覆盖。实测 `#8e8e8e` / `rgba(174,174,174,.72)` | 令牌本身改 `var(--orca-border)`（`#e5e5e5` / `#ffffff12`），继续给按钮、chip、菜单、toast 等容器供色。输入类控件的 `border-color` 逐条改 `var(--input)`（别名层 `orca.css:27` / `:54` 已接 `--orca-input`，`#e5e5e5` / `#ffffff26`）：`base.css:84`（`.ms-ws-select, .ms-path-input`）、`:531`（`.ms-textarea`）、`orca.css:315`（`.orca-input`）、`:423`（`.orca-highlight-input`）、`:1956`（`.ms-demand-textarea`）、`:2221`（`.ms-orch-textarea`）、`:410`（`.orca-check input`）、`:2039`（`.ms-quick-skill-input`）、`board.css:50`（搜索）、`skills.css:126`、`checks-settings.css:420`（模板搜索） | S-01、P-22（`.is-closed` 边）、P-44（表单卡边） |
| `--ms-link-fg` | `orca.css:84` 明 `#0969da`（= 宿主）；`:89` 暗 `#79c0ff` | 暗 `#4493f8`（宿主 `--text-link` 实测） | S-36 |
| `--ms-bg`（暗） | `tokens.css:125` → `var(--background)` → `orca.css:38` → `--orca-background` `#0a0a0a`；实测 `.ms-main` 底 `#0a0a0a` | 暗主题改 `var(--orca-card)` `#171717`：在 `orca.css:88–91` 暗块加一行 `--ms-bg: var(--orca-card);`。明不变 `#ffffff`。改后面板、顶栏、卡片同一个面，靠 1px 半透明边框加 `shadow-sm` 分层（与宿主明主题同一做法）。粗样 #46 已确认：页签行下的台阶消失，卡片靠 `border/50` 分得开（第 12 节） | S-04 |
| `--orca-radius` | 未接（全库无引用） | `tokens.css:60–64`：`--ms-radius-sm: calc(var(--orca-radius, 10px) - 2px)` = 8 px（控件）；`--ms-radius-md` 同式（值不变，改为跟随）；`--ms-radius-lg: var(--orca-radius, 10px)` = 10 px（页签行、分段容器）；新增 `--ms-radius-xl: calc(var(--orca-radius, 10px) + 4px)` = 14 px（卡片）。`--ms-radius-xs` 4（复选框）、`--ms-radius-pill` 999 不动。宿主注入 `.625rem`，按 `html` 16 px 计 10 px | S-06、S-12、S-14、S-27、P-17、P-63 |
| `--orca-destructive-foreground` | 未接（全库无引用） | 新增 `--ms-on-destructive: var(--orca-destructive-foreground, #fff)`（`#450a0a` / `#fff`），给实底危险按钮与 Callout danger 实底变体的字色 | P-69（`.ms-btn.is-danger`）、S-31 |
| `--ms-warning`、`--ms-warning-accent` | `tokens.css:81` `#d97706` / `:161` `#f59e0b` | 改宿主实测 `#ca8a04` / `#eab308`（`--status-warning`） | S-08、S-25、S-30、S-31 |
| `--ms-success` | `tokens.css:80` `#16a34a` / `:160` `#4ade80` | 不动（= 宿主 review 绿 `#16a34a`） | — |
| `--ms-ring` | `tokens.css:42` 回退 `#4f46e5`；`:148` 暗 `#818cf8` | 回退改宿主实测 `#a1a1a1` / `#737373`（注入后本就是宿主值，只改回退） | S-15 |
| `--ms-interactive-hover` | `tokens.css:43` `rgba(15,23,42,.06)` / `:149` `rgba(255,255,255,.08)` | 改 `var(--orca-accent)`（`#f5f5f5` / `#404040`），宿主悬停统一 `--accent`；菜单项高亮另用 `rgba(0,0,0,.08)` / `rgba(255,255,255,.14)` | S-06、S-09、S-32、S-35、P-56 |

### 3.2 新增的刻度（只加裁决允许的三样，外加一个按钮字号）

| 新令牌 | 为什么现在没有 | 取值（明 / 暗） | 收掉的发现编号 |
| --- | --- | --- | --- |
| `--ms-control-h-sm`、`--ms-control-h`、`--ms-control-h-lg` | 高度全部写死：`.ms-btn` `base.css:103` 26（≤460 时 `narrow-pane.css:24` 24）、`.ms-ws-select, .ms-path-input` `base.css:81` 26、`.ms-capsule-chip` `:412` 24、`.ms-btn.is-sm` `orca.css:929` 24、拆分按钮 `orca.css:949` 30（≥380） | 28 px（工具条档：顶栏钮、工具栏钮含拆分按钮两段、chip 行钮、卡片动作行钮、toast 动作钮、分段控件容器）/ 32 px（默认：`.ms-btn` 独立与表单按钮、输入框、选择器、菜单项）/ 36 px（只给 Confirm Dispatch 表单 `orca.css:179–256`，例外 2） | S-02、S-06、S-11、S-14、S-18、S-20、S-21、P-02 |
| `--ms-motion` | 时长写死：`base.css:115`、`:203`、`:423` 120ms ease；`pixel-cards.css:18`、`map-v2.css:212` 140ms；`map-v2.css:162` 200ms；`checks-settings.css:109` 160ms | `150ms cubic-bezier(.4, 0, .2, 1)`；上述全部改 `var(--ms-motion)`（`orca.css:746` 的脉冲 1.5s 保留） | S-03、S-14、S-27、S-29、S-32 |
| `--ms-shadow-xs`、`--ms-shadow-sm`、`--ms-shadow-floating`、`--ms-shadow-notice` | `tokens.css:72–75` 明 none / xs / sm / md 四档；`:152–155` 暗（xs = `none`）；没有浮层与通知阴影；卡片 `pixel-cards.css:17` 无阴影 | xs `0 1px 2px #0000000d`（明暗同，替换暗 `none`；输入框、描边按钮）；sm `0 1px 3px #0000001a, 0 1px 2px -1px #0000001a`（卡片，明暗同）；floating `0 10px 24px #0000002e`（菜单、浮层，新）；notice `0 16px 40px -8px #00000047, 0 3px 8px #0000001f`（toast，新）。`--ms-shadow-md` 保留 | S-27、S-28、S-29、S-32、S-33、S-37 |
| `--ms-text-control` | 按钮、输入框、页签、分段用 `--ms-text-sm`（12）或 `--ms-text-xs`（11），没有随宽度切的档 | 12 px；`@media (min-width: 600px) { #root { --ms-text-control: 14px; } }`（面板视口宽就是侧栏宽；容器根 `.ms-shell-root.ms-shell` `AppShell.tsx:1089` 不能用自身的容器查询，故用媒体查询） | S-02、S-12、S-18、P-03 |

### 3.3 字阶、字重、字体

| 令牌 | 现值（文件:行） | 新值 | 收掉的发现编号 |
| --- | --- | --- | --- |
| `--ms-text-xs` | `tokens.css:66` 11 px | 12 px（Badge、chip、计数、说明、meta、菜单项） | S-02、P-08、P-16、P-35、P-62、P-65 |
| `--ms-text-sm` | `:67` 12 px | 12 px（不变） | — |
| `--ms-text-base` | `:68` 13 px；`#root` 字号 `:205` | 14 px（行标题、卡标题、正文；未设字号的文本继承 14） | S-02、P-16、P-25 |
| `--ms-text-md` / `--ms-text-lg` | `:69` 14 / `:70` 16 | 不变；`--ms-text-lg` 给地图头卡标题（P-25）与 Onboarding Card 标题 | P-25 |
| 写死的字号 | `orca.css:1145` `.ms-tab-count` 10 px；`:733` `.ms-split-icon` 10 px；`.ms-onb-sm`（`orca.css:1547` 起）11.5 px | 计数走 `--ms-text-xs`；`.ms-split-icon` 随 ▾ 换成 16 px SVG 删除；`.ms-onb-sm` 走 `--ms-text-control` | S-13、S-37、P-10 |
| 600 / 700 用在非标题上 | `.ms-pixel-badge` `pixel-cards.css:47`、`.ms-seg-btn.is-active` `base.css:214`、快筛选中 `board.css:115`、`.ms-tab-count` `orca.css:1146`、`.ms-map-card-no` `map-v2.css:247`（600）；`.ms-wr-key` `orca.css:1296`、后端选中名 `checks-settings.css:82`、`.ms-check-step-symbol` `checks-settings.css:181` 起（700） | 600 → 500，700 → 500。标题保持 600：`.ms-pixel-card-title` `pixel-cards.css:36`、`.ms-skills-row-name` `skills.css:209`、`.ms-map-header-title` `map-v2.css:117` | S-02、P-08 |
| `--ms-font-mono` 用在非代码文本 | `.ms-pixel-chip` `pixel-cards.css:102`、`.ms-pixel-num` `tokens.css:212–216`、`.ms-wr-key` `orca.css:1296`、`.ms-wr-pill .ms-pixel-num` `:1191`、`.ms-skills-row-name` `skills.css:207`、`.ms-skills-reader-title` `:289`、`.ms-tpl-meta` `checks-settings.css:457`、`.ms-map-feed-summary` `map-v2.css:174` 起 | 改 `var(--font-sans)`（别名 `orca.css:31` / `:48` → `--orca-font-sans`）；`tabular-nums` 保留。等宽只留代码块、路径、命令（`.ms-quick-skill-cmd` `orca.css:2082`、日志路径） | P-09、P-48、P-68 |

### 3.4 不再给边框和底色供色的引用（只留给圆点和文字）

| 令牌组 | 现在供色的地方（文件:行） | 改后 |
| --- | --- | --- |
| `--ms-spec-*`（`tokens.css:92–95` / `:172–175`） | `.ms-tab-count` 边 + 底 `orca.css:1142–1143`；`.ms-btn.is-active` `base.css:159–164`；快筛选中 `board.css:111–115`；标签 chip 选中（`BoardFilters.tsx:234` 的类名）；`.ms-pixel-badge.is-spec` `pixel-cards.css:61–66`；`.ms-wr-pill.is-working` `orca.css:1207`；工单行 working 左条 `:1276`；`.ms-map-header.is-spec` `map-v2.css:90–93`；地图进度 spec 填充 `:165`；`.ms-skills-rec-pill` `skills.css:42–44`；`.ms-skills-row.is-recommended` `:181`；后端选中 `checks-settings.css:61` 起 | 边与底全部改中性（`var(--orca-secondary)` 底、透明边或 `var(--orca-border)`）。蓝只留在：6 px 类型点（规格 = `--ms-link-fg`）、链接文字、`.ms-capsule-chip.is-env strong` `base.css:444` 的计数文字、同步徽标的加载点 |
| `--ms-info-*`（`:112–115` / `:192–195`） | `.orca-chip-tag` 边 + 底 + 字 `orca.css:637` 起；`.ms-toast.is-info` 左条 `:905`；`.ms-skills-state-badge.is-outdated` `skills.css:226` | `.orca-chip-tag` 改中性 Badge；状态徽章改中性 Badge，字色保留 `--ms-info-fg`；toast 左条保留 |
| `--ms-map-*`（`:87–90` / `:167–170`）、`--ms-blocked-*`（`:117–120` / `:197–200`） | 地图头卡四边 + 左条 `map-v2.css:86–87`；「地图」徽章 `pixel-cards.css:54–59`；`.ms-map-card.is-blocked` `map-v2.css:219–221`；`.ms-map-blocked-seal` `:289–291`；「被挡住」chip `BoardList.tsx:157`；工单行 waiting 左条 `orca.css:1275` | 边与底改中性；地图类型点用 AI 紫实测 violet-500 `#8b5cf6`（或中性）；「被挡住」橙只留 6 px 点与文字（`--ms-blocked-fg`） |
| `--ms-warning-*` / `--ms-success-*` / `--ms-danger-*`（淡彩底 + 彩边） | 跟随钮 `base.css:172–176`、固定钮 `:166–170`、引导胶囊回退态 `orca.css:1393` 起、横幅 `:859–869`、行内错误 `:477–481`、状态 pill `:1195–1219`、失败项卡 `checks-settings.css:152–154`、Gate 与确认停机 `orca.css:2160` / `:2199`、技能状态徽章 `skills.css:226–243`、Onboarding 徽章 `orca.css:1708–1720` | 底改 `var(--orca-secondary)`、边透明或 50% 语义色（Callout）；语义色只出现在 6 px 点、16 px 图标、文字、2–3 px 左条 |

### 3.5 间距

刻度 `--ms-space-0…16`（`tokens.css:51–58`）不动，已是 4 px 一档加 2 px 半档。改的是引用：卡片内边距 `--ms-space-10 --ms-space-12` → `6px 8px`（`pixel-cards.css:13`、`skills.css:173`、`orca.css:1257`、`checks-settings.css:142`、`:434`）；卡与卡 `--ms-space-8` / `--ms-space-10` → `--ms-space-6`（`board.css:138`、`:20`、`map-v2.css:205`、`checks-settings.css:11`、`skills.css:160`）；页边距 `base.css:375` 的 `10 10 16` → `6 6 6`；行距 6 → 4（`pixel-cards.css:16`、`orca.css:1256`、`skills.css:172`）。例外：设置行行距 8 → 12（P-65，宿主设置项靠留白分组）。收掉 S-05、P-06、P-11、P-24、P-31、P-47、P-53、P-65。

### 3.6 改完后不再被引用的令牌（只列清单，本波不删）

计数方法：`grep -rhoE 'var\(--ms-[a-z0-9-]+[,)]'` 对 `packages/mattpocock-deck/src/panel/` 全量统计（不含 `tokens.css` / `orca.css` 定义行）；以下按切片 4 终版整合分支（2026-12-19）实测核对。

- **原清单「没有任何文件引用」的 8 个：现余 4 个为 0 引用，另 4 个已按预期启用**
  - 仍为 0 引用（4 个）：`--ms-blocked`（`tokens.css:97`）、`--ms-error`（`orca.css:77`、`tokens.css:41`）、`--ms-interactive-active`（`tokens.css:44`）、`--ms-placeholder`（`tokens.css:31`）。
  - 已被引用（4 个）：`--ms-blocked-accent`（1 处，`pixel-cards.css:102` `.ms-badge-dot.is-blocked`）、`--ms-info`（1 处，`pixel-cards.css:106` `.ms-badge-dot.is-info`）、`--ms-radius-lg`（6 处：`base.css:270,442`、`orca.css:1727,2252`、`checks-settings.css:393,607`）、`--ms-shadow-sm`（8 处：`pixel-cards.css:20,26`、`base.css:541,1057`、`orca.css:1352,1392,1581,2320`）。
- **切片 1（#48）新增的 8 个令牌：已全部被引用（8/8）**：`--ms-radius-xl`（7）、`--ms-motion`（31，分布于 14 条 transition 规则）、`--ms-control-h-sm`（42）、`--ms-control-h`（20）、`--ms-control-h-lg`（4）、`--ms-shadow-floating`（3）、`--ms-shadow-notice`（2）、`--ms-on-destructive`（1）。
- **原预计本波后不再被引用的 11 个令牌：6 个确认归零，5 个留有残余引用（共 8 处，本波不删）**
  - 确认 0 引用（6 个）：`--ms-info-bg`、`--ms-info-border`、`--ms-map-bg`（`.ms-btn.is-map-v2` 改中性描边后归零）、`--ms-blocked-bg`、`--ms-blocked-border`、`--ms-primary-hover`（删除 `board.css` 重复拆分钮规则后归零）。
  - 仍有引用（5 个，8 处；留待下波清理）：`--ms-spec-bg`（1：`skills.css:407` `.ms-skills-ref-btn`）、`--ms-spec-border`（3：`skills.css:406`、`base.css:719`、`board.css:385`）、`--ms-map-border`（1：`base.css:715` `.ms-detail-shell[data-container-kind="map"]`）、`--ms-warning-bg`（1：`orca.css:506` `.orca-highlight-layer mark`）、`--ms-danger-bg`（2：`orca.css:619` `.orca-confirm-strip`、`orca.css:1120` `.ms-diff-del`）。
- 附注：另检出 12 个历史 `--ms-*` 令牌当前无引用（`--ms-accent`、`--ms-accent-fg`、`--ms-info-fg`、`--ms-map-accent`、`--ms-map-fg`、`--ms-popover`、`--ms-popover-fg`、`--ms-primary-fg`、`--ms-shadow-none`、`--ms-success-accent`、`--ms-success-border`、`--ms-warning-border`），遵守 §2.5 红线 4「本波不删令牌」，随下波一并清理。

## 4. 外壳与通用控件改法（切片 2：W-09…W-19、W-26、W-28）

列说明：「改哪里」给令牌或 `文件:行`，路径按头部的约定；标「（代改）」的行改在切片 2 独占的文件里、但收掉的是页面审查的发现编号，切片 3 只在自己的页面上验收；「对照」是基线格 id（`baseline/manifest.json`）或宿主参照裁图（`baseline/host/`、`baseline/real/`）；「达标」是 `measure-controls.mjs`（宽 380、明暗各一遍，读 `getComputedStyle`）或截图可量的值。

### W-09 顶栏六件套（`shell.tabs`）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-09a | S-05 | `base.css:53–63`（`.ms-topbar`） | `gap: var(--ms-space-6)`；padding 不动；**总高 36**（含 1 px 下边线 `var(--orca-border)`），`align-items: center` 内容垂直居中；钮 28（2-09b）、工作区选择 32（2-09g，宿主 Select sm） | `shell.tabs--content--w380--light`；`host--right-header--light` | 实测总高 36 ± 0.5（含边线）、gap 6、钮的上下留白相等 |
| 2-09b | S-06 | `base.css:98–125`（`.ms-btn`）、`narrow-pane.css:24–26` | 默认改工具条钮：高 `var(--ms-control-h-sm)` 28、圆角 `--ms-radius-sm` 8、透明底、无边框、hover `var(--orca-accent)`、字 `--ms-text-control`/500；删 `narrow-pane.css:24` 的 24 高。描边变体 `.ms-btn.is-outline`（新类名）：1px `var(--orca-border)`、底 `var(--orca-background)`、`shadow-xs`、hover `--orca-accent` | `shell.tabs--content--w380--{light,dark}`；`host--right-header--dark` | 实测 28 / 圆角 8 / border 0（默认）或 1 px `#e5e5e5`（描边）/ hover 底 `#f5f5f5`、`#404040` |
| 2-09c | S-07 | `base.css:166–176`（`.is-pinned`、`.is-follow`）；`AppShell.tsx:1111` | 跟随态：描边中性（1px `var(--orca-border)`、字 `var(--orca-foreground)`）+ 6 px `var(--orca-primary)` 实心点；固定态：字 `var(--orca-muted-foreground)` + Lucide `lock` 16 px，去琥珀 | `shell.tabs--content--w380--{light,dark}` | 顶栏没有绿 / 琥珀色块；点 6 px |
| 2-09d | S-08 | `orca.css:1393–1428`（`.ms-guide-pill`、`.is-regressed`） | 高 26、`padding: 0 8px`、`--ms-text-xs`/500、无边框、底 `var(--orca-secondary)`；进度改胶囊内 4 段小条（`var(--orca-muted)` / `var(--orca-primary)`），去琥珀点；回退态只改文字色 `--ms-warning-fg` | `shell.tabs--content--w{380,600}--light`；`host--tab-bar--light` | 实测高 26、border 0、字重 500；无 warning 色块 |
| 2-09e | S-09 | `base.css:153–156`（`.is-icon`）；`orca.css:2000–2003`（"/" 字形）；`AppShell.tsx:1146–1148`（QuickSkill）、`:1162`（偏好）；新文件 `shared/icons.tsx` | `.ms-btn.is-icon` 28×28 无边框透明、hover accent；"/" 换 Lucide `sparkles`，偏好换 `sliders-horizontal`，16 px、stroke 2、viewBox 24，内联单条 SVG 放 `shared/icons.tsx`（P-10、S-34、S-35 也从这里取） | `shell.tabs--content--w380--{light,dark}`；`host--right-header--dark` | 顶栏无文字字形图标；图标盒 16×16、stroke 2 |
| 2-09f | S-10 | `base.css:219–228`（`.ms-sync-badge`）；`narrow-pane.css:15–22` | 边框透明、高 22、`padding: 0 8px`、12/500、底 `var(--orca-secondary)`；点 6 px 保留（`#16a34a` / `#4ade80`）；≤460 只剩圆点的规则不动 | `shell.tabs--content--w380--light`、`--w600--light` | 实测高 22、border-color 透明 |
| 2-09g | S-11 | `base.css:77–90`（`.ms-ws-select`）；`AppShell.tsx:1095–1097` | 高 `var(--ms-control-h)` 32、圆角 8、`padding: 0 12px`、边 `var(--input)`、`box-shadow: var(--ms-shadow-xs)`、字 `--ms-text-control`；`appearance: none` + 右端 16 px Lucide `chevron-down`（背景 SVG）；标签以工作区名为主：<460 px 只显示名称，≥460 px 可带路径，`max-width: 180px` 超出 `text-overflow: ellipsis`，完整路径放 `title` 悬浮提示（粗样里 380 px 被挤成「dem…」即由此解决） | `shell.tabs--content--w{380,600,320}--light` | 实测 32 / 8 / `#e5e5e5`、`#ffffff26` / 阴影 `0 1px 2px #0000000d`；380 格标签是完整工作区名、选择器 ≤ 180 px |
| 2-09h | S-09 | `AppShell.tsx:1142–1144`（`data-testid="refresh-btn"`，文字 `nav.refresh`「更新」）；`base.css:98–125` | 刷新钮 <460 px 只留图标（Lucide `refresh-cw` 16，`aria-label` = 「更新」），≥460 px 保留「更新」文字；高度随顶栏 28 | `shell.tabs--content--w{320,380,460,600}--{light,dark}` | 320 / 380 格无「更新」文字、图标盒 16×16；460 / 600 格有文字；顶栏仍单行 |

### W-10 顶栏窄宽度（S-39，结构）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-10 | S-39 | `AppShell.tsx:1095–1210`（顶栏 JSX）；`narrow-pane.css`；复用 `shared/CardMoreMenu.tsx` 与 `.ms-dropdown-*`（`orca.css:763–853`，下拉层的渲染点在 `AppShell.tsx`） | 容器宽 < 360 px（`@container ms-shell (max-width: 359px)`）时隐藏引导胶囊与 QuickSkill 钮，显示一颗「···」（Lucide `more-horizontal`，IconButton 24，`aria-label="更多"`）；菜单项：引导 n/4（打开 Onboarding Card）、快捷技能（打开 QuickSkillFloat）；偏好钮留在顶栏。≥360 px 现状不变 | `shell.tabs--content--w320--{light,dark}`（320 格是本条的主要对照） | 320 px 下 `.ms-topbar` `scrollWidth ≤ clientWidth`、单行、高 36；工作区选择不被截成「demo-d…」；引导与快捷技能两步可达（点「···」） |

### W-11 页签行与计数

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-11a | S-12 | `base.css:327–366`（`.ms-tabbar`、`.ms-tab`、`.ms-tab.is-active`）；`orca.css:1128–1132` | 行高 36、`padding: 3px`、圆角 `--ms-radius-lg` 10、底 `var(--orca-muted)`、去下边框；tab 圆角 8、`padding: 4px 8px`、`--ms-text-control`/500、透明边框；`aria-selected` 底 `var(--orca-background)` + 1px `var(--orca-border)`，去 2 px 下划线 | `shell.tabs--content--w{380,600}--light`；`host--tab-bar--light`；`real/panel-w380-dark.png` | 实测行高 36、圆角 10；激活 tab 无下划线、底 `#ffffff` / `#0a0a0a` |
| 2-11b | S-13 | `orca.css:1134–1146`（`.ms-tab-count`） | 中性 Badge：高 16、`min-width: 16px`、`padding: 0 4px`、`--ms-text-xs`/500、底 `var(--orca-secondary)`、字 `var(--orca-secondary-foreground)`、边框透明；「需处理」计数 > 0 时字用 `--ms-link-fg`（C2 的计数挂页签后复用，W-18） | `shell.tabs--content--w380--light` | 计数无蓝底；实测高 16、字 12/500 |
| 2-11c | S-22（CSS 部分） | `orca.css:2109–2131`（`.ms-wr-subtabs`、`.ms-wr-subtab`）；`base.css:179–216`（分段控件，供两处复用） | 删 `.ms-wr-subtab` 的 `.ms-btn` 实心用法，改用 `.ms-segmented-group` + `.ms-seg-btn`（S-17 规则）；TSX 改动在切片 3（P-29、P-63） | `workroute.tickets--content--w380--light`；`settings.prefs--content--w380--light` | 两处子页签实测容器 28、无实心黑段、无下划线 |

### W-12 按钮族

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-12a | S-18 | `base.css:128–138`（`.is-primary`、`:hover`）；`orca.css:65–70`（`--ms-primary-hover`） | 高度按所在档（适用面见 2.4 例外 2）：工具条内 28（`--ms-control-h-sm`）、工具条以外的独立按钮与表单按钮 32（`--ms-control-h`，如地图头卡「推进地图」）、Confirm Dispatch 36；圆角 8、`padding: 0 12px`、`--ms-text-control`/500；hover 改 `opacity: .9`（`--ms-primary-hover` 不再被引用） | `list--content--w380--light`；`skills--content--w380--light` | 页面级主钮实测 32、工具栏内主钮 28；圆角 8；hover 底色不变、opacity .9 |
| 2-12b | S-19 | `base.css:159–164`（`.is-active`）；`BoardFilters.tsx:162`、`AppShell.tsx:1148`（类名不动） | 底 `var(--orca-accent)`、字 `var(--orca-accent-foreground)`、边框透明 | `list--content--w460--light`；`quick-skill-float--content--w380--light` | 打开态实测底 `#f5f5f5` / `#404040`，无蓝 |
| 2-12c | S-20 | `orca.css:928–931`（`.ms-btn.is-sm`） | 高 `var(--ms-control-h-sm)` 28、`--ms-text-control`/500 | `notice--danger--w380--dark`；`quick-skill-float--content--w380--light` | 实测 28；全矩阵没有 < 28 的文字钮 |
| 2-12d | S-21 | `orca.css:708–753`（`.ms-split-primary`、`.ms-split-caret`、`.ms-split-icon`）、`:945–952`；`shared/SplitDispatchButton.tsx` | 两段相连：`gap: 0`；主段 28（工具条档）、`padding: 0 10px`、`border-radius: 8px 0 0 8px`；▾ 28×28、`border-radius: 0 8px 8px 0`；同底、无边框、无分隔线；▾ 里的文字节点「▾」（`shared/SplitDispatchButton.tsx:575` `<span aria-hidden="true">▾</span>`）删掉，换 Lucide `chevron-down` 16；删 `@container (min-width: 380px)` 的 30 高与文件头注释里的 `gap: 4px`。新增 `variant="outline"`：主段与 ▾ 都按 2-09b 的描边变体（卡片动作行用，见 3-20l、3-21g、3-22f） | `list--content--w380--light`；`quick-dispatch-menu--content--w380--light` | 主段与 ▾ 都 28；相连处圆角 0、无 1 px 缝、无边框、无分隔线；DOM 无「▾」文字节点；outline 变体两段都是 1 px `var(--orca-border)` |

### W-13 输入框族与分段控件

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-13a | S-14 | `base.css:77–90`（`.ms-path-input`）；`orca.css:315–328`（`.orca-input`）、`:2039`（`.ms-quick-skill-input`） | 高 32、圆角 8、`padding: 0 12px`、边 `var(--input)`、`box-shadow: var(--ms-shadow-xs)`、透明底、字 `--ms-text-control`（页面文件里的搜索框由切片 3 套同一规则：P-16、P-17、P-45、P-68） | `list--content--w380--light`；`host--left-sidebar--light`；`quick-skill-float--content--w380--light` | 实测 32 / 8 / `#e5e5e5`、`#ffffff26` / 阴影 xs |
| 2-13b | S-16 | `base.css:527–538`（`.ms-textarea`）；`orca.css:422–436`（`.orca-highlight-input`）、`:1956`（`.ms-demand-textarea`）、`:2221`（`.ms-orch-textarea`） | 圆角 8、边 `var(--input)`、`padding: 8px 12px`、字 `--ms-text-control`；代码内容保持等宽 | `confirm-dispatch--content--w380--light` | 实测圆角 8、边 `#e5e5e5` |
| 2-13c | S-17 | `base.css:179–216`（`.ms-segmented-group`、`.ms-seg-btn`、`.is-active`） | 组 `padding: 3px`、圆角 `--ms-radius-lg` 10、去边框、底 `var(--orca-muted)`；段圆角 8、`padding: 4px 8px`、`--ms-text-control`/500、透明边；激活底 `var(--orca-background)` + 1px `var(--orca-border)`、去阴影、字重 500 | `list--content--w380--light` | 实测组 28、激活段 1 px `#e5e5e5`、`box-shadow: none` |
| 2-13d | 例外 5（S-01 余波） | `packages/mattpocock-deck/tests/browser-harness.mjs:3406`（门禁 `control-border-contrast`）、`:3420`（门禁 `dark-link-fg`） | 两条 #22 门禁随规格改写：`control-border-contrast` 不再要求 ≥ 3:1，改为断言被审控件的边框色等于 `--orca-border` / `--orca-input` 的计算值；`dark-link-fg` 的链接色字面量由 `#79c0ff` 改为 `#4493f8`，明主题 `#0969da` 与「文字对比度 ≥ 4.5:1」的断言保留 | —（门禁，无截图） | `npm run test:deck` 的这两条门禁按本行通过；文字对比度门禁不变 |

### W-14 chip 与徽标

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-14a | S-23 | `base.css:408–429`（`.ms-capsule-chip`）；`board.css:111–115`（快筛选中，代改） | 高 22（C2 后快筛 chip 可与工具条档 28 对齐，P-02）、透明边、底 `var(--orca-secondary)`、字 `--ms-text-xs`/500 `var(--orca-secondary-foreground)`；选中底 `var(--orca-background)` + 1px `var(--orca-border)`、字重 500 | `list--content--w380--light` | 实测 22–28、无蓝、选中 600 → 500 |
| 2-14b | S-24 | `pixel-cards.css:92–102`（`.ms-pixel-chip`）；`BoardFilters.tsx:234`（类名不动） | 圆角 999、`padding: 2px 8px`、`var(--font-sans)` 12/500、透明边、底 `var(--orca-secondary)`；标签色点保留 6 px；选中 = `var(--orca-background)` + 1px `var(--orca-border)` | `list--content--w380--light`、`--w460--light` | 实测圆角 ≥ 99、`font-family` 含 `-apple-system` 或 `Geist`、无等宽 |
| 2-14c | S-25 | `pixel-cards.css:41–72`（`.ms-pixel-badge`、`.is-spec`、`.is-map`、`.is-ready`）；点的 DOM 在 `BoardList.tsx`、`MapProfileHeader.tsx:83`、`BackendSelectorSection.tsx:53`、`PrefsSection.tsx:83`（切片 3 加 `<span class="ms-badge-dot">`） | 胶囊、高 22、12/500、透明边、`var(--orca-secondary)` 底、字 `var(--orca-foreground)`；类型只用 6 px 点：规格 `--ms-link-fg`、缺陷 `var(--orca-destructive)`、待诊断 `--ms-warning-accent`、可接 `--ms-success`、地图 `#8b5cf6`（或中性） | `list--content--w380--light`；`real/panel-w380-dark.png` | 一屏里的彩色只剩 6 px 点；徽标无 600、无彩边 |
| 2-14d | S-26 | `orca.css:637–647`（`.orca-chip-tag`） | 中性 Badge（`var(--orca-secondary)` 底、`var(--orca-secondary-foreground)` 字、透明边、12/500） | `skills--content--w380--light` | 无天蓝 `#0284c7` |

### W-15 卡片与容器

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-15a | S-27、P-07（代改） | `pixel-cards.css:8–23`（`.ms-pixel-card`）；`board.css:150–156`（左 3 px 色条）；`BoardList.tsx:95–99,133`（内联四边色，切片 3 删） | 圆角 `--ms-radius-xl` 14；边 1px `color-mix(in srgb, var(--orca-border) 50%, transparent)`；`box-shadow: var(--ms-shadow-sm)`；hover 只提亮边框；去整圈类型色与左 3 px 色条（例外 1） | `list--content--w380--light`；`real/panel-w380-dark.png` | 实测圆角 14、阴影 `0 1px 3px #0000001a, 0 1px 2px -1px #0000001a`、四边无 `#1d4ed8` |
| 2-15b | S-28 | `base.css:459–468`（`.ms-empty-state, .ms-loading, .ms-error-card, .ms-transition-card`）；`orca.css:1435–1446`（`.ms-onboarding`） | 套 2-15a：圆角 14、半透明边、`shadow-sm`；`.ms-onboarding` 的 8 px 字面量圆角改 `--ms-radius-xl` | `shell--boot-error--w380--light`；`onboarding--stage-1--w380--light` | 同 2-15a 实测 |
| 2-15c | P-06、P-08、P-09、P-16（代改） | `pixel-cards.css:13,16,36,47,102` | 卡 padding `6px 8px`、行距 4；标题保持 600；徽章 600 → 500；`.ms-pixel-chip` 去 mono；标题字号走 `--ms-text-base`（14） | `list--content--w320--light` | 单行标题票卡高 ≤ 110 px（现 132）；卡内只有标题 600 |

### W-16 提示族改 Callout

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-16a | S-29 | `orca.css:871–932`（`.ms-toast-layer`、`.ms-toast`、`:902–905` 语气条）；`base.css:486–499`；`ToastBar.tsx:158` | `width: fit-content; max-width: calc(100vw - 16px)`；边 1px `var(--orca-border)`；阴影 `--ms-shadow-notice`；底 `color-mix(in srgb, var(--orca-popover) 95%, transparent)` + `backdrop-filter: blur(8px)`；动作钮 28 / 12 / 500；× 用 IconButton 24（Lucide `x`）；左 3 px 语气条保留（成功 `--ms-success`、警告 `--ms-warning-accent`、危险 `var(--orca-destructive)`、提示 `--ms-info-accent`） | `notice--{success,warning,danger,info}--w380--light` | 实测宽度 < 面板宽、阴影等于 notice 值、× 24 |
| 2-16b | S-30 | `orca.css:664–676`（`.ms-toast.orca-notice-toast`）；`ToastBar.tsx`（宿主通知的渲染处） | 按 `data-level` 加 16 px 图标（info `info`、warning `alert-triangle`、error `alert-circle`）+ 左 3 px 色条（提示 `--ms-link-fg`、警告 `--ms-warning-accent`、错误 `var(--orca-destructive)`）；`flex-wrap: nowrap`，× 固定在右 | `notice--host-notice-{info,warning,error}--w380--{light,dark}` | 三级别截图可辨（图标 + 色条）；高 ≤ 40 且 × 不换行 |
| 2-16c | S-31 | `orca.css:859–869`（`.ms-placeholder-banner`）、`:466–482`（`.orca-inline-error`）；新 `base.css` 规则 `.ms-callout`、`.ms-callout.is-{info,warning,danger,success}`；新 `shared/Callout.tsx`（props：`tone`、`icon?`、`action?`） | Callout 形：圆角 8、边 1px 语义色 50%、底 `var(--orca-secondary)`、字 `var(--orca-foreground)` 12/400、左 16 px 图标；横幅与行内错误改用 `Callout` | `confirm-dispatch--error--w380--light` | 无淡彩底 `#fffbeb` / `#fef2f2`；圆角 8；有图标 |

### W-17 菜单与浮层

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-17a | S-32 | `orca.css:763–853`（`.ms-dropdown-*`）；`AppShell.tsx`（下拉层） | 容器边 `var(--orca-border)`、`padding: 4px 0`、圆角 8、阴影 `--ms-shadow-floating` + `backdrop-filter: blur(8px)`、底 popover 95%；项高 32、`padding: 6px 8px`、圆角 8、hover `rgba(0,0,0,.08)`（暗 `rgba(255,255,255,.14)`）；`.ms-dropdown-check` 字 `var(--orca-foreground)` + Lucide `check` 16 | `quick-dispatch-menu--content--w380--{light,dark}`、`--w320--light` | 实测项 32 / 8；阴影 `0 10px 24px #0000002e`（粗样未做到这一条，实施时仍是硬要求） |
| 2-17b | S-33 | `base.css:276–324`（`.ms-prefs-popover`）；`AppShell.tsx:1158–1209` | 套 2-17a 容器规则；项 32 无边框、hover 同菜单；标题 12/500 | 无基线格：验收时补拍 `prefs-popover--content--w380--{light,dark}`（切片 4 的新格） | 实测项 32、容器阴影 floating |
| 2-17c | S-34（控件层） | `orca.css:179–256`（`.orca-subview*`）、`:330–414`（`.orca-choice*`、`.orca-check`）；`AppShell.tsx` 的 Confirm Dispatch 子视图 | 「返回」IconButton 24（Lucide `arrow-left`）+ 标题 14/600；底部动作条按钮 `var(--ms-control-h-lg)` 36（例外 2）；choice 卡圆角 8、边 `var(--orca-border)`，选中 1px `var(--orca-ring)` + `var(--orca-accent)` 底；复选框 `appearance: none` 自绘 16 px、圆角 4、1px `var(--input)`，选中底 `var(--orca-primary)` + `check` 图标；「▶ 确认派发」换 Lucide `play` 16 | `confirm-dispatch--{content,error}--w380--light`、`--content--w380--dark` | 实测动作条按钮 36、复选框 16×16；DOM 无 "▶" 字符 |
| 2-17d | S-35（控件层） | `orca.css:2005–2106`；`QuickSkillFloat.tsx` | 项改行：去边框、高 32、`padding: 6px 8px`、圆角 8、hover / 激活 `var(--orca-accent)`；关闭改 IconButton 24（Lucide `x`，`aria-label="关闭"`）；命令保持等宽、链接色 `--ms-link-fg` | `quick-skill-float--content--w380--{light,dark}` | 实测项 border 0、高 32；无「关闭 (Esc)」文字钮 |
| 2-17e | S-37 | `orca.css:1435–1811`（`.ms-onb-*`）；`OnboardingCard.tsx` | 容器套 2-15a；进度条 `.ms-onb-seg`（`:1494–1508`）两段都用 `var(--orca-primary)` / `var(--orca-muted)`，去绿；`.ms-onb-sm`（`:1547`）、`.ms-onb-select`（`:1565`）套 2-12c / 2-09g；11.5 px 删；阶段 2 的 `.orca-choice` 套 2-17c；阶段 4「失败」chip 改 Callout danger，「重启检查」描边 28 | `onboarding--stage-{1,2,3,4}--w380--light` | 实测按钮 ≥ 28、字 ≥ 12、进度条无绿 |

### W-18 去掉底部状态胶囊（C2，结构；粗样 #46 已确认）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-18 | S-38、P-12 | `AppShell.tsx:1405`（`<footer className="ms-pane-bar is-bottom" data-testid="sidebar-status…">`）；`shell-parts.tsx:82–112`（`StatusCapsule`）；`base.css:380–393`、`:408–445`；`orca.css:1134–1146`（`.ms-tab-count`）；测试 `packages/mattpocock-deck/tests/`（引用 `sidebar-status` 的用例） | 删 footer 与 `StatusCapsule`；**页签不加任何新计数**（粗样 #46 定：四个数在宿主状态栏已有，挂页签是第三次重复，380 px 下「配置」页签会被挤出可视区）；WorkRoute 页签原有的「需处理」计数保留，全界面唯一一处，形按 2-11b（16 px 中性小徽章）；「⟳ 更新」删，顶栏已有刷新（2-09h）；胶囊原来的点击跳转由状态栏项承担——`plugins/mattpocock-deck/orca-plugin.json:58–77` 的 `statusBarItems` 带 `command` 字段：`deck-workroute` → `mattpocock-deck.open-workroute`（打开 WorkRoute 页签），`deck-env` → `mattpocock-deck.refreshStatus`（刷新快照与环境检查）；胶囊 CSS 随 TSX 删；`.ms-tab-count` 只改样式（2-11b），不新增实例 | `status-capsule--content--w380--{light,dark}`（验收条件：不再存在）；`list--content--w320--light`、`--w380--{light,dark}` | 列表底部无 33 px 条；页签上没有新计数；WorkRoute 页签计数仍在；320 / 380 格页签行单行、「配置」页签在可视区内 |

### W-19 状态栏项与通知文案（信得过 4、5）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-19a | 第 7 节第 4 条 | `plugins/mattpocock-deck/src/status-bar.ts:281`（`可接${formatCount(ready)}`）、`:319`（`envTone = 'success'`）、`:321`（`` `✓ ${backendLabel}` ``） | `:281` 补空格 `可接 ${…}`（与 `:289` 一致）；`:319` 改 `'neutral'`；`:321` 去 `✓ ` 前缀。`:287`（有故障即 danger）不动 | `real/status-bar-{light,dark}.png`（真机） | 真机状态栏：`可接 7` 有空格；全通过时项与并排项同色；图标与文字不重复对勾 |
| 2-19b | 第 7 节第 5 条 | `plugins/mattpocock-deck/src/notifications.ts:159,190,222,239`（四条标题）、`:223`（等待人工输入正文）、`:240`（异常停止正文） | 标题去 `MattPocock Deck · ` 前缀；`:223` `${worker.taskTitle \|\| worker.dispatchId}` → `${worker.taskTitle \|\| '未命名任务'}`（`dispatchId` 进正文括号）；`:240` `（${worker.state}）` → 中文映射（`failed`「已失败」、`lost`「已失联」、其余原值）；`:124,168,233` 的判断不变 | 真机通知（维护者触发一次编排） | 通知标题不含插件名；正文无英文状态码、无裸 `dispatchId` |

### W-26 `flashToast` 增加语气参数（信得过 1；W-28 见下）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-26a | S-40、P-72（签名） | `AppShell.tsx:449–452`；`ToastBar.tsx:66–67`（已按 tone 决定 persist 与 role，不动） | `const flashToast = React.useCallback((message: string, tone: DeckToastTone = 'success') => { toastHub.push({ tone, message }) }, …)`；失败处传 `'danger'`（调用处在切片 3，W-26b） | `notice--danger--w380--dark`（形）；`settings.prefs--error--w460--light`（场景） | 保存失败时 toast `data-tone="danger"`、`role="alert"`、不自动消失 |

### W-28 成功条与宿主警告不同屏（信得过 3）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 2-28 | S-41 | `AppShell.tsx`（宿主通知接入处，`orca-notice-toast` 的推送点） | 收到 `level` 为 `warning` 或 `error` 的宿主通知时：若 500 ms 内已推或将推自己的 success toast，则不再推 success，改推一条 `tone: 'warning'`，正文合并宿主的警告句 | `notice--success--w380--light` | 复现 Quick Dispatch「可能未送达」场景：同屏只有一条，`data-tone="warning"` |

## 5. 六个功能页改法（切片 3：W-20…W-25、W-27、W-26b）

列同第 4 节。页面文件（`board.css`、`map-v2.css`、`skills.css`、`checks-settings.css`、`features/**`）归切片 3；落在切片 2 独占文件里的改动标「（归切 2，见 2-xx）」，由切片 2 代改、切片 3 在自己页面上验收。三态（加载 / 空 / 错误）里的「重试」都接各页已有的刷新或读取函数，不新增流程。

### W-26b `flashToast` 的调用处（归切片 3 的文件；依赖 2-26a 先合）

| 编号 | 改哪里 | 改成什么 | 达标条件 |
| --- | --- | --- | --- |
| 3-26b | `features/settings/useSettingsController.ts:93,106,126,147,168,185,199,221`；`features/workroute/OrchestrationConsole.tsx:100,103,114,117,127,130`；`features/workroute/index.tsx:81`（及同文件其余失败处）；`features/board/LabelColorsDrawer.tsx:110`、`TicketDetail.tsx:153`、`CreateTicketForm.tsx:115`、`TicketComments.tsx:96`；`features/checks/index.tsx:403`；`features/map-v2/index.tsx`（3 处）、`MapTicketDetailDrawer.tsx`（4 处）、`features/skills/skill-install.tsx`（4 处）、`useSkillsController.ts`（2 处）——按 `grep -rn "flashToast(" panel/features` 逐个判断 | 消息来自 `catch`、`res.error`、`res.ok === false` 或文案含「失败」的，传 `'danger'`；成功提示不传（默认 success）。`OrchestrationConsole.tsx:114,127` 是条件语气：`res.ok ? 'success' : 'danger'` | `grep` 后每处都有明确判断；保存失败场景的 toast 是红的 |

### W-27 错误态和空态分开画（信得过 2）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 3-27a | P-14 | `features/board/index.tsx:187`（`.ms-error-card.ms-board-inline-alert`）；`BoardList.tsx:67–87`（空态分支） | 错误块改 `<Callout tone="danger" title="读取失败" action={重试}>`（接已有刷新）；读取失败时列表体不渲染空态文案与「+ 新建工单」 | `list--error--w320--light`、`--w600--dark` | 错误格有红色左条与「重试」；无「暂无 / 工作区尚未创建工单」 |
| 3-27b | P-27 | `MapProfileHeader.tsx:228–256`（`.ms-sync-badge.is-degraded`、`.ms-error-card.ms-map-profile-error`）；`map-v2.css:197–199` | 错误块改 Callout danger（字 `var(--orca-destructive)` 12），「重试」改描边 28；错误块放进折叠的「同步详情」或固定高度，不撑开头卡 | `map--error--w320--light`、`--w600--dark` | 错误格头卡高与 `map--content` 同宽格相差 ≤ 8 px |
| 3-27c | P-37 | `features/workroute/index.tsx:81`；`WorkRouteView.tsx:626–634`（`workroute-loading` / `workroute-empty`） | 页面内渲染 Callout danger「读取失败」+「重试」（接现有 load）；空态只在读取成功且为空时出现；`flashToast(…, 'danger')` 保留 | `workroute.tickets--error--w320--light`、`--dark` | 错误格有 Callout + 重试，无「暂无 WorkRoute 在办记录」 |
| 3-27d | P-52 | `SkillsList.tsx:146` | Callout danger + 「重试」描边；错误串进折叠「详情」；错误期间列表标「上次结果」且「运行」禁用 | `skills--error--w320--light`、`--w460--dark` | 错误格有红条 Callout；正文不含 `deck.skills.list` |
| 3-27e | P-61 | `CheckChainSection.tsx:206`；`checks-settings.css:25`（`.ms-settings-error`） | Callout danger + 「重试」；后端列表标「上次结果 · 时间」；错误串进「详情」 | `checks--error--w320--light`、`--w460--dark` | 错误格有重试；正文不含 `deck.checks.list` |
| 3-27f | P-72（页面内） | `features/settings/index.tsx`（读取失败的分支） | 读取失败渲染 Callout danger + 重试；表单值标「未同步」 | `settings.prefs--error--w320--light`、`--w460--light` | 失败 toast `data-tone="danger"`；页面内有错误块 |

### W-20 列表页（`list`）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 3-20a | P-01、P-04（C1，粗样 #46 已确认） | `BoardFilters.tsx:140–234`；`board.css:29–32`；`BoardFilters` 的测试 | 工具栏四行变三行：删按钮行；「更新」删（`BoardFilters.tsx:188–196`，顶栏已有刷新）；「标签配色」钉在标签 chip 行右端、不随轨道滚动（轨道宽度给按钮让出 36 px），改图标钮 28（Lucide `palette` 16）；两个「新建」并成 `SplitDispatchButton` 放搜索行右端：主段「+ 新建需求」= 现 `:162–168` 的行为（打开两张卡），▾ 直达新建工单 = 现 `:173` 的行为；容器 padding 6 | `list--content--w{320,380,460}--light` | 380 px 下第一张票顶边 y≈250（基线 257）；320 px 下页签到第一张票 ≤ 110 px（现 156）；「标签配色」钮 28 且不随轨道滚动；两条「新建」路径都保留（测试） |
| 3-20b | P-02、P-16 | `board.css:50–53`（`.ms-board-search-input`） | 搜索框 32（表单档，2-13a）；chip 行钮、「标签配色」钮、拆分按钮的主段与 ▾ 都 28（工具条档，适用面见 2.4 例外 2） | `list--content--w320--light`、`--w380--light` | 工具栏内：搜索框 32，其余全部 28 |
| 3-20c | P-03 | `BoardFilters.tsx:140–147`；`base.css:200`（归切 2） | 分段计数改 `.ms-tab-count` 同形 Badge（2-11b）；分段文字 `--ms-text-control`/500 | `list--content--w320--light` | 无括号计数；字 ≥ 12 |
| 3-20d | P-05 | `board.css:81–93`（chip 轨）、`:104–109`（分隔线）；`BoardFilters.tsx:34`（`COMPACT_LABELS_LIMIT = 8`）、`:100`、`:250–258`（`.ms-board-more-labels-btn`「+N」） | 不换行、不横向滚动：`COMPACT_LABELS_LIMIT` 改成按轨道宽度算（量每个 chip 的宽，放不下的收进已有的「+N」披露按钮）；去 `overflow-x: auto` 与分隔线；「标签配色」钮占的 36 px 不计入轨道 | `list--content--w{320,380}--light` | 320 / 380 下 chip 轨单行、`scrollWidth ≤ clientWidth`；收起的标签数 = 「+N」；点「+N」能看到全部标签 |
| 3-20e | P-06、P-07、P-08、P-09 | `BoardList.tsx:95–99,133`（内联 `borderColor`）、`:157`（「被挡住」chip）、`:165`（💬）；`board.css:150–156`（左 3 px 色条）；其余见 2-15a、2-15c（归切 2） | 删内联四边色与左色条；类型徽章中性 + 6 px 点（2-14c）；「被 1 挡住」改文字 `--ms-blocked-fg` 12/400 + 6 px 橙点；💬 换 Lucide `message-circle` 16 | `list--content--w320--light`、`--w600--dark` | 一张票卡上没有蓝 / 绿 / 紫边框；彩色只在点；无 💬 字符 |
| 3-20f | P-10 | `BoardList.tsx:165`；`shared/SplitDispatchButton.tsx`（归切 2，2-12d） | 字符图标全换 Lucide（`message-circle`、`chevron-down`、`play`） | `list--content--w320--light`、`--w600--light` | DOM 无 ▶ ▾ ⟳ ● 💬 |
| 3-20g | P-11 | `board.css:138`（卡间距 8 → 6）、`:20`（10 → 6）；`base.css:375`（归切 2，第 3.5 节） | 6 / 6 / 6 | `list--content--w320--light` | 实测卡间距 6 |
| 3-20h | P-12（C2） | 见 2-18 | — | 同 2-18 | 粗样 #46 已确认；切片 4 看 `list--content--w320--light` 底部 |
| 3-20i | P-13 | `BoardList.tsx:67–87`；`shell/i18n.ts`（空态标题文案键） | 去卡片描边（容器套 2-15b）；标题 14/600 写具体「没有匹配的工单」（筛选无匹配）/「工作区还没有工单」（真空）；说明 12；主按钮 32 | `list--empty--w320--light`、`--w600--dark` | 标题不是「暂无」；按钮 ≥ 28 |
| 3-20j | P-14 | 见 3-27a | 同 3-27a | 同 3-27a | 同 3-27a |
| 3-20k | P-15 | `BoardList.tsx`（loading 分支）；`base.css`（`.ms-skeleton`、`.ms-spinner`，归切 2） | 3 张骨架卡（高 = 改后票卡高）；刷新按钮内 16 px Spinner | `list--loading--w320--light`、`--w600--dark` | 加载格无「加载中…」文字卡 |
| 3-20l | C3 行（只改样式）、P-10（▾ 字形同 2-12d） | `BoardList.tsx:211–222`（卡片动作行的 `SplitDispatchButton`）；`orca.css:708–753`（`.ms-split-primary`，归切 2） | 票卡的拆分主按钮改描边次按钮：`BoardList.tsx` 传 `variant="outline"`（2-12d 定义），两段都 1 px `var(--orca-border)` + 底 `var(--orca-background)`；一屏只留工具栏「新建」那一颗实心 | `list--content--w320--light`、`--w380--{light,dark}`、`--w600--dark` | 票卡上没有实心黑钮；拆分钮两段 28、描边 1 px `#e5e5e5` / `rgba(255,255,255,.07)` |
| 3-20m | P-08（窄屏） | `BoardList.tsx:95–99`（元信息徽章）、`:157`（「被挡住」chip）；`board.css:150–200`（归切 3）、`pixel-cards.css:41–47`（`.ms-pixel-badge`，归切 2 的 2-14c） | 容器 <360 px：票卡元信息徽章去底色与内边距（只剩圆点 + 文字）；元信息行 `white-space: nowrap`，标题徽章可省略（`display: none`） | `list--content--w320--light`、`--w320--dark` | 320 格元信息行单行、「被挡住」chip 不掉行；徽章无底色、无 padding |

### W-21 地图 V2（`map`）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 3-21a | P-17 | `MapContainerSelector.tsx:91–92`（`ms-ws-select ms-map-selector`）；`map-v2.css:52–62`（`.ms-map-selector`、`.ms-map-refresh-btn`） | 选择器套 2-09g（28 工具条档、圆角 8、`var(--input)`、chevron）；刷新 26 → 28 | `map--content--w{320,380,460}--light` | 选择器无系统外观（无 macOS 圆角与系统聚焦环） |
| 3-21b | P-18（C5 不动） | `map-v2.css:80–98`（`.ms-map-header` gap 8 → 6）、`:149–155`（进度轨 6 → 4） | 只收紧；动作行不动 | `map--content--w320--light` | 头卡高 ≤ 220（现 253） |
| 3-21c | P-19 | `map-v2.css:84–93`（`.is-map` 四边紫 + 左条、`.is-spec`）、`:158–166`（进度填充）；`MapProfileHeader.tsx:83`（徽章） | 四边改半透明 `var(--orca-border)`；左条删；徽章中性 + 6 px 点（2-14c）；进度填充 `var(--orca-primary)` | `map--content--w320--light`、`--w600--dark` | 头卡无 `#c084fc` 系边框 / 填充 |
| 3-21d | P-20 | `MapProfileHeader.tsx:165–179`（`.ms-map-counts`）；`map-v2.css:117–123`、`:142–146` | 五枚计数改 Badge（22、12/500、胶囊、`var(--orca-secondary)` 底、无边、sans），一行放下（gap 4）；可接 / 被阻塞只留点 | `map--content--w320--light` | 计数一行；无等宽字 |
| 3-21e | P-21 | `MapTicketCard.tsx:168–174`（`.ms-map-blocked-seal`）；`map-v2.css:279–294` | 改 Callout warning（`shared/Callout.tsx`）：无外框、左 2 px `--ms-warning-accent` 色条、12 px 文字、允许两行 | `map--content--w320--light` | 阻塞提示不是整行描边框；文字不截断 |
| 3-21f | P-22 | `map-v2.css:215–231`（`.is-ready` / `.is-blocked` / `.is-closed` / `.is-lit`）、`:246–247`（`.ms-map-card-no`） | 边框统一半透明 `var(--orca-border)`；状态靠徽章 + 点；`.is-closed` 文字 `var(--orca-muted-foreground)`、去 opacity；`.is-lit` 改 `var(--orca-accent)` 底；`#1` 改 sans 12/500 | `map--content--w320--light`、`--w600--dark` | 无绿 / 橙边；已关闭卡 opacity 1 |
| 3-21g | P-23（C3 不动） | `MapTicketCard.tsx:196–231`；`orca.css:708–753`（归切 2） | 「▶ 执行」改描边次按钮（`is-outline` 28，卡片动作行档）；头卡「推进地图」保持主按钮（32，页面级，一屏唯一实心钮） | `map--content--w320--light` | 一屏黑主按钮 ≤ 1 |
| 3-21h | P-24 | `map-v2.css:205`（gap 10 → 6） | 6 | `map--content--w600--light` | 实测 6 |
| 3-21i | P-25 | `map-v2.css:117–120`（头卡标题 → `--ms-text-lg` 16/600）、`:250–259`（子票标题 → `--ms-text-base` 14/600）、`:174–180`（「同步详情」11 → 12） | 见左 | `map--content--w320--light` | 头卡标题 16、子票标题 14、无 11 |
| 3-21j | P-26 | `features/map-v2/index.tsx:613–620`；`map-v2.css:63–78`；`shell/i18n.ts` | 加 14/600 标题「没有进行中的地图」+ 主按钮「新建地图」（接现有创建容器入口）；说明改界面用语（去 `wayfinder / no-spec`）；空态下工具栏禁用 | `map--empty--w320--light`、`--w600--dark` | 空格有标题与动作 |
| 3-21k | P-27 | 见 3-27b | 同 3-27b | 同 3-27b | 同 3-27b |
| 3-21l | P-28 | `features/map-v2/index.tsx:609` | 骨架：头卡一块 + 子票两块；刷新按钮 Spinner | `map--loading--w320--light`（暗色带离线横幅的格不用，用同组其它格） | 无文字卡 |

### W-22 WorkRoute 票单与编排台（`workroute.tickets`、`workroute.orchestration`）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 3-22a | P-29 | `features/workroute/index.tsx:395–410`（TSX 改 `role="tablist"` + `.ms-segmented-group` / `.ms-seg-btn`）；`orca.css:2109–2131`（归切 2，2-11c） | 见 2-11c | `workroute.tickets--content--w320--light`；`workroute.orchestration--empty--w320--light` | 激活子页签是灰底里的白块，不是黑实心 |
| 3-22b | P-30（C6 不动） | `orca.css:1157–1166`（`.ms-wr-summary`，归切 2）；`WorkRouteView.tsx`（刷新钮） | 「刷新」改 IconButton 28（Lucide `refresh-cw`，`aria-label="刷新"`），与 pill 同行 | `workroute.tickets--content--w{320,380}--light` | 320 px 下刷新与 pill 同行 |
| 3-22c | P-31（C3 不动） | `orca.css:1253–1262`（`.ms-wr-row`）、`:1296–1320`（key / title / meta） | 行 padding `6px 8px`、gap 4；`.ms-wr-title` 14/600；`.ms-wr-key` sans 12/500；meta 12 | `workroute.tickets--content--w320--light` | 工单行高 ≤ 80（现 96） |
| 3-22d | P-32 | `orca.css:1259`（`border-left: 3px`）、`:1274–1278`（按状态的 `border-left-color`） | 删色条；状态靠 pill 文字 + `.ms-wr-dot`（`:2127`）6 px 点 | 同上 | 行无 3 px 色条 |
| 3-22e | P-33 | `orca.css:1178–1219`（`.ms-wr-pill` 五套四元组）、`:1191`（mono 计数） | 改宿主 Badge：去描边、`var(--orca-secondary)` 底、字 12/500；语义只留 6 px 点；计数 sans | 同上 | 一屏 pill 无彩色描边 / 底 |
| 3-22f | P-34（C3 不动） | `WorkRouteView.tsx:251,283,298,358,373,528`（`is-primary ms-wr-btn`）、`:647` 起（陈旧区「清理记录」） | 行内主按钮改 `is-outline` 28；页面级不设主按钮 | `workroute.tickets--content--w320--light`（陈旧区开关在 `stale` 态才出现，`workroute.tickets--stale--*` 为 `n/a`，台架拍不到：验收时真机造一条陈旧记录补拍 `workroute.tickets--stale--w320--{light,dark}`） | 一屏黑主按钮 0 |
| 3-22g | P-35 | `orca.css:1329–1335`（`.ms-wr-presence`、`.ms-wr-sessions`） | 11 → 12；「存活」标签与值同色 12/500（内部词的替换属用语，推迟） | 同上 | 无 11 px；无两种灰并排 |
| 3-22h | P-36 | `WorkRouteView.tsx:630–634`（`workroute-empty`）；`orca.css:1236–1244`（`.ms-wr-empty`）；`shell/i18n.ts` | 去虚线（容器套 2-15b）；14/600 标题 + 12 说明 + 主按钮「去派发」（接 Quick Dispatch）；文案去 `deck_issue_report` | `workroute.tickets--empty--w320--light`、`--dark` | 无 `border-style: dashed`；有标题与动作 |
| 3-22i | P-37 | 见 3-27c | 同 3-27c | 同 3-27c | 同 3-27c |
| 3-22j | P-38 | `WorkRouteView.tsx:626`（`workroute-loading`） | 三条骨架行（高 = 改后行高）；刷新 Spinner | `workroute.tickets--loading--w320--light` | 无虚线文字框 |
| 3-22k | P-39 | `WorkRouteView.tsx:607,618`（两处 `.ms-wr-banner.is-warning`）；`orca.css:1225–1234` | 改 Callout warning（左 2 px 色条、12 px、无描边无底）；文案去 API 名（`agents.list` 进 `title`）；陈旧区主按钮改描边（3-22f） | 无基线格：`workroute.tickets--offline--*` 与 `--stale--*` 都是 `n/a`，台架拍不到。以 `workroute.tickets--content--w320--light` 对照 Callout 形（3-16b 已验），真机断网 / 造陈旧记录补拍 `workroute.tickets--{offline,stale}--w320--{light,dark}` | 横幅无橙底；可见文字无 `agents.list` |
| 3-22l | P-40 | `WorkRouteView.tsx:647`（`.ms-wr-stale-toggle`）；`orca.css:1377` | 改 Collapsible 标题行：12/500 + Lucide `chevron-right` / `chevron-down` 16，`aria-expanded`；括号计数改 Badge | `workroute.tickets--stale--w320--light` | 开关有 chevron |
| 3-22m | P-41 | `OrchestrationConsole.tsx`（空态与横幅处）；`orca.css:1225–1234` | 横幅改 Callout warning，中文「编排服务不可用」（服务层英文原因放 `title`）；空态加 14/600 标题 + 主按钮「去地图 V2 编排」（接现有切页） | `workroute.orchestration--empty--w320--light`、`--w600--dark` | 中文界面无英文横幅 |
| 3-22n | P-42 | `OrchestrationConsole.tsx`（loading） | 骨架（Run 卡 1 + Worker 卡 2） | `workroute.orchestration--loading--w320--light` | 无虚线文字框 |
| 3-22o | P-43 | `OrchestrationConsole.tsx:167–192`（Gate）、`:216–279`（Worker）、`:289–302`（确认停机）、`:318`（Run 卡）；`orca.css:2160–2207`（归切 2） | Gate 改 Callout warning + 描边按钮；「确认停机」改 Callout danger + 描边按钮（`role="alertdialog"` 保留）；Worker 卡边 `var(--orca-border)`；Run 卡同 3-22c / d / e | **无基线格**：`workroute.orchestration--content--*` 8 格为 `not-reachable`；用 `workroute.orchestration--empty--w320--light` 对照外壳，内容态待验收时真机补拍 | 真机截图里无橙底橙边卡 |
| 3-22p | P-44 | `orca.css:2145–2156`（`.ms-orch-sheet` 等五处 `--ms-control-border`） | 改 `var(--orca-border)`；`var(--input)` 只给输入控件 | 同 3-22o | `grep` 该规则组不再引用 `--ms-control-border` |

### W-23 技能（`skills`）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 3-23a | P-45（C7 不动） | `skills.css:5`（根 gap 8 → 6）、`:19–45`（安装条 `.ms-skills-rec-bar`、通用建议卡 `.ms-skills-rec-pill`）；`features/skills/index.tsx`（改用 `Callout`） | 安装条改 Callout info 一行（「27 个未安装 · 安装」，动作为链接）；通用建议卡改 Callout 中性；去描边卡；位置不动 | `skills--content--w320--light`、`--w380--light` | 首行前 ≤ 130 px（现 175）；无描边提示卡 |
| 3-23b | P-46 | `skills.css:83–115`（`.ms-skills-star`、`.ms-skills-dot`、`.ms-skills-row-dot`）、`:68–73`（图例 11 → 12） | 点 6 px 圆；核心 `var(--orca-primary)` 实心、常用 `var(--orca-muted-foreground)`、备用空心 `var(--orca-border)`；推荐星改 Lucide `star` 12 | 同上 | 无橙色「核心」点 |
| 3-23c | P-47 | `skills.css:167–176`（row padding 8/10 → 6/8）、`:160`（行距 6 → 4）；`SplitDispatchButton`（「运行」→ 描边，归切 2：`is-primary` 由调用方传，`skills/index.tsx` 不再传） | 见左；动作行位置不动（属结构，推迟） | `skills--content--w{320,460}--light` | 320 px 行高 ≤ 78（现 89）；「运行」非黑 |
| 3-23d | P-48 | `skills.css:207`（`.ms-skills-row-name` mono → sans，字号走 `--ms-text-base` 14/600）、`:289`（阅读器标题 sans） | 见左 | `skills--content--w{320,460}--light` | 技能名实测 sans |
| 3-23e | P-49 | `skills.css:184–186`（`[data-installed="false"]` dashed + opacity .78）、`:213–217`（未安装徽章虚线） | 去虚线：边 `var(--orca-border)` 实线；「未安装」neutral Badge；去 opacity | `skills--content--w320--light`、`--dark` | 无 `border-style: dashed` |
| 3-23f | P-50 | `skills.css:221–243`（状态徽章三色四元） | 去三处上色：`var(--orca-secondary)` 底、字 12/500、6 px 点 | 无现成格（`w460--dark` 未见 outdated 行）：验收时在 `skills--content--w460--dark` 复现 outdated 行补拍 | 徽章无彩边 |
| 3-23g | P-51 | `SkillsList.tsx:161–162` | 加 14/600 标题 + 16 px 图标；「重置筛选」改主按钮 32 | `skills--empty--w320--light`、`--w460--dark` | 有标题 |
| 3-23h | P-52 | 见 3-27d | 同 3-27d | 同 3-27d | 同 3-27d |

### W-24 环境检查（`checks`）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 3-24a | P-53（C8 不动） | `checks-settings.css:11`（根 gap 10 → 6） | 只收紧 | `checks--content--w320--light`、`--w380--light` | 实测卡间距 6 |
| 3-24b | P-54（C8 不动） | `checks/index.tsx:327–345`（`.ms-onb-reentry-card`）；`orca.css:1793–1810`（归切 2，套 2-17e） | 按钮 28、字 12；括号计数改 Badge；位置不动 | 同上 | 引导卡按钮 ≥ 28 |
| 3-24c | P-55 | `BackendSelectorSection.tsx:53–65`（三枚徽章当标题）；`pixel-cards.css:41–72`（归切 2） | 标题改文字「后端」14/600；当前值 14 常规文字；「显式绑定」neutral Badge 或删 | 同上 | 后端卡头无蓝 / 绿徽章当标题 |
| 3-24d | P-56 | `checks-settings.css:39–86`（`.ms-backend-card` 及状态） | 改列表项：无边框、选中 `var(--orca-accent)` 填充圆角 8、名 500；状态只留一枚 Badge（已选 = accent、缺失 = danger 文字）；不可用 opacity .5 | 同上 | 后端行无描边；选中无蓝 |
| 3-24e | P-57 | `CheckChainSection.tsx:150–200`；`checks-settings.css:98–118`（`.ms-checks-progress*`） | 「让智能体协助修复」改描边；进度条去边框、填充 `var(--orca-primary)`；「缺失 8/9」徽章套 2-14c | 同上 | 汇总行无黑主按钮；进度条非红 |
| 3-24f | P-58 | `checks-settings.css:141–155`（`[data-step-tone="fail"]`）、`:181–194`（symbol）、`:213–227`（actions、btn） | 改 Callout danger：左 2 px `var(--orca-destructive)` 色条、无底无边；「!」与 chip 二选一（留 chip 文字）；「修复此项」描边 28；动作行去 `border-top`，靠 gap 6 | 同上 | 失败项卡无红底 `#f9ede9` |
| 3-24g | P-59 | `checks-settings.css:230–246`（`.ms-checks-passed-*`）；`CheckChainSection.tsx`（折叠） | 改 Collapsible 标题行：12/500 `var(--orca-foreground)`「已通过 8 项」+ Lucide `chevron-right` 16；绿只留 6 px 点；去外框（并入失败项卡属 C8，不做） | 同上 | 无绿字标题、无文字「▶」 |
| 3-24h | P-60 | `CheckChainSection.tsx:212` | 骨架：汇总行 + 两张步骤卡 | `checks--loading--w320--light`、`--w460--dark` | 无「检查中…」文字卡 |
| 3-24i | P-61 | 见 3-27e | 同 3-27e | 同 3-27e | 同 3-27e |
| 3-24j | P-62 | `checks/index.tsx:385–411`（`.ms-orca-checks-card`）；`orca.css:1547`（`.ms-onb-sm`，归切 2） | 标题 14/600「Orca 宿主联动」（括号英文进说明）；按钮 28 / 12 | `checks--content--w320--light` | 标题 14；按钮 28 |

### W-25 配置四个子页签（`settings.prefs` / `.local` / `.logs` / `.all`）

| 编号 | 发现编号 | 改哪里 | 改成什么 | 对照的基线截图编号 | 达标条件 |
| --- | --- | --- | --- | --- | --- |
| 3-25a | P-63 | `features/settings/index.tsx:47,77`（TSX 改分段标记）；`checks-settings.css:253–290`（`.ms-subtab-*`）、`:593–594` | 改宿主 segmented（2-13c 尺寸）；文案 `--ms-text-control` | `settings.prefs--content--w320--light`；`settings.all--content--w600--light` | 无下划线；容器 28 |
| 3-25b | P-64 | `PrefsSection.tsx:83`、`LocalSettingsCard.tsx`、`LogsSection.tsx`、`TemplatesSection.tsx`（徽章当标题）；`features/settings/index.tsx`（「全部」页签） | 标题改文字 14/600 `var(--orca-foreground)`；徽章只留状态（如「未保存」）；「全部」页只留一枚刷新 | `settings.{prefs,local,logs,all}--content--w320--light` | 卡头无彩色徽章；「全部」页刷新钮 ≤ 1 |
| 3-25c | P-65 | `checks-settings.css:336–341`（`.ms-pref-row`）、`:352–359`（label / hint） | 去 `border-top`；行距 8 → 12；标签 `--ms-text-base` 14/500；说明 11 → 12 | `settings.prefs--content--w320--light` | 设置行无分隔线；无 11 px |
| 3-25d | P-66 | `PrefsSection.tsx:56`（`.ms-pref-segment`）；`checks-settings.css:363` | 随内容宽（去等分）；`padding: 0 10px`；`--ms-text-control`/500；与 3-25a 同一套 | 同上 | 320 px 下两段不撑满整行 |
| 3-25e | P-67 | `LocalSettingsCard.tsx`（键值 chip）；`base.css:431–445`（归切 2） | 键值改两列文字：键 12 `var(--orca-muted-foreground)`、值 14 `var(--orca-foreground)`；非零覆盖计数用 warning Badge（点） | `settings.local--content--w320--light` | 无描边 chip 当键值 |
| 3-25f | P-68 | `checks-settings.css:433–508`（`.ms-tpl-*`）；`TemplateItemCard.tsx` | 标题 14/600；meta 11 → 12 去 mono；动作改同行 ghost 文字钮（查看文案 · 编辑覆盖）；「默认」neutral Badge 或 6 px 点；预览撑开页面高度（去 `max-height: 160px; overflow: auto`） | `settings.local--content--w{320,460}--light` | 卡高 ≤ 90（现 118）；预览无内滚动 |
| 3-25g | P-69 | `checks-settings.css:510–512`（`.ms-logs-box` 内框）、`:323`（`.ms-btn.is-danger`）；`LogsSection.tsx` | 去内框（留白 8 分组）；「导出诊断日志包」改描边；「清理历史日志」改 `is-danger` 文字按钮（字 `var(--orca-destructive)`、透明底；实底变体字 `--ms-on-destructive`）放行末；说明折叠一句 + 「详情」 | `settings.logs--content--w{320,460}--light` | 卡内无第二层边框 |
| 3-25h | P-70（C9 不动） | `checks-settings.css:11`（gap 10 → 6） | 只收紧 | `settings.all--content--w320--light`、`--w460--light` | 实测 6 |
| 3-25i | P-71 | `useSettingsController.ts`（刷新文案处）；`features/settings/index.tsx` | 首次加载骨架（标题行 + 两行）；刷新用按钮内 Spinner（「同步中…」保留为 `aria-label`） | `settings.prefs--loading--w320--light`、`--w460--dark` | 加载格有骨架 |
| 3-25j | P-72 | 见 3-26b（调用处）、3-27f（页面内） | 同 3-26b（调用处）、3-27f（页面内） | 同 3-26b（调用处）、3-27f（页面内） | 同 3-26b（调用处）、3-27f（页面内） |

## 6. 结构改动三处（C1、C2、S-39）

裁决第三节改的 3 处，其余 9 处不动。三处都在首屏或每一屏都在：列表页第一屏四行控件占视口 21%，胶囊每一屏压在底部，顶栏在 320 px 下装不下、控件改高后会更挤。

| 候选 | 目标形态 | 牵动的组件与文件 | 保留的 | 粗样 #46 的结论（图在 `/tmp/orca-deck-ui/prototype/compare/`） |
| --- | --- | --- | --- | --- |
| **C1 列表顶部四行工具栏**（3-20a） | 三行：搜索行（搜索框 + 右端拆分按钮「+ 新建需求 ▾」）/ 分段行 / chip 行（快筛 + 标签 + 行尾「标签配色」图标钮）。「更新」删，顶栏已有刷新 | `features/board/BoardFilters.tsx`、`styles/board.css`、`shared/SplitDispatchButton.tsx`（不传 `is-primary` 时也可用）、`features/board/board-model`（不动）、`BoardFilters` 测试 | 两条新建路径（两张卡、直达工单）；快筛、分段、标签筛选、窄屏短文案 | 成立，采用。380 px 下第一张票顶边从 y≈257 提到 y≈250，控件同时变大；「标签配色」钉在 chip 行右端（轨道让出 36 px）、高 28（不是 24）。看 `list--c12--w380--light.png` |
| **C2 列表底部状态胶囊**（2-18） | 去掉胶囊。计数不挂页签（宿主状态栏已有同样四个数；挂页签是第三次重复，且 380 px 下「配置」页签会被挤出可视区）；WorkRoute 页签原有的「需处理」计数保留为全界面唯一一处；刷新用顶栏那一个；点按跳转由状态栏项承担（`orca-plugin.json:58–77` 的 `command`） | `shell/AppShell.tsx:1405`、`shell/shell-parts.tsx:82–112`、`styles/base.css:380–445`、`styles/orca.css:1134–1146`、引用 `sidebar-status` 的测试 | 四个数仍在宿主状态栏（`deck-workroute` → `mattpocock-deck.open-workroute`，`deck-env` → `mattpocock-deck.refreshStatus`）与快筛 chip 里；WorkRoute 页签计数不动 | 采用，但计数不挪到页签（理由同左）。看 `list--c12--w380--light.png` |
| **S-39 顶栏在 320 px 装不下**（2-10） | 容器宽 < 360 px 时「引导」与「快捷技能」收进「···」菜单（Quick Dispatch 菜单现有的下拉） | `shell/AppShell.tsx:1095–1210`、`styles/narrow-pane.css`、复用 `shared/CardMoreMenu.tsx` 与 `.ms-dropdown-*` | 工作区选择、跟随、同步徽标、偏好四件留在顶栏；≥360 px 现状不变 | 成立：「···」菜单落点正常、顶栏单行，不退回备选；Confirm Dispatch、QuickSkillFloat 仍是整页，本波只改控件。看 `list--v1--w320--light--menu.png` |

## 7. 信得过搭车项（裁决第四节，随切片 2、3）

| # | 项 | 改哪里 | 为什么搭车 | 对应行 |
| --- | --- | --- | --- | --- |
| 1 | `flashToast` 增加语气参数，失败传 danger，提示常驻可关闭 | `AppShell.tsx:449–452`（签名）+ 87 处调用（`features/` 下按 `grep`） | 现在一律推成功色调，「偏好保存失败」「停机失败」「释放失败」都带绿条，会让人误判结果（S-40、P-72） | 2-26a、3-26b |
| 2 | 错误态和空态分开画 | 六页的错误分支（3-27a…f） | 读失败被画成「没有票」「等待探测」「暂无在办记录」，旧数据照常摆着（P-14、P-27、P-37、P-52、P-61） | 3-27a…f |
| 3 | 收到宿主「可能未送达」警告时，自己的成功条不同屏 | `AppShell.tsx` 宿主通知接入处 | 两条语气相反，绿条会让人以为已送达（S-41） | 2-28 |
| 4 | 状态栏项三处小改 | `plugins/mattpocock-deck/src/status-bar.ts:281,319,321` | `可接7` 缺空格；全通过时常亮绿；图标与 `✓ ` 重复 | 2-19a |
| 5 | 桌面通知文案 | `plugins/mattpocock-deck/src/notifications.ts:159,190,222,239,223,240` | 宿主已加插件名标签；英文状态码与裸 `dispatchId` 读不懂 | 2-19b |

## 8. 同屏验收矩阵（切片 4）

### 8.1 验收集

格 id 按 `baseline.md` 的规则 `<surface>--<state>--w<width>--<theme>`；每格宽 320 / 380 / 460 / 600 × 明 / 暗。全量重拍 448 格（manifest 里 `status: shot` 的全部）加切片 4 新增的 4 格偏好浮层；其中「必看核心」逐格出三联图，其余全量重拍后按 10% 抽查。宿主参照裁图在 `baseline/host/`（`host--{left-sidebar,tab-bar,composer,status-bar,right-header,deck-top}--{light,dark}.png`），真机在 `baseline/real/`。

| surface | 必看核心 | 状态格（重拍） | 宿主参照 | 备注 |
| --- | --- | --- | --- | --- |
| `shell.tabs` | content × {320, 380, 460, 600} × {明, 暗}（8 格全看） | — | `host--right-header`、`host--deck-top`、`host--tab-bar` | 320 格是 W-10 的主对照；W-09、W-11 |
| `list` | content × {320, 380, 600} × 明暗 | empty / error / loading × {320, 460} × 明暗（12） | `host--left-sidebar`、`real/panel-w{380,460}-*` | W-20、C1、C2 三联图（改 / 不改） |
| `map` | content × {320, 380, 600} × 明暗 | empty / error / loading × {320, 460} × 明暗（12） | `host--left-sidebar` | W-21；600 看两列 |
| `workroute.tickets` | content × {320, 380, 460} × 明暗 | empty / error / loading × {320, 460} × 明暗（12；offline / stale 为 `n/a`，台架拍不到） | `host--left-sidebar`、`host--status-bar` | W-22 |
| `workroute.orchestration` | empty × {320, 600} × 明暗（content 8 格为 `not-reachable`，以 empty 格对照外壳） | empty / loading × {320, 600} × 明暗（8） | 同上 | 内容态（P-43、P-44）只有源码结论，**验收时必须真机补拍**：切到「编排运行」子页签、有 Run 记录时按 320 / 380 × 明暗截图 |
| `skills` | content × {320, 380, 460, 600} × 明暗 | empty / error × {320, 460} × 明暗（8） | `host--left-sidebar` | W-23；outdated / conflict 行要在 460 暗格复现（P-50） |
| `checks` | content × {320, 380, 460} × 明暗 | error / loading × {320, 460} × 明暗（8） | `host--left-sidebar` | W-24 |
| `settings.prefs` / `.local` / `.logs` / `.all` | content × {320, 380, 600} × 明暗（四个子页签各 6 格） | 各自的 empty / error / loading 格（manifest 有 `shot` 的全部） | `host--left-sidebar` | W-25 |
| `confirm-dispatch` | content × {320, 380, 600} × 明暗 | error × 同宽度（8） | `host--composer`（输入框）、`host--right-header` | W-17c；320 看动作条叠行 |
| `quick-dispatch-menu` | content × {320, 380} × 明暗 | — | `host--right-header`（工具栏钮） | W-17a |
| `quick-skill-float` | content × {320, 380} × 明暗 | empty × 同宽度（8） | `host--left-sidebar`（行） | W-17d |
| `notice` | 7 个级别 × {380} × 明暗（14） | — | 真机通知由维护者拍 | W-16a、W-16b、W-28 |
| `onboarding` | stage-1…4、capsule × {380} × 明 + stage-1、capsule × {380} × 暗（7） | — | `host--deck-top`（胶囊） | W-17e、W-09d |
| `status-capsule` | content × {380} × 明暗：验收条件是它**不再存在**（列表 content 格底部无 33 px 条） | — | `real/status-bar-*` | C2 |
| `shell` | boot-error × {380} × 明暗 | — | — | 2-15b |
| `prefs-popover`（新） | content × {320, 380} × 明暗（4，台架新增） | — | `host--tab-bar` 右端的溢出菜单 | S-33 |

### 8.2 步骤

1. **保全贴合前**：`/tmp/orca-deck-ui/baseline/`（`shots/` 448 张、`manifest.json`、`host/`、`real/`）会被系统清掉。开工前整目录复制到不会被清的位置（克隆外的持久目录，或外置盘）；若已丢，在克隆 `0868227` 上按 `baseline.md`「复现命令」重拍（约 20 分钟）。
2. **重拍改后**：把 `docs/research/ui-fit/harness/baseline-shots.mjs` 复制到实施分支克隆的 `packages/mattpocock-deck/tests/`，`node packages/mattpocock-deck/tests/baseline-shots.mjs`（前提：ego-browser 已登录并在运行、Node 24、不写真实 `~/.orca`）；输出改到新的目录，不覆盖贴合前。调试可 `--only <前缀>`、`--widths 600`、`--themes light`。英文抽查用新加的 `--lang en`（假宿主的 `locale` 切到 `en`，其余不变）。
3. **量测**：`measure-controls.mjs` 在宽 380、明暗各一遍，读 `getComputedStyle`，按 8.3 的表与第 4、5 节「达标」列逐条打勾。
4. **三联图**：`docs/research/ui-fit/harness/triptych.py`（新，PIL）：每格「贴合前 | 改后 | 宿主参照」横排，宿主参照按 8.1 表选；1 倍像素、每联 ≤ 400 px 宽；输出到 `docs/research/ui-fit/triptychs/<id>.png`（只保留必看核心）。
5. **销项**：按 W-01…W-28 的顺序，每条看三联图与量测值，在切片 4 票的清单上打勾；不达标的写明回到哪个切片、哪一行。
6. **英文抽查**：`--lang en` 抽 `shell.tabs`、`list`、`confirm-dispatch`、`quick-skill-float`、`notice`、`checks` × {320, 380} × 明暗 = 24 格：拉丁文案不截断、不撑破按钮与页签；真机英文界面（380 明）由维护者拍一张。
7. **只有维护者能拍的**（真机，主题跟 Orca 当前）：`real/window-{light,dark}`（S-04 的台阶）、`real/panel-w{320,380,460,600}-{light,dark}`（现有明主题只有 320 / 420，缺 380 / 460 / 600）、`real/status-bar-{light,dark}`（W-19，含一次故障 > 0 的状态）、桌面通知 5 种（触发一次编排）、编排台有数据（P-43）、悬停 / 聚焦 / 按下态（台架拍不到：S-06 ghost hover、S-19 打开态、菜单勾选、卡片悬停）、右侧栏原生面板各一张（密度参照）。

### 8.3 实测达标表（宽 380，≤460 档；≥600 时控件字 14）

| 对象 | 高 | 圆角 | 内边距 | 字 | 边框 | 底 / 阴影 / 状态 |
| --- | --- | --- | --- | --- | --- | --- |
| 工具条钮（`.ms-btn` 默认、顶栏） | 28 | 8 | `0 8px` | 12 / 500 | 无 | 透明；hover `var(--orca-accent)` |
| 主按钮 `.is-primary` | 32 | 8 | `0 12px` | 12 / 500 | 无 | `var(--orca-primary)`；hover `opacity: .9` |
| 描边钮 `.is-outline` | 28 或 32 | 8 | `0 12px` | 12 / 500 | 1 px `var(--orca-border)` | `var(--orca-background)` + `shadow-xs` |
| 小号钮 `.is-sm`、图标钮 `.is-icon` | 28（图标钮 28×28；× 为 24） | 8 | — | 12 / 500 | 无 | 透明 |
| 输入框、选择器、文本域 | 32（顶栏选择器 32） | 8 | `0 12px`（文本域 `8px 12px`） | 12 | 1 px `var(--orca-input)` | 透明 + `shadow-xs`；右端 chevron 16 |
| 分段控件 | 组 28 | 组 10 / 段 8 | 组 3 / 段 `4px 8px` | 12 / 500 | 组无 / 段透明 | 组 `var(--orca-muted)`；激活段 `var(--orca-background)` + 1 px `var(--orca-border)`，无阴影 |
| 页签行 | 行 36 | 行 10 / tab 8 | 行 3 / tab `4px 8px` | 12 / 500 | 行无 / tab 透明 | 行 `var(--orca-muted)`；激活 tab 同分段 |
| 页签计数、徽标 Badge | 16（计数）/ 22（徽标） | 999 | `0 4px` / `0 8px` | 12 / 500 | 透明 | `var(--orca-secondary)`；类型只留 6 px 点 |
| 标签 chip、快筛 chip | 22 | 999 | `2px 8px` | 12 / 500 | 透明 | `var(--orca-secondary)`；选中 `var(--orca-background)` + 1 px 边 |
| 卡片 `.ms-pixel-card` 及容器 | — | 14 | `6px 8px` | 标题 14 / 600，次要 12 | 1 px `border/50` | `var(--orca-card)` + `shadow-sm`；卡间距 6 |
| 菜单容器 | — | 8 | `4px 0` | — | 1 px `var(--orca-border)` | popover 95% + `shadow-floating` + blur 8 |
| 菜单项、浮层项、QuickSkillFloat 行 | 32 | 8 | `6px 8px` | 12 | 无 | hover `rgba(0,0,0,.08)`（暗 `rgba(255,255,255,.14)`） |
| toast | — | 8 | `8px 10px` | 12 | 1 px `var(--orca-border)` | popover 95% + `shadow-notice`；`width: fit-content` |
| Callout（danger / warning / info） | — | 8 | `6px 8px` | 12 / 400 | 1 px 语义色 50% | `var(--orca-secondary)`；左 16 px 图标 |
| 焦点环 | — | — | — | — | `border-color: var(--orca-ring)` | `outline: 3px solid` orca-ring 50%，offset 0 |
| 动效 | — | — | — | — | — | `150ms cubic-bezier(.4, 0, .2, 1)`，样式表无写死时长 |
| 暗主题面板底 | — | — | — | — | — | `#171717`（`--orca-card`），页签行下无台阶（粗样已确认） |

## 9. 切片与实施票

### 9.1 四个切片

| 切片 | 内容 | 独占文件 | 依赖 | 实施票 |
| --- | --- | --- | --- | --- |
| 1 令牌层 | W-01…W-08：第 3.1–3.5 节的令牌改值；`orca.css` 里三处写死字号 | `styles/tokens.css`、`styles/orca.css`（只动 `:1–95` 别名块与 `:733`、`:1145`、`.ms-onb-sm` 的字号） | 无 | #48 |
| 2 外壳与通用控件 | W-09…W-19、W-26a、W-28；第 4 节全部行，含标「代改」的 2-11c、2-14a、2-15a、2-15c | `styles/base.css`、`styles/orca.css`、`styles/narrow-pane.css`、`styles/pixel-cards.css`、`panel/shell/AppShell.tsx`、`shell-parts.tsx`、`ToastBar.tsx`、`OnboardingCard.tsx`、`QuickSkillFloat.tsx`、`panel/shared/SplitDispatchButton.tsx`、`CardMoreMenu.tsx`、新 `shared/Callout.tsx`、新 `shared/icons.tsx`、`plugins/mattpocock-deck/src/status-bar.ts`、`notifications.ts`、`tests/browser-harness.mjs`（只改 2-13d 的两处门禁）、外壳测试（`tests/v03-panel-ui.test.mts` 等引用 `sidebar-status` 的用例） | 切片 1 | #49 |
| 3 六个功能页 | W-20…W-25、W-26b、W-27：第 5 节全部行；C1（粗样 #46 已确认） | `styles/board.css`、`map-v2.css`、`skills.css`、`checks-settings.css`、`panel/features/**`（全部 `.tsx` / `.ts`）、`panel/shell/i18n.ts`（新增文案键）、`BoardFilters` 测试 | 切片 1；W-26b 依赖 2-26a 先合 | #50 |
| 4 同屏验收 | 第 8 节全部；更新推迟清单（第 2.3 节）与不再引用令牌清单（第 3.6 节）；补拍格进台架 | `docs/research/ui-fit/harness/*`（`triptych.py` 新、`baseline-shots.mjs` 加 `--lang` 与 `prefs-popover` 格）、`docs/research/ui-fit/triptychs/`、本规格的验收表 | 切片 2、3 | #51 |

### 9.2 文件冲突检查（切片 2 ∥ 切片 3）

| 文件 | 切片 2 动什么 | 切片 3 动什么 | 归属与规则 |
| --- | --- | --- | --- |
| `styles/orca.css` | 别名层、toast、菜单、拆分按钮、Confirm Dispatch、QuickSkillFloat、Onboarding、`.ms-tab-count`、`.ms-wr-*`（2-11c）、`.ms-orch-*`（3-22o、3-22p） | 无（WorkRoute 与编排台的样式改动写在切片 2 票里，由切片 2 代改） | **切片 2**。切片 3 的票不列此文件 |
| `styles/pixel-cards.css` | 2-14b、2-14c、2-15a、2-15c | 无（P-06、P-07 的 CSS 部分、P-08、P-09 由 2-15c 代改） | **切片 2** |
| `styles/base.css` | 第 4 节全部 `.ms-btn`、输入、分段、页签、胶囊规则；`.ms-callout`、`.ms-skeleton`、`.ms-spinner` | 无（P-11 的页边距、P-13 / P-36 的容器由切片 2 代改） | **切片 2** |
| `panel/shared/SplitDispatchButton.tsx` | 2-12d（尺寸、▾ 图标、去 `is-primary` 依赖） | 只调用（C1、P-23、P-47） | **切片 2** |
| `panel/shell/AppShell.tsx` | 2-10、2-18、2-26a、2-28、Confirm Dispatch 子视图 | 无 | **切片 2** |
| `panel/shell/i18n.ts` | 不动（C2 只删一个键的引用） | 新增空态标题、横幅文案键 | **切片 3** |
| `packages/mattpocock-deck/tests/*` | 外壳与胶囊相关用例 | `BoardFilters` 相关用例 | 按被测组件归属；同一文件两片都改时归切片 2，切片 3 变基后再合 |
| `styles/board.css` | 2-14a 的 `:111–115`（快筛选中） | 其余全部 | **切片 3**；切片 2 只动 `:111–115` 这一条规则，合并不冲突 |

结论：两片唯一的同文件改动是 `board.css:111–115`（切片 2）与 `board.css` 其余行（切片 3），行号不重叠，git 合并不冲突；其余共享文件都只由切片 2 改。

### 9.3 顺序

```mermaid
flowchart LR
  S1[切片 1 令牌层<br/>W-01…W-08] --> S2[切片 2 外壳与通用控件<br/>W-09…W-19、W-26a、W-28]
  S1 --> S3[切片 3 六个功能页<br/>W-20…W-25、W-26b、W-27]
  S2 --> S4[切片 4 同屏验收]
  S3 --> S4
```

- 波次 1：切片 1（令牌层）。一条边框色的改动就能让整排控件变样，其余全压在它上面；先合，再开 2、3。
- 波次 2：切片 2 与切片 3 并行。切片里面先修信得过类（2-26a → 2-28 → 2-19；3-26b → 3-27a…f），再改控件与页面；结构（2-10、2-18、3-20a）最后做；三处都已由粗样 #46 确认。切片 3 的 W-26b 在 2-26a 合入后变基一次。
- 波次 3：切片 4，在 2、3 都合入后开始。

### 9.4 实施票

四张实施票已建在 `mm-zcx/Orca-plugin`：规格票 #47，#48 切片 1、#49 切片 2、#50 切片 3、#51 切片 4；依赖边是 #49、#50 被 #48 阻塞，#51 被 #49、#50 阻塞。票面只引用本节的编号与第 4、5 节的行，不复述改法。本规格文件在笔记仓库本地分支 `research/ui-fit`（`docs/specs/`），进主干由维护者合并；四张票的开工前提就是这次合并。

### 9.5 粗样留下的可复用件

粗样 #46 的产物不进产品，但可以当对照表和工具：

- `fit.css`（801 行；按 W 编号分段，注释带发现编号与宿主值）：切片 1–3 拿它对照每个值落在哪条规则。它是一层高优先级的覆盖样式（`#root` 前缀），实施时要把值落回原有规则，**不能原样贴进产品样式**。
- `/tmp/orca-deck-ui/prototype/variant.js`：粗样的变体开关（C1 / C2 开关等），只在看图时用。
- 克隆 `packages/mattpocock-deck/tests/prototype-shots.mjs`：真实面板加载覆盖样式出图的台架脚本，与 `baseline-shots.mjs` 同一种驱动。
- `compare.py`：三联图与贴进真机窗口的合成图（`in-orca--*.png`）。
- 以上文件的副本都在分支 `research/ui-fit` 的 `docs/research/ui-fit/prototype/`（提交 `b85a5fd`）。对比图不入仓库（维护者 2026-12-19 定），只留在本机：`/tmp/orca-deck-ui/prototype/compare/`（104 张，工作副本，会被系统清掉）和 perch 工作区里不进 git 的 `.orca/shots/ui-fit/key/`（关键 12 张）。切片 4 做三联图时用 `compare.py` 重新出图，需要先重跑粗样。

## 10. 风险与回退

| 风险 | 缓解 | 回退 |
| --- | --- | --- |
| `--ms-text-base` 13 → 14 改的是 `#root` 字号，未设字号的文本随之变大，320 px 下可能撑破卡片 | 第 4、5 节已把卡片次要文字钉在 12；切片 4 在 320 格逐页看 `scrollWidth` | 切片 1 一个提交，`revert` 即回到现状 |
| 暗主题面板底改 `--orca-card` 后，卡片与面板同面，分层只剩边框与阴影 | 粗样已看：台阶消失，卡片靠 `border/50` 分得开（`darkbg--list--w380--dark.png`、`in-orca--list--c12--w600--dark.png`）；真机暗主题补拍留给切片 4 | `orca.css:88–91` 的一行 |
| C1 / C2 去掉了维护者习惯的入口（「更新」钮、底部胶囊） | 两条「新建」路径都保留；四个数仍在宿主状态栏，跳转由状态栏项的 `command` 承担；粗样 #46 已确认 | 各一个独立提交，在结构波次末尾 |
| `flashToast` 默认 `success` 让未改到的调用处继续推绿 | 切片 4 用 `grep -rn "flashToast(" panel/features` 对 87 处逐个核对语气 | — |
| S-39 的「···」菜单在 320 px 下与页签行重叠 | 复用 `.ms-dropdown-layer` 的 `clampDropdownPosition` 与 `z-index: 150` | 关掉容器查询即回到现状 |
| 台架漂移：`/tmp` 被清、ego-browser 未登录、宿主变量注入值与真机不一致 | 步骤 8.2 第 1 条保全贴合前；脚本副本在 `docs/research/ui-fit/harness/`；注入值与 1.4.313 的 22 个变量逐个核对 | — |
| 自绘复选框 / chevron 在系统高对比或减弱动效下失真 | `orca.css:2243–2247` 的减弱动效 `!important` 块保留并覆盖新过渡；复选框保留 `input[type=checkbox]` 语义 | — |

## 11. 术语

沿用根目录 `GLOSSARY.md`（Quick Dispatch、Confirm Dispatch、Ticket Worktree、WorkRoute、Onboarding Card、Deck Notification、Deck Checks、Orca Checks、Worker、Decision Gate、Orchestration Run 等）。本规格新增并已补进 `GLOSSARY.md` 的词条：贴合、令牌映射表、同屏验收矩阵、信得过、推迟清单、例外清单、结构候选。

## 12. 粗样已确认的事项（#46）

粗样票 #46 用 `fit.css` 覆盖在真实面板上出图，与基线并排。证据图在 `/tmp/orca-deck-ui/prototype/compare/`。第 1–11 节里的行已按下面的结论改过；这里只记结论与看过的图。留给切片 4 的只剩两项：英文抽查（8.2 第 6 条）与真机暗主题补拍（8.2 第 7 条）。

1. **C1 三行工具栏：成立，采用。** 形态 = 搜索行（搜索框 + 右端拆分按钮「+ 新建需求 ▾」）/ 分段行 / chip 行。实测 380 px 下第一张票的顶边从 y≈237 提到 y≈223（量自 2× 截图的中心列），期间顶栏、页签行、搜索框都变高了。「标签配色」图标钮钉在 chip 行右端、不随轨道滚动（轨道宽度让出 36 px），高度 28（不是 24）。行：3-20a、3-20b、3-20d。看 `list--c12--w380--light.png`。
2. **C2 去底部胶囊：采用，但计数不挪到页签。** 宿主状态栏本来就有同样四个数（可接 / 故障 / 诊断、环境 p/t），挂到页签是第三次重复，而且 380 px 下「配置」页签会被挤出可视区。所以：删胶囊，页签不加任何新计数；WorkRoute 页签原有的「需处理」计数保留（全界面唯一一处，16 px 中性小徽章）。胶囊原来的点击跳转由状态栏项承担——已核实 `plugins/mattpocock-deck/orca-plugin.json:58–77` 的 `statusBarItems` 都带 `command` 字段（`deck-workroute` → `mattpocock-deck.open-workroute`，`deck-env` → `mattpocock-deck.refreshStatus`），不列「待维护者决定」。已加进 2.4 例外清单第 4 条。行：2-18、3-20h。看 `list--c12--w380--light.png`。
3. **暗主题面板底：`var(--orca-card)` 确认。** 页签行下的台阶消失，卡片靠 `border/50` 分得开。3.1 的「待粗样」「暂定」与 2.4 原第 4 条（暗底不跟 `--orca-background`）已去掉。看 `darkbg--list--w380--dark.png`、`in-orca--list--c12--w600--dark.png`。
4. **自绘浮层在 320 px：**「···」菜单落点正常、顶栏单行，不退回备选。Confirm Dispatch、QuickSkillFloat 仍是整页，本波只改控件。行：2-10、2-17。看 `list--v1--w320--light--menu.png`。
5. **英文：** 仍留作切片 4 的抽查项，不阻塞。

看图后新定的九条，各落一行：

6. 顶栏**总高 36**（含 1 px 下边线），内容垂直居中；工作区选择 32（宿主 Select sm）。→ 2-09a。
7. 高度分档的适用面写清（28 工具条档 = 顶栏钮、工具栏钮含 C1 拆分按钮、chip 行钮、卡片动作行钮、分段容器、toast 动作钮；菜单项按宿主 menuitem 留 32，不进 28 档；32 = 工具条以外的独立按钮与表单按钮；36 只给 Confirm Dispatch）。→ 2.4 例外 2、2-12a、2-12d、3-20b。
8. 卡片与行里的拆分主按钮改描边次按钮（裁决 C3「只改样式」）：列表票卡（新行 3-20l）、地图子票卡（3-21g）、WorkRoute 行（3-22f）；一屏只留工具栏「新建」或页面级那一颗实心。
9. 拆分按钮两段相连：`gap: 0`、主段 `8px 0 0 8px`、▾ `0 8px 8px 0`，同底、无边框、无分隔线；▾ 的文字节点「▾」（`SplitDispatchButton.tsx:575`）换 Lucide `chevron-down` 16。→ 2-12d。
10. 列表工具栏的「更新」删掉后，顶栏刷新钮 <460 px 只留图标（Lucide `refresh-cw` 16），≥460 px 保留「更新」文字。→ 新行 2-09h。
11. 工作区选择以工作区名为主：<460 px 只显示名称，≥460 px 可带路径，整段 ≤ 180 px 超出省略，完整路径放悬浮提示（粗样里 380 px 被挤成「dem…」由此解决）。→ 2-09g。
12. <360 px：票卡元信息徽章去底色与内边距（圆点 + 文字），元信息行单行，「被挡住」chip 不掉行，标题徽章可省略。→ 新行 3-20m。
13. P-05（chip 轨被切）用「+N」披露，不换行——换行在 380 / 320 要占 2–3 行，把 C1 省下的高度又吃回去；`COMPACT_LABELS_LIMIT` 改成按轨道宽度算，放不下的收进已有的 `.ms-board-more-labels-btn`。→ 3-20d。
14. 菜单与浮层阴影用宿主 floating 阴影：粗样里没做到，规格里保留为硬要求。→ 2-17a。

### 12.1 整合与验收收口裁决（2026-12-19）

切片 1–3 合入整合分支 `feat/mattpocock-deck-ui-fit` 并完成切片 4 验收后，针对构建门禁、接缝与验收偏差做出五项最终裁决并已全部落地：

1. **面板 CSS 压缩以守住 120 KiB 预算红线**：切片 2/3 合入后未压缩 `app.css` 涨至 127,306 B，超出 120 KiB 门禁。决定不放宽门禁，在 `packages/mattpocock-deck/scripts/build-panel.mjs` 启用 CSS 压缩，终版 `plugins/mattpocock-deck/panel/app.css` 为 **106.0 KiB < 120 KiB**。
2. **`Callout` 新增轻量 `variant="bar"` 变体**：3-21e（地图子票阻塞提示）、3-22k（WorkRoute 离线横幅）、3-22o（编排服务不可用横幅）与 3-24f（环境检查失败步骤条）共用 `shared/Callout.tsx` 的 `variant="bar"`（无外框无底色、左 2 px 语气色条、12 px 换行）。
3. **状态徽章全面中性化，`.is-map-v2` / `.is-spec-v2` 改中性描边**：列表卡状态徽章（含「在办」蓝点）与检查步骤 chip 统一为中性底 + 6 px 圆点；票卡「卡片墙」钮改回中性描边；`.ms-badge-dot` 归位 `pixel-cards.css`；地图头卡五枚计数在 `<360 px` 退为圆点 + 次要文字以保单行不溢出。
4. **UI-fit 新增界面文案统一收口到 `config/copy/uifit.yaml`**：六页三态/空态/横幅与壳层关闭提示（`shell.quickSkill.close*`、`shell.toast.dismiss`）统一由 `uifit.yaml` 生成并经 `tr` 读取；Worker 侧 `src/notifications.ts` 保留既有独立文案写法。
5. **W-28（2-28）500 ms 宿主警告与自绘成功条合并机制**：抽离纯逻辑协调器 `panel/shell/toast-hub.ts`（`HOST_NOTICE_MERGE_WINDOW_MS = 500`）并在 `main.tsx` / `AppShell.tsx` 接入：500 ms 窗口内无论宿主 `warning`/`error` 通知先到还是自绘 `success` toast 先到，均合为单条 `tone: 'warning'` 提示并保留宿主通知的恢复按钮（`switchTab` / `copy`），附 4 条单元测试（`tests/toast-notice-dedup.test.mts`）。
