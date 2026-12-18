# Orca 宿主的视觉语言（HTML 面板能拿到多少）

- 票：#44「摸清 Orca 宿主的视觉语言」（地图 #39）
- 调研日期：2026-12-18
- 术语：沿用根目录 `GLOSSARY.md`（面板 = 侧栏里的插件面板；Chat Session / Terminal Session 不涉及本文）。

## 0. 结论（先看这段）

1. **宿主只向 HTML 面板暴露 22 个变量，其中 20 个是颜色、1 个圆角、2 个字体栈。** 没有间距、字号、行高、阴影、动效时长这类非颜色令牌。清单来自宿主渲染层 `plugin-panel-design-tokens-D_4IkLkS.js`，官方作者指南「Theme variables in frames」一节逐条给了用途。
2. **面板已接其中 20 个，没接的只有 `--orca-destructive-foreground` 和 `--orca-radius`。** `orca.css` 第 7–60 行把 17 个别名到无前缀名（`--background`、`--border`、`--ring` 等），第 67–80 行再把 `--ms-primary`、`--ms-primary-hover`、`--ms-primary-fg` 和 5 个 `--ms-danger*` 接到 `--orca-primary`、`--orca-primary-foreground`、`--orca-destructive`。宿主里没有的颜色另有来源：`tokens.css` 里写死的 `--ms-info`、`--ms-info-accent`、`--ms-info-border`（`#0284c7`）、`--ms-info-fg`（`#0369a1`）、`--ms-spec-blue`、`--ms-spec-accent`、`--ms-spec-fg`、`--ms-spec-border`（`#1D4ED8` / `#2563eb` / `#3b82f6` / `#60a5fa`），以及 `--ms-ring` 与 `orca.css` `--ring` 的兜底值 `#4f46e5`（靛蓝，只在宿主缺 `--orca-ring` 时生效）。截图里的蓝色按钮具体走哪个令牌，留给对照审查票逐个追。
3. **宿主是中性灰设计：主按钮是近黑色（明 `#171717`、暗 `#e5e5e5`），没有品牌色主按钮。** 强调色只有一个可配置的链接蓝（默认 `#0969da` / `#4493f8`），只出现在链接、选中态、AI 动作上；其余是语义色（危险红、警告黄、状态绿/琥珀/浅褐）。
4. **控件规格（实测 + 样式表一致）：** 默认按钮 `h-9`（36px）、小按钮 32px、工具栏按钮 28px、图标按钮 36/32/24px；输入框 36px；圆角 `rounded-md` = 8px，卡片 14px，胶囊全圆；边框 1px `#e5e5e5`；阴影极轻（`0 1px 2px #0000000d`），浮层 `0 10px 24px #0000002e`；过渡默认 150ms `cubic-bezier(.4,0,.2,1)`。字号阶 10/11/12/14/16/18/20px，字重 400/500/600。
5. **图标是 Lucide，描边 2，按钮内 16px**（小尺寸 12px，标签栏 14px）。面板拿不到图标集，只能自带 Lucide 同名 SVG。
6. **字体拿不到：** 宿主界面字体是 Geist（自带 woff2），官方文档明说「帧里没有 Geist」，`--orca-font-sans` 在面板里实际落到 `-apple-system`（SF Pro）。
7. **真正"像原生"的捷径是 `ui: "components"` 面板**（1.4.246 起）：宿主用自己的控件画组件树，无 `className`/`style`/DOM/hooks，组件清单约 38 个（Stack/Row/Text/Heading/Button/IconButton/Badge/Card/List/ListItem/Input/Switch/Select/Tabs/Table/Tree/Markdown/Callout…）。代价是失去自由排版与现有 TSX 视图层。是否迁移属于地图层面的决策，本笔记只列事实。
8. 暗色没有截图，暗值全部取自样式表 `.dark` 规则（下表标「样式表」）。

> 版本说明：本机 `/Applications/Orca.app` 实际是 **1.4.313**（`Info.plist`、`orca --version`），不是票面写的 1.4.312。下列取值来自 1.4.313 的渲染层；两版差异未查。

> 勘误（2026-12-18，领队核对）：初稿第 0 节第 2 条写「面板只别名 17 个、漏 5 个」。按 `grep -- '--orca-'` 核对 `packages/mattpocock-deck/src/panel/styles/orca.css`，L67–80 已把 primary 与 destructive 接上，实为已接 20 个、没接 2 个；第 2 节表与第 4、5 节的相关行已同步改正。

## 1. 来源与方法

