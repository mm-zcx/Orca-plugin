# #46 粗样证据笔记：Deck 面板「贴合 Orca」 wave 之后的模样

> **协调者修订（2026-12-19）**：以下内容已过时，以票的结论评论为准——
> 1. `c12` 原先没有套上 C2（`variant.js` 用 `includes('c2')` 判断，`c12` 不命中），现已修好并整套重跑。
> 2. C1 的「标签配色」原先掉到标签行下面单独一行，现已钉在标签行右端。
> 3. C2 不再把计数挂到页签：宿主状态栏已有这四个数，挂上后 380 px 下「配置」被挤出可视区。
> 4. 卡片左侧的 3 px 类型色条已去掉；卡片和行里的拆分钮改成描边次按钮，高 28。
> 5. 顶栏总高已改为 36，工作区选择 32。
> 6. 分段控件已改为宿主尺寸：容器 28、段 22。
> 7. §9 的六个问题都有了结论，见票的结论评论「看图后定的六件事」。


> 粗样 = 真实面板 + 覆盖样式 + 少量脚本 DOM 改动，和基线走同一套截图 harness（同一渲染器、同一假宿主、同一数据目录、同一 2× 截图），不是手绘 mock。本文是票据证据，决定仍然以 #40 的裁决为准。

## 1. 一句话

把裁决（#40 第二节令牌规则、第三节三处结构改动）写成一份 759 行的 `fit.css`（按 W 编号分块，每块注明关闭的发现编号和宿主取值）和一份 172 行的 `variant.js`（C1 / C2 / S-39 的 DOM 改动），在 320 / 380 / 460 / 600 × 亮 / 暗 共 94 格上渲染，并和基线、宿主裁片并排成图。**列表页和编排台在 380 / 460 / 600 已经读起来像 Orca 自带的一页；320 顶栏装下了，但卡片元信息行会折行。**

## 2. 每个 variant 改了什么

| variant | 内容 | 实现位置 |
|---|---|---|
| `v1` | 令牌 + 控件改形，结构不变。顶栏六件套（选择 32/r8/shadow-xs，跟随 → 中性 + 6px 主色点，引导胶囊 26 + 4 段进度小条，同步徽标透明边，刷新 / 快捷技能 / 偏好 → 28px 无框 Lucide 图标钮），页签行凹槽胶囊 + 中性计数 Badge，按钮族 28 / 32 r8 透明 hover accent，输入 32 r8 px12 1px `--orca-input` + shadow-xs，分段控件 r10 凹槽，chip / 徽标改宿主 Badge（彩色只剩 6px 点），卡片 r14 + 半透明边 + shadow-sm，等宽字体退出正文，标题 14/600，焦点环 3px，菜单 / 浮层 r12 + 1px `--orca-border`，toast / 宿主通知 r14 + 宿主通知阴影，暗色链接 `#4493f8`、面板底色 `--orca-card` | `fit.css`（+ `variant.js` 里的基础步：引导胶囊「1/4」→ 4 段小条，这是文字节点，CSS 做不到） |
| `c1` | C1：工具栏四行 → 三行。按钮行整行去掉，「更新」不再重复（顶栏有刷新），「标签配色」变成标签 chip 行末的图标钮，两个「新建…」合成搜索行右端的一颗拆分钮（静态） | `variant.js` `applyC1()`；原节点只加 `data-mpd-hidden`，新节点带 `data-mpd-proto` |
| `c2` | C2：底部状态胶囊去掉，计数挂到页签（环境检查 `8/9`，列表 = 可接数），刷新留在顶栏 | `variant.js` `applyC2()`；复用 `.ms-tab-count` |
| `c12` | C1 + C2 同时 | 两者 |
| S-39（自动） | 外壳 < 360px 时「引导」「快捷技能」收进「···」图标钮，菜单复用 Quick Dispatch 菜单标记（标题 + 副文字，回退态副文字 warning 色）。每张 320 图自动应用，另拍菜单打开 | `variant.js` `applyS39()` |

## 3. `fit.css` 关闭了哪些发现，哪些没有

