# 对照审查：六个功能页与宿主的差异（贴合波 · 页面级）

> 票：地图 #39「Deck UI fit with Orca host」的调研票。只做纸面对照，不下「本波做不做」的结论。
> 宿主事实以 `host-visual-language.md`（下称「宿主笔记」）为准；基线截图以 `baseline.md` 为准。
> 代码：`/tmp/orca-deck-ui/pages/repo`（分支 `baseline-shots`，提交 `0868227`，= `d051b25` + 台架脚本）。路径都相对 `packages/mattpocock-deck/src/panel/`。
> 证据：联系表与量测输出在 `/tmp/orca-deck-ui/pages/`（`sheet-*.png`、`measure.py`、`contact.py`）。

## 0. 结论（先看这段）

- 全表 72 条（P-01–P-72），六页都有量测；编排台内容态、技能状态徽章、配置三处只有源码。最大的 5 类差异：① **字阶小一到两档、字重偏重**：徽章 / chip / 说明 11 px、正文 12 px、600 到处用（宿主 13 / 14，500）——P-08、P-16、P-25、P-35、P-48、P-65；② **控件矮一档**：按钮 / 输入 24–26 px（宿主 28 / 32），页签与分段都是「黑实心 / 下划线」而不是宿主的灰底白块 segmented——P-02、P-17、P-29、P-63、P-66；③ **颜色过密**：类型与状态用四元彩色徽章（描边 + 底 + 字三处上色）加 3 px 色条、整卡红 / 紫底，每行每卡一个黑主按钮——P-07、P-19、P-32–P-34、P-46、P-55–P-58、P-64、P-67；④ **层级靠边框**：卡叠卡（间距 10）、卡内再套框、虚线描边、设置行 1 px 分隔线——P-44、P-49、P-53、P-65、P-69；⑤ **三态同形**：加载 = 文字卡、错误 = 中性卡或空态文案、空态 = 虚线框一句话——P-13–15、P-26–28、P-36–38、P-41–42、P-51–52、P-60–61、P-71。
- 一句话建议：先定一套「28 px 控件 + 12 / 13 px 字 + 500 字重 + 徽章去描边去三处上色 + 主按钮每屏一个 + 空白 6 px」的令牌，再画 Badge / Callout / Collapsible / EmptyState / Skeleton 五个宿主形，六页各套一遍；页面结构不动就能收掉 60 条。
- 结构候选 9 处（§8）：C1 列表顶部四行工具栏、C2 列表底部状态胶囊、C3 行 / 卡内动作行（列表票卡、地图子票卡、WorkRoute 工单行共用一个病根）、C4 地图工具栏两行、C5 地图头卡动作行、C6 WorkRoute 计数 pill + 刷新、C7 技能页头两张提示卡、C8 环境检查六卡竖叠 + 引导卡、C9 配置「全部」页签。
- 信得过 6 条（§11）：P-72 失败 toast 是成功样式（根因 `flashToast` 固定 `tone: 'success'`，跨页）；P-14 / P-27 / P-37 / P-52 / P-61 错误态与空态同形或中性，旧数据照常渲染。
- 裁决票先看：P-72（跨页、误导保存结果）、P-33（徽章三处上色，六页同款）、P-01（列表首屏被工具栏占 156 px）。

## 1. 怎么审的

**材料**

- 宿主笔记第 0、3、4、5 节全文读过；基线笔记的「编号规则」「状态是怎么摆出来的」「值得评审者知道的现象」读过。
- 基线截图 2 倍像素、视口高 760、宽 320 / 380 / 460 / 600、中文。联系表用 `/tmp/orca-deck-ui/pages/contact.py` 拼（每格缩到宽 300–320，标格 id），量测用 `/tmp/orca-deck-ui/pages/measure.py`（坐标按 CSS 像素给，脚本内部乘 2；传绝对路径时按 1 倍）。
- 宿主参照：`host--left-sidebar--{light,dark}.png`（1 倍，216×1080）直接量了行高、选中填充的范围、文字墨高；其余宿主值引用宿主笔记第 3 节。

**看了哪些格**

| 页 | 看过的格（content 一张 8 格：320 / 380 / 460 / 600 × 明暗；状态格另拼） |
| --- | --- |
| 列表 | `list--content--*`（8 格）、`list--{empty,error,loading}--w{320,600}--{light,dark}`（12 格）、`list--content--w600--*` 放大看 |
| 地图 V2 | `map--content--*`（8 格）、`map--{empty,error,loading}--*`（12 格，`sheet-map-states.png`）、`map--error--w320--light` 放大 |
| WorkRoute | `workroute.tickets--content--*`（8 格，`sheet-wr-tickets-content.png`）、`workroute.tickets--{empty,error,loading,offline,stale}--w{320,460}--{light,dark}`（`sheet-wr-tickets-states.png`）、`workroute.orchestration--{empty,loading}--w{320,600}--{light,dark}`（`sheet-wr-orch.png`）；`workroute.orchestration--content` 在 manifest 里是 `not-reachable`，没看 |
| 技能 | `skills--content--*`（8 格，`sheet-skills-content.png`）、`skills--{empty,error}--w{320,460}--{light,dark}`（`sheet-skills-states.png`）；offline / stale 在 manifest 里是 n/a |
| 环境检查 | `checks--content--*`（8 格，`sheet-checks-content.png`）、`checks--{empty,loading,error}--w{320,460}--{light,dark}`（`sheet-checks-states.png`）；empty 的画面与 content 相同（n/a） |
| 配置 | `settings.{prefs,local,logs,all}--content--*`（4 张 8 格，`sheet-settings-*.png`）、`settings.prefs--{empty,loading,error}--w{320,460}--{light,dark}`（`sheet-settings-states.png`）；`local` / `logs` / `all` 的 loading / error 格只在 manifest 里确认存在，没逐张看；empty 在 manifest 里是 n/a（没有空态） |

**量了什么**（都用 `measure.py` 的 `bands` / `hruns` / `ink` / `px`）

- 页内每一行的纵向位置与高度（内容带），卡片内边距、卡片间距、页边距。
- 控件高度：搜索框、分段控件、按钮、chip、动作行。
- 文字墨高（CJK 墨高 ≈ 0.9 × 字号，用来核对源码里的字号）。
- 宿主左栏：标题、搜索框、组标题、行、选中填充的纵向范围。

**颜色读数的一个坑**：基线 PNG 带 ICC「Rec2020 Gamut with sRGB Transfer」标记，彩色像素直接读出来不是 sRGB（例：`#474fcf` 换算后 = `#1e4ed8` = `--ms-spec-blue`；`#b38bf4` = `#c183fd` ≈ `--ms-map-purple #c084fc`；`#985e24` = `#b45309` = `--ms-warning-fg`）。中性色（`#ffffff` `#f5f5f5` `#e5e5e5` `#171717`）不受影响。本笔记里的颜色一律写源码令牌值，截图读数只用来确认「是哪个令牌」。

**规则编号**：来自 `~/.claude/skills/ui-ux-pro-max/SKILL.md` 的 Quick Reference（第 64–312 行）。任务里说查不到的短语（data table density 等）没有跑 `search.py`，直接用 Quick Reference 的条目（`data-density`、`progressive-disclosure`、`scroll-behavior`、`nav-state-active`、`tab-badge`）。

**没量到 / 没做的**

- 编排台「有数据」的内容态拍不到，只审了空态与加载态；内容态按源码推断并标「未实拍」。
- hover / focus / 过渡态没有截图，相关现值读自源码。
- 没有逐张读 2 倍原图；细节靠联系表 + 量测 + 源码。
- 行高（line-height）只在源码里读，截图只能量到墨高。

## 2. 列表（surface `list`）

**总评**：页面结构是「一张工具栏卡 + 一串票卡 + 底部状态胶囊」。票卡本身信息完整，但三件事让它和宿主侧栏不像：一是工具栏在 320–460 px 下占四行、156 px，第一张票要到 y=220 才出现；二是一张票卡 132 px，等于宿主两行工作树卡（56 px）的 2.4 倍，而且每张卡自带一行 28 px 的动作按钮；三是用色——同一张卡上蓝（类型）+ 绿（状态）+ 紫 / 橙（挡住、容器描边）同时出现，宿主侧栏近乎单色。空态合格；错误态和加载态是「信得过」类问题（见 P-14、P-15）。

**页面骨架（`list--content--w320--light`，CSS px，从页签下沿算起）**

```
y 64    页签下沿
y 70–210  工具栏卡 .ms-board-filters（四行：搜索 79–105 / 分段 111–139 / 按钮 145–169 / chip 轨 176–198）
y 220–352 票卡 1（规格，132 高）  y 360–516 票卡 2（MAP，156 高，多一行 0/3）
y 524–656 票卡 3（132）           y 664–…   票卡 4
y 734–756 底部状态胶囊（.ms-pane-bar）
```

