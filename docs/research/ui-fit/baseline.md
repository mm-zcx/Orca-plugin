# Orca MattPocock Deck v0.3.0 界面基线：截图矩阵与状态矩阵

> 用途：为地图 #39（面板与 Orca 宿主的视觉贴合）提供"改前"证据。矩阵部分由基线脚本的一次完整运行写成（2026-12-18 20:18–20:37），台架截图都可以用同一条命令复现；真机实拍、宿主参照与像素取样由主会话补上。
> 范围：已发布的 v0.3.0 面板（源码 `d051b25`），四个宽度 × 两个主题 × 每个界面的各个状态。
> 状态栏 2 项由真实 Orca 宿主绘制，harness 渲染不出来，已在真实应用上拍到，见「真机实拍」。

## 数字

- 矩阵共 920 格（115 个界面×状态组 × 4 宽 × 2 主题）：拍到（`shot`）448 格，未拍到（`not-reachable`）8 格，不适用（`n/a`）464 格。
- PNG 共 448 张，合计 59.4 MB；`shots/` 里没有重复文件，`manifest.json` 里每个 `file` 都存在。

运行信息：`repoHead` `0868227`（本地分支 `baseline-shots`，工作树干净），命令 `node packages/mattpocock-deck/tests/baseline-shots.mjs`，2026-12-18T12:18:22.911Z → 2026-12-18T12:37:11.832Z（18 分 48 秒），Node v24.16.0，deviceScaleFactor 2，视口高 760，语言 zh，截图预热重试 385 次（448 张里绝大多数都触发一次，见下文），无驱动错误。

## 编号规则

- 一个格子 = 一个界面（surface）× 一个状态（state）× 宽度 × 主题。id 写作 `<surface>--<state>--w<width>--<theme>`，例如 `list--content--w320--light`。
- surface：`list`（列表）、`map`（地图 V2）、`workroute.tickets` / `workroute.orchestration`（WorkRoute 的两个子标签，真实 id 为 `tickets` / `orchestration`）、`skills`（技能）、`checks`（环境检查）、`settings.prefs` / `settings.local` / `settings.logs` / `settings.all`（配置的四个子标签，真实 id）、`shell.tabs`（顶栏与标签条）、`shell`（外壳的启动失败卡片）、`confirm-dispatch`、`quick-dispatch-menu`、`quick-skill-float`、`notice`（提示条）、`onboarding`（引导卡）、`status-capsule`（底部状态胶囊）。
- state：`content`、`loading`、`empty`、`error`；WorkRoute 工单会话另有 `offline`、`stale`；提示条按级别 `success` / `warning` / `danger` / `info` / `host-notice-info` / `host-notice-warning` / `host-notice-error`；引导卡按 `stage-1` … `stage-4` / `capsule`（收起后的引导胶囊）；外壳另有 `boot-error`。
- 宽度 320 / 380 / 460 / 600 CSS px，视口高 760 CSS px，deviceScaleFactor 2（PNG 的像素尺寸是 CSS 尺寸的 2 倍），中文界面（zh），`light` / `dark` 两个主题各注入 22 个真实的 `--orca-*` 宿主变量（来自研究笔记 §2 的表格，含两套字体栈与 `--orca-radius`）。
- 文件：`/tmp/orca-deck-ui/baseline/shots/<id>.png`；清单：同目录上一级的 `manifest.json`，每格一行 `{id, surface, state, width, theme, file, status}`，`status` 为 `shot` / `not-reachable` / `n/a`，非 `shot` 的行带 `note`。

## 矩阵清单

按（界面 × 状态）分组一行；每组 8 个格子（4 宽 × 2 主题）除非另注。

