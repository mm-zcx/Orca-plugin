# Orca MattPocock Deck：UI 流程精简与信息架构升级（实施规格）

- **状态**：定稿待实施（2026-12-19）。全部前置 5 项设计裁决与 320 / 380 / 460 px 窄侧栏交互粗样已由维护者签字通过，可直接按第 8 节 4 波次 6 张实施子票并行落地。
- **规划地图**：[#63 Orca MattPocock Deck UI 流程精简与信息架构升级规划地图](https://github.com/mm-zcx/Orca-plugin/issues/63)（维护者原话为本规格最高要求）。
- **前置裁决与粗样依据**：
  - [#65 裁决：壳层导航降维、顶栏收口与「环境与设置」入口骨架](https://github.com/mm-zcx/Orca-plugin/issues/65)（已闭环）
  - [#66 裁决：高频派发、详情页统一与新建路径减步方案](https://github.com/mm-zcx/Orca-plugin/issues/66)（已闭环）
  - [#67 裁决：冷启动引导减步与切 Agent 自动技能投影](https://github.com/mm-zcx/Orca-plugin/issues/67)（已闭环）
  - [#68 裁决：运行态 WorkRoute 与编排接管闭环方案](https://github.com/mm-zcx/Orca-plugin/issues/68)（已闭环）
  - [#64 裁决：配置真源统一与工作区派发预设收口](https://github.com/mm-zcx/Orca-plugin/issues/64)（已闭环）
  - [#69 粗样：320 / 380 / 460 px 窄侧栏新骨架与关键交互流](https://github.com/mm-zcx/Orca-plugin/issues/69)（已由维护者 2026-12-19 20:37 签字通过全部 4 组粗样 132/132 格全绿与 4 项微调点；可交互粗样与 18 张 2× 对比图位于本机 `/tmp/orca-deck-ui-streamline/prototype/`，未入仓）
- **术语基线**：严格遵循仓库根目录 `GLOSSARY.md`（本规格同步补入 `Workbench`、`Environment & Settings`、`Quick Skill Float`、`Workspace Dispatch Preset`、`Global Default`、`One-off Dispatch` 六条稳定术语，并修订 `Deck Notification` 词条）。
- **路径约定**：`worker/` 指 `plugins/mattpocock-deck/src/`，`panel/` 指 `packages/mattpocock-deck/src/panel/`，`shared/` 指 `packages/mattpocock-deck/src/shared/`，`styles/` 指 `packages/mattpocock-deck/src/panel/styles/`。
- **跨票冲突收口说明**（本规格已全部统一，实施票以本规格为唯一准绳）：
  1. **全站 `z-index` 单阶梯**：统一采用 `#66` / `#64` / `#69` 的 `5 / 15 / 50 / 65 / 70`（收口 `#65 §4.1` 曾暂写的 `QuickSkillFloat` `160`，改为 `50`）；
  2. **Confirm Dispatch Toast 垂直避让**：统一采用 `#69` 粗样实测微调后的 `64px`（相对 `#66` 预估 `62px` 修正 +2px；Detail 吸底 `58px`，环境与设置回落 `8px` 且带 `.orca-tab-host:not([hidden])` 守卫）；
  3. **顶栏齿轮状态点色阶**：合并 `#65 §3.2` 与 `#67 §2.2`，优先级锁定为 **红（`danger`）> 琥珀黄（`warning`）> 蓝（`info`，仅 Hermes 未配置 `external_dirs`）> 无**；
  4. **`NavigationIntentView` `workroute` 过滤映射**：承接 `#68` 取消二级子页签，`{ view: 'workroute', filter: 'orchestration' | 'attention' }` 映射到单流工具条对应过滤段（`all` / `attention` / `orchestration`）。

---

## 1. 问题陈述、重构力度与范围边界

### 1.1 现网核心摩擦与已定位缺陷

前期四路调研与五项专项裁决证实，现有 `Orca MattPocock Deck` 虽已完成界面视觉贴合（规格 `#47`）与多 Agent / 共享技能同步（规格 `#58`），但在窄侧栏（320–460 px）日常高频使用中仍存在五类结构性摩擦与多处功能缺陷：

1. **信息架构过载与顶栏臃肿**：独立侧栏同时扛 6 个一级 Tab（英文 320 px 横向溢出）与 7–8 件顶栏（含空心 `prefs-popover`、废弃 `paneBarPos`、常驻 `<select>` + 跟随双钮、`···` 二次折叠），`QuickSkillFloat` 甚至 `hidden` 遮蔽底层工作台（`S-35`），Settings 内存在冗余「全部」Tab（`C9`）与多处重复引导/刷新入口。
2. **配置真源分散与写盘静默丢字段**：Agent / Surface / 默认派发模式分散在 6 处；`shared/dispatch-override.ts` 与 `AppShell.tsx` 读写工作区覆写时漏掉 `launchSurface` / `model` / `effort`，导致面板既无法持久化 `launchSurface`、又会在切模式时静默清空它；`LocalSettingsCard` 仍在 UI 暴露旧 DSH `bar/tools/suggest`；`orca.locale` 被 `rpc-router.ts:639` 丢弃；`main.tsx` 并存双通知通道（`NoticeToast` + `ToastBar`）与 107 行外部协调器及死桶 `bucket.notifications`。
3. **高频派发步数冗余、首屏倒置与元数据漏传**：`TicketDetail` / `MapTicketDetailDrawer` 残留旧 3 钮与空转的 `mode: 'context'`；`MapTicketDetailDrawer` / `MapProfileHeader` / `MapTicketCard` / `TicketDetail` 共 5 处漏传 `ticketKey` / `actionKey` / `issueUrl`，削弱 M12 忙碌防撞与 WorkRoute 记账；`SplitDispatchButton` 塞入工作区持久循环开关达 15 项且 `auto` 文案误导「空闲复用」；Confirm Dispatch 提示词压占首屏且暴露 `T1`/`T2`/`T3a` 内部代号（`S-34`）；看板工具栏存在伪 Split `[+ 新建需求][▾]`；地图头卡高达 253 px（`C5`）且编排表单逐票下拉把提交钮推至两屏外。
4. **冷启动高摩擦与三处口径漂移**：`onboarding.ts:237-250` 未选后端前硬编码 `cliStatus: 'needs-login'` 假告警；Order 3/4 倒置导致未登录先派 `/setup-matt-pocock-skills` 跑一半报错；安装后强弹 `postInstall` 阻断页；缺乏 `docs/agents/issue-tracker.md` 自动毕业监听；切 Agent 后须二次手动同步技能；Onboarding / Skills / Checks 三处对 `SkillLang` 与 Hermes 就绪状态各说各话。
5. **运行态 5 表面割裂与聚焦盲区**：`WorkRoute` 内部割裂为「工单会话 | 编排运行」双子页签且堆叠 `C6` 冗余计数卡与 `__msDeckPendingWorkRouteSubTab` 全局 hack；一级 Tab 徽章与 `deck-workroute` 状态栏漏计 `Pending Decision Gate`；单票长时间 `blocked`/`waiting` 无桌面提醒；`focus-active-ticket` 硬性 `requireTerminal: true` 导致有 Pending Gate 或 Chat 会话时误报无存活终端。

### 1.2 重构力度基线（力度 2：工作台与运维台分离）

- 一级导航收敛为 **3 个高频工作台 Tab**（`board` 看板 / `map-v2` 地图 / `workroute` 运行态）；
- 低频的 `Deck Checks` / `Skill Projection` / `Settings` 收拢到顶栏单一 **「环境与设置」** 整页次级视图；
- 技能快发与双语阅读收口到不遮蔽底层工作台的真轻浮层 **`QuickSkillFloat`**；
- 当前工作区的 `Effective Agent` / `Surface` / `默认模式` 收口到顶栏单一 **`WorkspaceDispatchPresetPopover`**；
- 保持 Worker / RPC / MCP 契约、6 条 Orca 命令与 `NavigationIntentView` **100% 向后兼容、零破坏**。

### 1.3 五条安全护栏（全切片零妥协）

| # | 安全护栏 | 硬性行为要求 |
|---|---|---|
| **G1** | **Step 0 `【…】` 占位符拦截** | 含 `【…】`、`[在此填写…]` 或待补全冒号的提示词一律进入 Confirm Dispatch；Confirm Dispatch 遇到 `needsInput` / `remote_over_cap` / 已恢复草稿时默认展开编辑器，并自动聚焦且 `setSelectionRange` 选中首个 `【…】` 占位符。 |
| **G2** | **M12 忙碌终端防盲注** | 补齐 5 类派发入口漏传的 `ticketKey`/`actionKey`/`issueUrl` 后，全站单票与容器派发 100% 命中后端 `getTicketLiveBinding` 与 `jumpedBusy` 防撞；Board / Map V2 行内遇到 `working`/`blocked`/`waiting` 会话时点击主段执行就地切焦或轻接管，绝不向忙碌终端盲注新提示词。 |
| **G3** | **T3b 多行 fail-closed** | 仅 `safeForSendText === true`（单行、≤2,048 字、无控制字符、无占位符）允许走已有终端 `sendText`；多行提示词在 Confirm Dispatch 彻底隐藏「已有终端（单行）」选项，编辑态变多行实时切回 `launch` 并双重校验；`auto` 模式文案诚实说明多行新开会话。 |
| **G4** | **Worktree 未决 `setup` 脚本确认** | 遇到未决 Worktree `setup` 脚本时，在 Confirm Dispatch 中紧贴核心决策区下方渲染 `role="alertdialog"`（`data-testid="worktree-setup-alertdialog"`）并 `scrollIntoView`，提供「跳过 setup 脚本创建」与「在 Orca 中处理」；绝不使用 `window.confirm`，绝不静默跳过。 |
| **G5** | **跨工作区草稿隔离** | 全站统一 `actionKey` 命名口径（`ticket:<key>:<actionId>`、`map:<key>:<actionId>`、`map-container:<key>:<actionId>`），草稿严格按 `${canonicalWorkspaceKey}::${actionKey}` 隔离；切换规范工作区 `activeCanon` 立即关闭 `QuickSkillFloat`、`WorkspaceDispatchPresetPopover`、`newDemandOpen`、Confirm Dispatch 与未决确认条并清空旧仓未提交表单态。 |

### 1.4 静态审计禁词、架构边界与 Manifest 冻结红线

1. **Manifest 精确冻结（`plugins/mattpocock-deck/orca-plugin.json`）**：
   - **精确 8 项 `capabilities`**：`workspace:read`、`workspace:write`、`workspace:create`、`agent:read`、`agent:launch`、`terminal:send`、`settings:own`、`notifications:show`（零新增、零闲置、零越权 `host.call`）；
   - **精确 1 个只观测 Hook**：`agent.tool.after`（`onError: "pass"`，严守 M7 同步栈 O(1) 纯度）；
   - **精确 4 个 `events`**：`workspace.changed`、`workspace.created`、`workspace.removed`、`agent.status.changed`；
   - **精确 9 项 `settings`**（key / type / default / enum 零改动，仅允许优化 `notificationsEnabled` 与 `defaultDeliveryMode` 的 description 文案）；
   - **精确 2 个 `statusBarItems`**（`deck-workroute`、`deck-env`）、**精确 6 条 `commands`**（均 `when: "workspace"`）、**精确 1 个 `mcpServer`**（11 工具面不变）、**精确 1 个 HTML `panel`**（`whenHidden: "keep"`）。
2. **静态审计禁词零命中（`plugins/mattpocock-deck/src/__tests__/release-audit.test.ts`）**：
   - 生产源码零匹配：`project.setHidden`、`sidebar.right.toggle`、`orca plugin open`、`window.confirm`、`terminal.close`、`team-agent-router`；
   - 三份构建产物（`bundle/core.mjs`、`bundle/mcp-server.mjs`、`panel/app.js`）零字面量：`antigravity-session`、`ANTIGRAVITY_`、`com.google.antigravity`、`.gemini/antigravity`、`.gemini/config/plugins`、`window.confirm`、`terminal.close`、`team-agent-router`、`ui://matt-skills-deck`、`dsh-mattpocock-skills-deck`、`DSH harness`、`.gemini/config/plugins/mattpocock-skills-deck`、`/assets/chunks/`、`__MSD_CLASSIC_CHUNKS__`；
   - 面板面向用户可见文案新增审计门禁：零内部传输代号（`T1` / `T2` / `T3a` / `T3b` / `T3c` / `T4`）、零禁用字符字形（`▶` / `▾` / `▸` / `■`），图标一律用内联 Lucide 24-grid SVG；
   - 严守 M13 隐私边界：原始 `orcaSessionId` / `sessionId` 绝不透出到面板状态、桌面通知正文或日志导出包。
3. **架构与文件边界**：
   - `node:child_process` 仅限 `plugins/mattpocock-deck/src/orca-cli.ts`（本轮零新增子进程）；
   - `packages/mattpocock-deck/src/panel/` 严禁 `localStorage` 与 `node:*` 内置模块，严禁跨插件导入；
   - 绝不自动写盘 `docs/agents/workspace.yaml`、`AGENTS.md`、`~/.hermes/config.yaml`，绝不触碰 `~/.dsh/` 或 `~/.agents/.orca-skill-{digests,backups}`，绝不覆写 Orca 11 个保留技能名；
   - 窄侧栏 320 / 380 / 460 px × 明 / 暗 × 中 / 英 **0 横向溢出（`scrollWidth <= clientWidth`）、`.ms-main` 内 0 嵌套纵向滚动**；截图与对比图仅放 `/tmp`，绝不提交进 Git 仓库。

### 1.5 不在范围内（Out of Scope）

- `Team Agent Router` 插件的 UI 改造；
- 新增重型能力：派发弹层选模型/思考强度（`D3`）、编排波次预览与 TAR 勾选（`O6`）、手动 Reference 挂接入口（`F5`）、`suggest_next_steps` 面板气泡（`D-A`）、`Explicit Rule Opt-in`（`D-B`）、卸载清理与额度自动切换；
- 迁移面板至 Orca 声明式组件 `ui: "components"`（已由 `docs/adr/0001-detach-from-upstream-orca-native.md` 排除）；
- 向上游 Orca 申请 `chat.focus` Host API（仅备忘，本轮严格按 Host API 1.10 落地双轨合规降级）。

---

## 2. 壳层骨架、顶栏收口、真轻浮层与路由兼容（FS-01…FS-05）

### 2.1 一级工作台 Tab 收敛（6 → 3）与 320px 零溢出（FS-01）

一级 Tab 类型收窄为 `WorkbenchTabId = 'board' | 'map-v2' | 'workroute'`（保留既有内部 ID 字符串零破坏）：

| Tab ID | 中文短标（≤3 字） | 英文短标（≤9 字符） | 承载范围 | 徽章规则 |
|---|---|---|---|---|
| `board` | **看板** | **Board** | 工单列表、详情、快速新建与 Quick Dispatch | 不挂徽章（UI-fit 例外 4） |
| `map-v2` | **地图** | **Map** | 探索地图与规格容器卡片墙（文案去 `V2`） | 不挂徽章 |
| `workroute` | **运行态** | **WorkRoute** | 单流运行态（Pending Gate + 工单会话 + 编排运行） | 全一级 Tab 唯一徽章（见 §6.2） |

- **排布与 320px 零溢出规则**：`.ms-tabbar` 维持 36 px 宿主凹槽（`padding: 3px; gap: 2px; border-radius: var(--ms-radius-lg); background: var(--orca-muted)`）；3 颗 `.ms-tab` 使用 **`flex: 1 1 auto`**（按固有宽度等比分配余量，禁止 `flex: 1 1 0` 硬等分挤压 `WorkRoute`），`padding: 4px 8px`，字号 `--ms-text-control`（≤599px 为 12px/500，≥600px 为 14px/500）。320px 英文满负载（含 `99+` 徽章）总宽约 203px < 298px，彻底零溢出、零截断。
- **默认落点与切仓行为**：
  - 常规冷启动（无挂起 `pendingNavigationIntent`）固定落 `board`；
  - 有挂起意图时按 §2.5 路由表一次性消费（落 `checks`/`settings`/`skills`/`skill-quick-pick` 时底层默认 `board`）；
  - 切换规范工作区（`activeCanon` 变化）：保持当前一级工作台 Tab；严格触发护栏 G5 关闭所有临时弹层/草稿/未决确认条；若正停留在「环境与设置」次级视图则保持留在次级视图并按新工作区重探数据、清空旧仓未提交编辑态。

### 2.2 顶栏 4 件、按需切仓浮层与 `<360px` 宽度预算（FS-02）

顶栏容器保持高 `36px`（1px `var(--orca-border)` 下边线），收敛为精确 **4 件**，彻底删除 `<360px` `ms-topbar-more`（「···」溢出菜单）：

```text
[ ① 状态点/锁 + 工作区名 chevron-down ]  [ ② 派发预设胶囊 ]  [ ③ ✨ 技能 ]  [ ④ ⚙ 环境与设置(状态点) ]
```

1. **件 1 · 工作区触发钮（`data-testid="workspace-switcher-trigger"`）**：
   - 常态（`mode === 'follow'`）：28px 透明无边框按钮，`[6px 同步状态圆点]` + `[工作区名 ellipsis]` + `[16px Lucide chevron-down]`；原独立 `sync-status-badge` 收编于此（`idle` `--ms-success`、`loading` `--ms-info-accent`、`reconnecting/disconnected` `--ms-warning-accent`、`degraded` `--ms-danger-accent`），完整路径与状态写入 `title`。
   - 固定态（`mode === 'pinned'`）：左侧圆点替换为 **16px Lucide `lock`**，附 `1px solid var(--orca-border)` + `background: var(--orca-secondary)` 中性描边底（禁止琥珀色块）。
   - 按需点击展开 `.ms-dropdown-*` 工作区轻浮层：`pinned` 时首项置顶「恢复跟随宿主（`<hostName>`）」；主列表 32px 项高（当前项带 Lucide `check`，宿主仓带中性「宿主」标）；底部经 1px 分隔线附「刷新当前快照」（Lucide `refresh-cw`，调用 `sync.refreshCurrent(true)`），替代原顶栏常驻刷新钮。
2. **件 2 · 工作区派发预设轻入口（`data-testid="workspace-preset-trigger"`）**：
   - 28px 按钮，r8，`font-size: var(--ms-text-xs); font-weight: 500;`；跟随全局时透明 ghost 展示生效 Agent 短名（`≥460px` 且 Surface/模式非 `auto` 时附简短后缀如 `claude · Chat` / `claude · WT`）；存在本仓任意覆写时左侧显示 **6px `var(--orca-primary)` 实心圆点** + 1px `var(--orca-border)` 轻描边。点击展开 `WorkspaceDispatchPresetPopover`（详见 §3.1）。
3. **件 3 · 快捷技能图标钮（`data-testid="quick-skill-trigger-btn"`）**：28×28 透明图标钮（Lucide `sparkles` 16px），打开态 `.is-active` 走 `var(--orca-accent)`，320px 常驻不折叠。
4. **件 4 · 「环境与设置」图标钮（`data-testid="env-settings-trigger-btn"`）**：28×28 透明图标钮（新增 Lucide `settings` 16px），打开态 `.is-active` 走 `var(--orca-accent)`，右上角承载 6px 状态点（见 §2.4）。

**三档宽度预算（粗样 `#69` 实测 320px 工作区钮宽 178.5px，零溢出）**：

| 宽度档位 | padding / gap | 件 1（工作区） | 件 2（派发预设） | 件 3 / 件 4 |
|---|---|---|---|---|
| `≥ 460px` | `4px 8px` / `gap: 6px` | `flex: 1 1 auto; min-width: 120px` | `max-width: 148px`（`Agent` + 可选短后缀） | 各 28×28 |
| `360–459px` | `4px 6px` / `gap: 4px` | `flex: 1 1 auto; min-width: 108px` | `max-width: 104px`（`Agent` + 短后缀 ellipsis） | 各 28×28 |
| `< 360px`（320px） | `4px 6px` / `gap: 4px` | `flex: 1 1 auto; min-width: 100px` | **仅展示 Agent 短名**（`max-width: 76px` ellipsis + 覆写蓝点） | 各 28×28 |

### 2.3 空心 `prefs-popover` 与 `paneBarPos` 清理清单（FS-02）

- `panel/shell/AppShell.tsx`：删除 `prefsOpen` 状态/引用/事件监听、`handleToggleLocale`、`prefs-popover-btn` / `prefs-popover` / `locale-toggle-btn` / `prefs-open-settings-btn`、旧 `.ms-ws-select`、`follow-toggle`、`onboarding-guide-pill`、`sync-status-badge`、`refresh-btn`、`ms-topbar-more` 及 `PANE_BAR_POS` / `data-pane-bar-pos`。
- `panel/styles/base.css` & `narrow-pane.css`：删除 `.ms-prefs-anchor` / `.ms-prefs-popover*`、`.ms-topbar-more`、`.ms-btn.is-follow` / `.is-pinned` / `.ms-follow-dot` 及旧窄栏顶栏隐藏补丁。
- `panel/state/shared-prefs.ts`：删除无消费方的 `PaneBarPos` 与 `PANE_BAR_POS`，**保留** `parseSharedPrefs` 对历史键 `matt-deck:pane-bar-pos` 的静默忽略兼容（守住 `upgrade.test.ts` 与 `release-audit.test.ts`）。
- `config/copy/panel.yaml`：清理 `shell.prefsOpen` / `shell.prefsTitle` / `shell.prefsMoreSettings` 后重跑 `npm run gen:config`。

### 2.4 「环境与设置」整页次级视图、齿轮状态点与唯一「重开引导」落点（FS-03）

- **承载形态**：面板内整页覆盖次级视图（`EnvSettingsView.tsx`），**不采用侧滑抽屉**。打开时保留顶栏 36px，用 36px 固定返回头（`← 返回` 24px Lucide `arrow-left` + `环境与设置` 14/600 标题 + 右侧 28×28 全局刷新图标钮）**替换** `.ms-tabbar`，底层 `.orca-tab-host` 通过 `hidden` 保活并在退出时恢复滚动位与焦点。
- **退出路径（3 条）**：点击 `← 返回`、再次点击顶栏 `⚙` 齿轮钮、或按 `Esc`（焦点不在输入框且无打开的内联确认条时）。
- **三分区互斥分段控件（彻底砍掉原 Settings 4 子 Tab 与冗余「全部」`C9`，三分区 `hidden` 保活）**：
  - `env`（**环境** / **Checks**）：① `BackendSelectorSection` + `CheckChainSection`（`C8` 压扁：后端默认折叠为单行「当前后端 + 切换」，检查汇总+失败项+折叠「已通过」合并为单卡）；② 精简 Orca 环境体检（`vmDoctor`）动作（移出容易与 `Deck Checks` 混淆的「切换 Orca PR Checks」）；③ **唯一「重开引导」轻量行**（`data-testid="env-onboarding-reentry"`，彻底删除顶栏引导胶囊、Checks 页首卡与 `PrefsSection` 重复行；展示「新手引导」+ `x/4` 徽章 +「重新打开新手引导」，`onboardingState.regressed === true` 时上浮至 `env` 顶部作 `Callout(tone="warning")`）。
  - `skills`（**技能同步** / **Skills**）：① 去重后的 `AgentReadinessCard`（移除重复全局默认 Agent 下拉，仅展示只读生效 Agent 摘要 + 跳「设置」/「恢复全局」轻链 + 4 态就绪与 Hermes/DSH 指引）；② `SkillInstallBar` 完整迁入此处（`C7`：独立 `SkillLang`、`global-shared` 真源与多 Agent 投影、冲突 `alertdialog` 覆盖、`symlink-blocked` 复制路径）。
  - `settings`（**设置** / **Settings**）：3 大紧凑分组（无冗余「全部」`C9`、无重复刷新钮，见 §3.4）。
- **顶栏齿轮 6×6 px 状态点优先级（冷启动加载期无旧错时不亮防闪烁）**：
  1. **红点（`danger`：`var(--orca-destructive)`）**：`connectionStatus === 'disconnected'`、快照 `syncState === 'degraded'`、Deck Checks 含明确 `fail` 项、或 `onboardingState?.probeError`；
  2. **琥珀黄点（`warning`：`--ms-warning-accent`）**：`connectionStatus === 'reconnecting'`、引导未全过且已收起（含 `regressed`）、Deck Checks 未全通过但无 `fail`、或生效 Agent 技能投影为 `'needs-sync' | 'dir-missing' | 'shadowed'`（含本地冲突/`symlink-blocked`/目录权限受限）；
  3. **蓝点（`info`：`--ms-link-fg`）**：无红/黄点，仅因 `hermes` 处于 `'manual-config'`（未配 `external_dirs`）需手动配置；
  4. **无点**：其余干净常态。
  - **点击齿轮默认落点**：仅因技能投影触发黄/蓝点（连接与 Deck Checks 正常）时默认落 `skills` 分区，其余默认落 `env` 分区。

### 2.5 6 条 Orca 命令与 8 个 `NavigationIntentView` 向后兼容路由矩阵（FS-04）

Worker 侧 `orca-plugin.json` 的 6 条命令、`worker/orca-types.ts` 全部 8 个 `NavigationIntentView` 字面量与 `DeckNoticeEvent['action']` 零删改。面板侧在 `panel/main.tsx` 实现统一路由函数 `applyNavigationTarget(store, { view, filter, ticketKey })`：

#### A. 6 条 Orca 命令兼容映射
| 命令 ID | Worker 行为（不变） | 面板新落点 |
|---|---|---|
| `mattpocock-deck.open-workroute` | 消费未过期挂起意图或发 `{ view: 'workroute' }` | 关次级视图与浮层 → 激活 `workroute`（有挂起意图则按 B 表路由） |
| `mattpocock-deck.new-demand` | 发 `{ view: 'new-demand' }` | 关次级视图与浮层 → 激活 `board` → `newDemandOpen = true`，清 `selectedTicketKey` |
| `mattpocock-deck.refreshStatus` | 强制刷快照 + 更状态栏 + 发 `deck.notice(switchTab: 'board')` | 通知「查看」→ 关次级视图与浮层 → 激活 `board` |
| `mattpocock-deck.focus-active-ticket` | Worker 多目标聚焦（见 §6.4，取消硬性 `requireTerminal`） | 若命中 Gate/Chat 附派 `{ view: 'workroute', filter: 'attention', ticketKey }` |
| `mattpocock-deck.run-skill` | 发 `{ view: 'skill-quick-pick' }` | 关次级视图（底页不变）→ 打开真轻 `QuickSkillFloat` 并聚焦搜索框 |
| `mattpocock-deck.runChecks` | 跑检查 + 更 `deck-env` + 发 `{ view: 'checks' }` + `deck.notice(switchTab: 'checks')` | 打开「环境与设置」落 `env` 分区（关 `QuickSkillFloat`）；通知「查看」走同一映射 |

#### B. 8 个 `NavigationIntentView` / `switchTab.tab` 兼容映射
| 输入 `view` / `tab` | 可选子锚点 (`filter` / `ticketKey`) | 底层 `activeTab` | `envSettingsSection` | 浮层 / 页内动作 |
|---|---|---|---|---|
| `'board'` | `ticketKey?` | `'board'` | `null` | 关 `QuickSkillFloat`；有 `ticketKey` 则选中该票 |
| `'map-v2'` | `ticketKey?` | `'map-v2'` | `null` | 关 `QuickSkillFloat`；有 `ticketKey` 则定位地图/子票 |
| `'workroute'` | `filter?: 'attention' \| 'orchestration'` | `'workroute'` | `null` | 关 `QuickSkillFloat`；切换单流过滤段（默认 `'all'`）；有 `ticketKey` 则定位高亮/展开行内回复 |
| `'new-demand'` | — | `'board'` | `null` | 关 `QuickSkillFloat`；`newDemandOpen = true`，清 `selectedTicketKey` |
| `'checks'` | — | 不变（冷启动 `'board'`） | `'env'` | 关 `QuickSkillFloat` |
| `'settings'` | `filter?: 'prefs' \| 'templates' \| 'logs' \| 'local'` | 不变（冷启动 `'board'`） | `'settings'` | 关 `QuickSkillFloat`；`templates`/`logs` 自动展开对应折叠分组并滚动锚定 |
| `'skills'` | `filter?: 'sync' \| 'install' \| 'doc:<name>'` | 不变（冷启动 `'board'`） | `doc:<name>` 时 `null`；其余 `'skills'` | `doc:<name>` 打开 `QuickSkillFloat` 原地展开双语详情；其余关浮层进技能同步 |
| `'skill-quick-pick'` | `filter?: '<query>'` | 不变（冷启动 `'board'`） | `null` | 打开真轻 `QuickSkillFloat` 聚焦搜索框（带 `filter` 预填词） |

### 2.6 `QuickSkillFloat` 真轻浮层（解决 `S-35` 并取代原 `Skills` 一级 Tab，FS-05）

- **绝不遮蔽底层工作台**：`AppShell.tsx` 中 `.orca-tab-host` 的 `hidden` 条件改为 **`hidden={delivery !== null || envSettingsSection !== null}`**，打开 `QuickSkillFloat` 零隐藏、零重排、零滚动跳动。
- **定位、露底与 `z-index`（含 `#69` 微调 3）**：
  - 挂载于 `.ms-shell` 顶层浮层位（与 `.ms-main` 兄弟），`position: absolute; top: 40px; z-index: 50;`（对齐全站 `5/15/50/65/70` 阶梯），容器遵循 UI-fit 2-17a（`1px solid var(--orca-border)`、r8、半透明 `--orca-popover` + `backdrop-filter: blur(8px)`、`--ms-shadow-floating`）；
  - 列表态：`≥380px` 宽 `min(348px, calc(100% - 16px))` 右距 8px；`320–379px` `left: 6px; right: 6px;` 明确露出底页左右边缘；限高 `max-height: min(380px, calc(100% - 56px))` 露出底页下方；`.ms-quick-skill-list` 为弹层独立滚动区（`overscroll-behavior: contain`，纳入 `browser-harness` 浮层白名单）；
  - 阅读态（原地展开 `SkillDetailReader`）：同容器切换，高度放宽至 `max-height: calc(100% - 56px)`，`≥380px` 宽放宽至 `min(420px, calc(100% - 16px))`。
- **单行 32px 紧凑行与交互**：
  - 40px 单行搜索头：`[32px 搜索框]` + `[n/27 计数]` + `[24px Lucide x 关闭钮]`；
  - 每行严格 **32px 单行**：6px 重要度圆点 + 等宽 `/<name>`（`--ms-link-fg`）+ 单行省略双语简介（完整放 `title`）+ 右侧 24×24 幽灵文档钮（新增 Lucide `book-open`，`data-testid="quick-skill-doc-<name>"`，`stopPropagation()` 原地展开双语 `SkillDetailReader`）；
  - 点击行 / `Enter` → 关闭浮层并 Quick Dispatch；`Shift+Click` / `Shift+Enter` → `forceConfirm: true` 打开 Confirm Dispatch；`ArrowUp/Down/Home/End` 导航；`ArrowRight`（光标在末尾无选区）原地打开文档；
  - 28px 极简底栏：左提示快捷键或缺失摘要，右 ghost 链「技能同步」（`data-testid="quick-skill-open-sync-btn"`）一键跳「环境与设置 → 技能同步」；
  - **原地双语 `SkillDetailReader` 退栈**：复用 3 层阅读栈（`SKILL_STACK_MAX = 3`）+ 零请求双语切换 + 目录大纲 + 复制路径 + 编辑器打开 + 底部主钮「派发 `/<name>`」；栈深 `>1` 按 `Esc`/`← 返回上一层` 弹栈，栈深 `===1` 退回列表态并**保留搜索词、滚动位与搜索框焦点**；点击外部/切 Tab/切工作区/点 `×` 关闭浮层并还焦。

---

## 3. 配置真源统一、工作区派发预设与单通道 Toast（FS-06…FS-10）

### 3.1 `WorkspaceDispatchPresetPopover` 与三层继承模型（FS-06）

独立挂载于顶栏 `[data-testid="workspace-preset-trigger"]`（`z-index: 50`，`min-width: 248px; max-width: min(308px, calc(100vw - 16px))`，`role="dialog"`，点击外部/`Esc`/切工作区关闭并还焦），改动即实时落盘 `ui-prefs.json`，**彻底解耦于「必须发一票」**：

1. **浮层头（28px）**：工作区名（单行省略）+ 来源标（`跟随全局` / 带 6px `--orca-primary` 圆点的 `已覆写`）+ 条件按钮「恢复跟随全局」（`data-testid="workspace-preset-reset-all"`，存在任意覆写时显示）；
2. **3 项高频核心控件（选中即写）**：
   - **Agent（`workspace-preset-agent`）**：首项 `跟随全局（{globalDefaultAgent}）`（传 `{ agent: null }`），其余列已装 Agent（远端/不可用降级为紧凑文本输入+保存/清空）；引起 `Effective Agent` 变化时自动触发 §5.4 静默技能投影；
   - **会话形态 / Surface（`workspace-preset-surface`）**：`跟随全局（{label}）` / `跟随 Orca 设置（自动）` / `Chat 会话` / `终端会话`；
   - **默认派发模式（`workspace-preset-mode`）**：`跟随全局（{label}）` + §4.2 诚实文案三档（非 Git 仓禁用 `ticket-worktree` 并附提示）；
3. **默认折叠 `<details>`「更多本仓选项」**（`autoFocus` 或 `baseBranch` 已覆写时标题附 6px 指示点）：派发后自动切焦（跟随全局/开/关）+ Ticket Worktree 基线分支（仅 Git 仓，经 `validateBaseBranch` 校验）；
4. **底栏**：左 12px muted「仅作用于本工作区新派发」，右 ghost 链「全局默认设置 →」（`workspace-preset-open-global`）直达「环境与设置 → 设置」。

**三层单向继承链（零越层污染）**：
```text
One-off Dispatch（仅本次派发瞬时参数）
  > Workspace Override（ui-prefs.json['matt-deck:dispatch:ws:<wsHash16>']）
    > Global Default（orca.settings）
      > Built-in Fallback（claude / auto / auto / autoFocus=true）
```
- **Layer 1 全局默认**：写 `orca.settings`，绝不触碰任何工作区 `ui-prefs.json` 覆写，不打断在跑会话；
- **Layer 2 本工作区覆写**：写当前工作区 `ui-prefs.json` 键，绝不写 `orca.settings`，不影响其他工作区；
- **Layer 3 单次派发**：纯内存瞬时载荷（`SplitDispatchButton` 指定 Agent、Confirm Dispatch 未勾选保存、`MapOrchestrationSheet` 逐票 Agent），绝不写入 `ui-prefs.json` 或 `orca.settings`。

### 3.2 根治 `dispatch-override.ts` + `AppShell.tsx` 静默清空 `launchSurface`（FS-07）

1. **`shared/dispatch-override.ts` 补齐 7 字段同构 Schema**：与 `worker/orca-types.ts:33-42` 及 `worker/delivery.ts:125-165` 100% 对齐，完整解析与序列化 `defaultMode`、`agent`、`launchSurface`、`autoFocus`、`baseBranch`、`model`、`effort`；
2. **新增三态可清除纯函数 `mergeWorkspaceDispatchOverride(prev, workspacePath, patch, now?)`**：
   - `patch` 键省略或 `undefined` → 保持 `prev` 原值（杜绝部分更新清空未触碰字段）；
   - `null`（或字符串 `trim() === ''`）→ 显式清除该字段覆写；
   - 合法非空值 → 写入新值；
   - 合并后 7 个受管字段全空 → 返回 `null`（调用方自动执行 `deck.prefs.remove` 删键，绝不留 `{ workspacePath, updatedAt }` 空壳引发顶栏蓝点假阳性）；
3. **`AppShell.tsx` `handleSaveWorkspaceOverride` 接线**：改用 `mergeWorkspaceDispatchOverride`，返回 `null` 时自动调用 `handleResetWorkspaceOverride()` 并联动刷新 `loadAgentCatalog()`。

### 3.3 三套存储边界与 Deck vs Orca 宿主设置分工（FS-08）

| 存储载体 | 唯一归属配置 | 热同步与写盘规则 |
|---|---|---|
| **`orca.settings`**（`settings:own`） | Manifest 精确 9 项全局默认 | **双向热同步**：Worker 与 Panel（`DeckPanelBridge` 增量透出可选 `settings` / `files`）均订阅 `orca.settings.onDidChange`；仅 `dataDir` 维持重载生效，其余 8 项秒级生效（外部改 `defaultAgent` 同步触发 §5.4 静默技能投影，改 `notificationsEnabled` 实时启停 `orchestrationWatcher`）；严禁镜像进 `ui-prefs.json` |
| **`<dataDir>/ui-prefs.json`** | 4 类活跃键：`matt-deck:locale`、`matt-deck:skill-lang`、`matt-deck:dispatch:ws:<wsHash16>`（LRU-64）、`matt-deck:onboarding:{proj\|ws}:<hash16>` + 静默保留 3 个历史键（`antigravity-send-mode`、`auto-inline-bar`、`pane-bar-pos`） | 经 `deck.prefs.{get,set,remove}` 读写并回推 `prefsEntries`；`matt-deck:dispatch:ws:*` 变更在 Worker `onOk` 触发 §5.4 静默投影并推 `deck.changed(['checks','skills'])` |
| **`~/.dsh/mattskillsdeck/settings.yaml`** | 仅保留 2 项活跃读写：`templates`（动作提示词覆盖）、`debug.enabled`（详细日志开关） | **底层文件只读兼容不删除、不搬迁**；经 `settingsPhones.ts` 局部补丁写盘，100% 无损保留旧 DSH `workspaces.*` / `ui.*` / `debug.sampleRate` / `version`；严禁写入任何 Orca 配置键 |

**Deck「环境与设置 → 设置」vs 宿主设置分工**：
- **高频 5 项在 Deck `settings` 分区直接读写同一 `orca.settings` 真源**：`defaultAgent`（走 `deck.agents.setDefault`）、`launchSurface`、`defaultDeliveryMode`、`dispatchAutoFocus`、`notificationsEnabled`（经 `window.orca.settings.set`，无桥接的 SSR/测试环境优雅只读回显）；
- **低频/专家 4 项仅在宿主设置页编辑**：`dataDir`、`defaultModel`、`defaultEffort`、`deliveryAutoEnter` 在 Deck `settings` 底部以 1 行 muted 只读摘要展示，并指明路径 `Orca 设置 → 插件 → Orca MattPocock Deck`；
- **宿主语言 `orca.locale` 默认跟随修复**：修复 `rpc-router.ts:639` 丢弃 `hostLocale` 与 `shared-prefs.ts:55` 硬回退 `'zh'` 缺陷；`settings` 分区提供三态分段 `跟随 Orca（默认） | 中文 | English`（选跟随即删 `matt-deck:locale`），Worker 缓存 `hostLocale` 供状态栏冷启动使用；
- **工作区覆写与 `SkillLang`**：`settings` 分区仅在有本仓覆写时展示单条只读 Callout（含「打开预设」/「恢复跟随全局」）；`SkillLang` 唯一留在 `skills` 分区与未毕业 Onboarding Stage 1。

### 3.4 遗留 `settings.yaml` UI 隐藏、模板折叠与一步日志导出（FS-09）

1. **旧 DSH 字段彻底隐藏**：删除 `LocalSettingsCard.tsx`（及「查看原始设置 JSON」`local-settings-raw-json`），UI 层零暴露 `workspaces[*].{statusBar,deckTools,suggest,bannerFolded,noRepoDismissed,subwsMarkAutoShown,unopened}`、`ui.{stateFilter,sortKey,sortDir,labelClicks}`、`debug.sampleRate`、`version`。
2. **「环境与设置 → 设置」3 紧凑分组（间距 8px，零重复刷新钮）**：
   - 分组 1「界面语言与全局派发默认」（默认展开）；
   - 分组 2「动作提示词模板」（**默认折叠**，36px 整行折叠头带 `默认 27 项` / `已覆盖 K/27`；深链 `filter: 'templates'` 自动展开；展开后工具条 `已覆盖(K) | 核心动作 | 全部` + 搜索框，每条模板压缩至 **36–40px 单行**，技术 `id · vN` 与 `{var}` 移入展开预览/编辑器，**全局手风琴互斥**）；
   - 分组 3「诊断与日志」（默认折叠/紧凑 2 行，`filter: 'logs'` 自动展开；单行 `详细诊断日志` `role="switch"` + 动作行「导出诊断日志包」/「打开日志目录」/「清理历史日志」内联 `alertdialog`）。
3. **日志导出改零权限 `orca.files.saveAs` 一步保存与三级无缝降级**：
   - 契约增量扩展（零破坏）：`LogsExportRequest` 追加可选 `includeContent?: boolean`；`LogsExportData` 保留必填 `exportPath`/`sizeBytes`，追加可选 `content?: string`（脱敏 UTF-8，硬上限 8 MiB，超 48 KiB 自动经 `rpc-chunk.ts` 分片，严守 `SENSITIVE_KEY_RE`/`SENSITIVE_VAL_RE` 与 M13 零 `sessionId`）、`suggestedName?: string`（`[a-zA-Z0-9._-]+`，不含路径）、`contentOmitted?: boolean`；
   - **主路径**：点击「导出诊断日志包」→ 调 `deck.logs.export({ cwd, includeContent: true })` → 若 `window.orca?.files?.saveAs` 可用、有 `content` 且 `userActivation` 有效，立即调 `saveAs` 弹出原生保存框；`saved` 弹单条 `success` Toast，`cancelled` 弹 `info` Toast 并在内存暂存 `content` 60 秒供一键重试；
   - **降级 A（手势过期 / `not_permitted`）**：内存暂存 `content` 60 秒，原按钮切为「保存到文件…（`<size>`）」，二次点击同步（零 `await`）调 `saveAs` 后释放缓冲；
   - **降级 B（无 `saveAs` / Headless / >8 MiB）**：无缝回落既有 `exportPath` 展示条 +「打开所在目录」+「复制路径」。

### 3.5 单通道 Toast 管线、全站 `z-index` 单阶梯与纯 CSS 垂直避让（FS-10，含 `#69` 微调 1/3）

- **彻底清理双通道与死桶**：删除 `main.tsx` 的 `NoticeHub` 与 `<NoticeToast>`、`toast-hub.ts` 的 `createHostNoticeToastCoordinator`、`styles/orca.css` `.orca-notice-toast*`、`styles/base.css` 裸 `.ms-toast` 固定定位、以及 `store.ts` 零读写的 `bucket.notifications` 与 `applyNotifications`（Worker 侧 `deck.notifications.{list,ack}` passthrough 保持零破坏）；修复 `checks/index.tsx` 等省略 `tone` 导致失败弹绿条缺陷（P-72）。
- **单一管线**：`main.tsx` 创建唯一 `toastHub` 传入 `<AppShell>`，全面板只渲染底部唯一 `<ToastBar>`（每条带 16px Lucide 语义图标 + 3px 左侧色条，hover/focus 暂停计时）；`deck.notice` 经 `pushNoticeToToast` 入队（`info` 3.5s / `warning` 5s / `error` `persist: true`；`switchTab` 动作统一走 `applyNavigationTarget`）；W-28 500ms 同窗防相反语气规则内聚在单一 `ToastHub` 内部（`source: 'panel' | 'host'` 合并为单条 `warning` 并保留双方按钮）。
- **全站唯一 `z-index` 阶梯与吸底栏贴底 / Toast 垂直避让**：
  - `5`：页内 sticky 头/底栏（`.ms-detail-header`、`.ms-detail-footer`、`.ms-skills-reader-top/bot`）
  - `15`：Confirm Dispatch 吸底栏（`.orca-subview-actions`）
  - `50`：顶栏轻浮层（`QuickSkillFloat`、`WorkspaceDispatchPresetPopover`）
  - `65`：唯一全局 Toast 层（`.ms-toast-layer`）
  - `70`：顶层 Portal 菜单层（`#dropdown-layer` / `.ms-dropdown-menu`，永远压过 Toast）
  - **吸底贴底与避让 CSS（纳入 `#69` 微调 1）**：`.orca-tab-host` 设 `flex: 1 1 auto`，`.ms-detail-footer` 与 `.orca-subview-actions` 配 `margin-bottom: calc(-1 * var(--ms-main-pb))` 消除短正文悬空；Toast 底部偏移用纯 CSS `:has()`（Confirm 自身发送错仅由表单内 `Callout` 呈报，不叠加底部 Toast）：
    ```css
    .ms-shell-root { --ms-toast-bottom: 8px; }
    .ms-shell-root:has(.orca-tab-host:not([hidden]) .ms-detail-footer, .orca-tab-host:not([hidden]) .ms-skills-reader-bot) {
      --ms-toast-bottom: 58px;
    }
    .ms-shell-root:has(.orca-subview-actions) {
      --ms-toast-bottom: 64px;
    }
    ```

---

## 4. 高频派发收口、Confirm Dispatch 重排与看板/地图减噪（FS-11…FS-14）

### 4.1 详情页统一吸底 `SplitDispatchButton` 与 5 类元数据全链路补齐（FS-11）

1. **移除旧 3 按钮栏与空转 `context`**：删除 `TicketDetail.tsx` 与 `MapTicketDetailDrawer.tsx` 正文内的 `.ms-detail-actions-bar` 与 `mode: 'context'` 按钮（`config/copy/cards.yaml` 标记 `card.context` 退役；TS 联合类型暂留 `'context'` 兼容内部签名）。
2. **统一落位 `DetailShell` 吸底栏（`.ms-detail-footer`）**：使用 `SplitDispatchButton` `variant="primary"`、主段与 `[▾]` 统一 **32px**（`--ms-control-h`，`<360px` 自动走 `.ms-short-cta`）；`TicketDetail` 的替代动作 `actions.slice(1)`（≤3 项）转入 `extraItems`；归档且无提示词的地图抽屉不渲染 `footer`；全量透传 `liveState`、`hasDraft`、`worktreeMeta`、`onTicketWorktree`、`agentCatalog`。
3. **5 类漏传元数据补齐契约（新增共享纯函数 `remoteIssueUrlOf(raw?)`：仅 `/^https?:\/\//i` 返回，本地路径绝不传 `issueUrl`）**：
   - `MapTicketDetailDrawer.tsx`：全 5 条回调补传 `ticketKey`、`actionKey`（`map-container:<key>:<id>` 或 `map:<key>:<id>`）、`issueUrl = remoteIssueUrlOf(urlText)` 及 `forceNewTerminal: true`；
   - `features/map-v2/index.tsx`（`MapProfileHeader.onTriggerContainerAction`）：`buildContainerPromptPayload` 补出稳定 `id`（`'spec-split' | 'spec-complete' | 'spec-execute' | 'map-complete' | 'map-execute'`），补传 `ticketKey`、`actionKey`、`issueUrl`；
   - `features/map-v2/index.tsx`（`MapTicketCard` 全部 5 handler）：补传 `issueUrl = remoteIssueUrlOf(p.url)`；
   - `features/board/TicketDetail.tsx`（主动作 + 次级动作）：补齐 `actionKey: \`ticket:${item.key}:${action.id}\``（与 `BoardList.tsx` 同键联动草稿）。

### 4.2 `SplitDispatchButton` 菜单瘦身、滚动限高与诚实文案（FS-12）

1. **彻底剥离工作区持久设置**：删除 `ws-mode`、`ws-autofocus`、`ws-reset` 及菜单页脚可写复位钮；保留 **3 组 + 1 只读页脚**（默认未展开 **≤9 项**，含 `extraItems` **≤12 项**）：
   - 组 1（单次派发目标）：`新开会话派发`、`Ticket Worktree`（已有 Worktree 扁平为「跳转到 Worktree (#N)」+「另建副本」，**砍掉二级折叠壳 `ticket-worktree-more`**）、`编辑提示词 / 选择目标…`（去 `(Confirm Dispatch)`）；
   - 组 2（条件显示，仅 `installedAgents.length >= 2`）：`单次用指定 Agent 派发`（当前 Effective Agent 置顶，最多直出 5 项，超出折叠为「更多 Agent (+N)」使用 Lucide chevron，绝不污染持久配置）；
   - 组 3（可选 `extraItems`，硬上限 3 项）；
   - 只读页脚：`当前生效：{effectiveAgent} · {全局默认 | 工作区预设}`。
2. **`.ms-dropdown-menu` 限高与滚动修复**：`max-height: min(360px, calc(100vh - 12px)); overflow-y: auto; overscroll-behavior: contain;`，`clampDropdownPosition` 动态返回 `{ top, left, flipped, maxHeight }` 避让视口且不遮挡触发钮；全局捕获阶段 `scroll` 监听放行 `menuRef.current?.contains(ev.target as Node)`，防止菜单内滚动自关。
3. **全仓统一诚实派发模式文案（底层枚举零改动）**：
   - `auto`：`自动（按内容择路）` / `Auto (Smart route)` — 「单行短指令优先复用空闲终端；多行工单自动新开会话，已绑定工单优先回原会话。」
   - `new-terminal`：`始终新开会话` / `Always new session` — 「每次派发都在当前工作区按所选会话形态（Chat / 终端）开启全新会话。」
   - `ticket-worktree`：`独立 Ticket Worktree` / `Ticket Worktree` — 「为每张工单创建或跳转独立 Git worktree 与会话并行推进（非 Git 仓库退回新开会话）。」

### 4.3 `Confirm Dispatch` 首屏重排与清除内部代号（FS-13，含 `#69` 微调 2）

保持 `.orca-subview` 单页单滚动流与 36px 吸底主动作钮，**从上到下重排为 6 段**（320px 首屏预算 ~432px，免滚同屏见核心决策 + 折叠预览 + 主按钮）：

1. **吸顶头栏（~40px）**：返回图标钮 + `确认派发 · #key 标题` + 条件「恢复原模板」；
2. **原因/恢复横幅（条件）**：紧凑 `Callout`（`relay_failed` 附「新开会话发送 / 复制提示词 / 重试」）；
3. **核心决策区（提至首屏顶部）**：派发目标单选组（`新会话`、`Ticket Worktree`、条件显示的 `已有终端（单行）`）+ 2 列联动参数网格（`<360px` 折单列；**补齐 `ticket-worktree` 漏渲染的 `Surface` 下拉**；不夹带 `D3` 模型选择）+ `派发后自动切焦到目标会话` 单行开关；
4. **Worktree 未决 `setup` 确认条（条件，紧贴目标区下方）**：`role="alertdialog"`（`worktree-setup-alertdialog`）自动 `scrollIntoView` 并聚焦；
5. **提示词限高/可折叠预览区**：
   - 默认展开仅当 `needsInput` / `remote_over_cap` / `hasRestoredDraft`（`needsInput` 挂载即聚焦并选中首个 `【…】`）；
   - **微调 2 防露头与零嵌套滚动**：折叠态 3 行预览（`-webkit-line-clamp: 3`）用 **`margin` 替代 `padding-bottom`** 防止 WebKit 第 4 行在 padding 区露头；展开态 `<textarea>` 随 `scrollHeight` 自动增高并设 `overflow: hidden`；底部 1 行 muted 显示工作区路径；
6. **错误 `Callout` + 吸底主动作栏（`.orca-subview-actions`，320px 亦单行并排：`取消` 自适应 + `确认派发` `flex: 1 1 auto`，Lucide `play` 16px）**。
- **彻底清零内部传输代号**：面向用户可见文案中 `T1` / `T2` / `T3a` / `T3b` / `T3c` / `T4` 出现次数必须为 **0**（`新终端 (T1)` → `新会话` / `New session`，`Ticket Worktree (T2)` → `Ticket Worktree`，`已有终端 (T3a · 单行)` → `已有终端（单行）` / `Existing terminal (single-line)`；Surface 统一为 `会话形态` / `Surface`：`跟随 Orca 设置（自动）` / `Chat 会话` / `终端会话`）。
- **多行 T3b fail-closed**：`!canSendTextSafely` 时**不渲染** `orca-delivery-mode-type`，必要时（有终端或 `multiline_relay_unavailable`）在目标组底显示 1 行 muted 说明；编辑态由单行变多行立即切回 `'launch'` 并双重校验。

### 4.4 看板单钮 `+ 新建`、空态收敛与地图操作减噪（FS-14）

1. **看板工具栏去伪 Split**：移除 `.ms-board-new-split` 与伪 `[▾]`，右端收敛为单颗 28px 主按钮 `+ 新建` / `+ New`（`new-demand-toggle-btn`，`<360px` 显示 `新建`/`New`），单击展开内联 `NewDemandCards`；在 `NewDemandCards` 顶栏右侧并排提供 `手动建票`（沿用 `data-testid="board-open-create-btn"`）+ 24px Lucide `x` 关闭钮。
2. **三处空态统一收敛**：
   - Board 筛选无匹配：主 `清除筛选` + 次 `新建`；
   - Board 工作区真空：主 `发起新需求`（展开 `NewDemandCards`）+ 次 `手动建票`；
   - Map 无容器：主 `新建探索地图`（跳 Board 展开 `NewDemandCards` 预设 `explore`，去 `V2` 且不硬编码他页按钮名）；
   - WorkRoute 工单会话空态：按看板存量智能分流（`openCount > 0` → `去看板派发` 仅切看板且 `setNewDemandOpen(false)`；`openCount === 0` → `发起新需求` 展开 `NewDemandCards`）；编排空态文案去 `V2` 改为 `去地图编排`。
3. **地图减噪**：
   - **`MapProfileHeader`（`C5`，高度 `≤160px`，粗样实测 `115.6px`）**：动作行收敛为最多 2 钮（32px 主动作 + 32px 描边 `编排此图`）+ `···`（`map-v2-header-more` 收拢 `查看档案` 与 `打开来源`）；描述 2 行省略且空时不占位；`同步详情` 仅在 `hasFeedAlert` 时渲染；
   - **砍 `MapTicketCard` 冗余「详情」钮**：删除 `map-v2-card-detail-*`，整卡可点打开详情（阻塞跳链与动作行 `stopPropagation`），保留标题按钮 `map-v2-card-open-*` 键盘可达；
   - **砍 `MapContainerSelector` 双刷新**：删除 `map-v2-refresh-btn`，由顶栏全局刷新引起 `bucket.rev` 变化自动递增 `refreshNonce` 重拉 `live` 详情（失败保留 `map-v2-retry-btn`）；`≥460px` 下归档分段与容器 `<select>` 合并为单行（`C4`）；
   - **`MapOrchestrationSheet` 升为 `DetailShell` 子视图**：默认折叠逐票 Agent 矩阵（`data-testid="map-orch-tickets-toggle"` 显示 `纳入工单：已选 X/Y 张 · 全部跟随主控 / K 票指定 Agent` + `调整`），展开含 `全选 / 反选` 与逐票复选/下拉（320px 折两行零溢出）；吸底提交栏单行并排 `取消` + `启动编排（X 张）`（不做 `O6` 波次预览/TAR 勾选）。

---

## 5. 冷启动引导减步与切 Agent 自动技能投影（FS-15…FS-18）

### 5.1 修复 `needs-login` 假告警（FS-15）

- `worker/orca-types.ts` 向后兼容扩展 `OnboardingBackendCliStatus['cliStatus']` 追加 **`'installed'`**；
- `worker/onboarding.ts` `defaultProbeBackendCli` 探测到二进制时返回中性态 `'installed'`（不再硬编码 `'needs-login'`），面板 `cliBadgeInfo` 渲染中性 muted 标 `已安装 / Installed`；
- 未选后端且 `cwd` 有效时，只读调 `workspace.detect({ cwd })`：若唯一命中远端后端 `R ∈ {'github','gitlab','gitea'}` 且 `bin(R)` 在 PATH 上，仅对该唯一推荐后端复用一次 `checksSkills.listChecks` 真检填充真实 `cliStatus`（零新 `child_process`、零三端盲扫）；
- 修正 `deriveCliStatusFromChecks`：仅 `authed.status` 属明确失败集（`'fail' | 'failed' | 'error' | 'current'`）才判 `'needs-login'`，网络超时 `'pending'` 诚实返回 `'installed'`。

### 5.2 新四阶段冷启动状态机与自动预选/去阻断页（FS-16）

保持 4 个 `OnboardingStageId` 枚举值零破坏，在 `shared/tracker/guide-steps.ts` 与 `worker/onboarding.ts` 两处同步调换 Order 3 与 Order 4：

| Order | `OnboardingStageId` | `blockedBy` | 关键减步与交互规格 |
|---|---|---|---|
| **1** | `skills:installed` | 无 | 按统一就绪函数（§5.5）判定；**删除 `postInstall` 阻断页**（`onb-post-install` / `onb-continue-btn`），安装成功无失败项时弹单条轻 Toast + `[新开智能体会话]` action 并**无阻断自动推进**（失败/冲突/`symlink-blocked` 留在 Stage 1 自动展开处理条） |
| **2** | `selection:backendSelected` | 无 | Worker 只读推导可选扩展字段 `recommendedBackendId` / `recommendReason` / `remoteHostHint`（唯一远端推荐该远端、多远端歧义 `null` 展开 2×2、无远端推荐 `markdown`）；命中唯一推荐时呈 **双行紧凑引导条（≤88px）**：主钮 `使用 <Backend>` 单击确认 + 轻钮 `更换后端` 展开 2×2；**绝不自动写盘 `workspace.yaml`** |
| **3** | `checks:coreReady` | `selection:backendSelected` | **前置阻断 Stage 4**：展示 ≤3 条失败项 Callout + 精准修复钮 + 远端后端底部轻入口「改用本地 Markdown」；`markdown` 选完即秒过（0 次点击） |
| **4** | `tracker:initialized` | Stage 1 + 2 + 3（已存在 `issue-tracker.md` 的老仓仍如实报告 `'passed'`） | 单击「一键初始化工作区」后进入等待态（`等待生成 docs/agents/issue-tracker.md…` + 轻链「立即检测」），由 §5.3 自动毕业（0 次手动回切） |

### 5.3 三层有界 `OnboardingFileWatcher` 自动毕业（FS-17）

- **严格激活与硬终止**：仅当聚焦本机工作区未毕业且未 dismiss 且处于 Stage 3/4 时激活，**全局最多 1 个句柄**；遇自动毕业、切工作区、dismiss、**10 分钟硬超时**或 Worker `deactivate()` 立即 `dispose()`。
- **三层互补（零新 capability、禁 `recursive: true`、绝不轮询外部 CLI）**：
  1. **层 1（首选，FD ≤ 1）**：非递归监听最深已有目录 `docs/agents` → `docs` → `<cwd>`，逐层下钻，250ms 防抖单次 `fs.stat`，变化即 `workspaceSync.notifyChanged(cwd, 0, ['checks', 'snapshot'])`；遇 `ENOSPC`/`EMFILE`/`EPERM` 静默降级至层 2+3；
  2. **层 2（宿主事件唤醒）**：`agent.tool.after` 严守 M7 纯度（同步栈 O(1) 置位 `pendingInitProbeDirty = true`，异步 1,500ms 节流单次 `fs.stat`）；`agent.status.changed` 从 `working` 转 `waiting`/`done` 触发单次 `fs.stat`；
  3. **层 3（面板可见低频兜底 + 焦点恢复）**：`initDispatched` 且面板可见时退避 `fs.stat`（前 60s 每 3s、后每 10s、满 10min 停）；`visibilitychange` / `window.focus`（300ms 防抖，Stage 3 CLI 检查间隔 ≥3s）自动刷新（同步覆盖终端完成 `gh auth login` 回切自动放行）。
- **毕业表现**：`allPassed === true` 自动清除项目级 dismiss 键、刷新看板、弹绿 Toast「工作区已就绪，可以开始派发工单」并卸载 `OnboardingCard`（0 px）。

### 5.4 切 `Effective Agent` 自动静默 `Skill Projection`（FS-18）

- **4 类触发时机**：① `deck.agents.setDefault`（含 `orca.settings.onDidChange` 外部变更）；② `deck.prefs.{set,remove}` 修改 `matt-deck:dispatch:ws:*` 导致 `Effective Agent` 变化；③ Onboarding 首次评估真源非空但仅缺软链；④ `deck.deliver.send` / `deck.worktree.create` 显式传 `agent` 时启动前 fail-open 补链。
- **核心算法 `ensureAgentSkillProjection`（`worker/skill-installer.ts`）**：
  - 远端工作区或真源 `~/.agents/skills/` 有效技能为 0 时直接跳过（绝不擅自全新安装或迁移存量实目录）；
  - `reads-canonical` 零写盘（`dsh` 只读查遮蔽）；`manual-config`（`hermes`）零写盘仅只读检测 `external_dirs`；`symlink` 自动 `ensureDir` 消除 `dir-missing`、对 `missing` 建托管软链、`managed-symlink` 幂等跳过、对 `real-dir`/`unmanaged-symlink`/`non-dir` 绝不删改；
  - 按 `profile.groupKey` 进程内 **single-flight 串行互斥锁**，硬预算 ≤2,000ms，`try/catch` fail-open（**绝不阻断切 Agent**）；
  - **RPC 零破坏**：`AgentSetDefaultResult` 仅追加可选 `autoProjection?: AutoSkillProjectionSummary`；`deck.prefs.*` 保持形状不变，异步推送 `deck.changed(['checks','skills'])`。
- **异常分支非阻断提示**：全部采用「单条合并轻 Toast + 顶栏齿轮状态点（见 §2.4）」：静默补链成功合并进切 Agent 确认 Toast；本地冲突 / `symlink-blocked` / 目录权限受限 / DSH 遮蔽弹单条 `warning` Toast + 齿轮琥珀黄点；Hermes 未配置弹单条 `info` Toast + 齿轮蓝点。

### 5.5 统一 Onboarding / Skills / Checks 的 `SkillLang` 与 Hermes 就绪真源（FS-18）

1. **`SkillLang` 唯一函数 `resolveEffectiveSkillLang`**（优先级：`explicitLang > ui-prefs.json['matt-deck:skill-lang'] > .matt-deck-skills.json.lang > 'en'`，与 UI 语言解耦；`evaluationLang` 仅 `explicit` 或 `pref` 存在时非空以防误判老用户 outdated）：Worker 侧全部 skills RPC 与 `onboarding.ts` 统一接入；`OnboardingCard.tsx` 移除孤立 `useState`，与 `SkillInstallBar` 共享 `PREF_KEY_SKILL_LANG`；`checks/index.tsx` 补齐透传 `lang`。
2. **Hermes 就绪唯一函数 `inspectHermesExternalDirsConfig` + `classifyAgentSkillReadinessStatus`**：纯只读解析 `$HERMES_HOME/config.yaml`（忽略注释，支持流式与多行 `skills.external_dirs` 及 `~`/`$HOME` 展开比对真源，同时识别 `$HERMES_HOME/skills/<name>/SKILL.md`）；Onboarding Stage 1、`inspectAgentSkillReadiness`、`inspectAgentSyncSummary` 三处共同调用，输出一致状态（`configured` + 27/27 → `'ready'` 绿；`configured` + 缺/待更新 → `'needs-sync'` 黄；`not-configured | unreadable` → `'manual-config'` 蓝，Onboarding Stage 1 为 `pending` 附复制片段/重检/「已自行配置」逃生钮）。

---

## 6. 运行态 `WorkRoute` 单流归并、通知闭环与行内轻接管（FS-19…FS-22）

### 6.1 4 档紧急度统一单流、工具条与卡片密度（FS-19，含 `#69` 微调 4）

- **彻底清理**：取消 `workroute/index.tsx` 的 `工单会话 | 编排运行` 二级子页签、砍掉 `C6` 冗余静态计数卡（`.ms-wr-summary` / `.ms-wr-counts`，320px 净省 89px）、删除 `__msDeckPendingWorkRouteSubTab` 与 `ms-deck:open-orchestration` 全局 hack，将 `view.orchestration` 提升至 `store.ts`（`AppShell` 在切仓、收到 `deck.workroute.changed` 及可见活跃态 6s 低频同步）。
- **4 档紧急度单流（确定性排序：`rank(desc) → isInFocusedWorkspace(desc) → lastActivityAt(desc) → id(asc)`）**：
  - **Tier 1（Rank 5）**：全部 `pending` `Decision Gate` 独立顶置（行内最多 3 枚快捷选项钮 +「自定义裁决…」+「打开领队工作区」复用 `deck.worktree.open({ workspaceId: run.coordinatorWorkspaceId })`）；
  - **Tier 2（Rank 4/3）**：`blocked` / Worker `failed`/`lost` 未释放（4）> `waiting` / `waitingOnHuman`（3）；
  - **Tier 3（Rank 2）**：`working` 单票 + 活跃编排 Run 轻量摘要条（含 `pending-coordinator:` 占位，无双层套框）+ 活跃 Worker；
  - **Tier 4（Rank 1/0）**：活跃区 `done`（Tier 1–3 非空且 `done > 3` 时默认折入「已完成 (N)」）+ 底部唯一可折叠区「历史与陈旧 (N)」（`data-testid="workroute-history-section"`，合并 `stale` 单票 + 已完结编排 Run）。
- **同票去重归并**：按 `normalizeTicketKey(raw)` 将同时命中 `workRoute.tickets` 与活跃编排 Worker 的工单合并为单张 `UnifiedTicketItem`（高危并集状态 + 合并动作，严禁同票双卡）；`workroute` 与 `orchestration` 独立报错互不遮蔽，遵循 W-27。
- **单行 28px 工具条 `.ms-wr-toolbar`**：左分段 `全部 | 需处理 [N] | 编排`（EN：`All | Attention [N] | Runs`，`data-testid="workroute-filter-all|attention|orchestration"`，320px 英文 ~220px < 308px 零溢出），右 28×28 并行刷新图标钮。
- **3 行紧凑卡（常规高 ≤80px，零 3px 色条、零行内黑实心主钮）**：
  1. 身份+状态行：`#key` + 单行省略标题 + 1 枚主状态中性胶囊（6px 语义点）+ 至多 1 枚轻元标（`Chat` / `PR #N`）；
  2. 元信息行：自然中文界面语（清理 `存活` / `live · active` / `worktree-only`）；
  3. 动作行（28px）：320px 最多 **2 颗短文案 `outline/ghost` 钮 + `CardMoreMenu` `···`**；**微调 4**：Tier 1 `Decision Gate` 卡片动作行的 `···` 按钮加 `margin-left: auto`，与下方卡片右缘齐线；
  - 行内展开态（`chat-reply` / `gate-steer` / `worker-guide` / `worker-read` / `confirm-stop`）**全局手风琴互斥**；`worker-read` 严禁内部滚动盒，默认展示最近 8 条 +「加载更早（+8）」分页；停机确认用 `Callout danger`（`role="alertdialog"`）。

### 6.2 统一紧急度计数、一级 Tab 徽章与 `deck-workroute` 状态栏（FS-20）

共享纯函数 `computeWorkRouteUrgencyCounts(workRoute, orchestration)`（落位 `shared/workroute-urgency.ts`）：按 `normalizeTicketKey` 扣除已计入单票的活跃编排 Worker 防双算，但每条 `Pending Gate` 始终独立计入，产出 `pendingGates`、`blocked`、`waiting`、`working`、`totalAttention = pendingGates + blocked + waiting`、`totalActive = totalAttention + working`。

- **一级 `WorkRoute` Tab 徽章（中性 `--orca-secondary` 16px 胶囊）**：`totalActive === 0` 隐藏；`pendingGates > 0 || blocked > 0` 呈 `data-urgency="danger"`（6px `var(--orca-destructive)` 圆点 + `--ms-danger-fg` 数字）；`waiting > 0` 呈 `data-urgency="warning"`（6px `--ms-warning-accent` 圆点 + `--ms-warning-fg`）；`working > 0` 呈 `data-urgency="working"`（`--ms-link-fg`）；Tooltip 列非零分解。
- **`deck-workroute` 宿主状态栏（`worker/status-bar.ts`，P0–P6 优先级）**：
  - `P0` 挂起导航提示（`layers`/`accent`）→ `P1` `pendingGates > 0`（`warning`/`danger`）→ `P2` `blocked > 0`（`error`/`danger`）→ `P3` `waiting > 0`（`warning`/`warning`）→ `P4` `working > 0`（`activity`/`accent`）→ `P5` 活跃为 0 显示 `可接 R · 故障 B · 诊断 D` → `P6` 无聚焦工作区 `Deck: --`；`OrchestrationService.getCachedSnapshot()` 联动刷新状态栏，零额外 CLI 轮询。

### 6.3 单票 `blocked` / `waiting` 驻留桌面通知（FS-21）

扩展 `DeckNotificationKind` 新增 `'ticket_blocked'`（驻留阈值 **45s**）与 `'ticket_waiting'`（驻留阈值 **90s**），复用 `notifications:show` 权限与 `notificationsEnabled` 设置，4 道防骚扰护栏：
1. Worker 激活首帧建立基线静默；
2. 回合单次提醒（`(ticketKey, state, enteredAt)` 同回合最多 1 次）；
3. 命中活跃编排 Pending Gate 或已通知 Worker 时跳过防双窗；
4. 共享 30s 单键冷却、60s 最多 3 条全局节流；在 `work-route-runtime.ts` 维护单个 `.unref()` `dwellTimer` 按最近到期单次调度（无阻塞票零定时器）；文案遵守 W-19（无 `MattPocock Deck · ` 前缀、零英文状态码、零原始 `sessionId`）。

### 6.4 聚焦边界、`focus-active-ticket` 升级与 Board / Map 行内轻接管（FS-22）

- **Orca Host API 1.10 聚焦边界**：`terminal.focus` 支持跨工作区直焦 Terminal Session，但 Host API 1.10 无 `chat.focus` / `session.focus`。已运行 Chat Session / Coordinator Chat 采用双轨合规降级：① 首选在 WorkRoute 面板经 `deck.chat.send` / `deck.orchestration.steer` 行内直接接管；② 需看完整上下文时调 `workspace.open({ workspaceId })` 切到目标工作区并弹 `info` Toast 诚实提示 Chat 页签名。
- **`mattpocock-deck.focus-active-ticket` 升级**：取消硬性 `requireTerminal: true`，升级为 `pickMostUrgentRuntimeTarget`（保留原 `pickMostUrgentTicket` 导出防回归）：**Tier 1 Pending Gate**（`workspace.open(coordinatorWorkspaceId)` + 派发 `{ view: 'workroute', filter: 'attention', ticketKey }` + `deck.notice`）→ **Tier 2 `blocked` > `waiting` 存活会话/Worker**（Terminal 直焦，Chat 切仓+定位行内回复）→ **Tier 3 `working`** → 无活跃项提示「无活跃在办会话」。`OrchestrationRunSummary` 追加可选 `coordinatorWorkspaceId?: string`；`FocusActiveTicketResult` 增量追加可选 `targetKind`/`workspaceId`/`runId`/`gateId`。
- **Board / Map V2 卡片行内 4 运行态标识与就地轻接管**：`AppShell` 融合生成 `liveTicketRuntimeMap`（`CardRuntimeState = 'gate' | 'blocked' | 'waiting' | 'working'`），使用中性胶囊 + 6px `.ms-badge-dot`（与依赖阻塞焦橙点 `--ms-blocked-accent` 视觉解耦）：
  - `gate`（`待裁决`/`Gate`，`--orca-destructive` + `is-pulse`）→ 切 `WorkRoute` 顶置高亮裁决卡；
  - `blocked`（`阻塞`/`Blocked`，`--orca-destructive` 静态点）→ Terminal 直焦 / Chat 跳 WorkRoute 展开行内回复；
  - `waiting`（`待输入`/`Waiting`，`--ms-warning-accent` 静态点）→ Terminal 直焦 / Chat 跳 WorkRoute 展开行内回复；
  - `working`（`运行中`/`Working`，`--ms-link-fg` + `is-pulse`）→ Terminal 直焦（守 M12）/ Chat 切工作区 + Toast 提示页签名；
  - `SplitDispatchButton` 取消 `working||blocked` / `waiting||done` 粗糙二合一，`done` 恢复卡片自然派发动作文案。
- **`Reference` / `Orca Checks` 留驻上下文卡片**：WorkRoute 单流卡行 1 展示 `PR #N` / `MR !N`，有 `linkedPR` 时在 `···` 菜单放 `Orca Checks`；Board / Map V2 详情头行有 `linkedPR` 时展示 `PR #N` + 28px `Orca Checks` 轻钮；不向 320px 列表卡加钮、不放顶栏、不做 `F5` 手动挂接。

---

## 7. 窄侧栏同屏验收矩阵与自动化回归命令

### 7.1 窄侧栏同屏验收矩阵（320 / 380 / 460 px × 明 / 暗 × 中 / 英）

由切片 6（`Flow-6`）在真实构建产物上执行并出图验证（**所有截图与对比图仅落盘 `/tmp/orca-deck-ui-streamline/verify/`，绝不提交进 Git 仓库**）：

| 编号 | 验收场景组 | 必测宽度 × 主题 × 语种 | 硬性量化达标门槛 |
|---|---|---|---|
| **M-01** | 壳层 3-Tab + 4 件顶栏（含跟随/固定 `lock`、齿轮红/黄/蓝点、英文 320px） | 320 / 380 / 460 px × 明 / 暗 × 中 / 英 | 顶栏高 36px，Tab 栏高 36px，320px 工作区钮宽 ≥150px，英文 `Board \| Map \| WorkRoute 4` **0 溢出/0 截断** |
| **M-02** | 顶栏 `WorkspaceDispatchPresetPopover`（跟随全局 vs 已覆写蓝点 + 折叠更多） | 320 / 380 / 460 px × 明 / 暗 × 中 / 英 | 浮层 `z-index: 50`，不遮隐藏底页，0 横向溢出、0 嵌套滚动 |
| **M-03** | `QuickSkillFloat` 列表态（32px 单行）与原地双语 `SkillDetailReader` | 320 / 380 / 460 px × 明 / 暗 × 中 / 英 | 320px 左右各留 6px 露底、高 `≤min(380px, 100%-56px)`、行高 32px，底页 `.orca-tab-host` 非 `hidden` |
| **M-04** | 「环境与设置」36px 返回头 + `环境 / 技能同步 / 设置` 三分区（含 Hermes/DSH/折叠模板/日志导出） | 320 / 380 / 460 px × 明 / 暗 × 中 / 英 | 0 冗余「全部」Tab、0 旧 DSH `bar/tools/suggest`、0 重复全局 Agent 下拉、Toast 位于 `bottom: 8px` |
| **M-05** | `Confirm Dispatch` 常规态 + `needs_input` 展开态 + Worktree `setup` `alertdialog` | 320 / 380 / 460 px × 明 / 暗 × 中 / 英 | 320px 常规态首屏免滚见目标/Agent/Surface/折叠预览/36px 单行双钮；0 `T1/T2/T3a` 字符；展开态 `textarea` 0 嵌套滚动；Toast `bottom: 64px` |
| **M-06** | 详情页（`TicketDetail` / `MapTicketDetailDrawer`）吸底 32px `SplitDispatchButton` + `Reference`/`Orca Checks` | 320 / 380 / 460 px × 明 / 暗 × 中 / 英 | 0 旧 3 钮与 `context` 钮；短正文吸底不悬空；Toast `bottom: 58px`；`SplitDispatchButton` 限高滚动菜单 `z-index: 70` 压过 Toast 且内部滚轮不自关 |
| **M-07** | 看板单钮 `+ 新建` + `MapProfileHeader`（`C5`）+ `MapOrchestrationSheet` 折叠矩阵 | 320 / 380 / 460 px × 明 / 暗 × 中 / 英 | 0 伪 Split；`MapProfileHeader` 高 `≤160px`；`MapTicketCard` 0 冗余详情钮；编排表单吸底提交栏单行并排 |
| **M-08** | 冷启动 `OnboardingCard` Stage 2 自动预选条 + Stage 3 前置门控 + Stage 4 等待态 | 320 / 380 / 460 px × 明 / 暗 × 中 / 英 | 卡片高 `≤140px`（Stage 2 条 `≤96px`）；0 `postInstall` 阻断页；0 未选后端 `needs-login` 假黄标 |
| **M-09** | 运行态 `WorkRoute` 4 档单流（顶置 Gate + `blocked`/`waiting`/`working` + 折叠历史）+ Board/Map 4 态行内徽章 | 320 / 380 / 460 px × 明 / 暗 × 中 / 英 | 0 二级子页签与 `C6` 计数卡；28px 工具条英文 `All \| Attention 3 \| Runs` 0 溢出；常规卡高 `≤80px`、≤2 显式按钮；Gate `···` 右缘齐线；0 嵌套滚动 |

### 7.2 自动化回归与静态审计命令（全绿 exit 0 方可收口）

```sh
# 1. 配置与契约生成一致性校验
npm run gen:config
npm run gen:contract -- --check

# 2. 整包构建（core + mcp + panel）
npm run build:deck

# 3. Worker 后端测试（含 release-audit.test.ts 静态禁词、能力调用点、架构边界、迁移测试）
npm run test:deck

# 4. 面板组件与状态测试
npm run test:deck:panel

# 5. 构建/清单/包体门禁脚本测试
npm run test:deck:scripts

# 6. 全仓校验与包体大小门禁
npm run validate
npm run inspect:deck
```

**已知需同步迁移的旧测试断言清单（由对应切片及 `Flow-6` 收口）**：
- `packages/mattpocock-deck/tests/quick-dispatch.test.mts:418` & `browser-harness.mjs:1970`：多行提示词下 `orca-delivery-mode-type` 由「存在且 `data-available="false"`」迁移为「不渲染，单行安全有终端时渲染且 `data-available="true"`」；
- `packages/mattpocock-deck/tests/browser-harness.mjs:1408`：`MapTicketCard` 详情点击由 `map-v2-card-detail-*` 迁移为 `map-v2-card-open-*`；
- `packages/mattpocock-deck/tests/{browser-harness.mjs:2056-2058,measure-controls.mjs:269-272,baseline-shots.mjs:2050-2051}`：移除 `onb-post-install` / `onb-continue-btn` 阻断页断言，改为断言自动推进 + Toast `[新开智能体会话]` action；
- `packages/mattpocock-deck/tests/{ssr-states.test.mts,baseline-shots.mjs,measure-controls.mjs,browser-harness.mjs}`：移除 `PREF_KEY_PANE_BAR_POS` / `.ms-pane-bar` / `prefs-popover*` / `follow-toggle` / `local-settings-card` / `settings-section-all` / `orca-notice-toast` / `workroute-subtabs` 死断言，替换为新 4 件顶栏、3-Tab、环境与设置、单通道 `shell-toast` 与 WorkRoute 单流过滤段断言。

---

## 8. 实施切片拆分、独占文件归属与并行依赖拓扑

### 8.1 四波次六切片总览与 DAG 拓扑

按**「后端契约先行 → 壳层与共享骨架就位 → 3 路业务面板完全并行 → 整包与窄侧栏同屏验收」**拆分为 **6 张边界严格互斥的实施子票**：

```mermaid
flowchart LR
  S1["Flow-1（波次 1）<br/>共享契约与 Worker 后端"]
  S2["Flow-2（波次 2）<br/>壳层、统一路由、预设浮层、<br/>QuickSkillFloat 与单通道 Toast"]
  S3["Flow-3（波次 3 并行）<br/>派发按钮、Confirm Dispatch、<br/>Board 与 Map V2 减噪"]
  S4["Flow-4（波次 3 并行）<br/>环境与设置三分区、日志保存、<br/>与 Onboarding 减步"]
  S5["Flow-5（波次 3 并行）<br/>运行态 WorkRoute 单流<br/>与行内接管"]
  S6["Flow-6（波次 4）<br/>整包构建、静态审计、<br/>台架迁移与窄侧栏同屏验收"]

  S1 --> S2
  S2 --> S3
  S2 --> S4
  S2 --> S5
  S3 --> S6
  S4 --> S6
  S5 --> S6
```

### 8.2 独占文件归属表（波次 3 三切片 100% 零文件冲突校验）

| 切片 | 波次 | `blockedBy` | 覆盖条款 | 独占修改文件清单（严格越界禁止） |
|---|---|---|---|---|
| **Flow-1** | 波次 1 | 无 | FS-07（后端/共享）, FS-08（Worker）, FS-09（导出契约）, FS-15, FS-16（后端）, FS-17, FS-18（后端）, FS-20（共享/状态栏）, FS-21, FS-22（后端） | `shared/{dispatch-override.ts,workroute-urgency.ts,api-contract/index.ts,tracker/guide-steps.ts}`；`engine/services/settings-logs-service.ts`；`worker/{orca-types.ts,deck-contract.d.ts,skill-installer.ts,onboarding.ts,status-bar.ts,notifications.ts,work-route-runtime.ts,orchestration.ts,worker.ts,rpc-router.ts}`；`plugins/mattpocock-deck/orca-plugin.json`（仅 2 条 description 文案）；`worker/__tests__/*.test.ts` 与共享纯函数单测 |
| **Flow-2** | 波次 2 | `Flow-1` | FS-01, FS-02, FS-03（壳层挂载与齿轮状态点）, FS-04, FS-05, FS-06, FS-07（AppShell 接线）, FS-08（Bridge/locale）, FS-10, FS-20（Tab 徽章） | `panel/main.tsx`；`panel/bridge/{orca-frame.ts,PanelHost.ts,OrcaPanelHost.ts}`；`panel/rpc/DeckApiClient.ts`；`panel/state/{store.ts,shared-prefs.ts,sync-controller.ts}`；`panel/shell/{AppShell.tsx,QuickSkillFloat.tsx,WorkspaceDispatchPresetPopover.tsx,ToastBar.tsx,toast-hub.ts,feature-props.ts,uri-utils.ts,EnvSettingsView.tsx(壳层骨架)}`；`panel/shared/{icons.tsx,DetailShell.tsx}`；`panel/features/skills/SkillDetailReader.tsx`（仅适配浮层返回头）；`styles/{base.css,narrow-pane.css,orca.css,skills.css}`（含预置 `@import` 指向 `delivery-modal.css` / `workroute.css`）；`config/copy/*.yaml` + `gen:config`；`tests/{toast-notice-dedup,panel-host,panel-bootstrap,new-demand-quick-skill}.test.mts` |
| **Flow-3** | 波次 3（并行 A） | `Flow-2` | FS-11, FS-12, FS-13, FS-14（Board/Map）, FS-22（Board/Map 行内 4 态与详情 `Reference`/`Orca Checks`） | `panel/shared/SplitDispatchButton.tsx`；`panel/shell/delivery-modal.tsx`；`panel/features/board/{BoardFilters.tsx,BoardList.tsx,NewDemandCards.tsx,TicketDetail.tsx,index.tsx}`；`panel/features/map-v2/{MapContainerSelector.tsx,MapProfileHeader.tsx,MapTicketCard.tsx,MapTicketDetailDrawer.tsx,MapOrchestrationSheet.tsx,index.tsx}`；`styles/{board.css,map-v2.css,pixel-cards.css,delivery-modal.css}`；`tests/{quick-dispatch,agent-switching}.test.mts` |
| **Flow-4** | 波次 3（并行 B） | `Flow-2` | FS-03（三分区实体）, FS-08（Deck 设置直写）, FS-09（删 `LocalSettingsCard`/模板折叠/`saveAs` 导出）, FS-16（UI）, FS-18（UI 口径统一） | `panel/shell/{EnvSettingsView.tsx,OnboardingCard.tsx}`；`panel/features/checks/{index.tsx,BackendSelectorSection.tsx,CheckChainSection.tsx,AgentReadinessCard.tsx,checks-model.ts}`；`panel/features/skills/{skill-install.tsx,useSkillsController.ts,skills-model.ts}`；`panel/features/settings/{index.tsx,PrefsSection.tsx,TemplatesSection.tsx,TemplateItemCard.tsx,LogsSection.tsx,useSettingsController.ts,settings-utils.ts}`（并删除 `LocalSettingsCard.tsx`）；`styles/checks-settings.css`；`tests/{onboarding-card,skills-readiness}.test.mts` |
| **Flow-5** | 波次 3（并行 C） | `Flow-2` | FS-14（WorkRoute 空态）, FS-19, FS-22（WorkRoute 行内接管与 `Reference`/`Orca Checks`） | `panel/features/workroute/{index.tsx,WorkRouteView.tsx,OrchestrationConsole.tsx,unified-stream.ts}`；`styles/workroute.css`；`tests/{v03-panel-ui,workroute-stream}.test.mts` |
| **Flow-6** | 波次 4 | `Flow-3`, `Flow-4`, `Flow-5` | 第 7 节全部验收矩阵、静态审计与旧台架断言收口 | `packages/mattpocock-deck/tests/{ssr-states.test.mts,browser-harness.mjs,baseline-shots.mjs,measure-controls.mjs,ui-fit-gates.mjs,ui-fit-gates.test.mts}`；`worker/__tests__/release-audit.test.ts`（补齐面板零 `T1-T4`/零禁用字形审计）；整包构建产物验证与 `/tmp` 320/380/460 px 同屏验收报告 |

> **并行冲突自查结论**：波次 3 的 `Flow-3`、`Flow-4`、`Flow-5` 之间在组件目录（`board/`+`map-v2/`+`SplitDispatchButton`+`delivery-modal` vs `checks/`+`settings/`+`skills/skill-install`+`OnboardingCard`+`EnvSettingsView` vs `workroute/`）、样式文件（`board/map-v2/pixel-cards/delivery-modal.css` vs `checks-settings.css` vs `workroute.css`）、单测文件上**交集为空集（∅）**；所有共享壳层、状态、图标、文案 YAML 与全局 CSS 均在波次 2 `Flow-2` 一次性收口，确保波次 3 三路并行零合并冲突。

---

## 9. 术语同步与规划地图 `#63` 收尾核验

- **根目录 `GLOSSARY.md` 同步**（按 `/domain-modeling`）：
  - 新增 `Workbench (工作台)`、`Environment & Settings (环境与设置)`、`Quick Skill Float (快捷技能浮层)`、`Workspace Dispatch Preset (工作区派发预设)`、`Global Default (全局默认)`、`One-off Dispatch (单次派发)`；
  - 修订 `Deck Notification` 词条，涵盖编排人工介入与单票长时间阻塞/待输入，并明确与面板内 Toast 的边界。
- **规划地图 `#63` 闭环检查**：前置 6 张子票（`#65`、`#66`、`#67`、`#68`、`#64`、`#69`）全部已闭环，本规格与实施子票定稿后 `#70` 闭环，地图 `#63` 下 7/7 子票全部完成且无遗留雾区，满足维护者/领队确认关闭条件。