| 编号 | 元素 | 截图编号 | 现值（令牌 / 文件:行） | 宿主值与来源 | 差异 | 规则编号 | 改法 | 尺度 | 大小 | 结构候选 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P-01 | 页内工具栏行数 | `list--content--w{320,380,460}--light` | 四行：搜索 26 → 分段 28 → 按钮行 26 → chip 轨 24；容器 `.ms-board-filters` padding `--ms-space-8 --ms-space-10`、行距 `--ms-space-6`（`styles/board.css:29–32`）；从页签到第一张票 156 px（y 64→220）。w600 收成三行 | 宿主侧栏只有一个 32 px 搜索框，没有工具栏卡（宿主笔记 §3；`host--left-sidebar--light.png` y 44–75） | 四行控件占 760 px 视口的 21%；320–460 三个主宽度都是四行 | `whitespace-balance` `visual-hierarchy` | 结构候选 C1。令牌层面能先做：容器 padding 8/10 → 6 px | 结构 | M | 是 |
| P-02 | 工具栏四行的高度档位 | 同上 | 26 / 28 / 26 / 24 四档：`.ms-path-input` 26（`styles/base.css:81`）、`.ms-segmented-group` 28（`base.css:179–204`）、`.ms-btn` 26（`base.css:103`）、`.ms-capsule-chip` 24（`base.css:412`） | 宿主工具条 / 胶囊一档 28（h-7），输入 32 / 36（§3） | 四种高度叠在一个容器里，左右基线对不齐 | `spacing-scale` `visual-hierarchy` | `.ms-path-input` 与 `.ms-btn` 26 → 28 px；`.ms-capsule-chip` 24 → 28；分段保持 28 | 控件同形 | S | 否 |
| P-03 | 分段控件的计数写法 | `list--content--w320--light` | 「开放 (9) / 已关闭 (0) / 全部 (9)」括号计数，字 `--ms-text-xs` 11 px（`base.css:200`） | 宿主计数用 Badge：≈22 px 胶囊、12 px/500、px-2（§3 Badge）；页签上的计数同形（`tab-badge`） | 括号计数是另一种语汇；11 px 比宿主页签触发器 14 px/500 小两档 | `tab-badge` `font-scale` | 计数改宿主 Badge 形（12 px/500，胶囊，`var(--orca-secondary)` 底）；分段文字 `--ms-text-xs` → 14 px/500（窄屏 13） | 控件同形 | S | 否 |
| P-04 | 按钮行两个「新建」 | `list--content--w320--light` | 主按钮「+ 新建」（`is-primary`，`features/board/BoardFilters.tsx:162–168`，窄屏 `.ms-short-cta` 截短）与描边「+ 新建」（`BoardFilters.tsx:173`）并排；再加描边「标签配色」「更新」共四个（`BoardFilters.tsx:181,190`） | 宿主一个工具条只有一个主按钮（近黑实心），其余 ghost（§4） | 两个同文按钮只靠颜色分主次；三个描边按钮并排 | `primary-action` `visual-hierarchy` | 次要动作改 `is-ghost`（透明底、hover `var(--orca-accent)`）；窄屏短文案区分（「新建需求 / 新建工单」） | 控件同形 | S | 否 |
| P-05 | chip 轨被切、无提示 | `list--content--w320--light` | 第 4 行 `overflow-x: auto` + 隐藏滚动条（`board.css:81–93`）；w320 右缘 x 285–288 处一枚蓝 chip 被切；快筛 4 + 分隔线（`board.css:104–109`，1×14 px）+ 标签 4 | 宿主页签条 `--tab-strip-gap 6`，超出进溢出菜单（§3，`overflow-menu`）；ui-ux-pro-max `chip-collection-reflow`：先换行再缩，+n 必须是披露 | 被切的 chip 没有任何「还有更多」的线索 | `chip-collection-reflow` `overflow-menu` | 允许换行（`flex-wrap: wrap`）或收成「+N」披露；分隔线去掉 | 控件同形 | S–M | 否 |
| P-06 | 票卡高度与内边距 | `list--content--w320--light` | 132 px（单行标题）/ 156 px（带 0/3 行）：padding `--ms-space-10 --ms-space-12`（`styles/pixel-cards.css:13`），行距 `--ms-space-6`（`:16`）；徽章 22 / 标题 18 / 标签 chip 22 / 动作行 28（`styles/orca.css:708–712`，上边距 `board.css:195`） | 宿主侧栏项目 28 px（单行）/ 56 px（两行工作树卡，`host--left-sidebar--light.png` y 290–345 实测），左右内边距 8，项目之间无边框无间距（§3） | 一张票 = 宿主两个两行项目；760 px 视口只放 3.4 张；每张卡自带一行动作按钮 | `data-density` `whitespace-balance` | padding 10/12 → 6 / 8 px，行距 6 → 4 px（令牌层）；动作行移出卡片见结构候选 C3 | 令牌（+ 结构） | S（令牌）/ M（结构） | 是 |
| P-07 | 票卡的状态与类型用色 | `list--content--w320--light`、`w600--dark` | 类型徽章「规格」蓝 `--ms-spec-*`、「MAP」紫 `--ms-map-*`（`pixel-cards.css:54–66`）；「在办」绿描边 `--ms-success-*`（`:68–72`）；「被 1 挡住」橙 `--ms-blocked-*`（`features/board/BoardList.tsx:157`）；容器卡四边描边由内联 `borderColor` 给 `var(--ms-map-purple)` / `var(--ms-spec-blue)`（`BoardList.tsx:95–99, 133`），再加左侧 3 px 色条（`board.css:150–156`） | 宿主近乎单色：强调色只在链接、选中项、AI 操作；状态只用一个色点或 Badge 文字（§4）；选中行 = `--orca-accent` 灰底（`host--left-sidebar` 的 `#e3e3e3` 填充） | 同一张卡蓝 + 绿 + 紫 / 橙三色；四边彩色描边与 3 px 色条是宿主没有的语汇 | `color-not-decorative-only` `color-not-only` `visual-hierarchy` | 类型徽章改中性 Badge（`var(--orca-secondary)` 底、`var(--orca-foreground)` 字）；状态只留一个 6 px 色点（`.ms-label-dot` 已有）；去掉内联四边描边与 3 px 色条；选中态改 `var(--orca-accent)` 灰底 | 令牌 | S | 否 |
| P-08 | 字重层级 | 同上 | 徽章 600（`pixel-cards.css:47`）、标题 600（`:36`）、分段激活 600（`base.css:214`）、chip 激活 600（`board.css:115`）、页签计数 600（`orca.css:1145`）；正文 13/400 | 宿主 600 只给标题，按钮 / 标签 / 激活态 500，正文 400（§3 字重） | 卡片里四处 600 与标题同级，层级只能靠颜色拉 | `weight-hierarchy` `visual-hierarchy` | 徽章 / chip / 分段激活 / 计数 600 → 500；标题保持 600 | 令牌 | S | 否 |
| P-09 | 等宽字体用在非代码文本上 | `list--content--w600--light` | 「#00」「0/3」「wayfinder:agent」走 `--ms-font-mono` 11 px（`pixel-cards.css:102` `.ms-pixel-chip`；`styles/tokens.css:212–216` `.ms-pixel-num`） | 宿主侧栏分支名、计数都是无衬线（`host--left-sidebar`）；等宽只给 Code 组件（§5） | 等宽 + 11 px 让次要信息像代码 | `font-scale` `icon-style-consistent` | `.ms-pixel-num` / `.ms-pixel-chip` 改 `var(--orca-font-sans)` 12 px；`tabular-nums` 保留 | 令牌 | S | 否 |
| P-10 | 字符当图标 | `list--content--w320--light`、`w600--light` | 「▶」「▾」「⟳」「●」「💬」是文字字符（`orca.css:733` `.ms-split-icon` 10 px；`BoardList.tsx:165` 💬；状态条 ⟳） | 宿主图标 Lucide stroke 2，按钮内 16 px（§4 图标） | 字符图标与宿主线性图标不是一套 | `icon-style-consistent` | 换 Lucide 16 px（play / chevron-down / message-circle / refresh-cw）或去掉 | 控件同形 | S | 否 |
| P-11 | 卡片间距与页边距 | `list--content--w320--light` | 卡间距 `--ms-space-8` 8 px（`board.css:138`）；工具栏到列表 `--ms-space-10` 10 px（`board.css:20`）；页边距 `--ms-space-10 --ms-space-10 --ms-space-16`（`base.css:375`） | 宿主 `--card-gutter 6`、`--pane-card-gap 6`、侧栏左右 8（§3） | 8 / 10 / 16 对 6 / 6 / 8：整体松一档 | `spacing-scale` | 8 → 6、10 → 6、16 → 6 | 令牌 | S | 否 |
| P-12 | 底部状态胶囊 | `list--content--w320--light`（`status-capsule--content` 裁片） | `.ms-pane-bar.is-bottom` padding `--ms-space-4 --ms-space-8`、`--ms-card` 底、上边框（`base.css:380–393`）；chip 24 px 胶囊 11 px（`base.css:408–424`）；内容「可接 8 / 故障 1 / 诊断 1 / 环境 8/9」+「⟳ 更新」，与第 4 行 chip 轨重复 | 宿主状态栏 24 px、12 px 字、`#f5f5f5` 底（§3 状态栏）；`statusBarItems` tone 中性 | 同一组数字一屏出现两次；胶囊 24 px + 11 px 字比宿主状态栏小一号、多一圈描边 | `tab-badge` `whitespace-balance` | 结构候选 C2。令牌层面：字 11 → 12 px，去掉胶囊描边，改宿主状态栏文字项 | 结构 | M | 是 |
| P-13 | 空态 | `list--empty--w320--light`、`w600--dark` | `.ms-empty-state`（`base.css:459–467`）：padding `--ms-space-12`、1 px `--ms-card-border` 描边卡；「暂无」`<strong>` 13/700；说明 `.ms-muted-text` 12/1.55；动作行 26 px 主按钮 + 描边按钮（`BoardList.tsx:67–87`） | 宿主 EmptyState 组件（§5）；侧栏空组只有 11 px 组标题 | 说明 + 动作齐全（`empty-states` 的要求满足）；但带描边的卡片让空态像一张票，标题「暂无」没说是什么没有 | `empty-states` | 去卡片描边；标题改 14 px/600 写具体（「没有匹配的工单」），说明 12 px；主按钮 28 px | 控件同形 | S | 否 |
| P-14 | 错误态长得像空态 | `list--error--w320--light`、`w600--dark` | `.ms-error-card`（`base.css:459–467`）与空态同一张中性卡：1 px `--ms-card-border`、`--ms-card` 底、`--ms-card-fg` 文字，无危险色无图标（`features/board/index.tsx:187`）；下方照常渲染空态「暂无 / 工作区尚未创建工单…」+「+ 新建工单」 | 宿主 Callout tone danger / destructive `#e40014`（§5）；ui-ux-pro-max `error-clarity` `error-recovery` | 读失败被画成「没有票」，还给了一个「新建」按钮 | `error-clarity` `error-recovery` `state-clarity` | 错误卡改宿主 Callout danger（左 2 px `var(--orca-destructive)`、文字同色）；列表体改「读取失败」+「重试」，不要套空态文案 | 控件同形 | M | 否（信得过 §11） |
| P-15 | 加载态 | `list--loading--w320--light`、`w600--dark` | `.ms-loading`（`base.css:459–467`）= 中性卡 + 文字「加载中…」；刷新按钮文字变「刷新中…」（`BoardFilters.tsx:196`） | 宿主 Spinner / Skeleton 组件（§5）；ui-ux-pro-max `loading-states` | 纯文字卡与票卡形状不同，加载完成时整页跳动 | `loading-states` `content-jumping` | 换成 3 张骨架卡（宿主 Skeleton，高度 = 改后的票卡高）；刷新按钮内放 16 px Spinner | 控件同形 | S | 否 |
| P-16 | 页内字号整体小一到两档 | `list--content--w320--light` | 辅助文字 11 px（徽章、chip、分段、计数、状态胶囊）；按钮 / 搜索 12 px（`base.css:110, 88`）；标题 13 px（`pixel-cards.css:35`） | 宿主：组标题 11，次要 12–13，侧栏行 13，正文 14，按钮 14/500（§3） | Deck 把宿主「11 = 组标题」当成了「所有辅助文字」 | `font-scale` `contrast-readability` | 徽章 / chip / 分段 / 胶囊 11 → 12 px；`.ms-btn` 12 → 14 px（窄屏 13）；标题 13 → 14 | 令牌 | S | 否 |

## 3. 地图 V2（surface `map`）

**总评**：结构是「两行工具栏 + 一张地图头卡 + 一串子票卡（≥600 px 两列）+ 底部状态胶囊」。头卡 253 px，等于 3.3 张子票卡；在 760 px 视口里，工具栏 + 头卡占掉 y 0–391（51 %），第一张子票要到 y=402 才出现。头卡、子票卡、徽章、进度条一共叠了四种紫色 / 橙色语汇，宿主侧栏里没有这种「对象头卡」。空态没有标题和动作；错误态是「信得过」类（P-27）。工具栏第二行是 macOS 原生 `<select>`，与宿主 Select 组件不同形。

**页面骨架（`map--content--w320--light`，CSS px）**

```
y 64      页签下沿
y 70–98   工具栏第 1 行：分段「进行中 (2) / 已完成归档 (0)」28 + ghost「刷新」26
y 104–130 工具栏第 2 行：原生 <select>「[地图] #探索地图·离线验收演示/00 探索地图：离线验…」
y 138–391 地图头卡（253 高）：徽章行 149–169.5 / 动作行 4 个按钮 177.5–201.5 / 标题 212–225.5 /
          描述 239.5–251 / 计数 chip 262–284 + 290–312 / 「地图进度」320.5–331 + 轨 340 / 「同步详情」347.5–358 + 摘要 367–378
y 402–558 子票 #1（156，带阻塞提示）  y 566–694 子票 #3（128）  y 702–… 子票 #2「被挡」（橙边橙底）
y 734–756 底部状态胶囊
```