| id（`--w<宽度>--<主题>` 前缀） | 界面 | 状态 | 宽度 | 主题 | 文件 | 是否拍到 |
| --- | --- | --- | --- | --- | --- | --- |
| `checks--content` | 环境检查 | content（有数据） | 320/380/460/600 | light/dark | `shots/checks--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `checks--empty` | 环境检查 | empty | 320/380/460/600 | light/dark | — | n/a — 检查链由 core 固定给出，steps.length===0 的空态在真实 core 上不会出现 |
| `checks--error` | 环境检查 | error | 320/380/460/600 | light/dark | `shots/checks--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `checks--loading` | 环境检查 | loading | 320/380/460/600 | light/dark | `shots/checks--loading--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `checks--offline` | 环境检查 | offline | 320/380/460/600 | light/dark | — | n/a — 该页面不依赖实时会话状态，没有离线态 |
| `checks--stale` | 环境检查 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，该页面不渲染 |
| `confirm-dispatch--content` | Confirm Dispatch 弹层 | content（有数据） | 320/380/460/600 | light/dark | `shots/confirm-dispatch--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `confirm-dispatch--empty` | Confirm Dispatch 弹层 | empty | 320/380/460/600 | light/dark | — | n/a — Confirm Dispatch 弹层没有 empty 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `confirm-dispatch--error` | Confirm Dispatch 弹层 | error | 320/380/460/600 | light/dark | `shots/confirm-dispatch--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `confirm-dispatch--loading` | Confirm Dispatch 弹层 | loading | 320/380/460/600 | light/dark | — | n/a — Confirm Dispatch 弹层没有 loading 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `confirm-dispatch--offline` | Confirm Dispatch 弹层 | offline | 320/380/460/600 | light/dark | — | n/a — offline 是 WorkRoute 工单行的状态，Confirm Dispatch 弹层不渲染 |
| `confirm-dispatch--stale` | Confirm Dispatch 弹层 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，Confirm Dispatch 弹层不渲染 |
| `list--content` | 列表 | content（有数据） | 320/380/460/600 | light/dark | `shots/list--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `list--empty` | 列表 | empty | 320/380/460/600 | light/dark | `shots/list--empty--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `list--error` | 列表 | error | 320/380/460/600 | light/dark | `shots/list--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `list--loading` | 列表 | loading | 320/380/460/600 | light/dark | `shots/list--loading--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `list--offline` | 列表 | offline | 320/380/460/600 | light/dark | — | n/a — 该页面不依赖实时会话状态，没有离线态 |
| `list--stale` | 列表 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，该页面不渲染 |
| `map--content` | 地图 V2 | content（有数据） | 320/380/460/600 | light/dark | `shots/map--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `map--empty` | 地图 V2 | empty | 320/380/460/600 | light/dark | `shots/map--empty--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `map--error` | 地图 V2 | error | 320/380/460/600 | light/dark | `shots/map--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `map--loading` | 地图 V2 | loading | 320/380/460/600 | light/dark | `shots/map--loading--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `map--offline` | 地图 V2 | offline | 320/380/460/600 | light/dark | — | n/a — 地图页不读实时会话状态，没有离线态 |
| `map--stale` | 地图 V2 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，地图页不渲染 |
| `notice--content` | 提示条（toast） | content（有数据） | 320/380/460/600 | light/dark | — | n/a — 提示条按级别分态（success / warning / danger / info / host-notice-*），没有单独的 content 态 |
| `notice--danger` | 提示条（toast） | danger（派发失败，常驻） | 320/380/460/600 | light/dark | `shots/notice--danger--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `notice--empty` | 提示条（toast） | empty | 320/380/460/600 | light/dark | — | n/a — 提示条没有 empty 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `notice--error` | 提示条（toast） | error | 320/380/460/600 | light/dark | — | n/a — 面板自己的 toast 只有 success / warning / danger / info 四种 tone，没有 error；host 通知的 error 级别见 notice--host-notice-error |
| `notice--host-notice-error` | 提示条（toast） | host 通知 · error | 320/380/460/600 | light/dark | `shots/notice--host-notice-error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `notice--host-notice-info` | 提示条（toast） | host 通知 · info | 320/380/460/600 | light/dark | `shots/notice--host-notice-info--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `notice--host-notice-warning` | 提示条（toast） | host 通知 · warning | 320/380/460/600 | light/dark | `shots/notice--host-notice-warning--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `notice--info` | 提示条（toast） | info | 320/380/460/600 | light/dark | `shots/notice--info--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `notice--loading` | 提示条（toast） | loading | 320/380/460/600 | light/dark | — | n/a — 提示条没有 loading 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `notice--offline` | 提示条（toast） | offline | 320/380/460/600 | light/dark | — | n/a — offline 是 WorkRoute 工单行的状态，提示条不渲染 |
| `notice--stale` | 提示条（toast） | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，提示条不渲染 |
| `notice--success` | 提示条（toast） | success | 320/380/460/600 | light/dark | `shots/notice--success--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `notice--warning` | 提示条（toast） | warning（忙碌提示，常驻） | 320/380/460/600 | light/dark | `shots/notice--warning--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `onboarding--capsule` | Onboarding Card | 收起后的引导胶囊 | 320/380/460/600 | light/dark | `shots/onboarding--capsule--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `onboarding--content` | Onboarding Card | content（有数据） | 320/380/460/600 | light/dark | — | n/a — Onboarding Card 按阶段分态（stage-1 … stage-4、capsule），没有单独的 content 态 |
| `onboarding--empty` | Onboarding Card | empty | 320/380/460/600 | light/dark | — | n/a — Onboarding Card 没有 empty 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `onboarding--error` | Onboarding Card | error | 320/380/460/600 | light/dark | — | n/a — Onboarding Card 没有 error 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `onboarding--loading` | Onboarding Card | loading | 320/380/460/600 | light/dark | — | n/a — Onboarding Card 没有 loading 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `onboarding--offline` | Onboarding Card | offline | 320/380/460/600 | light/dark | — | n/a — offline 是 WorkRoute 工单行的状态，Onboarding Card 不渲染 |
| `onboarding--stage-1` | Onboarding Card | 阶段 1 | 320/380/460/600 | light/dark | `shots/onboarding--stage-1--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `onboarding--stage-2` | Onboarding Card | 阶段 2 | 320/380/460/600 | light/dark | `shots/onboarding--stage-2--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `onboarding--stage-3` | Onboarding Card | 阶段 3 | 320/380/460/600 | light/dark | `shots/onboarding--stage-3--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `onboarding--stage-4` | Onboarding Card | 阶段 4 | 320/380/460/600 | light/dark | `shots/onboarding--stage-4--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `onboarding--stale` | Onboarding Card | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，Onboarding Card 不渲染 |
| `quick-dispatch-menu--content` | Quick Dispatch 下拉菜单 | content（有数据） | 320/380/460/600 | light/dark | `shots/quick-dispatch-menu--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `quick-dispatch-menu--empty` | Quick Dispatch 下拉菜单 | empty | 320/380/460/600 | light/dark | — | n/a — Quick Dispatch 下拉菜单没有 empty 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `quick-dispatch-menu--error` | Quick Dispatch 下拉菜单 | error | 320/380/460/600 | light/dark | — | n/a — Quick Dispatch 下拉菜单没有 error 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `quick-dispatch-menu--loading` | Quick Dispatch 下拉菜单 | loading | 320/380/460/600 | light/dark | — | n/a — Quick Dispatch 下拉菜单没有 loading 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `quick-dispatch-menu--offline` | Quick Dispatch 下拉菜单 | offline | 320/380/460/600 | light/dark | — | n/a — offline 是 WorkRoute 工单行的状态，Quick Dispatch 下拉菜单不渲染 |
| `quick-dispatch-menu--stale` | Quick Dispatch 下拉菜单 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，Quick Dispatch 下拉菜单不渲染 |
| `quick-skill-float--content` | QuickSkillFloat 浮层 | content（有数据） | 320/380/460/600 | light/dark | `shots/quick-skill-float--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `quick-skill-float--empty` | QuickSkillFloat 浮层 | empty | 320/380/460/600 | light/dark | `shots/quick-skill-float--empty--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `quick-skill-float--error` | QuickSkillFloat 浮层 | error | 320/380/460/600 | light/dark | — | n/a — QuickSkillFloat 浮层没有 error 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `quick-skill-float--loading` | QuickSkillFloat 浮层 | loading | 320/380/460/600 | light/dark | — | n/a — QuickSkillFloat 浮层没有 loading 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `quick-skill-float--offline` | QuickSkillFloat 浮层 | offline | 320/380/460/600 | light/dark | — | n/a — offline 是 WorkRoute 工单行的状态，QuickSkillFloat 浮层不渲染 |
| `quick-skill-float--stale` | QuickSkillFloat 浮层 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，QuickSkillFloat 浮层不渲染 |
| `settings.all--content` | 配置 · 全部 | content（有数据） | 320/380/460/600 | light/dark | `shots/settings.all--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.all--empty` | 配置 · 全部 | empty | 320/380/460/600 | light/dark | `shots/settings.all--empty--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.all--error` | 配置 · 全部 | error | 320/380/460/600 | light/dark | `shots/settings.all--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.all--loading` | 配置 · 全部 | loading | 320/380/460/600 | light/dark | `shots/settings.all--loading--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.all--offline` | 配置 · 全部 | offline | 320/380/460/600 | light/dark | — | n/a — 该页面不依赖实时会话状态，没有离线态 |
| `settings.all--stale` | 配置 · 全部 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，该页面不渲染 |
| `settings.local--content` | 配置 · 本机与模板 | content（有数据） | 320/380/460/600 | light/dark | `shots/settings.local--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.local--empty` | 配置 · 本机与模板 | empty | 320/380/460/600 | light/dark | `shots/settings.local--empty--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.local--error` | 配置 · 本机与模板 | error | 320/380/460/600 | light/dark | `shots/settings.local--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.local--loading` | 配置 · 本机与模板 | loading | 320/380/460/600 | light/dark | `shots/settings.local--loading--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.local--offline` | 配置 · 本机与模板 | offline | 320/380/460/600 | light/dark | — | n/a — 该页面不依赖实时会话状态，没有离线态 |
| `settings.local--stale` | 配置 · 本机与模板 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，该页面不渲染 |
| `settings.logs--content` | 配置 · 诊断日志 | content（有数据） | 320/380/460/600 | light/dark | `shots/settings.logs--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.logs--empty` | 配置 · 诊断日志 | empty | 320/380/460/600 | light/dark | — | n/a — 日志面板没有空态：没有日志时也渲染状态卡片和操作按钮 |
| `settings.logs--error` | 配置 · 诊断日志 | error | 320/380/460/600 | light/dark | `shots/settings.logs--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.logs--loading` | 配置 · 诊断日志 | loading | 320/380/460/600 | light/dark | `shots/settings.logs--loading--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.logs--offline` | 配置 · 诊断日志 | offline | 320/380/460/600 | light/dark | — | n/a — 该页面不依赖实时会话状态，没有离线态 |
| `settings.logs--stale` | 配置 · 诊断日志 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，该页面不渲染 |
| `settings.prefs--content` | 配置 · 共享偏好 | content（有数据） | 320/380/460/600 | light/dark | `shots/settings.prefs--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.prefs--empty` | 配置 · 共享偏好 | empty | 320/380/460/600 | light/dark | — | n/a — 偏好面板没有空态：它总是渲染固定的偏好行 |
| `settings.prefs--error` | 配置 · 共享偏好 | error | 320/380/460/600 | light/dark | `shots/settings.prefs--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.prefs--loading` | 配置 · 共享偏好 | loading | 320/380/460/600 | light/dark | `shots/settings.prefs--loading--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `settings.prefs--offline` | 配置 · 共享偏好 | offline | 320/380/460/600 | light/dark | — | n/a — 该页面不依赖实时会话状态，没有离线态 |
| `settings.prefs--stale` | 配置 · 共享偏好 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，该页面不渲染 |
| `shell--boot-error` | 外壳（顶栏 / 标签条 / 启动失败卡片） | 启动失败 | 320/380/460/600 | light/dark | `shots/shell--boot-error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `shell.tabs--content` | 顶栏与标签条 | content（有数据） | 320/380/460/600 | light/dark | `shots/shell.tabs--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `shell.tabs--empty` | 顶栏与标签条 | empty | 320/380/460/600 | light/dark | — | n/a — 顶栏与标签条是外壳片段，没有 empty 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `shell.tabs--error` | 顶栏与标签条 | error | 320/380/460/600 | light/dark | — | n/a — 顶栏与标签条是外壳片段，没有 error 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `shell.tabs--loading` | 顶栏与标签条 | loading | 320/380/460/600 | light/dark | — | n/a — 顶栏与标签条是外壳片段，没有 loading 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `shell.tabs--offline` | 顶栏与标签条 | offline | 320/380/460/600 | light/dark | — | n/a — offline 是 WorkRoute 工单行的状态，顶栏与标签条是外壳片段，不渲染 |
| `shell.tabs--stale` | 顶栏与标签条 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，顶栏与标签条是外壳片段，不渲染 |
| `skills--content` | 技能 | content（有数据） | 320/380/460/600 | light/dark | `shots/skills--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `skills--empty` | 技能 | empty | 320/380/460/600 | light/dark | `shots/skills--empty--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `skills--error` | 技能 | error | 320/380/460/600 | light/dark | `shots/skills--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `skills--loading` | 技能 | loading | 320/380/460/600 | light/dark | — | n/a — 技能页没有加载视图：SkillsList.tsx 只在 listLoading 时禁用重试按钮，列表区域不渲染任何 loading 状态 |
| `skills--offline` | 技能 | offline | 320/380/460/600 | light/dark | — | n/a — 该页面不依赖实时会话状态，没有离线态 |
| `skills--stale` | 技能 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，该页面不渲染 |
| `status-capsule--content` | 底部状态胶囊 | content（有数据） | 320/380/460/600 | light/dark | `shots/status-capsule--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `status-capsule--empty` | 底部状态胶囊 | empty | 320/380/460/600 | light/dark | — | n/a — 底部状态胶囊是外壳片段，没有 empty 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `status-capsule--error` | 底部状态胶囊 | error | 320/380/460/600 | light/dark | — | n/a — 底部状态胶囊是外壳片段，没有 error 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `status-capsule--loading` | 底部状态胶囊 | loading | 320/380/460/600 | light/dark | — | n/a — 底部状态胶囊是外壳片段，没有 loading 态：它不自己读取数据，只由外壳或宿主触发显示 |
| `status-capsule--offline` | 底部状态胶囊 | offline | 320/380/460/600 | light/dark | — | n/a — offline 是 WorkRoute 工单行的状态，底部状态胶囊是外壳片段，不渲染 |
| `status-capsule--stale` | 底部状态胶囊 | stale | 320/380/460/600 | light/dark | — | n/a — stale 是 WorkRoute 工单行的状态，底部状态胶囊是外壳片段，不渲染 |
| `workroute.orchestration--content` | WorkRoute · 编排运行 | content（有数据） | 320/380/460/600 | light/dark | — | 未拍到（not-reachable）— 编排运行列表需要真实 Orca 编排运行记录；harness 的 core 以 disableIpc 运行，拿不到任何运行，只能拍到空态（见 workroute.orchestration--empty） |
| `workroute.orchestration--empty` | WorkRoute · 编排运行 | empty | 320/380/460/600 | light/dark | `shots/workroute.orchestration--empty--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `workroute.orchestration--error` | WorkRoute · 编排运行 | error | 320/380/460/600 | light/dark | — | n/a — 编排快照读取失败被 loadOrchestration 吞掉（保留上一次快照），面板没有对应的错误视图 |
| `workroute.orchestration--loading` | WorkRoute · 编排运行 | loading | 320/380/460/600 | light/dark | `shots/workroute.orchestration--loading--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `workroute.orchestration--offline` | WorkRoute · 编排运行 | offline | 320/380/460/600 | light/dark | — | n/a — 编排台没有单独的离线态：harness 里 orch-unavailable 横幅在每张编排截图里都在（disableIpc），无法与其它状态区分 |
| `workroute.orchestration--stale` | WorkRoute · 编排运行 | stale | 320/380/460/600 | light/dark | — | n/a — stale（工作树已删除）是工单会话列表的行状态，编排台不渲染工单行 |
| `workroute.tickets--content` | WorkRoute · 工单会话 | content（有数据） | 320/380/460/600 | light/dark | `shots/workroute.tickets--content--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `workroute.tickets--empty` | WorkRoute · 工单会话 | empty | 320/380/460/600 | light/dark | `shots/workroute.tickets--empty--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `workroute.tickets--error` | WorkRoute · 工单会话 | error | 320/380/460/600 | light/dark | `shots/workroute.tickets--error--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `workroute.tickets--loading` | WorkRoute · 工单会话 | loading | 320/380/460/600 | light/dark | `shots/workroute.tickets--loading--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `workroute.tickets--offline` | WorkRoute · 工单会话 | offline | 320/380/460/600 | light/dark | `shots/workroute.tickets--offline--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |
| `workroute.tickets--stale` | WorkRoute · 工单会话 | stale | 320/380/460/600 | light/dark | `shots/workroute.tickets--stale--w{320,380,460,600}--{light,dark}.png` | 拍到（8/8） |

