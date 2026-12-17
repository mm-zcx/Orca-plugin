# Orca MattPocock Deck

源自 [mm-zcx/dsh-mattpocock-skills-deck](https://github.com/mm-zcx/dsh-mattpocock-skills-deck)（MattSkillsDeck）的 Orca 原生移植版（代码已脱离上游，在本仓库维护，见 `docs/adr/0001-detach-from-upstream-orca-native.md`）：把 Matt Pocock 的技能包、工单地图和「下一步该做什么」搬进 Orca 侧栏，并通过 MCP server 提供给 agent。上游技能来自 [mattpocock/skills](https://github.com/mattpocock/skills)。

- 版本 `0.2.0`，manifest ID `mattpocock-deck`（发布到目录后为 `mm-zcx.mattpocock-deck`）
- 许可证 MIT

> **发布状态**：插件尚未发布到 [`orca-catalog.json`](../../orca-catalog.json)，目前只能本地加载。目录条目由仓库维护者在提交插件后生成，届时才可通过 `orca plugin install mm-zcx.mattpocock-deck` 安装。

## 功能

- **27 个双语技能**（`mattpocock/skills` v1.3.2，英文原文 + 中文译本）：`ask-matt`、`code-review`、`codebase-design`、`diagnosing-bugs`、`domain-modeling`、`grill-me`、`grill-with-docs`、`grilling`、`handoff`、`implement`、`implement-spec`、`improve-codebase-architecture`、`pr`、`prototype`、`research`、`retro`、`setup-matt-pocock-skills`、`tdd`、`teach`、`to-questionnaire`、`to-spec`、`to-tickets`、`triage`、`wait-what`、`wayfinder`、`wizard`、`writing-for-agents`。可在面板里阅读、按需安装。
- **四后端工单追踪**：GitHub、GitLab、Gitea 和本地 Markdown，同一套工单与地图操作，按工作区选择后端。
- **地图 V2 卡片墙**：把 map 与子工单按依赖关系铺开，查看进度并补 `parent` / `block` 关系。
- **环境检查链**：逐项检查当前工作区能否追踪工单（后端、命令、登录态、仓库、技能），指出卡在哪一步。
- **侧栏面板**：5 个页签，中英双语，跟随 Orca 的明暗主题。
- **MCP server** `mattpocock-deck`：供 agent 读写工单、地图与在办表。

## 环境要求

| 项 | 要求 |
| --- | --- |
| Orca | ≥ 1.4.308 |
| Node | 24.15 或更高，且 `node` 在 `PATH` 中（worker 由 Orca 内嵌的 Node 运行，MCP server 由 `node` 启动） |
| `gh` | 仅 GitHub 后端需要 |
| `glab` | 仅 GitLab 后端需要 |
| `tea` | 仅 Gitea 后端需要 |
| `git` | 建议安装；宿主定位仓库根与远端时只读使用 |

本地 Markdown 后端不依赖任何远端 CLI，工单以文件形式存放在工作区内。

## 运行模式与权限

本插件以 `trusted-worker` 方式运行：代码在 Orca 所在主机的独立 Node.js 进程里执行，拥有你用户账号对该机器的访问权限。v0.2.0 严格遵守最小权限预算，只申请下面 **7 项 Capabilities** 与 **1 项只观测 Hook**（`agent.tool.after`，`onError: "pass"`），安装或从 v0.1.0 升级时 Orca 会逐项列出并请求审批。

| 权限 | 用途 | 何时使用 |
| --- | --- | --- |
| `workspace:read` | `workspace.list`、`workspace.readContext`、`terminal.list`，并订阅 `workspace.changed` / `created` / `removed` | 发现本地工作区、枚举终端、监听 worktree 增删与切换 |
| `workspace:write` | `terminal.focus`、`workspace.open`、`editor.open`（工作区相对路径白名单） | Quick Dispatch 自动切焦、WorkRoute 跳转终端/打开工作区、在 Orca 编辑器打开工单/文档 |
| `workspace:create` | `workspace.create` | 用户显式发起 Ticket Worktree 时创建隔离分支与 worktree |
| `agent:read` | `agents.list` 与 `agent.status.changed` 事件 | 实时 WorkRoute 聚合活跃会话状态与空闲终端检测（零 `history:read`） |
| `agent:launch` | `agent.launch` / `workspace.create({ agent })` | Quick Dispatch / Confirm Dispatch 在新终端或新 worktree 启动 agent |
| `terminal:send` | `terminal.sendText`（仅限单行、无占位符、≤2,048 字的当前聚焦工作区空闲终端） | Quick Dispatch / Confirm Dispatch 向已有空闲终端发送单行提示词 |
| `settings:own` | `settings.get` / `settings.set` | 读取本插件 5 项自有设置；激活时自动迁移 v0.1 `defaultDeliveryMode` 旧值 |

- **Hook（仅 1 项）**：`agent.tool.after`（`onError: "pass"`，纯同步内存观测，不修改输入、不阻塞、不注册 `agent.prompt.before`）。
- **明确不申请**：`history:read`、`storage:own`、`terminal:read`、`secrets:own`、`notifications:show`、`appearance:write`、`automation:*`。
- **代码红线**：禁止 `commands.run`、`project.setHidden`、`sidebar.right.toggle`、`window.confirm`、`agent.resume`、`terminal.close`；外链由面板侧零权限 `orca.shell.openExternal` 在同步用户手势内打开。

## 面板、状态栏、命令与设置

### 面板「MattPocock Deck」

| 页签 | 内容 |
| --- | --- |
| 工单 | 当前工作区的工单看板：按状态、标签等筛选并处理工单 |
| 地图 | Map V2 卡片墙：map 与子工单的依赖关系和进度 |
| 技能 | 27 个技能的双语阅读器；顶部安装栏可把技能装到 agent 技能目录 |
| 环境检查 | 选择工单后端，逐项运行检查链 |
| 设置 | 标签配色、界面偏好、模板与「打开日志目录」入口 |

### 状态栏（2 项）

| 项 | 绑定命令 | 含义 |
| --- | --- | --- |
| `deck-workroute`（默认 `Deck: --`） | `mattpocock-deck.open-workroute` | 实时展示当前高优在办工单（`blocked > waiting > working`）或工单计数；面板不可见时 300 ms 无应答则切入 15 s 提示态引导打开 |
| `deck-env`（默认 `环境 --`） | `mattpocock-deck.refreshStatus` | 后端健康与环境检查计数；点击强制刷新快照与检查；直接命令失败时展示 15 s `danger` 短提示 |

### 命令（6 条，均 `when: "workspace"`）

- `mattpocock-deck.open-workroute` — `MattPocock Deck: Open WorkRoute`
- `mattpocock-deck.new-demand` — `MattPocock Deck: New Demand (Explore / Implement)`
- `mattpocock-deck.refreshStatus` — `MattPocock Deck: Force Refresh Snapshot & Checks`
- `mattpocock-deck.focus-active-ticket` — `MattPocock Deck: Focus Active Ticket Terminal`
- `mattpocock-deck.run-skill` — `MattPocock Deck: Run Skill Quick-Pick`
- `mattpocock-deck.runChecks` — `MattPocock Deck: Run Environment Checks`

### 设置

| 设置 | 默认值 | 说明 |
| --- | --- | --- |
| `dataDir` | 空（即 `~/.orca/mattpocock-deck`） | 快照、IPC 发现文件、偏好和日志的存放目录。worker 与 MCP 进程按同一条规则解析：环境变量 `ORCA_MPD_DATA_DIR` → 本设置 → 默认目录；改后需重新加载插件 |
| `defaultAgent` | `claude` | 以「新终端」发送时传给 `agent.launch` 的 agent |
| `defaultDeliveryMode` | `auto` | 默认派发策略：`auto`（单行优先复用空闲终端，否则新终端）、`new-terminal`（T1 新终端）、`ticket-worktree`（T2 按票创建隔离 worktree）。v0.1 的 `launch` / `type` 读取时自动迁移为 `new-terminal` / `auto` 并写回一次 |
| `dispatchAutoFocus` | `true` | Quick Dispatch / Confirm Dispatch 派发后是否自动把目标终端置前（支持单工作区覆写） |
| `deliveryAutoEnter` | `true` | 往已有终端输入后是否默认自动回车。v0.1 未显式设置过的升级后取新默认 `true`；显式设过 `false` 的保留 `false` |

### MCP server `mattpocock-deck`

Orca 启动的 agent 会话可调用以下 11 个工具（MCP server 共列出这 11 个工具，不提供 Resources；握手名为 `orca-mattpocock-deck`，整份工具面冻结在 `src/__tests__/fixtures/mcp-tools-v0.2.json`，由真实 stdio 握手测试逐项比对）：

| 工具 | 作用 |
| --- | --- |
| `deck_context` | 确认当前工作区与后端。操作工单前先调用；没有后端就停下 |
| `deck_issue_get` | 读取一张工单的正文、评论、标签与关系 |
| `deck_issue_list` | 按状态、标签、负责人和关键词列出工单 |
| `deck_issue_create` | 创建工单 |
| `deck_issue_patch` | 修改工单内容、标签或状态 |
| `deck_issue_report` | 开始、切换或完成工单时上报在办状态 |
| `deck_map_snapshot` | 查看一张 map 的全部子工单与进度 |
| `deck_map_plan_create` | 一次创建整张 map 的骨架（map 工单与子工单） |
| `deck_map_link` | 给已有工单补 `parent` 或 `block` 关系 |
| `deck_work_route` | 查看本工作区的在办表 |
| `suggest_next_steps` | 给出 2～4 条下一步建议（纯本地计算） |

MCP server 是薄代理：自身不读写工单，而是经本机 IPC（仅 `/ipc/v1/health` 与 `/ipc/v1/deck.exec` 两条路由）连回插件 worker 里运行的核心。`suggest_next_steps` 的纯文本回退格式为「下一步建议（共 N 条，按推荐度排序）：」加每行 `[分值] 标题 — 理由`；结构化结果不变。

## 数据流向与磁盘写入

### 插件数据目录

worker 与 MCP 进程按同一条规则解析数据目录：环境变量 `ORCA_MPD_DATA_DIR` → 设置 `dataDir`（支持 `~`）→ 默认 `~/.orca/mattpocock-deck/`。只改设置时，worker 会在默认目录写一个指针文件，manifest 里的 MCP 启动脚本据此找到同一目录；环境变量对两边同时生效，此时不写指针：

| 路径 | 内容 |
| --- | --- |
| `sidecar-ipc.json` | MCP 代理发现 worker 的本机 IPC 端点。权限 `0600`，含 256 位随机令牌 |
| `mcp-server.mjs` | MCP 代理镜像，worker 启动时从插件目录同步 |
| `host-workspace.json` | Orca 活跃工作区，供 MCP 代理解析当前工作区 |
| `ui-prefs.json` | 面板共享的界面偏好（目前只有界面语言；v0.1 的 3 个旧宿主偏好键留在文件里，不再读写） |
| `~/.orca/mattpocock-deck/data-dir.json` | 仅当 `dataDir` 设置指向非默认目录时存在，`{ "dataDir": "<绝对路径>" }`，供 MCP 启动脚本解析；回到默认目录时删除 |
| `snapshots/<wsHash>/<backend>.sqlite` | 工单快照缓存 |
| `deck-plans/<wsHash>/` | 计划游标 |
| `home/.dsh/mattskillsdeck/` | 上游核心的沙箱主目录：后端选择记忆与工作路线记录 |
| `cache/logs/` | 脱敏诊断日志 |

本插件不写入 `~/.gemini/`，也不写入你真实主目录下的 `~/.dsh/`。SQLite 快照与计划游标都在数据目录内，不会在工作区生成 `.dsh-mattskillsdeck-cache/`。

### 网络

- 面板运行在隔离帧内，不能发起外部网络请求。
- 只有你选用 GitHub / GitLab / Gitea 后端时，插件才会通过本机的 `gh` / `glab` / `tea` 与对应仓库通信。
- 插件不存储也不读取任何凭据，登录态由各 CLI 自己管理。

### 会写入工作区的文件

| 路径 | 何时写出 |
| --- | --- |
| `docs/agents/workspace.yaml` | 在「环境检查」页签选择后端时 |
| `docs/agents/label-colors.yaml` | 保存标签配色时 |
| `.scratch/<effort>/map.md` | 创建地图（Markdown 后端） |
| `.scratch/<feature>/spec.md` | 创建规格（Markdown 后端） |
| `.scratch/<dir>/issues/<NN>-<slug>.md` | 创建或编辑工单（Markdown 后端） |
| `.dsh-write-probe`、`.scratch/.dsh-write-probe` | 检查链探测目录可写性，写完即删 |

**本插件不会修改 `.gitignore` 或 `.git/info/exclude`。** 不想把 `.scratch/` 提交进 Git，请自行忽略。

## 首次使用

1. **先选后端**。空工作区默认处于 `no-backend` 状态，插件不替你做决定。在「环境检查」页签选择 Markdown / GitHub / GitLab / Gitea。
2. **Markdown 票号按目录编号**。本地 Markdown 后端的票号在每个 `.scratch/<目录>/` 内独立从 `00` 编起。存在多个地图或规格时，用 MCP 工具查询或修改重名编号必须显式传 `effort`（地图目录）或 `feature`（规格目录）。
3. **技能要手动安装，由插件托管**。27 个技能随包可读，但 Orca 的 `contributes.skills` 目前是保留字段，不会随插件自动安装。在「技能」页签的安装条里一键安装或更新，技能会复制到以下目录之一：
   - `~/.claude/skills`、`~/.agents/skills`（全局）
   - `<工作区>/.claude/skills`、`<工作区>/.agents/skills`（工作区）

   每个目标目录带一份托管清单 `.matt-deck-skills.json`（模式版本、插件版本、技能版本、语言、更新时间，以及每个技能的文件数与目录哈希，哈希算法与仓库的 `skills-manifest.mjs` 相同）。据此每个技能处于五种状态之一：

   | 状态 | 含义 | 安装条的处理 |
   | --- | --- | --- |
   | `missing` 未安装 | 目标目录里没有这个技能 | 直接复制，不弹确认 |
   | `ready` 已是最新 | 目录哈希等于随包哈希 | 跳过 |
   | `outdated` 待更新 | 目录未被改动，但随包版本更新或用户切换了技能语言 | 一键原子替换（先备份，失败自动回滚），不弹确认 |
   | `conflict` 本地已修改 | 目录哈希与清单或随包哈希都不一致（含 v0.1 手工装下的目录） | 保留本地；点「覆盖…」会列出最多 5 处差异，确认后才替换 |
   | `symlink-blocked` 符号链接 | 技能目录或其中含符号链接 | 一律拒绝（`overwrite` 也不行），只提供「复制目录路径」 |

   默认安装目录按「已有托管清单 → 已装技能最多 → 默认 agent（Claude → `~/.claude/skills`）」选择。技能语言（中文 / English）在安装条里单独选择，与界面语言无关；切换后已装技能标记为待更新，再用一键安装替换。v0.1 装下的目录没有清单，首次会被判为「本地已修改」，确认覆盖后进入托管。新安装的技能通常要新开 agent 会话才生效。
4. **技能安装态以「技能」页签为准**。环境检查链里的技能项不反映 agent 技能目录的安装情况，见下方限制第 4 条。

## v1 已知限制

1. **会话分组只到进程级**。经 MCP 代理发起的工单写入都带该代理进程自己的会话标识 `orca-mcp:<pid>-<hex8>`，面板发起的调用带 worker 进程的 `orca-worker:<pid>-<hex8>`；`deck_work_route` 把同一代理进程的调用合并在一组，`running` 标记恒为空（未接 Orca 活跃会话表，按会话与调用方归组由后续切片实现）。
2. **对话内联界面不可用**。Orca 没有 MCP Apps 渲染通道，对话流里不会出现「建议气泡」和「底部状态条」。`suggest_next_steps` 仍返回结构化结果与纯文本回退，计数由底部状态栏的两项承接。
3. **点击状态栏不会自动打开面板**。Orca Host API 1.10 没有程序化打开本插件侧栏面板的方法，点击只会刷新状态栏并向已打开的面板推送提示。
4. **环境检查链的技能项口径不同**。检查链沿用上游的判定，把随包技能算作已就绪；技能是否装进了 Claude / Codex 可读的目录，以「技能」页签顶部的安装态为准。
5. **不注册提示词钩子**。v1 没有 `hooks`，不会每轮自动提醒模型调用 `suggest_next_steps`。
6. **改 `dataDir` 后要重新加载插件**。设置只在激活时读取，改后需重新加载插件才生效；重新加载前 worker 与 MCP 进程都还在旧目录。
7. **外部改票不实时刷新**。只有经 `deck_*` 工具或面板发起的写操作会立即触发刷新；在其他地方手动改票，由面板轮询或手动刷新收敛。
8. **与 Team Agent Router 并存**。同一工作区开启 Team Agent Router 的团队模式时，以「新终端」发送的首条提示词预计会经过它的 `agent.prompt.before` 钩子。可改用「已有终端」，或关闭该工作区的团队模式。此项尚未在双插件实机环境复核。

## 本地开发

`plugins/mattpocock-deck/` 是可直接加载的插件：worker 胶水层是 `.ts`，由 Orca 直接加载；`bundle/`（核心引擎与 MCP 代理）和 `panel/`（面板）是预打包产物，已提交入库，使用插件不需要构建。

`packages/mattpocock-deck/` 是构建工作区：`src/engine/`（核心：装配点、IPC、端口、host / deck / tracker / refresh / 快照库）、`src/shared/`（API 契约与共享纯函数）、`src/mcp/`（MCP 薄代理）、`src/panel/`（React 面板全部源码，见下文「面板架构」）、`config/`（文案、提示词与时间参数的 YAML 真源）、`scripts/`（构建与生成脚本）、`tests/`。没有 `vendor/` 目录，也没有构建期替换；核心由 worker 显式注入 `{ dataDir, snapshotRootDir, planCursorDir }`。

在仓库根目录执行：

```bash
npm --prefix packages/mattpocock-deck ci   # 仅改构建产物或跑面板测试时需要
npm run build:deck                          # 重新生成 bundle/core.mjs、bundle/mcp-server.mjs 与 panel/
npm run build:core                          # 只打包核心（含入口导出、体积预算与禁用字面量门禁）
npm run build:mcp                           # 只打包 MCP 代理
npm run build:panel                         # 只打包面板
npm run gen:config                          # 按 config/ 下的 YAML 生成时间参数、文案、提示词与 Markdown 格式表（产物不入库）
npm run gen:contract                        # 重新发出 src/deck-contract.d.ts 与 src/protocol.ts；加 --check 报告漂移
npm run skills:verify                       # 校验 skills/ 与 skills-zh/ 和 skills-source.json 一致
npm run validate                            # 校验目录与全部插件
npm run inspect:deck                        # 包体检查：valid、条目数、体积、contentHash
npm run test:deck                           # orca plugin test（worker 冒烟与业务单测）
npm run test:deck:panel                     # 包内单测（node --test）：面板的 RPC 客户端、宿主桥、送达、启动、SSR 状态与纯模型，以及快照根目录回归
npm run check                               # 只渲染 team-agent-router 面板；deck 是 html 面板，用 inspect:deck
```

`orca plugin test` 不带沙箱运行插件代码，`npm run test:deck` 会直接在插件目录上执行。要隔离运行，把插件拷到 `/tmp` 并禁止写入真实数据目录：

```bash
TMP_COPY=$(mktemp -d /tmp/mpd-test-XXXXXX)
tar --exclude=node_modules --exclude=.orca -C plugins/mattpocock-deck -cf - . | tar -xf - -C "$TMP_COPY"
sandbox-exec -p '(version 1)(allow default)(deny file-write* (subpath "'"$HOME"'/.orca"))(deny file-write* (subpath "'"$HOME"'/.dsh"))(deny file-write* (subpath "'"$HOME"'/.gemini"))' \
  orca plugin test "$TMP_COPY"
rm -rf "$TMP_COPY"
```

### 构建管线

`node packages/mattpocock-deck/scripts/build.mjs --all`（或 `--target core,mcp,panel`）是唯一构建入口，每个目标都过同一组门禁：`node --check`、禁用字面量计数为 0（`antigravity-session`、`ANTIGRAVITY_`、`com.google.antigravity`、`.gemini/antigravity`、`ui://matt-skills-deck`、`dsh-mattpocock-skills-deck`、`DSH harness`，见 `scripts/lib/gates.mjs`）与体积预算：`bundle/core.mjs` ≤ 3.5 MiB，`bundle/mcp-server.mjs` ≤ 350 KiB，`panel/app.js` ≤ 2.5 MiB，`panel/app.css` ≤ 120 KiB，`panel/index.html` ≤ 6 KiB。`core.mjs` 另外不得引用 `sidecar_sdk`、注册 `SIG*` 处理器或引入 `@modelcontextprotocol/ext-apps`；`mcp-server.mjs` 必须导出 `runThinMcpCli` 与 `createThinMcpServer`，`core.mjs` 必须导出 `WEB_ROUTES`、`apiOk`、`apiErr`、`isApiErrorCode`、`isWriteDeckTool`、`createDeckCoreRuntime` 与 `createWorkerSessionId`（入口导出都从 esbuild metafile 核对，缺任何一个即构建失败）。`panel/app.js` 另外不得含 `/assets/chunks/`、`__MSD_CLASSIC_CHUNKS__`、`preload.js`、顶层或动态 `import` 与 `type=module`（单个自包含 IIFE，不按页签分块）。

`scripts/gen-config.mjs` 从 `config/` 生成不入库的源码（产物路径表在脚本顶部的 `OUTPUTS`），`scripts/gen-contract.mjs` 从 `src/shared/api-contract/index.ts` 生成插件的 `src/deck-contract.d.ts` 与 `src/protocol.ts`，并以契约源码的 sha256 作为版本指纹：改了契约就要重新运行它，`--check` 会把漂移报出来（契约新增路由会在这里报出，需补进 `src/protocol.ts`）。

### 面板架构

Orca 把 `panel/index.html`（自包含 IIFE `app.js` + `app.css`）加载进一个隔离的 HTML frame，frame 内唯一的桥是 `window.orca.plugin.request(name, input, options)`，单条消息上限 66,560 字节；引擎跑在插件 worker 里，面板经 43 条 RPC 路由（35 条契约 + 8 条 Orca 追加）到达它，超过 48 KiB 的请求与应答由 `rpc/rpc-chunk.ts` 分块。`packages/mattpocock-deck/src/panel/` 全部源码都在这里，没有 `vendor/` 目录：

```text
src/panel/
├── main.tsx              # 唯一启动入口：deck.bootstrap → 宿主主题 → store / rpc / api / host / sync → AppShell；启动失败卡片与看门狗
├── rpc/                  # OrcaRpcClient（带类型的 request / invoke，分块、超时、中止、错误归一）与 DeckApiClient（领域中止、健康探测、切仓代次）
├── bridge/               # PanelHost 接口 + OrcaPanelHost 实现（打开路径、打开外链、复制、工作区跟随），host-theme（data-theme 跟随宿主）
├── shell/                # AppShell、shell-parts、i18n、uri-utils、feature-props、delivery-modal / delivery-outcome（三步送达：预览 → 目标 → 发送）
├── features/             # board、checks、map-v2、settings、skills（含 skill-install 本地技能安装条）
├── state/                # store、snapshot-merge、sync-controller、visibility、shared-prefs
├── shared/               # CardMoreMenu、DetailShell、safe-markdown、css.d.ts
├── styles/               # 全部 CSS（tokens / base / pixel-cards / board / map-v2 / skills / checks-settings / narrow-pane + orca.css：22 个 --orca-* 变量桥接）
└── generated/            # locale-data.ts、prompt-data.ts（gen-config 生成，不入库）
```

没有假 `fetch`、没有 URL 字符串、没有对 `document` / `window` 的猴子补丁：特性通过 `rpc` 直接调路由，经 `host`（`PanelHost`）做打开路径、送达提示词等宿主动作；同步控制器以显式的 `isActive()`（可见且有活动工作区）决定是否轮询，所以面板在未聚焦时照常同步。主题只看宿主：`<html>` 的 `light` / `dark` class 决定 `data-theme`，宿主 `theme` 事件到来时跟着切换。

### 浏览器验收（harness）

`packages/mattpocock-deck/tests/browser-harness.mjs` 把真实构建出的面板放进真实浏览器（ego-browser），对着一个执行 66,560 字节上限的假 Orca frame 桥运行，桥后是真实的 `bundle/core.mjs` 与 RPC 路由，数据目录与 Markdown 演示工作区都在一个固定的临时根目录里（`MPD_HARNESS_ROOT`，默认 `/tmp/mpd-d7-harness-run`，退出时删除）。在 `packages/mattpocock-deck/` 下运行：

```bash
node tests/browser-harness.mjs --verify   # 18 项门禁任一失败即退出码 1
```

覆盖冷启动、三个宽度 × 明暗主题的五个页签、嵌套滚动、frame 上限、长工单分块读取、技能安装五态（T3：一键安装缺失与待更新、本地已修改的内联确认、技能语言切换、符号链接拒绝）、送达确认流（T4）、粘性条接缝、主题切换后的草稿保留与对比度；39 张 2 倍分辨率截图与 `report.json` 写到 `/tmp/orca-mattpocock-research/verify-shots/`。截图是确定性的：固定临时目录名、冻结动画 / 过渡 / 光标、固定夹具里的幂等键与时间戳、经 CDP `Page.captureScreenshot` 抓取，同一构建连续两次运行应逐字节一致，可用 `sha256` 对比两套截图来找回归。

### 与上游的关系

插件代码源自 MattSkillsDeck（最后一次同步的上游提交 `ca18bb5`）。自 ADR-0001 起不再跟随上游：没有同步脚本，改动直接在本仓库进行；上游的改进按需人工移植。

不要把上游仓库的 `npm test` 接进本仓库：它会真实调用 `PATH` 上的 `tea`。