| 编号 | 元素 | 截图编号 | 现值（令牌 / 文件:行） | 宿主值与来源 | 差异 | 规则编号 | 改法 | 尺度 | 大小 | 结构候选 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P-17 | 页内工具栏两行、原生 select | `map--content--w{320,380,460}--light` | 第 1 行分段 28（`styles/base.css:179`）+ ghost「刷新」26（`.ms-map-refresh-btn` `styles/map-v2.css:49–52`）；第 2 行原生 `<select class="ms-ws-select ms-map-selector">`（`features/map-v2/MapContainerSelector.tsx:91–92`；`map-v2.css:44–48` 宽 100 %）；`.ms-map-selector-bar` 行距 6（`map-v2.css:26–31`）；到第一张卡 74 px | 宿主工具条一行 28；Select 组件 36 高、r8、1 px `--input`、chevron（§3 Select、§5）；`system-controls` | 两行；第二行是系统外观的 select（macOS 圆角、灰边、系统聚焦环），在明暗主题下长得都不像面板里的其他控件 | `system-controls` `spacing-scale` `visual-hierarchy` | 原生 select 改宿主 Select 形：高 28（工具条档）或 32、r8、1 px `var(--orca-input)`、右端 16 px chevron、长名用 ellipsis（已是）；刷新 26 → 28。合成一行的方向见结构候选 C4 | 控件同形 | S–M | 否（C4） |
| P-18 | 地图头卡高度 | `map--content--w320--light` | 253 px：padding 10/12（`styles/pixel-cards.css:13`）、行距 8（`.ms-map-header` `map-v2.css:67–79`）；徽章行 20.5、动作行 4 个按钮 24、标题 14/600（`.ms-map-header-title` `--ms-text-md` lh 1.35，`map-v2.css:97–101`）、描述 12（`:102–107`）、计数 chip 两行 22 + 22、「地图进度」11 + 轨 6 px（`.ms-map-progress-track`，`:124–131`）、「同步详情」11（`:145–154`）+ 摘要行 11 | 宿主侧栏没有「对象头卡」；最接近的是两行工作树卡 56 px（`host--left-sidebar--light.png` y 290–345）；宿主一次只给一个对象 2–3 行 | 头卡 = 3.3 张子票卡；工具栏 + 头卡占 760 px 的 51 %；子票（页面主体）被推到下半屏 | `whitespace-balance` `visual-hierarchy` `progressive-disclosure` | 头卡里：动作行只留主操作「推进地图」，其余三个进「…」（C5）；计数 chip 一行（P-20）；进度轨 6 → 4 px；「同步详情」保持折叠 | 结构（+ 令牌） | M | 是（C5） |
| P-19 | 头卡用色（紫描边 + 左色条 + 紫徽章 + 紫进度） | `map--content--w320--light`、`w600--dark` | `.ms-map-header.is-map` 四边 1 px `--ms-map-border` + 左 3 px `--ms-map-accent`（`map-v2.css:67–79`）；「地图」徽章 `--ms-map-*`（`features/map-v2/MapProfileHeader.tsx:83`）；进度填充 `--ms-map-accent`（`map-v2.css:132–137`）；规格容器换成蓝 `--ms-spec-*`（同文件 `is-spec`） | 宿主单色：当前 / 选中 = `--orca-accent` 灰底；强调色只在链接、选中、AI 操作（§4） | 一张卡上四个紫色元素（描边、色条、徽章、进度条）；页面主题跟着容器类型变色 | `color-not-decorative-only` `visual-hierarchy` | 四边描边改 `var(--orca-border)`；左色条去掉；类型徽章中性（`--orca-secondary` 底）；进度填充改 `var(--orca-primary)`；地图 / 规格只靠徽章文字区分 | 令牌 | S | 否 |
| P-20 | 计数的表达 | `map--content--w320--light` | 「总计 3 / 可接 2 / 已认领 0 / 被阻塞 1 / 已关闭 0」五枚 `.ms-pixel-chip`（`MapProfileHeader.tsx:165–179`；可接 `is-ready` 绿、被阻塞 `is-blocked` 橙），11 px mono、1 px 描边、r4，排成两行（gap 6，`map-v2.css:117–123`），共 50 px | 宿主 Badge：≈22 px 胶囊、12/500、无描边、`--secondary` 底（§3 Badge）；或 KeyValue 组件（§5）；`tab-badge` | 五枚带描边的 chip 占两行；两枚带色；等宽 11 px | `tab-badge` `chip-collection-reflow` `color-not-only` | 改宿主 Badge 形（`var(--orca-secondary)` 底、12/500、胶囊、无描边），一行放下（5 × ≈44 px < 305）；颜色只留状态点 | 控件同形 | S | 否 |
| P-21 | 子票卡的阻塞提示长得像输入框 | `map--content--w320--light` | `.ms-pixel-chip.is-blocked.ms-map-blocked-seal`（`features/map-v2/MapTicketCard.tsx:168–174`；`map-v2.css:232–245` 宽 100 %）：22 px 高、1 px `--ms-blocked-border` 橙描边、橙字、nowrap + ellipsis（`:246–250`）、可点击 | 宿主只读提示 = Callout（warning）或 Badge；输入框 = 36 高、1 px `--input`、ring（§3 Input） | 一个可点的整行描边框，形状就是输入框；文字 305 px 内被截断 | `state-clarity` `truncation-strategy` | 改 Callout warning 形：无外框，左侧 2 px `var(--orca-warning)` 色条（或 12 px 警示图标）+ 12 px 文字，允许两行 | 控件同形 | S | 否 |
| P-22 | 子票卡的边框状态与透明度 | `map--content--w320--light`、`w600--dark` | `.ms-map-card.is-ready` 绿描边、`.is-blocked` 橙描边 + 橙底、`.is-closed` opacity .78、`.is-lit` 警告描边 + 2 px ring（`map-v2.css:180–194`）；「#1」mono 600（`:205–207`）；状态徽章 `--ms-success-*` / `--ms-blocked-*`；「● 任务」chip 带色点（`MapTicketCard.tsx:146–156`） | 宿主：选中 = `--accent` 灰底，状态靠文字；弱化用 `--muted-foreground` 文字色，不用 opacity（§3、§4） | 四种边框状态（绿 / 橙 / 灰 / 高亮环）+ 两种底色；opacity .78 让「已关闭」卡整张变淡 | `color-not-decorative-only` `disabled-states` `contrast-readability` | 边框统一 `var(--orca-border)`；状态只靠徽章文字 + 色点；关闭态改文字 `var(--orca-muted-foreground)`，不用 opacity | 令牌 | S | 否 |
| P-23 | 每张子票卡一行的主按钮 | `map--content--w320--light` | 每张子票：「▶ 执行」黑主按钮 + ▾ 28 px（`styles/orca.css:708–731`）+「详情」ghost（`MapTicketCard.tsx:196–231`；`.ms-map-card-actions` gap 4、pt 4，`map-v2.css:251–258`） | 宿主列表项里不放主按钮；主按钮每屏一个（§4） | 一屏三张子票 + 头卡 = 四个黑主按钮 | `primary-action` `visual-hierarchy` | 子票卡的主按钮改 outline（`var(--orca-border)` 描边、无底）或收进「…」；只保留头卡「推进地图」为主 | 控件同形（+ 结构 C3） | S | 是（C3） |
| P-24 | ≥600 px 两列网格 | `map--content--w600--light` | `.ms-map-wall` `repeat(auto-fit, minmax(min(220px,100%),1fr))`、gap 10（`map-v2.css:202–206`）；≥441 px 两列，头卡仍单列 | 宿主侧栏只有单列列表（`host--left-sidebar`）；Grid 组件存在（§5） | 两列后每卡 280 px，标题 + 阻塞提示更容易截断；不是贴合差异点 | `data-density` `truncation-strategy` | 保持两列；gap 10 → 6 | 令牌 | S | 否 |
| P-25 | 页内字阶没有一级标题 | `map--content--w320--light` | 头卡标题 14/600、子票标题 13/600、描述 12、「地图进度 / 同步详情 / 更新 01-01」11 px mono | 宿主：面板级标题 18/600、正文 14、次要 12–13、组标题 11（§3 字号与行高） | 页内没有 18 px 一级标题；头卡 14 与页签「地图 V2」14/500 同级 | `heading-hierarchy` `font-scale` | 头卡标题 → 16/600（宿主 16/24 档）；子票标题 13 → 14；11 px 标签 → 12 | 令牌 | S | 否 |
| P-26 | 空态 | `map--empty--w320--light`、`w600--dark` | 工具栏两行照常（select 显示「暂无进行中的地图 / 容器」）；`.ms-empty-state.ms-map-no-containers`（`features/map-v2/MapV2.tsx:613–620`；`map-v2.css:53–65` text-align center、padding 16/12）里只有一句 `.ms-muted-text` 12 px：「当前工作区暂无探索地图或规格容器。可在任务板创建规格容器后通过 wayfinder / no-spec 生成。」 | 宿主 EmptyState：图标 + 标题 + 说明 + 动作（§5）；ui-ux-pro-max `empty-states` | 没有标题、没有动作；说明里用代码名「wayfinder / no-spec」；工具栏照常可点，但没东西可刷 | `empty-states` `consistent-help` | 加 14/600 标题「没有进行中的地图」+ 主按钮「新建地图」；说明改成界面用语；空态下隐藏或禁用工具栏 | 控件同形 | S | 否 |
| P-27 | 错误态（读取失败） | `map--error--w320--light`、`w600--dark` | 错误放在头卡「同步详情」里：`.ms-sync-badge.is-degraded` 红点（`base.css:258–268`）+ `.ms-error-card.ms-map-profile-error`（`MapProfileHeader.tsx:228–256`；`map-v2.css:197–199` padding 6/8；`base.css:459–467` 中性描边）内三行 `--orca-muted-foreground` 灰字（实测 `#696969`）+ 黑主按钮「重试」26；头卡从 253 长到 345 px，子票整体下移 92 px（y 402 → 494） | 宿主 Callout tone danger（§5）；ui-ux-pro-max `error-clarity` `error-recovery` | 错误文字是「次要文字灰」，与下面的「本图 3 张子票」摘要同色同字号；「重试」却是黑主按钮——轻重反了；错误块撑开把内容推走 | `error-clarity` `error-recovery` `content-jumping` | 错误文字改 `var(--orca-destructive)` 12 px；「重试」改 outline；错误块放在折叠的「同步详情」里或固定高度，不撑开头卡 | 控件同形 | S | 否（信得过 §11） |
| P-28 | 加载态 | `map--loading--w320--light`、`w600--dark` | `.ms-loading`「加载中…」中性卡（`MapV2.tsx:609`；`base.css:459–467`）；分段与 select 照常，刷新变「刷新中…」 | 宿主 Skeleton / Spinner（§5）；ui-ux-pro-max `loading-states` | 一张文字卡换成一屏头卡 + 子票卡，加载完成时整页跳动 | `loading-states` `content-jumping` | 骨架：头卡一块 + 子票两块（高度 = 改后的卡高）；刷新按钮内 16 px Spinner | 控件同形 | S | 否 |

## 4. WorkRoute（surface `workroute`）

### 4.1 票单子页签（`workroute.tickets`）

**总评**：结构是「两个等宽子页签 + 一张计数卡（五枚彩色 pill + 刷新）+ 工单行列表 + 底部状态胶囊」。工单行 96 px、三行（标题 + 状态 pill / 存活信息 / 三个按钮），每条一个黑主按钮，左边一条 3 px 状态色条——这是六页里颜色最密的一页（同屏 4 色 pill + 4 色色条 + 黑主按钮）。空态是虚线框一句话；错误态是「信得过」类：读取失败只弹一条会消失的 toast，页面照常显示「暂无 WorkRoute 在办记录」（P-37）。离线 / 陈旧的琥珀横幅含 API 名，中英混排。

**页面骨架（`workroute.tickets--content--w320--light`，CSS px）**

```
y 64      页签下沿
y 70–94   子页签「工单会话」（激活，黑底白字）|「编排运行」26，等宽两列
y 111–131 计数卡第 1 行：阻塞 0 / 待输入 1 / 运行中 1 / 已完成 2 / 陈旧 0（pill ≈22）
y 137–161 计数卡第 2 行：「刷新」26（w460 起与 pill 同行）
y 187–283 工单行 #100（96）  y 283–379 #101  y 379–475 #102  y 475–571 #103
y 734–756 底部状态胶囊
```

| 编号 | 元素 | 截图编号 | 现值（令牌 / 文件:行） | 宿主值与来源 | 差异 | 规则编号 | 改法 | 尺度 | 大小 | 结构候选 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P-29 | 子页签的激活样式 | `workroute.tickets--content--w320--light`、`workroute.orchestration--empty--w320--light` | 两个等宽 `.ms-btn.ms-wr-subtab`（`features/workroute/index.tsx:395–410`；`styles/orca.css:2109–2126` grid 2 列 gap 6）；激活 = `is-primary` 黑底白字 26 px / 12 px；非激活 = 描边 | 宿主 Tabs：list 高 36（sm 28）、底 `--muted`、r10；trigger r8、px-2 py-1、14/500；激活 = `--background` 白底（§3 Tabs）；`nav-state-active` | 激活项是黑实心——宿主里黑实心 = 主按钮；宿主用「灰底里的白块」表示激活 | `nav-state-active` `visual-hierarchy` | 改宿主 segmented 形：容器 `var(--orca-secondary)` 底、r8、padding 3；trigger 24 高、r6、13/500；激活 `var(--orca-background)` 白底；宽度随内容，不强制等分 | 控件同形 | S | 否 |
| P-30 | 页内工具栏在 320–380 px 下三行 | `workroute.tickets--content--w{320,380}--light` | 子页签 26 → 计数 pill 行 22 → 「刷新」26（`.ms-wr-summary` padding 8 的描边卡，`orca.css:1155–1166`；pill gap 4）；到第一条工单 123 px（y 64→187.5）；w460 起两行 | 宿主工具条一行 28；状态数字进状态栏（`statusBarItems`；§3 状态栏 24 px / 12 px） | 计数 pill 与底部状态胶囊（可接 8 / 故障 1 …）是同类信息却分两处；刷新按钮单独占一行 | `whitespace-balance` `visual-hierarchy` | 结构候选 C6。令牌层面：「刷新」改 icon-only 28，与 pill 同行（5 枚 ≈ 250 + 28 < 305） | 结构 | S–M | 是（C6） |
| P-31 | 工单行高 | `workroute.tickets--content--w320--light` | 每行 96 px（行距 187.5→283.5）：padding `--ms-space-8`、行距 6（`.ms-wr-row`，`orca.css:1251–1262`）；标题行 20（`.ms-wr-key` 12/700 mono `:1294` + `.ms-wr-title` 12/600 `:1301` + pill 20）；meta 行 11（`.ms-wr-meta` `--ms-text-xs`，`:1318`）；动作行 24（`.ms-wr-btn`，`:1362`）；列表 gap 6（`:1244`） | 宿主侧栏行 28（单行）/ 56（两行）；组标题 11（§3） | 一条工单 = 宿主 1.7 个两行项目；三行里一行是按钮；标题只有 12 px | `data-density` `whitespace-balance` | 动作行移出（C3）；padding 8 → 6 / 8；标题 12 → 13；meta 11 → 12；行距 6 → 4 | 令牌（+ 结构） | S | 是（C3） |
| P-32 | 工单行左侧色条 | 同上 | `border-left: 3px solid` 按状态变色：blocked 红 `--ms-danger-border` / waiting 橙 `--ms-warning-border` / working 蓝 `--ms-spec-border` / done 绿 `--ms-success-border` / stale 灰（`orca.css:1272–1277`） | 宿主列表项没有色条；状态 = Badge 文字或色点（§4） | 色条是行里最醒目的元素，四种颜色并排 | `color-not-decorative-only` `color-not-only` | 去掉 3 px 色条；状态只靠 pill 文字 + 6 px 色点（`.ms-wr-dot` 已有，`orca.css:2127`） | 令牌 | S | 否 |
| P-33 | 状态 pill 三处上色 | `workroute.tickets--content--w320--light` | `.ms-wr-pill` padding 2/6、胶囊、1 px 彩色描边 + 彩色淡底 + 彩色字（`orca.css:1176–1219`，danger / warning / working / success / muted 五套四元令牌），11/500；计数 `.ms-pixel-num` mono | 宿主 Badge：≈22 px 胶囊、12/500、无描边、单色底（Tone neutral / accent / success / warning / danger，§3 Badge、§5） | 每枚 pill 描边 + 底 + 字三处上色；同屏四种颜色 | `color-not-decorative-only` `tab-badge` | 改宿主 Badge：去描边，底用 tone 的淡色（或 `var(--orca-secondary)`），字 12/500；计数不用 mono | 控件同形 | S | 否 |
| P-34 | 每条工单一个黑主按钮 | `workroute.tickets--content--w320--light`、`stale--w320--light` | 动作行三个按钮：「切到终端」/「打开工作区」`is-primary` 黑 + 描边「打开工作区」「查看工单」/ ghost（`features/workroute/WorkRouteView.tsx:251–501`）；陈旧行「清理记录」也是黑主按钮（`:647` 起） | 宿主：主按钮每屏一个；列表项动作 = ghost / icon 按钮（§4） | 一屏四条工单 = 四个黑主按钮，再加黑底的激活子页签 | `primary-action` `visual-hierarchy` | 行内主按钮改 outline（`var(--orca-border)` 描边、无底）；页面级只留一个主操作 | 控件同形（+ 结构 C3） | S | 是（C3） |
| P-35 | meta 行的两种灰与「存活」标签 | `workroute.tickets--content--w320--light` | 「存活」`.ms-wr-presence` `--ms-secondary-fg` / 500 + 「Codex Live #100 · 等待回复的工单」`.ms-wr-sessions` `--ms-muted-fg`（`orca.css:1327–1335`），11 px；「已退出」「仅 worktree」同一样式 | 宿主次要文字 12–13 px、单一 `--muted-foreground`（§3） | 11 px 两种灰并排；「存活」是内部用语 | `font-scale` `contrast-readability` | 11 → 12 px；标签去掉或与值同色 12/500 | 令牌 | S | 否 |
| P-36 | 空态 | `workroute.tickets--empty--w320--light`、`dark` | `.ms-wr-empty`：1 px **虚线**描边、`--ms-card` 底、`--ms-secondary-fg` 12/1.5，只有一句话（`WorkRouteView.tsx:630–634`；`orca.css:1234–1242`）；文案含工具名「deck_issue_report」 | 宿主 EmptyState（§5）；宿主界面没有虚线描边 | 无标题、无动作；虚线框是宿主没有的语汇；文案是开发者用语 | `empty-states` `consistent-help` | 去虚线（无框或 `var(--orca-border)` 实线）；14/600 标题 + 12 px 说明 + 主按钮「去派发」 | 控件同形 | S | 否 |
| P-37 | 错误态 = 空态文案 + 一条会消失的 toast | `workroute.tickets--error--w320--light`、`dark` | 读取失败只 `flashToast('读取 WorkRoute 失败：…')`（`features/workroute/index.tsx:81`；`.ms-toast` 右下浮层、shadow-md，`base.css:486–499`）；页面照常落到 `tickets.length === 0` 分支渲染「当前工作区暂无 WorkRoute 在办记录」（`WorkRouteView.tsx:629–634`） | 宿主 Callout danger（§5）；ui-ux-pro-max `error-clarity` `error-recovery` | 失败被画成「没有在办记录」；错误只在几秒后消失的 toast 里；没有重试 | `error-clarity` `error-recovery` `state-clarity` | 页面内渲染 Callout danger「读取失败」+「重试」；空态只在读取成功且为空时出现 | 控件同形 | S | 否（信得过 §11） |
| P-38 | 加载态 | `workroute.tickets--loading--w320--light` | `.ms-wr-empty` 虚线框 + 「正在读取 WorkRoute 实时状态…」；刷新按钮文字「刷新中…」 | 宿主 Skeleton / Spinner（§5） | 文字卡与工单行形状不同，加载完整页跳 | `loading-states` `content-jumping` | 三条骨架行（高 = 改后的行高）；刷新按钮内 16 px Spinner | 控件同形 | S | 否 |
| P-39 | 离线 / 陈旧横幅 | `workroute.tickets--offline--w320--light`、`stale--w320--light`、`stale--w460--dark` | `.ms-wr-banner.is-warning`：padding 6/8、r6、1 px `--ms-warning-border` + `--ms-warning-bg` + `--ms-warning-fg`、11/1.45（`orca.css:1223–1232`；`WorkRouteView.tsx:616–623`）；文案「实时会话状态暂不可用（agents.list 未就绪或离线），当前仅展示账本与 Worktree 记录，不代表无人运行。」离线与陈旧同一句 | 宿主警告 = Callout warning；状态栏文字 12 px；界面不出现 API 名 | 11 px 三行；含 API 名；离线态下所有 pill 仍绿「已完成」，横幅是唯一线索；陈旧分区「清理记录」黑主按钮 | `state-clarity` `error-clarity` `consistent-help` | 改 Callout warning（左 2 px `var(--orca-warning)`、12 px、无描边无底）；文案去 API 名；陈旧区主按钮改 outline | 控件同形 | S | 否 |
| P-40 | 陈旧分区的折叠开关 | `workroute.tickets--stale--w320--light` | 「收起陈旧 (1)」是普通 `.ms-btn.ms-wr-stale-toggle`（`WorkRouteView.tsx:647`；`orca.css:1375–1377`） | 宿主 Collapsible（§5）：标题行 + chevron | 看不出能点，也不知道展开态 | `progressive-disclosure` `state-clarity` | 改宿主 Collapsible 标题行：12/500 + 16 px chevron | 控件同形 | S | 否 |