## 复现命令

```bash
cd /tmp/orca-deck-ui/baseline/repo
node packages/mattpocock-deck/tests/baseline-shots.mjs
```

- 前提：本机 `ego-browser`（`/Users/mm-kzl/.local/bin/ego-browser`，已登录并在运行）、Node 24。不需要 `npm install`，脚本只用 Node 内置模块。
- 耗时约 20 分钟（920 格，其中 448 张截图；每张截图前有一次 0.8 秒的预热超时，见下文）。输出会覆盖 `shots/` 与 `manifest.json`；运行目录 `/tmp/orca-deck-ui/baseline/run/` 在结束时删除。
- 调试时可以缩小格子：`--only <前缀,逗号分隔>`、`--widths 600`、`--themes light`。
- 脚本相对 `d051b25` 只有新增文件 `packages/mattpocock-deck/tests/baseline-shots.mjs`（约 118 KB），已提交在本地分支 `baseline-shots`（两个提交：`5e25dc6` 新增脚本，`0868227` 改为自行裁剪；作者与提交者 `mm-kzl`）。manifest 里的 `repoHead` 是 `0868227`。按任务规则，新增文件超过 60 KB 时不另存 patch 文件，提交的脚本就是唯一完整副本；在干净的 `d051b25` 上 `git checkout baseline-shots` 即可得到同样的脚本。
- 脚本的持久副本：`docs/research/ui-fit/harness/baseline-shots.mjs` 与 `docs/research/ui-fit/harness/measure-controls.mjs`（本地分支 `research/ui-fit`）。`/tmp` 会被系统清掉，克隆里的 `baseline-shots` 分支也不在主仓库里；要重跑时把副本放回克隆的 `packages/mattpocock-deck/tests/`。