| 代号 | 来源 | 说明 |
|---|---|---|
| CSS | `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/renderer/assets/client-BWtDy9hb.css` | 主样式表，726 KB，压缩成 2 行。本文「美化行 L6758 / L6761」指把每个 `}` 后换行后的行号（`:root` 规则在 L6758，`.dark` 规则在 L6761，Tailwind `@layer theme` 在 L6）。原文件行号恒为 1–2，按选择器检索即可复现。 |
| TOKENS | `…/renderer/assets/plugin-panel-design-tokens-D_4IkLkS.js` | 22 个变量名数组，367 字节。 |
| FRAME | `…/renderer/assets/use-plugin-frame-entry-BPgZhRdG.js` | 函数 `J()` 用 `getComputedStyle(document.documentElement)` 读 TOKENS，写成 `--orca-<去前缀>:<值>`，替换 HTML 里的 `/*__ORCA_PANEL_TOKENS__*/`；`__ORCA_COLOR_SCHEME__` 替换成 `light`/`dark`；`theme` 事件载荷 `{colorScheme, tokens}`。 |
| BTN | `…/renderer/assets/client-7qAc1UWL.js` 字节偏移 ≈3552695 | `Button` 的 cva 定义（基类、variant、size）。 |
| GUIDE | `…/app.asar.unpacked/out/cli/skills/bundled-skill-guides.js` | 内置「Orca Plugin Authoring」技能参考，节「Theme variables in frames」「Components panel API」「PanelContribution」「StatusBarItemContribution」。 |
| CLI | `orca plugin --help`、`orca plugin create --help` | 1.4.313。 |
| 截图 | `/tmp/orca-deck-ui/shots/window.png`（1920×1080）、`status-bar.png`（1920×24），明主题、1× CSS 像素 | 裁图在 `/tmp/orca-deck-ui/host-visual/`；像素用 PIL 按列/行扫描取色阶。 |

把握程度：**确定** = 样式表/文档原文；**较可靠** = 截图量到且与样式表一致；**估** = 截图目测或推算。

## 2. 宿主变量表（22 个 `--orca-*`）

明/暗值取自 CSS L6758 / L6761；`--orca-*` 的用途取自 GUIDE。宿主只在变量有值时才写出（FRAME `J()` 的 `r.length>0`），所以自定义主题缺项时面板会退到自己的兜底值。

| 变量 | 明值 | 暗值 | 用途（GUIDE 原文意译） | 把握 |
|---|---|---|---|---|
| `--orca-background` | `#fff` | `#0a0a0a` | 应用画布 | 确定 |
| `--orca-foreground` | `#0a0a0a` | `#f0f0f0` | 正文 | 确定 |
| `--orca-card` | `#fff` | `#171717` | 卡片与面板 | 确定 |
| `--orca-card-foreground` | `#0a0a0a` | `#f0f0f0` | 卡片上的文字 | 确定 |
| `--orca-popover` | `#fff` | `#171717` | 菜单、弹出层、对话框 | 确定 |
| `--orca-popover-foreground` | `#0a0a0a` | `#f0f0f0` | 弹出层上的文字 | 确定 |
| `--orca-primary` | `#171717` | `#e5e5e5` | 主按钮 | 确定（已接：`orca.css` L67–68 `--ms-primary`、`--ms-primary-hover`） |
| `--orca-primary-foreground` | `#fafafa` | `#171717` | 主按钮上的文字 | 确定（已接：`orca.css` L69 `--ms-primary-fg`） |
| `--orca-secondary` | `#f5f5f5` | `#262626` | 次按钮 | 确定 |
| `--orca-secondary-foreground` | `#171717` | `#f0f0f0` | 次按钮上的文字 | 确定 |
| `--orca-muted` | `#f5f5f5` | `#262626` | 安静填充 | 确定 |
| `--orca-muted-foreground` | `#696969` | `#acacac` | 次要文字 | 确定 |
| `--orca-accent` | `#f5f5f5` | `#404040` | 悬停与选中填充 | 确定 |
| `--orca-accent-foreground` | `#171717` | `#f0f0f0` | 悬停/选中填充上的文字 | 确定 |
| `--orca-destructive` | `#e40014` | `#ff6568` | 危险 | 确定（CSS L6762/L6763；已接：`orca.css` L75–80 `--ms-danger*`） |
| `--orca-destructive-foreground` | `#450a0a` | `#fff` | 危险上的文字 | 确定（面板未用） |
| `--orca-border` | `#e5e5e5` | `#ffffff12` | 边框与分隔线 | 确定 |
| `--orca-input` | `#e5e5e5` | `#ffffff26` | 输入框边框 | 确定 |
| `--orca-ring` | `#a1a1a1` | `#737373` | 焦点环 | 确定 |
| `--orca-radius` | `.625rem`（10px） | 同明 | 卡片与控件的圆角基数 | 确定（面板未用） |
| `--orca-font-sans` | `"Geist", -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif` | 同明 | 界面字体栈；Geist 不进帧，实际用系统中已装的下一个 | 确定 |
| `--orca-font-mono` | `"SF Mono", SFMono-Regular, "Cascadia Mono", "Cascadia Code", Menlo, Consolas, "Liberation Mono", ui-monospace, "Microsoft YaHei", "Meiryo", "Malgun Gothic", monospace` | 同明 | 代码字体 | 确定 |