**关闭（量测到达宿主值，见 `measure/before-after.md`）**：W-01（S-01、P-22、P-44 边框色）、W-02（S-02、P-08、P-16 字号字重）、W-03（S-06、S-12、S-14、S-27 圆角）、W-04（P-06、P-11 间距）、W-05（S-03 动效、S-27 / S-29 阴影档）、W-06（S-04 暗底色、S-36 链接色）、W-07（P-09、P-48、P-68 等宽退出）、W-08（S-15 焦点环）、W-09（S-05、S-07、S-08、S-09、S-10、S-11 顶栏六件套）、W-11（S-12、S-13、S-22 页签行）、W-12（S-06、S-18、S-19、S-20、S-21 按钮族）、W-13（S-14、S-16、S-17 输入与分段）、W-14（S-23、S-24、S-25、S-26 chip 与徽标）、W-15（S-27、S-28 卡片与容器）、W-17 的边框和圆角部分（S-32、S-33 菜单 / 偏好浮层）。另外 P-10（拆分钮里的「▶」字形 → Lucide play）用 mask 关掉。

**只做了一半 / 没达到**（量测表里带 ⚠ 的行）：

- 顶栏高 41px，宿主头部 36：工作区选择按 Select sm 做 32 高，再加 4/4 内边距。要 36 只能把选择器降到工具条档 28，或内边距 2。
- 页签计数 16px / 10px，宿主 Badge ≈22 / 12：故意做小的（页签行 36 高里塞 22 的徽标会把页签撑到 30+），需要裁决。
- 分段控件项 26，宿主 segmented 28；工具栏主按钮「+ 新建需求」28，§六.2 说默认 32；拆分钮主体 30。三处都是「工具条档 vs 默认档」的取舍，现在统一按 28 / 30 走，没有按 32。
- 菜单 / 浮层阴影仍是面板自己的 `0 6px 18px`，没有换成宿主 `--shadow-floating`（`0 10px 24px #0000002e`）。
- 暗色输入框底色 #171717（宿主透明 / `input/30`），暗色卡片边框只有 3.5% 白，几乎看不见。

**结构类，不在 CSS 里**：W-10 / S-39、W-18 / S-38 / P-12、C1 → `variant.js`；S-34 Confirm Dispatch 整页子视图、S-35 QuickSkillFloat 整页、S-37 Onboarding Card：没动。W-16 的横幅 / 行内错误（S-31）只改了边框和圆角，环境检查页的红色「工作区未初始化」卡还是旧的 destructive 四元组。W-19 状态栏取值、W-26 flashToast 语气、W-27 错误态与空态分开、W-28 成功条与宿主警告：本票不涉及。

**Bonus 页（map / skills / checks / settings.prefs / workroute.tickets）只套了 `fit.css`，没有逐条对 P-17…P-71 做改形。** W-21…W-25 仍开放。

## 4. 覆盖层做不到的，以及为什么

- 所有结构改动（去一行、拆分钮、菜单、计数上页签）：React 持有的节点不能在 CSS 里移动，只能在渲染后用脚本隐藏 / 追加静态节点，拆分钮的菜单是死的（静态 caret）。
- 引导胶囊的「1/4」是一个文本节点，4 段小条只能用脚本替换。
- 「标签配色」图标钮在 C1 下不能放进 chip 轨道：轨道是 `overflow-x: auto` 的横滑容器，380 px 下会滚出视野，所以放在轨道外侧同行（`rail.after()`）。
- 「更新」在 < 460px 变成刷新图标是本票加的窄容器策略（S-06 原文是文字 ghost 钮）：六件套按 28px 改形后 380 装不下，宿主窄工具栏的做法就是只留图标。
- 编排台内容态：harness 核心没有 IPC，`deck.orchestration.snapshot` 永远报不可用，所以**内容态是在 harness 层 mock 的**（`prototype-shots.mjs` 里的 `MOCK_SOURCE` 包住 `window.orca.plugin.request`，只替身 snapshot / workerRead / workerStop / workerRelease / steer 五个路由），组件、样式、数据流都是真的，数据是样本：2 个 run（1 进行中含 1 失败 + 1 待人工 gate，1 已完）、3 个 worker（2 CLI running、1 领队 Chat waiting）、1 个待决 gate 三个选项。没有用静态回退页。

## 5. 数字

- 格：94 格全部 `shot`，0 `not-done`。列表 v1 32 + 菜单 2 + 原底色对照 2；c1 / c2 / c12 各 8；编排台 8；in-Orca 粘贴源（630×1020 视口）10；bonus 40。
- 对比图 104 张 PNG + `index.md`：三联图 92（列表 42 = 矩阵 34 + 630 px 真机宽度 8，编排台 10 = 矩阵 8 + 630 px 2，bonus 40），暗底色对照 2，in-Orca 示意 10。630 px 是真机里面板区的实际宽度，所以粘贴源也顺带出了三联图。
- 运行：15 次 harness 运行共 309 s；整条 36 格列表矩阵 80 s；bonus 40 格 91 s。每张截图都走了一次预热重试（harness 已知行为）。
- 文件行数：`fit.css` 759、`variant.js` 172、`prototype-shots.mjs` 384、`compare.py` 269、`measure-controls.mjs` 287。