真机实拍（主题跟 Orca 当前的主题走，文件名里的明暗按回执的 `theme` 字段改；`settled: true` 且 `errors: []` 才算拍到）：

```bash
cd /tmp
orca plugin shot local.mattpocock-deck --panel deck --width 320 --out /tmp/orca-deck-ui/baseline/real/panel-w320-dark.png --json   # 宽度换 380 / 460 / 600
orca plugin shot local.mattpocock-deck --window --out /tmp/orca-deck-ui/baseline/real/window-dark.png --json
orca plugin shot local.mattpocock-deck --status-bar --out /tmp/orca-deck-ui/baseline/real/status-bar-dark.png --json
```

宿主参照裁图用 PIL 从整窗截图裁（`sips` 的 `cropOffset` 给 0 会被忽略而去裁居中），范围见「宿主参照」。
## 没拍到的项及原因

- `workroute.orchestration--content`（8 格，`not-reachable`）：编排运行子页需要真实的 Orca 编排运行记录。harness 里的真实 core 以 `disableIpc` 运行，`deck.orchestration.snapshot` 永远是 `available:false`，没有任何运行可显示；用 DOM 伪造运行列表不诚实，所以不拍。
- 其余 464 格 `n/a`：每个格子都在 `manifest.json` 里带理由，矩阵清单的表里也逐条写了。归纳：技能页没有 loading 视图（只在失败时禁用重试按钮）；环境检查链是固定的，没有 empty；配置的共享偏好和诊断日志没有 empty；地图 / 技能 / 环境检查 / 配置没有 offline、stale；提示条按级别分态、引导卡按阶段分态，不再有 content / loading / empty / error；编排运行的 error 被面板自己吞掉（`loadOrchestration` 不显示错误），offline 在 harness 里恒为 true（横幅每张都在），stale 对它没有定义。
- 状态栏 2 项：harness 渲染不出来，改在真实应用上拍到了，见「真机实拍」。
- 英文界面的抽查格没有拍：假宿主切换语言需要重新注入脚本并再跑一遍矩阵，任务把它列为可选，本次不做。