### 4.2 编排台子页签（`workroute.orchestration`）

**总评**：只拍得到空态与加载态：子页签 + 计数卡（活跃 Worker 0 / 待决 Gate 0 + 刷新）+ 琥珀横幅「Orchestration service is unavailable」+ 虚线空框。内容态读自源码（`OrchestrationConsole.tsx`、`orca.css:2138–2240`）：Run 卡沿用票单的 `.ms-wr-row`（96 px + 色条），Gate 与「确认停机」都是橙底橙边 + 黑主按钮，表单卡描边比别处的卡深一档。全部内容态结论标「未实拍」。

| 编号 | 元素 | 截图编号 | 现值（令牌 / 文件:行） | 宿主值与来源 | 差异 | 规则编号 | 改法 | 尺度 | 大小 | 结构候选 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P-41 | 编排台空态 | `workroute.orchestration--empty--w320--light`、`w600--dark` | 子页签 + 计数卡 + `.ms-wr-banner.is-warning`「Orchestration service is unavailable」（中文界面下的英文，来自服务层）+ `.ms-wr-empty` 虚线框「当前没有活跃的 Orca 编排 Run。可在「地图 V2」页点击「编排此图」拉起领队 Chat 并行推进多张工单。」 | 宿主 EmptyState + Callout；界面用语随语言 | 横幅英文；空框无标题无动作；内容区只剩一句，且它教用户去另一页 | `empty-states` `consistent-help` `state-clarity` | 横幅改 Callout warning 中文「编排服务不可用」；空态加 14/600 标题 + 主按钮「去地图 V2 编排」 | 控件同形 | S | 否 |
| P-42 | 编排台加载态 | `workroute.orchestration--loading--w320--light` | 虚线框「正在读取 Orca 编排状态…」；刷新「刷新中…」 | 宿主 Skeleton / Spinner（§5） | 同 P-38 | `loading-states` `content-jumping` | 骨架（Run 卡 1 + Worker 卡 2） | 控件同形 | S | 否 |
| P-43 | 内容态：三种「需要人」的卡都是橙底 + 黑主按钮 | 未实拍（读自源码） | Run 卡 = `.ms-wr-row.ms-orch-run`（`features/workroute/OrchestrationConsole.tsx:318`，同 P-31/P-32）；每张 Run 卡 pill 三枚 + meta runId mono + 危险 pill（`:319–343`）；待裁决 Gate `.ms-orch-gate` 橙边橙底橙字 11 px + 黑主按钮（`:167–192`；`orca.css:2158–2183`）；Worker `.ms-orch-worker` padding 6/8、1 px `--ms-border`、行内四个按钮（`:216–279`；`orca.css:2186–2195`）；「确认停机」`.ms-orch-confirm` role=alertdialog 橙底嵌在行内（`:289–302`；`orca.css:2197–2207`）；表单 `.ms-orch-sheet` 1 px `--ms-control-border`（`orca.css:2143–2156`）；textarea min-height 52（`:2219`）；两列 `.ms-orch-grid`（`:2225–2233`） | 宿主 Card r14 + Badge + Button（§3、§5）；确认类交互宿主没有对话框组件（§5 清单无 dialog） | Gate / confirm / Worker 三种卡都用「橙底橙边 + 黑主按钮」；一个 alertdialog 内嵌在行里；卡片描边用控件边框色 | `color-not-decorative-only` `primary-action` `elevation-consistent` | Gate 与 confirm 改宿主 Callout warning（左色条、无填充底）；卡片描边统一 `var(--orca-border)`；「确认停机」改 Callout danger + outline 按钮 | 控件同形 | M | 否 |
| P-44 | 表单卡描边比别处深一档 | 未实拍（读自源码） | `.ms-orch-sheet / .ms-orch-steer-box / .ms-orch-read-box / .ms-chat-reply-box / .ms-orca-checks-card` 描边 `--ms-control-border`（`orca.css:2143`；= `color-mix(in srgb, var(--orca-border) 30%, var(--orca-muted-foreground))`，截图实测 `#8e8e8e`）；其他卡用 `--ms-card-border`（≈ `--orca-border` `#e5e5e5`） | 宿主卡片 1 px `--border`（50 % 透明），只有输入控件用 `--input`（§3 Card / Input） | 同一页两种描边深度：表单卡边框 = 控件边框，与输入框同形 | `elevation-consistent` `visual-hierarchy` | 表单卡描边改 `var(--orca-border)`；`--orca-input` 只给输入控件 | 令牌 | S | 否 |

## 5. 技能（surface `skills`）

**总评**：页头五块（安装条、通用建议卡、标题 + 彩色图例、搜索、分段）在 320 px 下叠成 175 px，第一行技能才出现；技能行在 320 px 下 89 px（名 / 描述 / 动作三行），460 px 起 60 px。整页主体（未安装的技能）用虚线描边 + 78 % 透明，看起来像禁用占位。颜色：图例四色（橙 / 绿 / 空心 / 星）、推荐行蓝边、状态徽章三色、每行一个黑「▶ 运行」。错误态是「信得过」类：错误卡中性、错误串含内部标识，下方列表照常渲染（P-52）。

**页面骨架（`skills--content--w320--light`，CSS px）**

```
y 70–92    安装条「安装技能: 27 个未安装」24
y 100–136  「通用建议 /ask-matt」卡 37（蓝 chip）
y 147–160  「■ 技能」13/600 + 图例 核心 / 常用 / 备用 / 推荐 11
y 171–197  搜索框 26
y 203–231  分段 全部 / 核心 / 常用 / 备用 28   （w460 起与搜索同一行）
y 239–327  技能行 1（89）；行距 6；w460 行高 ≈60
```

| 编号 | 元素 | 截图编号 | 现值（令牌 / 文件:行） | 宿主值与来源 | 差异 | 规则编号 | 改法 | 尺度 | 大小 | 结构候选 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P-45 | 页头五块，第一行前 175 px | `skills--content--w320--light`、`w380--light` | 根 gap 8（`styles/skills.css:1`）；安装条 = `.ms-skills-rec-bar` 类的描边卡 padding 6/8、r8、1 px `--ms-border`（`:15`）、标题 12/600 `--ms-muted-fg`（`:31`）24 px；通用建议卡 37 px（chip = spec 四元 + mono，`:37`）；标题行 13/600（`:59`）+ 图例 11 px（`:64`）；搜索 26；分段 28；w460 起搜索 + 分段同一行 | 宿主：组标题 11 px 一行，下面直接是列表；搜索框 32 px 一行（§3） | 五块里两块是提示卡（安装条、通用建议），每次打开都占 60 px；图例与标题同一行但图例四色方块 | `whitespace-balance` `visual-hierarchy` | 结构候选 C7：两张提示卡合并为一条 24 px 可关闭的 Callout，或移到配置页。令牌层面：根 gap 8 → 6；320 px 下搜索与分段也同一行（搜索 flex 1） | 结构 | S–M | 是（C7） |
| P-46 | 图例与行内点用颜色 + 形状编码分类 | 同上 | `.ms-skills-dot` 8 px、r2：核心 `--ms-warning-accent` 橙、常用 `--ms-success-accent` 绿、备用空心 1.5 px `--ms-card-border`；推荐 = `--ms-warning-accent` 星；行内点 9 px（`skills.css:79–108`） | 宿主色点 6–8 px 圆形、只表达状态，不表达分类（§4）；警告色只给警告 | 橙（警告色）被用作「核心」；分类只靠方块颜色，行内没有文字；图例在 320 px 下被挤到标题右侧 | `color-not-only` `color-not-decorative-only` `color-meaning` | 点改 6 px 圆；颜色收敛为：核心 = `var(--orca-primary)` 实心、常用 = `var(--orca-muted-foreground)`、备用 = 空心 `var(--orca-border)`；推荐保留星形图标；或行内改 11 px 文字标签 | 令牌 | S | 否 |
| P-47 | 技能行高与三行结构 | `skills--content--w320--light`、`w460--light` | 320 px 行 89（名 20 + 描述 14 + 动作 28 + padding 8/10 + gap 6），460 px 起 ≈60（动作上提到名行右侧）：`.ms-skills-row`（`skills.css:163–176`）、`.ms-skills-row-name` 12/600（`:198`）、`.ms-skills-row-desc` 12/1.45（`:240`）、动作 gap 4（`:246`）、行距 6（`:156`）；动作 = ghost「详情」+ `SplitDispatchButton` 黑「▶ 运行」28（`orca.css:708–731`） | 宿主两行项目 56 px、行距 0–4；列表项动作 = ghost / icon（§3、§4） | 320 px 下 1.6 倍宿主两行项目；每行一个黑主按钮 | `data-density` `primary-action` `whitespace-balance` | 320 px 下也把「详情」「运行」放到名行右侧（名 12 → 13、描述 1 行省略）；padding 8/10 → 6/8；行距 6 → 4；「运行」改 outline（同 P-34） | 令牌（+ 控件同形） | S | 否 |
| P-48 | 技能名用等宽字体 | `skills--content--w{320,460}--light` | `.ms-skills-row-name` `--ms-font-mono` 12/600（`skills.css:198`）；阅读器标题也 mono（`:285`） | 宿主界面文字 sans 13 / 14，等宽只给代码与路径（§3） | 列表主文字是等宽，宿主列表没有这种做法 | `typography-rule` `font-scale` | 名改 `var(--orca-font-sans)` 13/600；等宽只留在阅读器代码块 | 令牌 | S | 否 |
| P-49 | 未安装 = 虚线描边 + 78 % 透明 | `skills--content--w320--light`、`dark` | `.ms-skills-row[data-installed="false"]` `border-style: dashed; opacity: .78`（`skills.css:180`）；「未安装」徽章也虚线（`:209`） | 宿主没有虚线描边；禁用 = 整行 `opacity-50`，不与描边样式绑定（§3） | 27 行里多数是未安装 → 页面主体像禁用占位，实线反而是少数 | `state-clarity` `elevation-consistent` | 去虚线：描边统一 `var(--orca-border)` 实线；「未安装」用 neutral Badge；不降透明度 | 令牌 | S | 否 |
| P-50 | 状态徽章三色四元 | 未实拍（`w460--dark` 未见 outdated / conflict 行；读自源码） | `.ms-skills-state-badge.is-outdated` info 四元、`.is-conflict` warning、`.is-symlink-blocked` danger（`skills.css:222–234`） | 宿主 Badge tone（§5） | 同 P-33：描边 + 底 + 字三处上色 | `tab-badge` | 同 P-33：去描边、淡底、12/500 | 控件同形 | S | 否 |
| P-51 | 空态（筛选无匹配） | `skills--empty--w320--light`、`w460--dark` | `.ms-empty-state.ms-skills-empty-filter`：居中中性卡 padding 12、r8（`features/skills/SkillsList.tsx:161–162`；`base.css:459–467`）+ 12 px 一句「没有匹配的技能」+ outline「重置筛选」 | 宿主 EmptyState：图标 + 16/600 标题 + 12 px 描述 + 主按钮（§5）；`empty-states` | 无标题无图标；按钮是 outline | `empty-states` | 加 14/600 标题 + 16 px 图标；「重置筛选」改主按钮 | 控件同形 | S | 否 |
| P-52 | 错误态：中性错误卡 + 下方照常渲染列表 | `skills--error--w320--light`、`w460--dark` | `.ms-error-card.ms-skills-list-error` 中性卡（`SkillsList.tsx:146`；`base.css:459–467`）文字「插件后端不可用：simulated worker failure: deck.skills.list (baseline harness)」+ outline「重试」；下方技能行照常显示 | 宿主 Callout danger；错误不暴露内部标识（§4、§5） | 错误卡没有 danger 色；错误串含内部 API 名；错误期间「▶ 运行」仍可点，看不出列表是旧的 | `error-clarity` `state-clarity` `stale-data` | 错误卡改 Callout danger；错误串放折叠「详情」；错误期间列表标「上次结果」或禁用动作 | 控件同形 | S | 否（信得过 §11） |