宿主 `:root` 里另有约 150 个内部变量（`--sidebar-*`、`--worktree-sidebar-*`、`--chat-*`、`--pill-height`、`--shadow-floating` 等，见 CSS L6758/L6761），**都不进面板**，只能照值仿。

## 3. 原生界面实测值表

px 均为 CSS 像素。Tailwind 刻度（CSS L6）：`--spacing .25rem`（4px 步）；`--text-3xs 10px`、`2xs 11px`、`xs 12px/16`、`sm 14px/20`、`base 16px/24`、`lg 18px/28`、`xl 20px/28`；`--radius 10px`，`sm 6`、`md 8`、`lg 10`、`xl 14`、`2xl 18`。

| 控件 / 角色 | 高度 | 圆角 | 内边距 | 字号 / 字重 | 边框 | 填充 | 来源 / 把握 |
|---|---|---|---|---|---|---|---|
| 主按钮（default） | 36（`h-9`） | 8（`rounded-md`） | `px-4 py-2`，含图标 `px-3`，`gap-2` | 14px / 500 | 无 | `--primary` 明 `#171717` 暗 `#e5e5e5`；悬停 `primary/90` | BTN；确定 |
| 小按钮（sm） | 32（`h-8`） | 8 | `px-3`，含图标 `px-2.5`，`gap-1.5` | 14 / 500 | 无 | 同主按钮 | BTN；确定 |
| 工具栏按钮（toolbar / pill） | 28（`h-7`；pill 全圆） | 8 / 全圆 | `px-2.5` / `px-3` | 12 / 500 | 无 | 随 variant | BTN；确定 |
| 大按钮（lg） | 40（`h-10`） | 8 | `px-6` | 14 / 500 | 无 | — | BTN；确定 |
| 次按钮（secondary） | 36 | 8 | 同主 | 14 / 500 | 无 | `--secondary`，悬停 `/80` | BTN；确定 |
| 描边按钮（outline） | 36 | 8 | 同主 | 14 / 500 | 1px `--border`，悬停 `muted-foreground/35` | `--background` + `shadow-xs`，悬停 `--accent` | BTN `Z$`；确定 |
| 幽灵按钮（ghost） | 36 | 8 | 同主 | 14 / 500 | 无 | 透明，悬停 `--accent`（暗 `accent/50`） | BTN；确定 |
| 图标按钮 | `icon` 36、`icon-sm`/`icon-round` 32、`icon-toolbar` 28、`icon-xs` 24 | 8 或全圆 | 0 | — | 无 | ghost 同上 | BTN；确定 |
| 徽标 Badge | 约 22（`py-0.5` + `text-xs`） | 全圆 | `px-2 py-0.5` | 12 / 500 | 1px 透明 | 主/次/描边/点 | `space-window-state-olkoHort.js` cva；较可靠 |
| 文本输入 Input | 36（`h-9`，紧凑 32） | 8 | `px-3 py-1` | 16→`md:text-sm` 14 | 1px `--input`，焦点 `ring-[3px] ring-ring/50` | 透明（暗 `input/30`）+ `shadow-xs` | `input-BOS1PDrl.js`；确定 |
| 下拉 Select 触发器 | 36（sm 32） | 8 | `px-3 py-2` | 14 | 1px `--input` | 透明 + `shadow-xs` | `select-BOFEOG2t.js`；确定 |
| 标签页 Tabs | 列表 36（sm 28，segmented 28，`p-[3px]`/`p-0.5`） | 列表 10（`rounded-lg`），触发器 8 | 触发器 `px-2 py-1`，`gap-1.5` | 14 / 500 | 触发器 1px 透明 | 列表 `--muted`，激活 `--background`；line 变体用 2px 下划线 | `tabs-JmUPwu6A.js`；确定 |
| 分段开关 Toggle | 36 | 8 | `px-3`（推） | 14 | 1px `--border` | 开启 `--foreground`/`--background` | `toggle-CCw1t_xB.js`；确定 |
| 复选框 | 16（sm 12） | 4px | — | — | 1px `--input` | 选中 `--primary` | `checkbox-BN5dxv7B.js`；确定 |
| 卡片 Card | — | 14（`rounded-xl`） | — | — | 1px `border-border/50` | `--card` + `shadow-sm` | `card-pCz8hB9o.js`；确定 |
| 分隔线 Separator | 1px | — | — | — | — | `--border` | `separator-DHMU5tLq.js`；确定 |
| 菜单项 | 32（`h-8`，menu 尺寸） | 8（`rounded-[8px]`） | `px-2 py-1.5`，`gap-2` | 12 / `leading-5` | 无 | 高亮 `black/8`（暗 `white/14`），当前 `--accent` | BTN size `menu`、菜单容器类串；较可靠 |
| 菜单 / 弹出层容器 | — | 8–14 | `py-1` / `p-3.5` | 12 | 1px `--border` | `bg-popover/95` + `shadow-floating` + `backdrop-blur` | 弹层类串；较可靠 |
| 工具提示 Tooltip | — | 8（`rounded-md`） | — | 12（`text-xs`） | — | 宿主默认 `delayDuration` 600ms | `client-7qAc1UWL.js` `bUe`、`hUe`；确定 |
| 侧栏（worktree sidebar） | — | — | — | — | — | `--worktree-sidebar` `#f5f5f5`（暗 `#2a2a2a`），边 `#e5e5e5` | CSS L6758；截图列 x=255、x=150 全程 `#f5f5f5`；确定 |
| 侧栏列表行 | 28（`h-7`，紧凑 `h-6.5`） | 8 | `px-2`，`gap-1.5`；分组标题 `px-1.5 text-2xs` | 13px；标题 11 | 无 | 悬停/当前 `--worktree-sidebar-accent` `#eaeaea`（暗 `#353535`） | 类串；截图选中工作树卡 `#e3e3e3`（比 `#eaeaea` 深，疑为 accent/40 叠加）；较可靠 |
| 侧栏搜索框 | 32（截图 y44–75） | ≈8 | — | 14（推） | 无 | `#e9e9e9` | 截图列 x=150；较可靠 |
| 顶部标签胶囊（当前标签） | 26（截图 y4–29，= `--pill-height 26px`） | 全圆 | `px-2`，`gap-1.5` | 12 / 500 | 无 | `--tab-active`；截图 `#dddddd` | CSS L6758、BTN `strip-pill`；截图 x=470；确定 |
| 顶栏 / 标签行 | 36（`--app-header-height`）；工作树标签行 32 | — | — | — | — | `--tab-bar` | CSS L6758；确定 |
| 聊天输入框 Composer | 96（截图 y917–1012，空一行 + 工具行） | ≈12–14 | — | 14（占位文字，推） | 1px `#e6e6e6`（= `--chat-composer-border-mix 11%`） | `#fff`（`--chat-composer-mix 0%`） | 截图 x=391–1012 列扫 + 圆角曲线；较可靠 / 圆角为估 |
| 状态栏 | 24 | — | — | 12（CJK 字面高 12px） | — | `#f5f5f5`（= `--sidebar`/`--worktree-sidebar`） | 截图 `status-bar.png` x=1000 列；较可靠 |
| 状态栏图标 | 字面高约 10（≈12px 图标） | — | — | — | — | 与文字同色 | 截图 `Team:ON` 区；估 |
| 阴影 | — | — | — | — | — | `shadow-xs 0 1px 2px #0000000d`（输入框、描边按钮）；`shadow-sm 0 1px 3px #0000001a, 0 1px 2px -1px #0000001a`（卡片）；`--shadow-floating 0 10px 24px #0000002e`（菜单/弹层）；`--notice-shadow 0 16px 40px -8px #00000047, 0 3px 8px #0000001f`（通知） | CSS 工具类；确定 |
| 动效 | — | — | — | — | — | 默认 `--default-transition-duration .15s`，`cubic-bezier(.4,0,.2,1)`；按钮 `transition-[color,background-color,opacity]`；输入框 `[color,box-shadow]`；标签下划线 `opacity`；分隔条悬停延迟 `.2s`；Tooltip 延迟 600ms | CSS L6、各 cva；确定 |
| 间距刻度 | — | — | — | — | — | 4px 步；宿主常量 `--card-gutter 6`、`--pane-card-gap 6`、`--tab-strip-gap 6`、`--tab-strip-inset 6`、`--shell-card-inset 6`、`--pane-card-header-height 24` | CSS L6758；确定 |
| 字重 | — | — | — | 400 / 500（按钮、标签、激活态）/ 600 | — | — | CSS L6、cva；确定 |