## 状态是怎么摆出来的

所有状态都由真实面板代码渲染；假宿主、网关（66,560 字节帧限制）和真实 core 都在同一进程里，数据目录是隔离的 `/tmp/orca-deck-ui/baseline/run/`（`ORCA_MPD_DATA_DIR` / `ORCA_MPD_REAL_HOME` / `ORCA_MPD_DISABLE_IPC`），不碰真实的 `~/.orca`，零真实派发。

- content：真实 core 在隔离数据目录里运行；工作区 `demo-deck` 由 harness 通过真实 RPC 创建 8 个工单和 1 张地图（列表共 9 项：规格、故障、长正文、密集 CSV、JSONL、三个子票等）；引导卡默认走"稍后引导"收起（harness 调用真实的 `deck.onboarding.dismiss`），所以顶栏常驻"引导 1/4"胶囊。
- loading：新增的 `/__harness/gate {action:'hold', route}` 把指定 worker 路由的回答扣住不发，面板真的处于等待态（面板自己的超时是 15 秒，所以每个宽度×主题组合只扣约 4 秒，拍完立刻 `release`）。触发方式是重新加载页面（列表 / 地图 / 环境检查 / WorkRoute 工单会话 / 编排运行 / 配置的本机与日志），配置的共享偏好则是在页面起来后扣住 `deck.prefs.get` 再点"刷新"。
- empty：harness 额外注册一个空的 `empty-deck` 工作区（真实 `selectBackend`，没有工单），通过顶栏的工作区下拉真实切换；技能页的空态是搜索词无匹配（`skills-empty-filter`）；配置的本机 / 全部子标签的空态是模板筛选无匹配（`tpl-empty-filter`）。
- error：`/__harness/gate {action:'fail', route, times:'always'}` 让指定路由返回 `{ok:false, code:'internal'}`，错误文案里带 "simulated worker failure: <route> (baseline harness)" 字样方便辨认。拍完 `clear` 并重新加载。WorkRoute 工单会话的 error 是 toast（"读取 WorkRoute 失败：…"）而不是页内错误卡，因为面板就是这样处理的。
- offline：`gate {action:'hostFail', method:'agents.list', times:'always'}` 让假宿主对 `agents.list` 抛错，真实引擎把 `liveStatusAvailable` 置为 false，面板出现"实时会话状态暂不可用"横幅。拍完 `hostClear` 并点刷新。
- stale：harness 删除 #103 的 worktree 工作区（和原 harness 的 seeding 相同，只是改成按需触发），刷新后出现"收起陈旧 (1)"，点开后出现 #103 行。注意这张截图同时带着 offline 横幅，这是真实引擎的行为：作用域里有一条 worktree 已删除的行时，它把整个作用域报成"非实时"。
- notice--success：点真实的 Quick Dispatch 按钮（#04 的 `ticket-action-auto-04`）。
- notice--warning：把 #04 的实时状态推成 working，再点它的"查看终端"入口，面板推常驻的忙碌提示（`jumpedBusy`）。
- notice--danger：扣掉 `deck.deliver.send` 后点 Quick Dispatch，面板推常驻的"派发失败：…"提示。
- notice--info：git 模式开、创建模式设为 setup-decision，打开 #03 卡片的下拉菜单 → Ticket Worktree → setup 决策弹窗 → 点"在 Orca 中处理"。
- notice--host-notice-*：新增的 `/__harness/notice` 用 `orca.panels.post('deck.notice', …)` 推送真实的 `DeckNoticeEvent`（info / warning / error 三级）。
- onboarding--stage-1 … stage-4：走真实的 `resetStage1`（删除技能目录、删除 `docs/agents/workspace.yaml` 与 `issue-tracker.md`、`dismiss:false`）→ 一键安装 27 个技能 → 继续 → 选"本地 Markdown"并确认 → 第 3 步 → harness 写入 `issue-tracker.md` 后点"我已完成，重新检测" → 第 4 步。
- onboarding--capsule：走到第 4 步后点"稍后引导"，卡片收起，顶栏出现"引导 4/4"胶囊（点胶囊可重新打开卡片）。
- shell--boot-error：`/__harness/bootmode {failBootstrap:true}` 后重新加载，`deck.bootstrap` 返回失败。
- shell.tabs / status-capsule：真实页面截图的裁剪（顶栏 + 标签条；底部状态胶囊），不是另画的。
- quick-dispatch-menu / quick-skill-float：真实的卡片下拉菜单（#04 的 caret）；QuickSkillFloat 由 `/__harness/workroute {action:'commandRunSkill'}` 命令打开；它的 empty 是筛选词无匹配。
- confirm-dispatch：真实的"确认派发"弹层（从 #04 的菜单进入）；error 是扣掉 `deck.deliver.targets` 后再打开并把弹层滚到错误行（"无法读取可用目标：…"）。