## 6. 复现

```bash
cd /tmp/orca-deck-ui/prototype/repo                                   # 分支 prototype-shots
export MPD_BASELINE_DIR=/tmp/orca-deck-ui/prototype
node packages/mattpocock-deck/tests/prototype-shots.mjs --only list--                 # 36 格
node packages/mattpocock-deck/tests/prototype-shots.mjs --only console                # 8 格（含 mock）
node packages/mattpocock-deck/tests/prototype-shots.mjs --bonus --only map,skills,checks,settings.prefs,workroute.tickets
node packages/mattpocock-deck/tests/prototype-shots.mjs --only console,list--v1,list--c1,list--c2,list--c12 --widths 630 --height 1020
node packages/mattpocock-deck/tests/prototype-shots.mjs --only list--v1 --widths 380 --themes light --probe /tmp/orca-deck-ui/prototype/measure/probe.json   # 任意选择器的计算样式
cd /tmp/orca-deck-ui/prototype
python3 compare.py triptych --all && python3 compare.py darkbg && python3 compare.py inorca --all && python3 compare.py index
node measure-controls.mjs                                             # → measure/after.json
```

单格 7 s；改 `fit.css` 后只需重跑 `--only <前缀>`。

## 7. 文件

- `/tmp/orca-deck-ui/prototype/fit.css` — wave 的 CSS 起点草稿，按 W 编号分块。
- `/tmp/orca-deck-ui/prototype/variant.js` — C1 / C2 / S-39 的 DOM 改动 + 引导胶囊基础步。
- `/tmp/orca-deck-ui/prototype/repo/packages/mattpocock-deck/tests/prototype-shots.mjs` — 克隆里唯一的新文件（已提交，分支 `prototype-shots`，未 push）。
- `/tmp/orca-deck-ui/prototype/compare.py`、`measure-controls.mjs` — 对比图与量测脚本。
- `/tmp/orca-deck-ui/prototype/shots/*.png` — 94 张 2× 渲染。
- `/tmp/orca-deck-ui/prototype/compare/*.png` + `compare/index.md` — 104 张对比图与索引。
- `/tmp/orca-deck-ui/prototype/measure/{after.json,before-after.md,computed 基线在 shell-controls/}`。
- `/tmp/orca-deck-ui/prototype/manifest.json` — 94 行 + 15 次运行记录。
- 插件源码与构建产物（`src/**`、`plugins/mattpocock-deck/panel/**`）在克隆里逐字节未动。

## 8. 各宽度的溢出 / 破坏

- **320**：顶栏装下了（选择 84px「demo…」、跟随、同步点、刷新图标、···、偏好），页签行凹槽横向滚动，「配置」被裁掉（基线同样）。**卡片元信息行折行**：「地图」卡的「在办」「0/3」 掉到第二行，因为宿主尺寸的徽标（22 高、px 8、12px）比基线的高且宽。工单会话页的统计 chip 行也折成两行，「刷新」掉到第三行。
- **380**：顶栏刚好装满；工作区选择只剩 84px，显示「dem…」（基线是 114px「demo-deck…」）。标签 chip 行最后一个被裁（基线同样）。
- **460 / 600**：没有溢出；600 下页签字号按规则升到 14。
- C1 的三行工具栏在 320 也成立：搜索行右端的拆分钮、「标签配色」图标钮都可见。
- 暗色：面板底色改 `--orca-card` 后，卡片也是 `--orca-card`，只靠 1px 半透明边和阴影分层——见 `darkbg--list--w380--dark.png`。

## 9. 给裁决的问题

1. 320 下卡片元信息行折行：接受折行，还是徽标在窄容器降一档（20 / 11）？
2. 工具条档 vs 默认档：工具栏主按钮、分段控件、拆分钮主体现在都是 28 / 30，§六.2 说默认 32。要不要把这三处改成 32？
3. 页签计数做 16px 的小 Badge（宿主 Badge ≈22）是为了不撑高 36 的页签行——接受这个例外吗？
4. 卡片左侧 3px 类型色条：§六.1 说类型色只在 6px 点上。粗样保留了色条（维护者靠颜色找票），要去掉吗？
5. 暗底色：`--orca-card` 确实更像宿主的面，但卡片需要另一层（`#262626` 一类）才分得开。改底色 + 卡片再亮一档，还是保持 `--orca-background`？
6. < 460px 把「更新」变成刷新图标（本票加的）要不要保留？保留的话 380 才装得下六件套。