## 6. 环境检查（surface `checks`）

**总评**：六张描边卡竖叠、间距 10 px，首屏只见两张半。颜色是六页里第二密的：卡头三枚彩色徽章（蓝 / 绿 / 中性）当标题用，后端行用「透明度 + 描边色 + 芯片」三重信号，汇总行和失败项卡各有一个黑主按钮（相距约 60 px），失败项整卡红底。错误态是「信得过」类：中性卡 + 红字，汇总行写「等待探测 —」，后端列表的「缺失」照常显示（P-61）。

**页面骨架（`checks--content--w320--light`，CSS px）**

```
y 70–111   引导卡「新手引导 (2/4)」42：标题 12/600 + 两个 24 px 按钮
y 122–365  后端卡 244：徽章行 + chip 行 + 「重试探测」24 + 四行后端 27 / 43 / 43 / 43（gap 4）
y 376–433  汇总卡：「缺失 8/9」徽章 + 重新检查 26 + 让智能体协助修复 26；进度条 6（红）
y 440–520  失败项卡 81：红底红边；标题行 + 「复制诊断」+「修复此项」黑主按钮（撑满）
y 522–542  「▶ 已通过 8 项」描边卡
y 551–580  「Orca 宿主联动」卡 30：两个 24 px 按钮
```

| 编号 | 元素 | 截图编号 | 现值（令牌 / 文件:行） | 宿主值与来源 | 差异 | 规则编号 | 改法 | 尺度 | 大小 | 结构候选 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P-53 | 六张卡竖叠，间距 10 | `checks--content--w320--light`、`w380--light` | 根 gap `--ms-space-10`（`styles/checks-settings.css:1`）：引导卡 42 → 后端卡 244 → 汇总卡 → 失败项卡 81 → 已通过组 → 宿主联动卡 30，每块都 1 px 描边 | 宿主卡片之间 6 px；面板内更多是「组标题 + 列表」而不是卡片叠卡片（§3 间距） | 10 px 间距 + 每块描边 = 靠边框分层级 | `whitespace-balance` `elevation-consistent` | 根 gap 10 → 6；失败项列表与「已通过」组并成一张卡（组内 1 px 分隔）；进度条并入汇总行 | 令牌（+ 结构） | S | 是（C8） |
| P-54 | 引导卡常驻页首 | 同上 | `.ms-pixel-card.ms-onb-reentry-card` padding 8/10（`features/checks/index.tsx:327–345`；`styles/orca.css:1793–1810`）：「新手引导 (2/4)」12/600 + `.ms-onb-sm` 按钮（高 24、padding 0 7、11.5 px，`orca.css:1547–1551`）「重新打开新手引导」描边 + 「管理本地技能」ghost | 宿主面板没有常驻「重新打开引导」入口；按钮 28；EmptyState 的主按钮 28（§5） | 每次打开环境检查先看到与任务无关的引导卡；计数用括号写在标题里；按钮 24 / 11.5 px | `visual-hierarchy` `progressive-disclosure` `font-scale` | 结构候选 C8：引导卡移到页末或并入配置页。令牌层面：按钮 24 → 28、11.5 → 12；计数改 Badge | 结构 | S | 是（C8） |
| P-55 | 后端卡头的三枚彩色徽章当标题 | `checks--content--w320--light` | `.ms-pixel-badge.is-spec`「选择后端」（蓝）+ `.is-ready`「本地 Markdown」（绿）+ `.ms-pixel-chip`「显式绑定」（`features/checks/BackendSelectorSection.tsx:53–65`）+ 「重试探测」24（`:73`）；徽章 2/8 r4 11/600（`pixel-cards.css:41`） | 宿主卡标题 13–14/600 文字；Badge 只做状态（§3 Card、§4） | 徽章被当标题和标签：蓝 = 标题、绿 = 当前值、再一枚中性 chip，占两行 | `color-not-decorative-only` `visual-hierarchy` | 标题改文字「后端」13/600；当前后端值改 13 常规文字；「显式绑定」改 neutral Badge 或去掉 | 令牌 | S | 否 |
| P-56 | 后端行：按钮当列表项，三重信号 | 同上 | `.ms-btn.ms-backend-card` min-height 28、padding 4/8、gap 2（`checks-settings.css:37`）；选中 = `is-active` spec 边 + `--ms-spec-bg` 填充 + 名 700（`:80`）+ 绿 chip「当前已选」；缺失 = danger 边 + 红 chip「缺失」+ `opacity: .68`（`:51`）；行 27（单行）/ 43（两行），gap 4（`:28`） | 宿主列表行 28 / 56、选中 = `--accent` 填充无描边；禁用 = opacity 50 不改边（§3） | 一行里透明度、描边色、芯片三种信号叠加；「已选」与绿 chip 同义重复 | `state-clarity` `color-not-only` `tab-badge` | 改宿主列表项：无描边，选中 = `var(--orca-accent)` 填充 r8；状态只留一枚 Badge（已选 = accent、缺失 = danger 文字）；不可用 = opacity .5 | 控件同形 | S | 否 |
| P-57 | 汇总行三控件 + 红色进度条 | 同上 | `.ms-pixel-card`（`features/checks/CheckChainSection.tsx:150–200`）：`.ms-pixel-badge`「缺失 8/9」22 红 + `.ms-btn`「重新检查」26 + `.ms-btn.is-primary`「让智能体协助修复」26 同一行；`.ms-checks-progress` 6 px pill、1 px `--ms-border` 边、`--ms-muted` 底、填充 `--ms-danger-accent`（`checks-settings.css:95–118`） | 宿主：状态数字进状态栏 / Badge；进度用 Progress（细、`--primary`）；主按钮每屏一个（§4） | 汇总行一个黑主按钮，下面失败项卡又有一个「修复此项」→ 相距约 60 px 两个主按钮；进度条红色 = 失败比例，与「缺失 8/9」重复表达 | `primary-action` `color-not-decorative-only` | 「让智能体协助修复」改 outline；进度条去边框、色 = `var(--orca-primary)`，或删掉（计数已表达） | 控件同形 | S | 否 |
| P-58 | 失败项整卡红底 + 全宽黑按钮 | 同上 | `.ms-check-step[data-step-tone="fail"]` 红边 + `--ms-danger-bg` 填充、padding 8/10、r6（`checks-settings.css:139–155`）；标题行「!」`.ms-check-step-symbol` mono 700 红（`:179–192`）+ 12/600 + `.ms-pixel-chip.is-bug`「缺失」；动作行 `border-top` 1 px（`:211`）：「复制诊断」ghost + 「修复此项」`is-primary` 24（`.ms-check-step-btn`，`:222`），320 下撑满 | 宿主 Callout danger：左色条、无填充底；按钮 28；主按钮每屏一个（§4、§5） | 整卡红底是本页最大色块；「!」+ 红 chip + 红底三处说同一件事；动作行靠一条分隔线 | `color-not-decorative-only` `primary-action` `elevation-consistent` | 改 Callout danger：左 2 px `var(--orca-destructive)` 色条、无底色无边框；符号与 chip 二选一；「修复此项」改 outline；动作行去分隔线靠 gap 6 | 控件同形 | S | 否 |
| P-59 | 「已通过 8 项」折叠组 | 同上 | `.ms-checks-passed-group` 1 px 边 r6 padding 6/8 的卡（`checks-settings.css:228`）；`.ms-checks-passed-summary` 12/600 `--ms-success-fg` 绿字 + 文字「▶」；展开列表 `border-top`（`:244`） | 宿主 Collapsible：标题 + chevron；成功色只做状态点（§4、§5） | 绿字 + 文字三角；又一个描边卡 | `progressive-disclosure` `color-not-decorative-only` | 改 Collapsible 标题行：12/500 `var(--orca-foreground)`「已通过 8 项」+ 16 px chevron；绿色只留 6 px 色点；去掉外框并入失败项卡（P-53） | 控件同形 | S | 否 |
| P-60 | 加载态 | `checks--loading--w320--light`、`w460--dark` | `.ms-loading` 中性卡 + 「检查中…」12 px（`CheckChainSection.tsx:212`；`base.css:459–467`）；汇总行「等待探测 —」+ 重新检查；进度条空 | 宿主 Skeleton / Spinner（§5） | 内容区只有一行字；其余部分（引导卡、后端列表、宿主联动）照常 | `loading-states` `content-jumping` | 骨架：汇总行 + 两张步骤卡（高 = 改后的卡高） | 控件同形 | S | 否 |
| P-61 | 错误态：中性卡 + 红字，别处照旧 | `checks--error--w320--light`、`w460--dark` | `.ms-error-card`（`CheckChainSection.tsx:206`）+ `.ms-checks-error-text` `--ms-danger-fg`（`checks-settings.css:22`）「插件后台不可用：simulated worker failure: deck.checks.list (baseline harness)」+ 灰字「检查链快照返回空结果」；汇总行「等待探测 —」；后端列表仍显示红 chip「缺失」；底部胶囊「诊断 0」 | 宿主 Callout danger；错误不暴露内部标识（§4、§5） | 失败被画成「等待探测」+ 0 项；后端列表的「缺失」是旧数据却照常显示；错误串含内部 API 名；没有重试按钮（「重新检查」是汇总行的，不是错误的） | `error-clarity` `state-clarity` `stale-data` | 改 Callout danger + 「重试」；后端列表标「上次结果 · 时间」；错误串进「详情」 | 控件同形 | S | 否（信得过 §11） |
| P-62 | 宿主联动卡 | `checks--content--w320--light` | `.ms-pixel-card.ms-orca-checks-card`（`features/checks/index.tsx:385–411`）：标题 12/600「Orca 宿主联动（PR Checks & 环境体检）」+ 两个 `.ms-onb-sm` 24 px 按钮「切换 Orca PR Checks」「运行 Orca 环境体检」 | 宿主卡片标题 14/600；按钮 28（§3） | 标题 12 px 且含括号英文；按钮 24 / 11.5 px | `font-scale` `touch-target` | 标题 13/600；按钮 28 / 12 | 令牌 | S | 否 |

## 7. 配置（surface `settings.prefs` / `settings.local` / `settings.logs` / `settings.all`）

**总评**：四个子页签共用一套「描边卡 + 彩色徽章标题 + 刷新按钮」的模式，卡内用 1 px 分隔线分行、标签 12 / 说明 11 px。`local` 的模板卡每张约 118 px（三行 + 两个描边按钮），`logs` 卡内再套一个描边框，`all` 把三张卡叠起来（三色徽章 + 三个刷新按钮同屏）。没有空态（manifest 里 `empty` 为 n/a）。错误态是「信得过」类里最严重的一处：失败 toast 走的是成功样式（绿色左边条），几秒后消失，页面无变化（P-72，根因在外壳 `flashToast`，跨页）。

**页面骨架（`settings.prefs--content--w320--light`，CSS px）**

```
y 64–95    子页签 共享偏好 | 本机与模板 | 诊断日志 | 全部 31（文字 12 + 2 px 下划线）
y 106–327  卡 221：徽章「共享偏好」22 + 重新读取 26 → 说明 2 行 → 设置行 1（标签 12/600 + 分段 28）
           → 1 px 分隔线 → 设置行 2（标签 + 两个 26 px 按钮）
local：卡 1（徽章 + 四枚值 chip 22 + ghost 链接）→ 卡 2（徽章 + 分段 28 + 搜索 26 → 12 张模板卡 ≈118，gap 6）
logs：一张卡（说明 4 行 → 内框：chip + mono 路径 → chip + 黑「导出诊断日志包」+ 两个 outline + ghost）
```