## 真机实拍

真实 Orca 1.4.313，本机已装的 mattpocock-deck 0.3.0，1× 截图（像素尺寸等于 CSS 尺寸）。`--panel deck` 只拍得到默认页签。

| 文件（`real/`） | 内容 | 拍摄时间 | 主题 | 尺寸 |
| --- | --- | --- | --- | --- |
| `panel-w320-dark.png` | Deck 面板 320 px，默认页签「地图 V2」 | 2026-12-18 18:21 | 暗 | 320×1020 |
| `panel-w380-dark.png` | Deck 面板 380 px | 2026-12-18 18:21 | 暗 | 380×1020 |
| `panel-w460-dark.png` | Deck 面板 460 px | 2026-12-18 18:21 | 暗 | 460×1020 |
| `panel-w600-dark.png` | Deck 面板 600 px | 2026-12-18 18:21 | 暗 | 600×1020 |
| `panel-w320-light.png` | Deck 面板 320 px，默认页签「列表」 | 2026-12-18 17:13 | 明 | 320×1020 |
| `panel-w420-light.png` | Deck 面板 420 px | 2026-12-18 17:13 | 明 | 420×1020 |
| `window-dark.png` | 整窗；右侧栏停在 Deck 的「地图 V2」页签 | 2026-12-18 18:21 | 暗 | 1920×1080 |
| `window-light.png` | 整窗；右侧栏停在 Deck 的「列表」页签 | 2026-12-18 17:13 | 明 | 1920×1080 |
| `status-bar-dark.png` | 宿主状态栏，含 2 个状态栏项（「Deck #43 运行中 · 可接 7 …」） | 2026-12-18 18:21 | 暗 | 1920×24 |
| `status-bar-light.png` | 宿主状态栏，状态栏项读作「可接 0 · 故障 0 · 诊断 0」 | 2026-12-18 17:13 | 明 | 1920×24 |

