# mm-zcx Orca Plugins

Orca 插件工作区与目录（catalog）：每个插件放在 `plugins/<name>/`，由根目录的 `orca-catalog.json` 对外发布。

> **English:** This repository is a plugin workspace and catalog for Orca. It currently contains two plugins: **Team Agent Router**, a multi-agent team router with a prompt roster, dynamic DAG planning, 3-track `(agent, model, effort)` routing, SkillLens diagnostics and approval-gated SkillOpt workflows; and **Orca MattPocock Deck**, a bilingual skill deck and issue-tracker panel with an MCP server, which is not published to the catalog yet. The plugins' interfaces are in Chinese, and so is the rest of this document.

| 插件 | 版本 | 目录 ID | 简介 |
| --- | --- | --- | --- |
| [Team Agent Router](plugins/team-agent-router) | 0.3.0 | `mm-zcx.team-agent-router` | 提示词名录、动态 DAG 批量规划、三轨路由、SkillLens 诊断与 SkillOpt 审批回滚 |
| [Orca MattPocock Deck](plugins/mattpocock-deck) | 0.2.0 | `mm-zcx.mattpocock-deck`（待发布） | 27 个双语技能、Quick Dispatch + 自动切焦、Ticket Worktree、实时 WorkRoute、Onboarding 引导、四后端工单追踪与 MCP server |

## 安装 Team Agent Router

需要 Orca 1.4.300 或更高版本，并且 `node` 在 `PATH` 中（插件的 MCP server 由 `node` 启动）。

添加目录和安装插件都需要批准。Orca 会先返回 `approval_required`，并打印带 `--approve <fingerprint>` 的完整命令，照着重跑即可：

```bash
orca plugin catalog add mm-zcx/Orca-plugin
orca plugin catalog add mm-zcx/Orca-plugin --approve <fingerprint>

orca plugin install mm-zcx.team-agent-router
orca plugin install mm-zcx.team-agent-router --approve <fingerprint>
```

加入目录后，插件由 Orca 从该目录安装和自动更新。

### 权限

Team Agent Router 以 `trusted-worker` 方式运行：它在 Orca 所在主机的单独 Node.js 进程里运行自己的代码，拥有你用户账号对该机器的访问权限。它申请的权限如下，安装时 Orca 会逐项列出：

| 权限 | 用途 |
| --- | --- |
| `workspace:read` | 读取项目与工作区（名称、分支、路径、agent 状态）及其中终端，并在变化时收到通知 |
| `workspace:create` | 在本地或 SSH 项目中创建工作区（新 Git 分支与 worktree）；项目的 setup 脚本按其设置运行 |
| `agent:read` | 在 agent 状态变化时收到通知 |
| `agent:launch` | 在本地或 SSH 工作区中启动和恢复 agent |
| `history:read` | 读取本机历史 agent 会话列表（标题、agent、工作区、分支、时间、消息与 token 计数），不含对话内容 |
| `automation:read` | 读取自动化（名称、提示词、agent、项目、工作区、计划） |
| `automation:write` | 创建、修改、删除自动化；对非本插件创建的自动化，Orca 会先询问 |
| `notifications:show` | 显示带插件名的桌面通知 |
| `settings:own` | 读取和修改插件自身的设置 |

### 功能

- **面板**“Team Agent Router”，四个标签页：成员与派发、三轨路由、SkillOpt 审批、状态与观测。
- **命令**：`Team Agent Router: Toggle Workspace Team Mode`、`Team Agent Router: Reload Prompt Roster`、`Team Agent Router: Run SkillLens $0 Diagnostics`。
- **状态栏项** `Team: OFF`：点击切换当前工作区的团队模式。
- **团队模式**：门控作用于 Orca 触发或提交的 prompt（如工作区启动与路由派发），开启后可用 `@namespace/slug` 单轮点名成员；人工在终端里直接键入的 prompt 不受影响。
- **设置**：`dataDir`（数据目录，默认 `~/.orca/team-agent-router`）、`defaultDispatchMode`（默认派发方式：`launch` 在当前工作区开新终端，`worktree` 新建 Git worktree）。
- **MCP server** `team-agent-router`，供 agent 调用：

| 工具 | 作用 |
| --- | --- |
| `tar_session_mode` | 开启、关闭或查询团队模式 |
| `tar_catalog_search` | 用中文或英文检索团队成员名录，返回每个成员推荐的路由规格 |
| `tar_resolve_member` | 解析单个成员，或对最多 20 个子任务做动态 DAG 批量规划：拓扑波次、文件写冲突矩阵、只读 Workspace File Manifest |
| `tar_dispatch` | 按路由规格通过 Orca 原生 CLI 派发成员执行子任务 |
| `tar_prompt_manage` | 列出、预览、导入、启停、重载、删除提示词源 |
| `tar_config` | 读取或更新三轨路由配置，探测本机已安装的 agent 与模型 |
| `tar_status` | 查看运行状态、团队模式、路由配置、活跃派发与 SkillOpt 状态 |
| `tar_skillopt` | SkillLens $0 增量诊断与 SkillOpt 提案暂存；只暂存，不落盘 |
| `tar_skillopt_apply` | 采纳或回滚已通过 Gate 的 SkillOpt 提案，或检测上游漂移。采纳和回滚必须带面板签发的一次性 `approvalToken`，不要授予自动化 |