未查到：菜单容器的确切圆角（多处出现 8 与 14 两种）；选中工作树卡 `#e3e3e3` 对应哪条规则；Composer 圆角与字号的样式表出处（只在聊天相关 CSS 里，未逐条定位）。

## 4. 用色与图标规则

| 规则 | 内容 | 来源 / 把握 |
|---|---|---|
| 主操作 | 近黑实心（明 `#171717`，暗 `#e5e5e5`），白字，无品牌色。悬停 90% 不透明。 | BTN、CSS；确定 |
| 次操作 / 幽灵 | 灰底 `#f5f5f5` 或透明；悬停统一 `--accent`。 | BTN；确定 |
| 强调色 | 只有一个可配置链接色：`--text-link` → `--callout-note`（明 `#0969da`，暗 `#4493f8`）→ `--theme-accent-fill` / `--theme-accent-foreground`（明 `#171717` 暗 `#fafafa`）。用在链接（`link`、`theme-accent-link` 按钮）、`chat-tool` 按钮按下态、`theme-accent` 按钮。 | CSS L6762/L6763、`use-reduce-visual-effects-DTL6rb58.js`（`Ua='--text-link', Wa='--theme-accent-foreground', Ga='--theme-accent-fill'`）；确定 |
| AI 动作 | `--ai-action-accent` = `violet-500`（暗 `violet-400`），只在 AI 动作按钮上。 | CSS；确定 |
| 语义色 | 危险 `--destructive` `#e40014` / `#ff6568`（字 `#450a0a` / `#fff`）；警告 `--status-warning` `#ca8a04` / `#eab308`；工作树状态：完成 `#c7a594`（浅褐）、待审 `#16a34a`、进行中 `#d4a300`；未读 `blue-500` / `blue-400`，铃铛点 `#5e85ba`。 | CSS；确定 |
| 侧栏主色 | `--sidebar-primary` 明 `#171717`、暗 `#1447e6`（暗色唯一的蓝）。 | CSS L6758/L6761；确定 |
| 焦点 | `ring-[3px] ring-ring/50` + `border-ring`；工具栏内 `ring-2 ring-inset`。 | 各 cva；确定 |
| 选中态 | 列表行 `--accent` 或 `--worktree-sidebar-accent`；标签胶囊 `--tab-active`（前景混 14%/20%）；分段开关开启 = 前景色填充。 | CSS、cva；确定 |
| 图标集 | Lucide（渲染层含 `createLucideIcon`/`__iconNode`）；面板图标可用内置名或内联单条 SVG path，`stroke` 模式「2 单位描边、圆头圆角，viewBox 约 24」。 | 渲染层检索、GUIDE PanelContribution `icon`；确定 |
| 图标尺寸 | 按钮/输入框 16px（`size-4`）；xs、pill、strip 12px（`size-3`）；标签栏图标 14px（`size-3.5`）；徽标 12px。 | BTN、各 cva；确定 |
| 面板现状对照 | 截图里面板顶部「认领 / 更新 / 已领取」等是蓝色实心或蓝描边；`--ms-primary` 已接宿主主色（近黑），所以这些蓝（推断）来自 `tokens.css` 里没接宿主的 `--ms-info*`、`--ms-spec-*` 一类，或样式表里的写死值；宿主主按钮是黑色，蓝只做链接。 | `/tmp/orca-deck-ui/host-visual/deck-top-2x.png`、`packages/mattpocock-deck/src/panel/styles/orca.css`；较可靠 |