拍完右侧栏停在 Deck 面板（最后一张整窗截图里「地图 V2」页签为当前页签），没有替维护者切换任何面板。

## 宿主参照

从两张整窗截图裁出，每个主题一套，文件在 `host/`：

| 文件 | 区域 | 裁切范围（x0, y0, x1, y1，1× 整窗坐标） |
| --- | --- | --- |
| `host--left-sidebar--{light,dark}.png` | 左侧栏（图标栏加「探索」面板） | (0, 0, 216, 1080) |
| `host--tab-bar--{light,dark}.png` | 顶部页签栏 | (216, 0, 1260, 36) |
| `host--composer--{light,dark}.png` | 输入框 | (392, 882, 1122, 1014) |
| `host--status-bar--{light,dark}.png` | 状态栏（`--status-bar` 专用截图） | 整条，1920×24 |
| `host--right-header--{light,dark}.png` | 右侧栏头部图标行 | (1260, 0, 1890, 36) |
| `host--deck-top--{light,dark}.png` | 右侧栏头部：工作区选择行与 Deck 页签行 | (1260, 36, 1890, 112) |

## 真机取样

方法：在 `orca plugin shot --window` 的 1× 截图上，取每块区域里一个不含文字的小矩形，取众数色（PIL）。量于 2026-12-18，Orca 1.4.313，一台机器。

| 区域 | 明 | 暗 |
| --- | --- | --- |
| 主对话区 | `#ffffff` | `#151515` |
| 顶部页签栏 | `#ffffff` | `#151515` |
| 左侧栏、图标栏 | `#f5f5f5` | `#2a2a2a` |
| 状态栏 | `#f5f5f5` | `#2a2a2a` |
| 输入框 | `#ffffff` | `#1e1e1e` |
| 右侧栏头部图标行 | `#f5f5f5` | `#2a2a2a` |
| 右侧栏头部（工作区选择行、Deck 页签行） | `#ffffff` | `#171717` |
| Deck 面板区（页面内容背景） | `#ffffff` | `#0a0a0a` |
| Deck 卡片 | `#ffffff` | `#171717` |

- 明主题下宿主各个面与 Deck 面板都是 `#ffffff`（侧栏 `#f5f5f5`），面板与右侧栏头部之间没有台阶。
- 暗主题下面板区是 `#0a0a0a`（即 `--orca-background` 的暗色值），而宿主自己的面是 `#151515`、`#171717`、`#1e1e1e`、`#2a2a2a`，都比面板浅：暗主题下照搬 `--orca-background` 会让面板比周围深一档，页签行下方有一条可见的明暗台阶（`real/window-dark.png`）。这是「割裂感」的一个来源，交给裁决票定令牌映射时用。
- `--orca-secondary` 与 `--orca-muted` 的样式表暗色值是 `#262626`，真机侧栏量到的是 `#2a2a2a`，宿主侧栏用的未必是这两个变量。文字颜色没有量。