| 编号 | 元素 | 截图编号 | 现值（令牌 / 文件:行） | 宿主值与来源 | 差异 | 规则编号 | 改法 | 尺度 | 大小 | 结构候选 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| P-63 | 配置子页签 = 文字 + 下划线 | `settings.prefs--content--w320--light`、`settings.all--content--w600--light` | `.ms-subtab-bar` border-bottom 1 px `--ms-border`，横向 overflow 滚动、隐藏滚动条；`.ms-subtab` padding 6/10、12 px、`--ms-muted-fg`；激活 = 600 + 2 px `--ms-primary` 下划线（`checks-settings.css:250–285`；窄容器 padding 4/8、11 px，`:593`）；实测 31 px 高 | 宿主 Tabs：segmented，list 36（sm 28）、`--muted` 底 r10，trigger 14/500，激活 = 白底（§3 Tabs） | 形制相反（文字 + 下划线 vs 灰底 + 白块）；11–12 px；四个子页签共用，只在这里记一次 | `nav-state-active` `font-scale` | 改宿主 segmented（同 P-29 的尺寸：容器 `var(--orca-secondary)` r8 padding 3，trigger 24 r6 13/500，激活白底）；页签文案 12 → 13 | 控件同形 | S | 否 |
| P-64 | 卡片标题 = 彩色徽章 + 每卡一枚刷新 | `settings.prefs / local / logs / all--content--w320--light` | `.ms-pixel-card-hd` 里用 `.ms-pixel-badge.is-spec`（共享偏好，蓝）/ `.is-ready`（整机本机设置，绿）/ triage 紫（动作提示词模板）/ 中性（调试 / 诊断日志）当标题（`features/settings/PrefsSection.tsx:83`、`LocalSettingsCard.tsx`、`LogsSection.tsx`）+ 右侧「重新读取」/「刷新」26 | 宿主卡标题 14/600 文字；Badge 只做状态（§3 Card、§4） | 标题是彩色徽章；`all` 页三色徽章并排；三枚刷新按钮 | `color-not-decorative-only` `visual-hierarchy` | 标题改文字 13/600 `var(--orca-foreground)`；徽章只保留状态（如「未保存」）；`all` 页只留一枚刷新 | 令牌 | S | 否 |
| P-65 | 设置行靠 1 px 分隔线，标签 12 / 说明 11 | `settings.prefs--content--w320--light` | `.ms-pref-row` padding-top 8 + `border-top: 1px solid --ms-border`（`checks-settings.css:333`）；`.ms-pref-label` 12/600（`:350`）；`.ms-pref-hint` 11 `--ms-muted-fg`（`:356`）；`.ms-settings-desc` 12/1.55 muted（`base.css:470`） | 宿主：设置项之间靠留白 8 / 16，标签 13 / 500，不画线（§3 密度） | 每个设置项一条线 + 12 px 标签 + 11 px 说明；说明段落在 320 下占两行 | `visual-hierarchy` `font-scale` `whitespace-balance` | 去 `border-top`，行距 8 → 12；标签 12 → 13/500；说明 11 → 12 | 令牌 | S | 否 |
| P-66 | 语言分段控件撑满整行 | 同上 | `.ms-segmented-group.ms-pref-segment`（`PrefsSection.tsx:56`；`base.css:179–195`）：320 下两个按钮各占一半，28 高、padding 2、gap 2、r6、1 px 边 + `--ms-muted` 底；激活 600 + shadow-xs；`local` 的「核心动作模板 / 全部模板」同款随内容宽 | 宿主 Tabs segmented 随内容宽、trigger 14/500、激活白底无阴影（§3） | 同一个控件在两页一个撑满一个随内容；11 px；激活靠字重 + 阴影 | `nav-state-active` `consistent-behavior` | 分段改宿主 segmented 尺寸：随内容宽、padding 0 10、13/500、激活白底；与 P-63 同一套 | 控件同形 | S | 否 |
| P-67 | 整机设置卡：键值用描边 chip | `settings.local--content--w320--light` | 「调试开关: OFF」「采样率: 1」「工作区记录: 0」`.ms-pixel-chip` 22 描边 + 「模板覆盖: 0」warning 四元（`features/settings/LocalSettingsCard.tsx`；`base.css:431–445`）+ ghost「查看原始设置 JSON」 | 宿主：键值 = 标签 `--muted-foreground` / 值 `foreground` 两列文字 13 px；Badge 只做状态（§3、§4） | 四枚 chip 当键值对；值为 0 却用警告色 | `color-not-decorative-only` `data-density` | 改两列文字：键 12 `var(--orca-muted-foreground)`、值 13 `var(--orca-foreground)`；只有非零的覆盖计数用 warning Badge | 控件同形 | S | 否 |
| P-68 | 模板卡三行 + 两个描边按钮，320 下撑满 | `settings.local--content--w{320,460}--light` | `.ms-tpl-card` padding 8（窄 6）、r6、1 px `--ms-card-border`、gap 4（`checks-settings.css:431–503`）：标题 12/600 + meta mono 11 + 「默认」绿 chip；vars 11；动作两个 26 px outline（320 下第二个撑满）；卡 ≈118，gap 6；预览 `.ms-tpl-preview` max-height 160 overflow auto（卡内滚动） | 宿主两行项目 56、卡片之间 6；列表项动作 = ghost / icon（§3、§4） | 每张卡 = 宿主两行项目的 2 倍；两张卡按钮宽度不同；「默认」绿 chip 常驻；展开预览后在面板滚动里再套一层滚动 | `data-density` `primary-action` `nested-scroll` | 标题 13/600，meta 11 → 12 去 mono；动作改同行 ghost 文字按钮（查看文案 · 编辑覆盖）；「默认」改 neutral Badge 或 6 px 色点；预览展开撑开页面高度，不在卡内滚动 | 令牌（+ 控件同形） | M | 否 |
| P-69 | 诊断日志卡：卡内再套描边框 | `settings.logs--content--w320--light`、`w460--light` | 外卡 `.ms-pixel-card` + 内框 `.ms-logs-box` 1 px `--ms-border` r6 padding 8（`checks-settings.css:507`）放 chip 键值 + mono 路径；说明 4 行（320）/ 3 行（460+）；动作行：chip「详细诊断日志: 关」+ 黑主按钮「导出诊断日志包」+ outline「打开日志目录」+ ghost「清理历史日志」（`features/settings/LogsSection.tsx`；`.ms-btn.is-danger` 已有但未用，`:321`） | 宿主：卡内不再画框，分组用留白；代码路径等宽 + muted；主按钮每屏一个（§3、§4） | 两层边框；导出（主按钮）与清理（破坏性）同级并列；说明是长段落 | `elevation-consistent` `primary-action` `progressive-disclosure` | 去内框（留白 8 分组）；「导出」改 outline；「清理历史日志」改 `is-danger` 文字按钮放行末；说明折叠成一句 + 「详情」 | 令牌（+ 控件同形） | S | 否 |
| P-70 | 「全部」子页签 = 三张卡叠放、三枚刷新 | `settings.all--content--w320--light`、`w460--light` | 根 gap `--ms-space-10`（`checks-settings.css:1`）：共享偏好卡 → 整机设置卡 → 模板卡（含 12 张模板卡）→ 诊断日志卡在页面最底 | 宿主：设置面板按分区标题分组、一个滚动区（§3 间距、§5 Collapsible） | 三色徽章标题 + 三个刷新按钮 + 两套分段控件同屏；「全部」没有自己的信息架构，等于把三个页签串起来 | `visual-hierarchy` `whitespace-balance` `nav-state-active` | 结构候选 C9：「全部」改为三个分区标题（Collapsible）或删掉该页签。令牌层面：gap 10 → 6，三张卡去外框改分区标题 | 结构 | S–M | 是（C9） |
| P-71 | 加载态：内容照常渲染，只有按钮文字变 | `settings.prefs--loading--w320--light`、`w460--dark` | 「重新读取」→「同步中…」（`features/settings/useSettingsController.ts`）；表单值显示默认 / 上次值；无骨架 | 宿主 Skeleton / Spinner（§5）；`loading-states` `content-jumping` | 看不出哪些值还没同步 | `loading-states` `state-clarity` | 首次加载用骨架（标题行 + 两行）；刷新用按钮内 16 px Spinner | 控件同形 | S | 否 |
| P-72 | 错误态：失败 toast 是成功样式，页面无变化 | `settings.prefs--error--w320--light`、`w460--light` | 读偏好失败只 `flashToast(res.error.message)`（`features/settings/useSettingsController.ts:106,126,147`；保存失败 `:93` 同）→ `flashToast` 固定 `tone: 'success'`（`shell/AppShell.tsx:449–451`；`ToastBar.tsx:66` 默认也是 success）→ `.ms-toast.is-success` 左侧 3 px 绿边（`orca.css:900`），几秒后消失；页面照常显示默认值 | 宿主 Callout danger；`error-clarity` `error-recovery` | 失败提示 = 绿色成功样式 + 自动消失；用户会把保存失败当成功 | `error-clarity` `state-clarity` `color-not-only` | 修法在外壳：`flashToast` 增加 tone 参数，失败走 `tone: 'danger'`（持久 + 红边）；页面内读取失败渲染 Callout danger + 重试 | 控件同形 | S | 否（信得过 §11；跨页：P-37、`features/board/CreateTicketForm.tsx:115`、`TicketDetail.tsx:153`、`features/checks/index.tsx:403` 同源） |

## 8. 结构候选

只列方向与代价，不选。每处的「牵动」指各页发现表里的编号。

### C1 列表页顶部四行工具栏

- **现状**（`list--content--w320--light`、`w380--light`、`w460--light`）：搜索 26 → 分段 28 → 按钮行 26（两个「新建」+ 标签配色 + 更新）→ chip 轨 24（被切、无提示），容器 padding 8/10、行距 6；从页签到第一张票 156 px（y 64→220）。w600 收成三行。
- **方向 a**：工具栏收成两行（搜索 + 主按钮 / 分段 + chip 轨），次要动作（标签配色、更新、第二个新建）进「…」或 icon-only。代价：要决定哪个「新建」是主（P-04），chip 轨需要换行或「+N」披露（P-05），涉及 `BoardFilters.tsx` 的布局分支与窄屏短文案。
- **方向 b**：保留四行但去掉工具栏卡的外框与内边距，让它像宿主侧栏那样只是「搜索框 + 页签条」贴着列表。代价：小；但 156 px 仍是 156 px，首屏问题不解决。
- **方向 c**：工具栏整体折叠（Collapsible「筛选」），默认只露搜索 + 主按钮。代价：快筛与分段多一次点击；chip 轨、分段控件的可达性下降。
- **牵动**：P-01、P-02、P-03、P-04、P-05、P-11。

### C2 列表页底部状态胶囊

- **现状**（`list--content--w320--light`，`status-capsule--content` 裁片）：`.ms-pane-bar.is-bottom` 固定在底，四枚胶囊 chip 24 px / 11 px（可接 8 / 故障 1 / 诊断 1 / 环境 8/9）+「⟳ 更新」；同一组数字与第 4 行 chip 轨重复。
- **方向 a**：改成宿主状态栏文字项（24 px、12 px、无描边、`tone` 只给异常项上色），并把「更新」并进去。代价：小；胶囊 chip 样式作废。
- **方向 b**：删掉胶囊，数字只留在 chip 轨（或反过来删 chip 轨）。代价：要决定哪一处保留；与 WorkRoute 的计数卡（C6）用同一种表达。
- **方向 c**：胶囊改为 `statusBarItems`（宿主自己的状态栏），面板里不再画。代价：依赖宿主能力与版本；320 px 下宿主状态栏是否可见未核实。
- **牵动**：P-12、P-03（计数写法）、C6。

### C3 行 / 卡内的动作行（列表票卡、地图子票卡、WorkRoute 工单行）

- **现状**：列表票卡底部一行 28 px 按钮（`BoardList.tsx` 动作行，P-06）；地图子票卡底部一行按钮含主按钮（P-23）；WorkRoute 工单行第三行三个按钮含黑主按钮（P-31、P-34）。三处共用「每张卡 / 每行一个黑主按钮 + 两个描边 / ghost」的模板。
- **方向 a**：动作移到行尾 icon-only（hover / 常显两可），卡片只留标题 + 元信息 + 状态。代价：中；要定图标集（P-10）与可点区域（触控 24 px 最小）。
- **方向 b**：动作收进「…」（ui:components 没有 Menu，只能自绘或用 Callout 展开）。代价：中；多一次点击；无浮层组件可复用。
- **方向 c**：保留动作行但全部改 outline / ghost，只保留页面级一个主操作。代价：小；行高不减，密度问题（P-06 / P-31）只解决一半。
- **牵动**：P-06、P-23、P-31、P-34、P-47（技能行同一病根，已按令牌处理）。

### C4 地图 V2 工具栏两行 + 原生 select

- **现状**（`map--content--w320--light`）：第 1 行分段 28 + ghost 刷新 26；第 2 行原生 `<select>` 100 % 宽（系统外观）；到第一张卡 74 px。
- **方向 a**：两行合一（分段 + 刷新 icon-only），select 改宿主 Select 形（28 / 32）。代价：小到中；320 px 下分段 3 项 + select 同一行放不下，select 仍要第二行。
- **方向 b**：地图选择器从头卡标题处选（标题即选择器，点标题切换）。代价：中；交互变化，需要可发现性提示。
- **牵动**：P-17、P-20。

### C5 地图头卡（253 px、四个按钮、两行计数）

- **现状**（`map--content--w320--light`）：头卡 = 徽章行 + 动作行 4 个按钮 + 标题 + 描述 + 计数 chip 两行 + 进度 + 「同步详情」；= 3.3 张子票卡，工具栏 + 头卡占首屏 51 %。
- **方向 a**：动作行只留主操作「推进地图」，其余三个进「…」；计数 chip 一行（P-20）；「同步详情」保持折叠。代价：中；`MapHeader` 的动作分组要重排。
- **方向 b**：头卡降为「标题行 + 一行计数 + 进度」的摘要条（≈64 px），描述与动作进子票区上方的一行工具条。代价：中到 L；页面信息架构变化。
- **方向 c**：头卡改成 Collapsible，默认展开但滚动时收起（粘性摘要）。代价：L；需要滚动行为与粘性布局，宿主没有对应模式。
- **牵动**：P-18、P-19、P-20、P-25、P-27。

### C6 WorkRoute 票单的计数 pill 行 + 刷新（三行工具栏）

- **现状**（`workroute.tickets--content--w320--light`）：子页签 26 → 计数卡（五枚彩色 pill 22 + 第 2 行「刷新」26）→ 第一条工单在 123 px 处；底部状态胶囊又重复一组数字。
- **方向 a**：计数 pill 并入底部状态条（C2），工具栏只剩子页签 + 刷新 icon。代价：小到中；两页的计数表达要统一。
- **方向 b**：刷新改 icon-only 28 与 pill 同行。代价：小；pill 五枚在 320 px 下 ≈250 px，刚够。
- **方向 c**：计数 pill 改成分段控件（全部 4 / 待输入 1 / 运行中 1 / 已完成 2 / 陈旧 0）兼做筛选。代价：中；交互变化（现在 pill 不可点）。
- **牵动**：P-30、P-33、P-39、C2。

### C7 技能页头的两张提示卡

- **现状**（`skills--content--w320--light`）：安装条 24 + 通用建议卡 37 + 标题 + 图例 + 搜索 26 + 分段 28 = 第一行前 175 px。
- **方向 a**：两张提示卡合并为一条 24 px 可关闭的 Callout（或只在首次出现）。代价：小；安装入口的可达性下降。
- **方向 b**：提示卡移到配置页或技能阅读器内，技能页只剩搜索 + 分段。代价：小到中；「安装技能」的发现路径变化。
- **方向 c**：保留但降为一行（「27 个未安装 · 安装」文字链接）。代价：小。
- **牵动**：P-45、P-46。

### C8 环境检查：六张卡竖叠 + 引导卡在页首

- **现状**（`checks--content--w320--light`）：引导卡 42 → 后端卡 244 → 汇总卡 → 失败项卡 81 → 已通过组 → 宿主联动卡，间距 10；首屏只见两张半。
- **方向 a**：引导卡移到页末或并入配置页。代价：小；引导入口位置变化。
- **方向 b**：后端选择折叠为一行（当前后端 + chevron），点开才列四个。代价：中；「缺失」的后端默认不可见。
- **方向 c**：失败项列表 + 已通过组 + 进度合成一张卡（组内分隔），宿主联动卡降为两枚 ghost 按钮。代价：小；`CheckChainSection.tsx` 的分块要合并。
- **牵动**：P-53、P-54、P-55、P-56、P-57、P-59、P-62。