内置 7 个兜底角色：系统架构师、故障诊断专员、实现工程师、调研取证专员、代码与方案审查员、测试验证工程师、文档与摘要专员。也可以导入自己的提示词。

### Skills

`plugins/team-agent-router/skills/` 下带了 4 个 `SKILL.md`：`team-router`、`team-on`、`team-off`、`skillopt-review`。`contributes.skills` 在 Orca 1.4.306 是保留字段，所以它们不在 manifest 里声明，也不会随插件安装。插件把 `~/.agents/skills` 和 `~/.claude/skills` 当作全局技能目录，想用这些 skill 需要自己复制进去。

## Orca MattPocock Deck

插件在 `plugins/mattpocock-deck`，**尚未发布到 `orca-catalog.json`**，目前不能通过目录安装。目录条目要等插件提交后由 `orca plugin release-entry` 生成并推送，之后才能 `orca plugin install mm-zcx.mattpocock-deck`。现在只能按下文以开发插件方式本地加载。

预打包产物已提交进插件目录，加载和使用都不需要构建。环境要求、7 项权限、1 项只观测钩子、数据目录与工作区写入清单、已知限制见 [plugins/mattpocock-deck/README.md](plugins/mattpocock-deck/README.md)。

## 本地开发

插件没有第三方依赖，`.ts` 和 `.tsx` 由 Orca 直接加载，不需要构建步骤。

```bash
git clone https://github.com/mm-zcx/Orca-plugin.git
cd Orca-plugin

# 加载为开发插件。首次加载会打印需要批准的命令；文件改动后 Orca 会自动重载
orca plugin dev load plugins/team-agent-router
orca plugin dev load plugins/team-agent-router --approve <fingerprint>

npm run validate   # 校验目录和全部插件
npm run check      # 校验插件并渲染一次面板
npm test           # 运行插件测试
```

`orca plugin dev load` 会同时刷新插件的 `.orca/types` 类型声明，并覆盖已安装的同名插件。

### MattPocock Deck

上面“没有第三方依赖、不需要构建”只适用于 Team Agent Router。MattPocock Deck 的 worker 胶水层同样是 `.ts`，但核心引擎和面板是预打包进仓库的 `bundle/` 与 `panel/`，只有改了 `packages/mattpocock-deck/` 里的源码才需要重建：

```bash
npm --prefix packages/mattpocock-deck ci   # 仅重建前需要，安装构建依赖
npm run build:deck                          # 重新生成 plugins/mattpocock-deck 的 bundle/ 与 panel/
npm run test:deck                           # 运行 worker 测试（orca plugin test）
npm run test:deck:panel                     # 运行面板单测（RPC 客户端、宿主桥、送达、启动、SSR 状态与纯模型）
npm run inspect:deck                        # 包体检查：valid、条目数、体积、contentHash
```

`orca plugin dev load plugins/mattpocock-deck` 的加载与批准流程和上面相同。`npm run check` 只渲染 Team Agent Router 的面板：`orca plugin check` 只处理组件式面板，MattPocock Deck 是 HTML 面板，用 `npm run inspect:deck` 检查。`orca plugin test` 不带沙箱运行插件代码，隔离运行的做法见插件 README。

## 发布新版本

`orca plugin release-entry` 只对已提交的 `HEAD` 计算哈希，未提交的改动不会计入，所以先提交插件，再更新目录：

```bash
# 1. 改完插件后提交（同时在 orca-plugin.json 里更新 version）

# 2. 生成目录条目
orca plugin release-entry plugins/team-agent-router

# 3. 把输出的 releases 条目写进 orca-catalog.json，然后校验、提交、推送
npm run validate
```

条目里的 `commit` 指向插件提交，所以目录更新会落在后一个提交里。

## 目录结构

```
.
├── orca-catalog.json          # 插件目录
├── scripts/
│   └── validate-all.mjs       # 校验目录与全部插件
└── plugins/
    ├── team-agent-router/
    │   ├── orca-plugin.json   # manifest
    │   ├── src/               # worker、面板、MCP server 与核心逻辑
    │   ├── prompts/default/   # 内置 7 个角色
    │   ├── rules/             # 成员路由规则表
    │   └── skills/            # SKILL.md，不随插件自动安装
    └── mattpocock-deck/
        ├── orca-plugin.json   # manifest
        ├── src/               # worker 胶水层
        ├── bundle/            # 预打包的上游核心与 MCP 代理（已提交）
        ├── panel/             # 预打包的面板（已提交）
        ├── skills/            # 27 个英文技能，不随插件自动安装
        └── skills-zh/         # 中文译本
└── packages/
    └── mattpocock-deck/       # MattPocock Deck 的构建工作区：上游源码、面板适配层、构建脚本与测试
```

## 许可证

[MIT](LICENSE)