## 与票面的偏离

- 票面要明主题真机四个宽度。拍摄时 Orca 整体已是暗主题（17:13 还是明主题），`--theme light` 被拒，回执：`the Orca window is visible; capturing in the current theme so the app is not repainted`（`themeApplied: false`）。按约定不替维护者改主题，所以真机四个宽度只有暗主题，明主题真机只有 17:13 留下的 320 与 420 两张。好处是暗主题有了真机证据：宿主笔记里「暗色值来自样式表、没有实拍」这一项，背景类已经对上（见「真机取样」）。
- 17:13 那组截图里 `panel-420-cur`、`panel-420-dark`、`panel-420-light` 三个文件逐字节相同（当时换主题同样被拒），本笔记只收录一份，命名 `panel-w420-light.png`。
- 票面要宿主参照每个宽度一张。`--window` 不接受 `--width`，回执：`--width is not for a --window shot; it takes --theme and --out.`。宿主自己的面不随 Deck 宽度变化，所以改为每个主题一张整窗再裁图。
- 票面默认 WorkRoute 编排台能拍到有数据的样子，台架里拍不到（见「没拍到的项及原因」），列入待维护者补拍。

## 待维护者补拍

以下是这次没有拍到、要维护者在真实 Orca 上补的。补到的图放 `/tmp/orca-deck-ui/baseline/real/`，文件名写明界面、宽度与主题。

1. **编排台有数据的样子**（`workroute.orchestration--content`，四个宽度 × 明暗）：需要真实的 Orca 编排运行记录，台架里拿不到。在真机上切到 WorkRoute 的「编排运行」子页签后手动截图。
2. **Orca 右侧栏的原生面板各一张**（头部图标行里最左的 5 个图标对应的面板，名称没有逐一核对）：这是「密度相近」最直接的参照，同一根侧栏里宿主自己的页面长什么样。按约定没有替维护者切换面板。
3. **明主题真机的 380、460、600 三个宽度**（默认页签）：Orca 切回明主题后跑上面「真机实拍」的三条命令，宽度依次换。
4. **英文界面的抽查格**：票面列为可选，这次没有拍。
5. **状态栏项的其它状态**：故障或诊断计数不为 0 时的样子。

## 值得评审者知道的现象

- 截图机制：ego-browser 里 `Page.captureScreenshot` 在空闲 1 秒后的第一次调用会一直挂到超时，紧接着重试 80 毫秒就成功；脚本先做一次 0.8 秒的预热尝试再正式截，所以每张截图约多 0.9 秒。
- 同一页面上带 `clip` 的截图会沿用第一次 clip 的原点（先截顶栏再截底部胶囊，第二张仍是顶栏），所以 `shell.tabs` 与 `status-capsule` 两类条带是从整页截图里自行裁剪出来的（只用 `node:zlib`），不是 CDP 的 clip。
- 引导卡默认收起（走"稍后引导"），所以所有页面截图的顶栏都有"引导 1/4"胶囊；在 320 宽下它会挤掉同步徽标，工作区下拉也只剩"demo-d…"。
- 引导卡第 1、2 步的截图里，背后的列表是空的：`resetStage1` 删掉了 `docs/agents/workspace.yaml`（本地 Markdown 后端的标记），未选后端时没有快照。这是产品的真实状态，不是摆拍失误；第 2 步确认后端后列表从第 3 步起恢复。
- `notice--success` 里两条提示条在底部叠在一起：面板自己的成功提示被宿主的 warning 通知（"新终端已打开，但提示词可能未送达…"）盖住一部分。真实行为，评审时可留意。
- "确认派发"弹层在所有宽度下都看不到"派发目标"区（提示词编辑框占满了视口），要滚动；320 宽下底部按钮叠成两行（取消在上，确认派发在下）。
- 换成真实宿主变量后，主按钮在浅色下是近黑色、深色下是近白色；面板里的蓝色（链接、卡片墙 / MAP 标签、标签计数徽标）来自面板自己的 token，不受宿主变量影响。
- 原 harness 的 WorkRoute 场景在 `/tmp` 下本来拍不到行：core 用真实路径（`/private/tmp/…`）报告工作区，harness 用 `/tmp/…`。基线脚本在 `buildHarness` 开头对运行目录做了 `realpath`。
- 暗主题真机上，Deck 面板区 `#0a0a0a` 比右侧栏头部 `#171717` 和主对话区 `#151515` 都深，页签行下方有一条可见的明暗台阶（`real/window-dark.png`；数值见「真机取样」）。
- `*--empty` 各格（空工作区）顶上盖着引导卡第 1 步：工作区没有后端时面板直接进引导，是产品的真实行为。看空列表本身，看引导卡下方的「暂无 …」与「+ 新建工作」。
- 主会话抽查了 28 格（列表有数据 8 格、混合界面 12 格、状态 8 格），画面都与编号相符。`map--loading--w320--dark` 带着离线横幅，原因没有查；评审加载态请用同组的其它格。