### C9 配置「全部」子页签

- **现状**（`settings.all--content--w320--light`）：三张卡（各自带彩色徽章标题 + 刷新）叠放，模板卡 12 张在中间，诊断日志卡在最底。
- **方向 a**：「全部」改为三个分区标题（Collapsible，默认全展开），只留一枚刷新。代价：小到中；三个子页签与「全部」的关系要定（子页签 = 滚动锚点）。
- **方向 b**：删掉「全部」页签，三个子页签就是全部。代价：小；少一个入口，但少一处重复。
- **方向 c**：保留现状，只统一徽章与刷新。代价：小；信息架构问题不动。
- **牵动**：P-63、P-64、P-70。

## 9. ui: "components" 能否搭出每页

宿主清单（宿主笔记 §5，1.4.246+，38 个）：Stack / Row / Text / Heading / Button / IconButton / Badge / Card / List / ListItem / Input / Switch / Select / Separator / Progress / Spinner / EmptyState / Link / Code / Textarea / Checkbox / RadioGroup / Slider / Field / Tabs / Tab / Collapsible / Toolbar / Grid / Table / Tree / Markdown / CodeView / Image / KeyValue / Callout / Skeleton / RelativeTime / Box。限制：只有语义 props、无 `className`；没有 Dialog / Menu / Popover / Tooltip / Toast / ScrollArea。

| 页 | 能否搭出 | 缺哪些 |
| --- | --- | --- |
| 列表 | 部分 | Toolbar + Input + Tabs + Button + Badge + Card + List + EmptyState + Skeleton + Callout 都有。缺：任意颜色的标签色点（Badge 只有 neutral / accent / success / warning / danger 五种 tone）；chip 轨的溢出菜单（无 Menu / Popover）；底部状态胶囊要用 `statusBarItems` 另走；虚线描边、「被切」这类样式本来就不该有。 |
| 地图 V2 | 部分 | 头卡 = Card + Badge + Progress + Button + Collapsible；子票卡 = Card + Callout；工具栏 = Toolbar + Tabs + Select。缺：「…」更多动作（无 Menu / Popover）；地图 / 规格的紫 / 蓝类型色（同上，Badge 无任意色）；阻塞提示的橙底块只能用 Callout warning。 |
| WorkRoute 票单 | 部分 | List / ListItem + Badge + Button + Collapsible + Callout + EmptyState + Skeleton + RelativeTime（「存活」时长）都有。缺：行内三个动作无处安放（无 Menu；IconButton 可用但要定图标）；错误 toast 无对应（Toast 不在清单，只能 Callout 或状态栏项）；陈旧分区的「清理记录」确认框（无 Dialog）。 |
| WorkRoute 编排台 | 部分 | 表单 = Field + Input + Textarea + Button + Grid；Gate / 确认停机 = Callout + Button。缺：「确认停机」是 role=alertdialog 的内嵌对话框，宿主无 Dialog，只能退成 Callout danger + 两个按钮；Worker 卡的四个动作同上。 |
| 技能 | 部分 | List / ListItem + Badge + Input + Tabs + EmptyState + Callout + Skeleton；阅读器 = Markdown / CodeView + Collapsible（目录）。缺：核心 / 常用 / 备用的分类色点（Badge 无任意色；用文字标签替代可行）；安装条 / 通用建议提示卡只能用 Callout；无浮层承载「运行」的分段菜单（SplitDispatchButton 现为自绘）。 |
| 环境检查 | 部分 | Card + Badge + Button + Progress + Collapsible + Callout + Skeleton；后端列表 = List / ListItem。缺：「让智能体协助修复」的流程入口只能用 Button；引导卡的「重新打开新手引导」要自定；进度条颜色只能 `--primary`（现在按状态变色）。 |
| 配置（四子页签） | 部分 | Field + Input + Switch（调试开关）+ Select + Textarea + Checkbox + Tabs + Collapsible + Card + Code + KeyValue 都有。缺：模板预览的卡内滚动（无 ScrollArea；只能撑开页面）；「清理历史日志」的确认（无 Dialog）；任意色的徽章标题（本就不该有）。 |

结论：没有一页「不能」；缺的主要是浮层类（Menu / Popover / Dialog / Tooltip / Toast）和任意色，而这两类恰好是本笔记建议去掉的东西。走 `ui: "components"` 重写的代价不在控件，而在 P-01 / C3 / C5 / C7 / C8 这些结构候选。

## 10. 推迟清单候选（不属于贴合）

- 导航：六个顶级页签在 320 px 下已满，配置再加四个子页签；「全部」页签与三个子页签重复（P-70 的信息架构面）。
- 导航：编排台空态教用户「去地图 V2 点击编排此图」——跨页跳转没有直达按钮（P-41 的流程面）。
- 流程：环境检查页首的「新手引导 (2/4)」入口属于引导流程，不属于检查（P-54 的流程面）。
- 流程：「让智能体协助修复」「修复此项」「导出诊断日志包」之间的关系没有说明（谁先谁后、是否等价）。
- 流程：模板卡的「编辑覆盖」在卡内展开编辑器，没有保存 / 放弃的确认与离开提示。
- 数据密度：配置 `local` 页 12 / 27 张模板卡平铺（每张 ≈118 px）；`all` 页把三段全部串起来。
- 数据密度：WorkRoute 工单行同时显示「存活 / 终端状态 / 工单号 / 会话标题」，meta 行两种灰。
- 数据密度：列表底部状态胶囊与 chip 轨重复同一组数字；WorkRoute 计数卡与底部胶囊重复（C2 / C6 的数据面）。
- 界面用语：错误串直接显示内部 API 名（`deck.skills.list`、`deck.checks.list`、`deck.prefs.get`、`agents.list`）。
- 界面用语：中文界面下的英文横幅「Orchestration service is unavailable」。
- 界面用语：「存活」「仅 worktree」「显式绑定」「宿主联动」等内部词；计数写成括号「(2/4)」「12/27」。
- 界面用语：字符当图标（「▶ 运行」「▶ 已通过 8 项」「⟳ 更新」「!」）——换成图标后文案也要定（P-10 的文案面）。
- 无障碍：状态只靠颜色区分的多处（P-07、P-32、P-46、P-56）在改法里已并入贴合；单独的无障碍审计不在本票。

## 11. 信得过类（会让人误判结果的问题）

- **P-72 失败 toast 是成功样式（最严重，跨页）**：`flashToast`（`shell/AppShell.tsx:449–451`）固定 `tone: 'success'`，`ToastBar.tsx:66` 默认也是 success，于是 `.ms-toast.is-success` 左侧 3 px 绿边（`orca.css:900`）且不持久。截图 `settings.prefs--error--w460--light` 里「插件后台不可用：simulated worker failure: deck.prefs.get」就是绿色 toast。同源调用：`features/settings/useSettingsController.ts:93,106,126,147,168,185,199,221`（保存失败、调试开关失败、导出失败、打开目录失败、清理失败全是绿 toast）、`features/board/CreateTicketForm.tsx:115`、`TicketDetail.tsx:153`、`TicketComments.tsx:96`、`LabelColorsDrawer.tsx:110`、`features/checks/index.tsx:403`、`features/workroute/index.tsx:81,146,149,151,153,157,180,182,186`。用户会把「保存失败」当成功。
- **P-37 WorkRoute 错误 = 空态文案 + 绿 toast**：读取失败后页面渲染「当前工作区暂无 WorkRoute 在办记录」（`WorkRouteView.tsx:629–634`），没有任何页面内的错误块。
- **P-14 列表错误长得像空态**：`.ms-error-card` 是中性卡（`base.css:459–467`，全库没有 danger 样式），下面的列表体套空态文案「没有匹配的工单」（`features/board/index.tsx:187`）。
- **P-27 地图错误用 muted 灰字**：读取失败的文字是 `--ms-muted-fg`，和说明文字同色；重试是描边按钮。
- **P-52 技能错误 = 中性卡 + 旧列表照常渲染**：错误期间「▶ 运行」仍可点，看不出列表是旧的。
- **P-61 环境检查错误 = 「等待探测 —」+ 诊断 0**：后端列表的「缺失」红 chip 是旧数据，底部胶囊显示 0 项，像「还没开始」而不是「读取失败」。
- **静默降级（同一条线的其他面）**：P-49 未安装技能整行 78 % 透明 + 虚线，看起来像禁用但「运行」照常可点；P-39 离线态下所有 pill 仍是绿色「已完成」，只有 11 px 的琥珀横幅提示；P-71 配置加载中显示默认值，没有任何「未同步」标记；P-22 已关闭子票卡靠 opacity 表达，与禁用态同形。
- **底部状态胶囊**（外壳票范围，只记一句）：环境检查 8 / 9 通过且一项缺失时，胶囊里「环境 8/9」仍是绿色成功 chip（`checks--content--w320--light` y 734–756）。

## 12. 明暗主题差异（只列不一样的地方）

- 主按钮：亮色 = `--orca-primary` `#171717` 底 + `#fafafa` 字；暗色 = `#e5e5e5` 底 + `#171717` 字（`orca.css:67–69` 桥接）。暗色下主按钮是整屏最亮的块（`skills--content--w320--dark` 的「▶ 运行」、`checks--content--w320--dark` 的「修复此项」），比亮色下更抢眼；P-34 / P-58 的「主按钮过多」在暗色下更严重。
- 分段控件激活态：`.ms-seg-btn.is-active` 靠 600 字重 + `--ms-shadow-xs`；暗色下 `--ms-shadow-xs: none`（`tokens.css:153`），激活项只剩底色差（`#0a0a0a` 对 `#262626`），亮色下是 `#ffffff` 对 `#f5f5f5`。两边对比度相近，但暗色少了那一层阴影。
- 虚线描边（P-36 WorkRoute 空态、P-49 未安装技能行）：亮色 `--ms-card-border` ≈ `#e5e5e5` 可见；暗色 `--orca-border` = `#ffffff12`（7 % 白）再虚线，几乎看不见——暗色下未安装技能行像没有边框，与「禁用占位」的读法相反。
- 语义填充：`--ms-danger-bg` / `--ms-warning-bg` 亮色是淡色底（失败项卡 `#f9ede9`），暗色是 `#1a1413` 这类近黑底；整卡红底（P-58）在暗色下不再是最醒目的色块，反而是黑主按钮。
- 彩色描边的亮度：`--ms-spec-border` 亮色读数 `#7a85e8`、暗色 `#5467bb`（ICC 换算前）；暗色下蓝 / 紫描边比亮色暗，和灰边的差别缩小，P-19 / P-22 的「靠描边色分层」在暗色下更弱。
- 卡片描边：亮色 `#e5e5e5` 实线可见；暗色 `#ffffff12`，卡片之间靠底色差（`#171717` 对 `#0a0a0a`），P-53 / P-65 的「卡叠卡 + 分隔线」在暗色下线更淡、但层次更靠底色。
- 其余（徽章三处上色、字阶、高度、间距、空 / 加载态布局）两个主题一致，不另列。

## 13. 发现索引

只收各页发现表里的行，编号一致；「一句话差异」「改法」为截短，全文见各页表。类别：信得过 = 末列标「信得过」；结构候选 = 末列标「是」；其余为贴合。