## 5. HTML 面板可用性表

| 想要的东西 | 可用？ | 怎么拿到 / 按哪个值仿 | 把握 |
|---|---|---|---|
| 20 个颜色变量 | 可用 | 直接写 `var(--orca-background)` 等；主题切换时宿主就地更新并发 `orca.on('theme')`，帧不重载。 | 确定（GUIDE、FRAME） |
| 圆角基数 | 可用 | `var(--orca-radius)` = 10px。控件 8px ≈ `radius*.8`，卡片 14px ≈ `radius*1.4`，`sm 6px` ≈ `*.6`。 | 确定 |
| 字体栈 | 可用但打折 | `--orca-font-sans` / `--orca-font-mono` 可读；Geist 不进帧，实际是 `-apple-system`（SF Pro）。无法仿，只能接受。 | 确定（GUIDE 原文） |
| 字号 / 行高阶 | 拿不到 | 仿：12/16、14/20、16/24、18/28；正文 14，次要文字 12–13，标题 18 / 600。 | 确定（值来自样式表） |
| 字重 | 拿不到 | 仿：400 正文，500 按钮/标签/激活，600 标题。 | 确定 |
| 间距刻度 | 拿不到 | 仿：4px 步，常用 6 / 8 / 12 / 16；卡间距 6。 | 确定 |
| 控件高度 | 拿不到 | 仿：36 默认、32 小、28 工具栏、24 迷你；输入框 36；列表行 28；标签胶囊 26；状态栏项 24。 | 确定 |
| 边框 / 阴影 | 半可用 | 边框色用 `--orca-border` / `--orca-input`，1px；阴影仿 `0 1px 2px #0000000d`（控件）与 `0 10px 24px #0000002e`（浮层）。 | 确定 |
| 动效时长 | 拿不到 | 仿：150ms `cubic-bezier(.4,0,.2,1)`；tooltip 出现延迟 600ms。 | 确定 |
| 语义色 | 部分可用 | 危险色已接 `--orca-destructive`，`--orca-destructive-foreground` 没接；警告/成功/状态色拿不到，仿 `#ca8a04`/`#eab308`、`#16a34a`、`#d4a300`、`#c7a594`。 | 确定 |
| 强调色（链接蓝） | 拿不到 | 不在 22 个变量里；仿 `#0969da` / `#4493f8`，但用户可改主题，改后会脱节。能不用就不用，只在链接上用。 | 确定 |
| Lucide 图标 | 拿不到 | 自带 Lucide 同名 SVG，`stroke-width 2`，`viewBox 24`，16px。面板在活动栏的图标可用内置名或单条 path。 | 确定 |
| 原生控件外观（按钮、输入框、菜单） | `ui: html` 拿不到 | 按第 3 节仿；或改 `ui: "components"`，由宿主画原生控件（见下）。 | 确定 |
| 原生菜单 / 弹出层 / tooltip | 拿不到 | 面板在隔离帧里，宿主浮层不会跨帧；只能自绘，仿第 3 节。 | 较可靠（GUIDE 未明说，帧隔离推得） |
| 状态栏项 | 可用（另一条路） | `contributes.statusBarItems`：`text`、`icon`、`tone: neutral|accent|success|warning|danger`、`alignment`、`command`；由宿主按原生样式画。 | 确定（GUIDE） |
| `ui: "components"` 原生控件 | 可用（1.4.246+） | `.tsx` 入口 + `"ui": "components"`；从 `orca` 导入 Stack/Row/Text/Heading/Button/IconButton/Badge/Card/List/ListItem/Input/Switch/Select/Separator/Progress/Spinner/EmptyState/Link/Code/Textarea/Checkbox/RadioGroup/Slider/Field/Tabs/Tab/Collapsible/Toolbar/Grid/Table/Tree/Markdown/CodeView/Image/KeyValue/Callout/Skeleton/RelativeTime/Box。限制：只有语义 props，无 `className`/`style`/小写 DOM 标签/hooks；状态放 atoms；单次渲染上限 5000 节点、深度 64、512 KiB。Gap `none|xs|sm|md|lg`，Size `xs|sm|md`，Variant `solid|outline|ghost`，Tone `neutral|accent|success|warning|danger`。 | 确定（GUIDE） |

## 6. 没查到 / 没做的事

- 暗主题截图：没有，暗值全部来自样式表。
- 1.4.312 与 1.4.313 的差异：未查（本机已是 1.4.313）。
- 官方在线文档：未单独抓取；本文的文档依据是应用内置的作者指南（GUIDE），它自述由 `config/scripts/generate-plugin-authoring-skill-references.mjs` 生成，指向 `github.com/stablyai/orca` 的 `examples/plugins/`。
- `ui: "components"` 面板在真实宿主里的渲染效果与限制（如是否能满足 Deck 的票卡、地图、表格视图）：未验证，属于原型票的范围。
- 菜单容器圆角、选中工作树卡底色的精确规则、Composer 的样式表出处：见第 3 节末尾。