| 编号 | 页 | 对象 | 一句话差异 | 改法 | 尺度 | 大小 | 类别 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P-01 | 列表 | 页内工具栏行数 | 四行控件占 760 px 视口的 21% | 结构候选 C1 | 结构 | M | 结构候选 |
| P-02 | 列表 | 工具栏四行的高度档位 | 四种高度叠在一个容器里，左右基线对不齐 | `.ms-path-input` 与 `.ms-btn` 26 → 28 px | 控件同形 | S | 贴合 |
| P-03 | 列表 | 分段控件的计数写法 | 括号计数是另一种语汇 | 计数改宿主 Badge 形（12 px/500，胶囊，`var(--orca-secondary)` 底） | 控件同形 | S | 贴合 |
| P-04 | 列表 | 按钮行两个「新建」 | 两个同文按钮只靠颜色分主次 | 次要动作改 `is-ghost`（透明底、hover `var(--orca-accent)`） | 控件同形 | S | 贴合 |
| P-05 | 列表 | chip 轨被切、无提示 | 被切的 chip 没有任何「还有更多」的线索 | 允许换行（`flex-wrap: wrap`）或收成「+N」披露 | 控件同形 | S–M | 贴合 |
| P-06 | 列表 | 票卡高度与内边距 | 一张票 = 宿主两个两行项目 | padding 10/12 → 6 / 8 px，行距 6 → 4 px（令牌层） | 令牌（+ 结构） | S（令牌）/ M（结构） | 结构候选 |
| P-07 | 列表 | 票卡的状态与类型用色 | 同一张卡蓝 + 绿 + 紫 / 橙三色 | 类型徽章改中性 Badge（`var(--orca-secondary)` 底、`var(--orca-foreground)` 字） | 令牌 | S | 贴合 |
| P-08 | 列表 | 字重层级 | 卡片里四处 600 与标题同级，层级只能靠颜色拉 | 徽章 / chip / 分段激活 / 计数 600 → 500 | 令牌 | S | 贴合 |
| P-09 | 列表 | 等宽字体用在非代码文本上 | 等宽 + 11 px 让次要信息像代码 | `.ms-pixel-num` / `.ms-pixel-chip` 改 `var(--orca-font-sans)` 12 px | 令牌 | S | 贴合 |
| P-10 | 列表 | 字符当图标 | 字符图标与宿主线性图标不是一套 | 换 Lucide 16 px（play / chevron-down / message-circle / refresh-cw）或去掉 | 控件同形 | S | 贴合 |
| P-11 | 列表 | 卡片间距与页边距 | 8 / 10 / 16 对 6 / 6 / 8：整体松一档 | 8 → 6、10 → 6、16 → 6 | 令牌 | S | 贴合 |
| P-12 | 列表 | 底部状态胶囊 | 同一组数字一屏出现两次 | 结构候选 C2 | 结构 | M | 结构候选 |
| P-13 | 列表 | 空态 | 说明 + 动作齐全（`empty-states` 的要求满足） | 去卡片描边 | 控件同形 | S | 贴合 |
| P-14 | 列表 | 错误态长得像空态 | 读失败被画成「没有票」，还给了一个「新建」按钮 | 错误卡改宿主 Callout danger（左 2 px `var(--orca-destructive)`、文字同色） | 控件同形 | M | 信得过 |
| P-15 | 列表 | 加载态 | 纯文字卡与票卡形状不同，加载完成时整页跳动 | 换成 3 张骨架卡（宿主 Skeleton，高度 = 改后的票卡高） | 控件同形 | S | 贴合 |
| P-16 | 列表 | 页内字号整体小一到两档 | Deck 把宿主「11 = 组标题」当成了「所有辅助文字」 | 徽章 / chip / 分段 / 胶囊 11 → 12 px | 令牌 | S | 贴合 |
| P-17 | 地图 V2 | 页内工具栏两行、原生 select | 两行 | 原生 select 改宿主 Select 形：高 28（工具条档）或 32、r8、1 px `var(--orca-input)`、右端 1… | 控件同形 | S–M | 贴合 |
| P-18 | 地图 V2 | 地图头卡高度 | 头卡 = 3.3 张子票卡 | 头卡里：动作行只留主操作「推进地图」，其余三个进「…」（C5） | 结构（+ 令牌） | M | 结构候选 |
| P-19 | 地图 V2 | 头卡用色（紫描边 + 左色条 + 紫徽章 + 紫进度） | 一张卡上四个紫色元素（描边、色条、徽章、进度条） | 四边描边改 `var(--orca-border)` | 令牌 | S | 贴合 |
| P-20 | 地图 V2 | 计数的表达 | 五枚带描边的 chip 占两行 | 改宿主 Badge 形（`var(--orca-secondary)` 底、12/500、胶囊、无描边），一行放下（5 × ≈44 px <… | 控件同形 | S | 贴合 |
| P-21 | 地图 V2 | 子票卡的阻塞提示长得像输入框 | 一个可点的整行描边框，形状就是输入框 | 改 Callout warning 形：无外框，左侧 2 px `var(--orca-warning)` 色条（或 12 px 警示图标）… | 控件同形 | S | 贴合 |
| P-22 | 地图 V2 | 子票卡的边框状态与透明度 | 四种边框状态（绿 / 橙 / 灰 / 高亮环）+ 两种底色 | 边框统一 `var(--orca-border)` | 令牌 | S | 贴合 |
| P-23 | 地图 V2 | 每张子票卡一行的主按钮 | 一屏三张子票 + 头卡 = 四个黑主按钮 | 子票卡的主按钮改 outline（`var(--orca-border)` 描边、无底）或收进「…」 | 控件同形（+ 结构 C3） | S | 结构候选 |
| P-24 | 地图 V2 | ≥600 px 两列网格 | 两列后每卡 280 px，标题 + 阻塞提示更容易截断 | 保持两列 | 令牌 | S | 贴合 |
| P-25 | 地图 V2 | 页内字阶没有一级标题 | 页内没有 18 px 一级标题 | 头卡标题 → 16/600（宿主 16/24 档） | 令牌 | S | 贴合 |
| P-26 | 地图 V2 | 空态 | 没有标题、没有动作 | 加 14/600 标题「没有进行中的地图」+ 主按钮「新建地图」 | 控件同形 | S | 贴合 |
| P-27 | 地图 V2 | 错误态（读取失败） | 错误文字是「次要文字灰」，与下面的「本图 3 张子票」摘要同色同字号 | 错误文字改 `var(--orca-destructive)` 12 px | 控件同形 | S | 信得过 |
| P-28 | 地图 V2 | 加载态 | 一张文字卡换成一屏头卡 + 子票卡，加载完成时整页跳动 | 骨架：头卡一块 + 子票两块（高度 = 改后的卡高） | 控件同形 | S | 贴合 |
| P-29 | WorkRoute 票单 | 子页签的激活样式 | 激活项是黑实心——宿主里黑实心 = 主按钮 | 改宿主 segmented 形：容器 `var(--orca-secondary)` 底、r8、padding 3 | 控件同形 | S | 贴合 |
| P-30 | WorkRoute 票单 | 页内工具栏在 320–380 px 下三行 | 计数 pill 与底部状态胶囊（可接 8 / 故障 1 …）是同类信息却分两处 | 结构候选 C6 | 结构 | S–M | 结构候选 |
| P-31 | WorkRoute 票单 | 工单行高 | 一条工单 = 宿主 1.7 个两行项目 | 动作行移出（C3） | 令牌（+ 结构） | S | 结构候选 |
| P-32 | WorkRoute 票单 | 工单行左侧色条 | 色条是行里最醒目的元素，四种颜色并排 | 去掉 3 px 色条 | 令牌 | S | 贴合 |
| P-33 | WorkRoute 票单 | 状态 pill 三处上色 | 每枚 pill 描边 + 底 + 字三处上色 | 改宿主 Badge：去描边，底用 tone 的淡色（或 `var(--orca-secondary)`），字 12/500 | 控件同形 | S | 贴合 |
| P-34 | WorkRoute 票单 | 每条工单一个黑主按钮 | 一屏四条工单 = 四个黑主按钮，再加黑底的激活子页签 | 行内主按钮改 outline（`var(--orca-border)` 描边、无底） | 控件同形（+ 结构 C3） | S | 结构候选 |
| P-35 | WorkRoute 票单 | meta 行的两种灰与「存活」标签 | 11 px 两种灰并排 | 11 → 12 px | 令牌 | S | 贴合 |
| P-36 | WorkRoute 票单 | 空态 | 无标题、无动作 | 去虚线（无框或 `var(--orca-border)` 实线） | 控件同形 | S | 贴合 |
| P-37 | WorkRoute 票单 | 错误态 = 空态文案 + 一条会消失的 toast | 失败被画成「没有在办记录」 | 页面内渲染 Callout danger「读取失败」+「重试」 | 控件同形 | S | 信得过 |
| P-38 | WorkRoute 票单 | 加载态 | 文字卡与工单行形状不同，加载完整页跳 | 三条骨架行（高 = 改后的行高） | 控件同形 | S | 贴合 |
| P-39 | WorkRoute 票单 | 离线 / 陈旧横幅 | 11 px 三行 | 改 Callout warning（左 2 px `var(--orca-warning)`、12 px、无描边无底） | 控件同形 | S | 贴合 |
| P-40 | WorkRoute 票单 | 陈旧分区的折叠开关 | 看不出能点，也不知道展开态 | 改宿主 Collapsible 标题行：12/500 + 16 px chevron | 控件同形 | S | 贴合 |
| P-41 | WorkRoute 编排台 | 编排台空态 | 横幅英文 | 横幅改 Callout warning 中文「编排服务不可用」 | 控件同形 | S | 贴合 |
| P-42 | WorkRoute 编排台 | 编排台加载态 | 同 P-38 | 骨架（Run 卡 1 + Worker 卡 2） | 控件同形 | S | 贴合 |
| P-43 | WorkRoute 编排台 | 内容态：三种「需要人」的卡都是橙底 + 黑主按钮 | Gate / confirm / Worker 三种卡都用「橙底橙边 + 黑主按钮」 | Gate 与 confirm 改宿主 Callout warning（左色条、无填充底） | 控件同形 | M | 贴合 |
| P-44 | WorkRoute 编排台 | 表单卡描边比别处深一档 | 同一页两种描边深度：表单卡边框 = 控件边框，与输入框同形 | 表单卡描边改 `var(--orca-border)` | 令牌 | S | 贴合 |
| P-45 | 技能 | 页头五块，第一行前 175 px | 五块里两块是提示卡（安装条、通用建议），每次打开都占 60 px | 结构候选 C7：两张提示卡合并为一条 24 px 可关闭的 Callout，或移到配置页 | 结构 | S–M | 结构候选 |
| P-46 | 技能 | 图例与行内点用颜色 + 形状编码分类 | 橙（警告色）被用作「核心」 | 点改 6 px 圆 | 令牌 | S | 贴合 |
| P-47 | 技能 | 技能行高与三行结构 | 320 px 下 1.6 倍宿主两行项目 | 320 px 下也把「详情」「运行」放到名行右侧（名 12 → 13、描述 1 行省略） | 令牌（+ 控件同形） | S | 贴合 |
| P-48 | 技能 | 技能名用等宽字体 | 列表主文字是等宽，宿主列表没有这种做法 | 名改 `var(--orca-font-sans)` 13/600 | 令牌 | S | 贴合 |
| P-49 | 技能 | 未安装 = 虚线描边 + 78 % 透明 | 27 行里多数是未安装 → 页面主体像禁用占位，实线反而是少数 | 去虚线：描边统一 `var(--orca-border)` 实线 | 令牌 | S | 贴合 |
| P-50 | 技能 | 状态徽章三色四元 | 同 P-33：描边 + 底 + 字三处上色 | 同 P-33：去描边、淡底、12/500 | 控件同形 | S | 贴合 |
| P-51 | 技能 | 空态（筛选无匹配） | 无标题无图标 | 加 14/600 标题 + 16 px 图标 | 控件同形 | S | 贴合 |
| P-52 | 技能 | 错误态：中性错误卡 + 下方照常渲染列表 | 错误卡没有 danger 色 | 错误卡改 Callout danger | 控件同形 | S | 信得过 |
| P-53 | 环境检查 | 六张卡竖叠，间距 10 | 10 px 间距 + 每块描边 = 靠边框分层级 | 根 gap 10 → 6 | 令牌（+ 结构） | S | 结构候选 |
| P-54 | 环境检查 | 引导卡常驻页首 | 每次打开环境检查先看到与任务无关的引导卡 | 结构候选 C8：引导卡移到页末或并入配置页 | 结构 | S | 结构候选 |
| P-55 | 环境检查 | 后端卡头的三枚彩色徽章当标题 | 徽章被当标题和标签：蓝 = 标题、绿 = 当前值、再一枚中性 chip，占两行 | 标题改文字「后端」13/600 | 令牌 | S | 贴合 |
| P-56 | 环境检查 | 后端行：按钮当列表项，三重信号 | 一行里透明度、描边色、芯片三种信号叠加 | 改宿主列表项：无描边，选中 = `var(--orca-accent)` 填充 r8 | 控件同形 | S | 贴合 |
| P-57 | 环境检查 | 汇总行三控件 + 红色进度条 | 汇总行一个黑主按钮，下面失败项卡又有一个「修复此项」→ 相距约 60 px 两个主按钮 | 「让智能体协助修复」改 outline | 控件同形 | S | 贴合 |
| P-58 | 环境检查 | 失败项整卡红底 + 全宽黑按钮 | 整卡红底是本页最大色块 | 改 Callout danger：左 2 px `var(--orca-destructive)` 色条、无底色无边框 | 控件同形 | S | 贴合 |
| P-59 | 环境检查 | 「已通过 8 项」折叠组 | 绿字 + 文字三角 | 改 Collapsible 标题行：12/500 `var(--orca-foreground)`「已通过 8 项」+ 16 px chev… | 控件同形 | S | 贴合 |
| P-60 | 环境检查 | 加载态 | 内容区只有一行字 | 骨架：汇总行 + 两张步骤卡（高 = 改后的卡高） | 控件同形 | S | 贴合 |
| P-61 | 环境检查 | 错误态：中性卡 + 红字，别处照旧 | 失败被画成「等待探测」+ 0 项 | 改 Callout danger + 「重试」 | 控件同形 | S | 信得过 |
| P-62 | 环境检查 | 宿主联动卡 | 标题 12 px 且含括号英文 | 标题 13/600 | 令牌 | S | 贴合 |
| P-63 | 配置 | 配置子页签 = 文字 + 下划线 | 形制相反（文字 + 下划线 vs 灰底 + 白块） | 改宿主 segmented（同 P-29 的尺寸：容器 `var(--orca-secondary)` r8 padding 3，trigg… | 控件同形 | S | 贴合 |
| P-64 | 配置 | 卡片标题 = 彩色徽章 + 每卡一枚刷新 | 标题是彩色徽章 | 标题改文字 13/600 `var(--orca-foreground)` | 令牌 | S | 贴合 |
| P-65 | 配置 | 设置行靠 1 px 分隔线，标签 12 / 说明 11 | 每个设置项一条线 + 12 px 标签 + 11 px 说明 | 去 `border-top`，行距 8 → 12 | 令牌 | S | 贴合 |
| P-66 | 配置 | 语言分段控件撑满整行 | 同一个控件在两页一个撑满一个随内容 | 分段改宿主 segmented 尺寸：随内容宽、padding 0 10、13/500、激活白底 | 控件同形 | S | 贴合 |
| P-67 | 配置 | 整机设置卡：键值用描边 chip | 四枚 chip 当键值对 | 改两列文字：键 12 `var(--orca-muted-foreground)`、值 13 `var(--orca-foreground)… | 控件同形 | S | 贴合 |
| P-68 | 配置 | 模板卡三行 + 两个描边按钮，320 下撑满 | 每张卡 = 宿主两行项目的 2 倍 | 标题 13/600，meta 11 → 12 去 mono | 令牌（+ 控件同形） | M | 贴合 |
| P-69 | 配置 | 诊断日志卡：卡内再套描边框 | 两层边框 | 去内框（留白 8 分组） | 令牌（+ 控件同形） | S | 贴合 |
| P-70 | 配置 | 「全部」子页签 = 三张卡叠放、三枚刷新 | 三色徽章标题 + 三个刷新按钮 + 两套分段控件同屏 | 结构候选 C9：「全部」改为三个分区标题（Collapsible）或删掉该页签 | 结构 | S–M | 结构候选 |
| P-71 | 配置 | 加载态：内容照常渲染，只有按钮文字变 | 看不出哪些值还没同步 | 首次加载用骨架（标题行 + 两行） | 控件同形 | S | 贴合 |
| P-72 | 配置 | 错误态：失败 toast 是成功样式，页面无变化 | 失败提示 = 绿色成功样式 + 自动消失 | 修法在外壳：`flashToast` 增加 tone 参数，失败走 `tone: 'danger'`（持久 + 红边） | 控件同形 | S | 信得过 |
