# FlowDeck 验收安装：插件来源记录与重装行为

- 日期：2026-12-23。票：#159（地图 #150 的调研票）。代码基线：`main` `e97d045`。宿主：Orca `1.4.318`。
- 性质：只读调研。重装行为的证据来自 2026-12-22 夜里的一次实测，备份在 `/tmp/flowdeck-install-check/`。本次没有再做安装或卸载。

## 问题

协调者应当在请维护者验收之前，把这次运行的构建装好。2026-12-22 遇到三件事：内容相同、路径不同的重装没有改来源记录；卸载会关掉面板标签页；验收构建装自一个随后要删除的工作区。要弄清来源记录在哪、按什么存、能不能改，以及一套最省事的验收安装步骤。

## 结论

来源记录在 Orca 宿主，按内容哈希存，路径只是记录里的一个字段。`orca plugin install <目录>` 遇到内容和已安装版本相同时，沿用已有的来源记录，传入的新路径被忽略。要改来源路径，今天只能卸载再安装，代价是面板标签页被关掉一次。推荐做法：验收安装只在内容哈希变化时做，从哪个工作区验收就从哪个工作区安装；不为改来源路径而卸载重装。宿主缺一条能力：内容相同时也把来源路径改成这次传入的路径。

## 证据

### 1. 来源记录在宿主，按内容哈希存

- `orca plugin list --json` 里 FlowDeck 的记录：`source` 是 `{"kind":"local-path","reference":"/Volumes/MACOS/Code/Orca/Orca-plugin/plugins/flowdeck","resolvedCommit":null,"contentHash":"d736b324…"}`，`status` 是 `running`。
- 磁盘上 `~/Library/Application Support/orca/plugins/local.flowdeck/` 有三样东西：`current`，内容就是那串内容哈希；一个以内容哈希命名的目录，是插件内容的副本（`bundle`、`panel`、`prompts`、`skills`、`src`、`orca-plugin.json` 等）；`.install-provenance/<内容哈希>.json`，内容是 `{"version":1,"entry":{"pluginKey","version","source":{"kind":"local-path","path"},"resolvedCommit","contentHash","installedAt","consentFingerprint"}}`。
- 来源记录的文件名就是内容哈希。一份记录对应一份内容，和它从哪个路径装来无关。

### 2. 内容相同时重装不改来源（2026-12-22 实测）

- 在主工作区执行 `orca plugin install <主工作区>/plugins/flowdeck`，回执返回的是主工作区路径。但插件记录在 `orca plugin restart` 之后仍然指向 `flowdeck-integrate` 工作区，因为内容哈希相同。
- 先 `orca plugin uninstall local.flowdeck`，再 `orca plugin install <主工作区>/plugins/flowdeck --approve ap1-…`，记录才改成主工作区。前后内容哈希不变。
- 宿主不是开源的，没有读它的源码。「按内容哈希沿用已有记录」是根据磁盘布局和这两次实测得出的推断。
- 安装命令的说明与此一致：`--approve <指纹>` 绑定的是插件、版本、文件和权限。内容相同则指纹相同，不需要新的批准。

### 3. 卸载为什么关面板标签页

- `orca plugin uninstall` 的帮助原文：Never needs approval. Removes its files, approval and theme choices.
- 卸载把插件连同它的面板一起移除。昨天卸载后 `orca plugin shot` 失败，直到 `orca plugin open local.flowdeck --panel flowdeck` 才恢复。重装不会自动把标签页开回来。
- 面板是插件记录的一部分：`panels[0]` 是 `{"id":"flowdeck","title":"FlowDeck","tabKey":"plugin:local.flowdeck/flowdeck","retainWhenHidden":true}`。

### 4. 安装前能算出内容哈希

- `orca plugin inspect <目录> --json` 的 `result.contentHash`。帮助原文：Validates like `orca plugin validate`, then hashes the files the way install does.
- 今天实测：主工作区的 `plugins/flowdeck` 算出来是 `d736b324…`，和已安装的 `source.contentHash` 相同。
- 所以协调者可以在安装之前判断这次要不要重装。

### 5. 更新命令从记录里的路径重新拷贝

- `orca plugin update <插件号>` 的帮助原文：folder installs re-copy the folder。它从来源记录里的路径拷贝。
- 来源路径指向一个已经删除的工作区时，更新会失败。这是推断，没有实测。

### 6. 插件代码有三份，各自何时更新

| 位置 | 内容 | 谁更新 |
| --- | --- | --- |
| 仓库里的 `plugins/flowdeck/` | 源码和构建产物 | 开发者 |
| `~/Library/Application Support/orca/plugins/local.flowdeck/<内容哈希>/` | 安装时的内容副本 | `orca plugin install`、`orca plugin update` |
| `~/.orca/flowdeck/mcp-server.mjs` | MCP 服务入口 | 插件启动时从内容副本同步 |

- 第三份的规则在 `plugins/flowdeck/src/mcp-sync.ts:67` 的 `syncMcpServerBundle`，由 `plugins/flowdeck/src/worker.ts:557` 调用。它读取内容副本里的 `bundle/mcp-server.mjs`，和 `~/.orca/flowdeck/mcp-server.mjs` 逐字节比较，相同就不写。
- 今天实测三份 `mcp-server.mjs` 的哈希相同，数据目录里那份的修改时间是 12 月 21 日 18:41，说明这几天改的不是 MCP 入口。
- 这个会话的 MCP 桥进程启动于 00:27:02，启动脚本是读 `~/.orca/flowdeck/mcp-server.mjs`。重装以后，已经启动的进程不会换成新文件。
- 运行中的插件读的是内容副本还是源文件夹，没有用实验确认。验收以安装和重启之后的表现为准，不以源文件夹为准。

### 7. FlowDeck 自己的设置不受影响

- 设置在 `~/.orca/flowdeck/`：`config.json`、`cooldowns.json`、`ui-prefs.json`、`plans/`、`prompts/`、`work-route/`、`snapshots/` 等，和宿主的插件目录分开。
- 昨天卸载重装之后逐字节比对，`config.json`、`cooldowns.json`、`ui-prefs.json`、`migration-state.json` 完全相同，只有 `host-workspace.json` 的 `updatedAt` 变了。

## 推荐做法：验收安装

1. 在用来验收的那个工作区里跑构建门禁：`npm run gen:contract -- --check`、`npm run build:panel`、`npm run test:scripts`、`npm run test:panel`、`npm run check`、`npm run inspect`、`orca plugin test plugins/flowdeck`。最后一条不带 `--environment local`。
2. 算哈希并比较：`orca plugin inspect plugins/flowdeck --json` 的 `result.contentHash`，对 `orca plugin list --json` 里的 `source.contentHash`。相同就不重装，直接去验收。
3. 不同就安装：`orca plugin install <该工作区的绝对路径>/plugins/flowdeck --json`。退出码是 3 时，把它给出的 `--approve <指纹>` 命令原样交给维护者，由维护者决定是否批准。
4. 核对：`orca plugin list --json` 里 `status` 是 `running`，`source.contentHash` 等于第 2 步算出的值，`source.reference` 等于第 3 步的路径。`orca plugin shot` 能出图。标签页没开就 `orca plugin open local.flowdeck --panel flowdeck`。
5. 发验收请求之前，确认协调者会话里的 `flowdeck_context` 能连通。连不通就重开协调者会话。
6. 清理工作区放在合回 main 和验收安装之后。

来源路径的问题不必专门处理。验收构建从集成分支工作区安装，合回 main 以后内容相同，记录仍然指向那个工作区。这不影响运行。下一次内容变化时从主工作区安装，哈希变了，记录自然改成主工作区。

## 宿主侧缺口

- 从文件夹安装、内容与已安装版本相同时，把来源路径改成这次传入的路径。理由：验收构建装自临时工作区，工作区随后会被删除；记录里留下失效路径以后，`orca plugin update` 没法重新拷贝，界面上显示的来源也是错的。

## 留给定稿票的决定

给 #152（运行阶段与协调者手册）：

1. 运行阶段里加一步「验收安装」，排在「请维护者验收」之前。协调者做完这一步才发验收请求。
2. 验收安装只在内容哈希变化时执行，从哪个工作区验收就从哪个工作区安装。
3. 不为改来源路径做卸载重装。
4. 安装需要新的批准时，协调者把批准命令交给维护者，不替维护者批准。
5. 验收前确认协调者会话的 FlowDeck 工具可用。
6. 清理工作区放在合回 main 和验收安装之后。

## 未验证

- 宿主内部「按内容哈希沿用来源记录」的逻辑没有源码佐证，只有磁盘布局和实测。
- 来源路径失效时 `orca plugin update` 的行为。
- 运行中的插件读的是内容副本还是源文件夹。
- 重装以后，长时间开着的协调者会话的 MCP 桥会不会被重启。
- 装自一个随后被删除的工作区之后，面板和命令是否一切照常。昨天删掉 `flowdeck-integrate` 之前做过一次卸载重装，所以这种状态没有出现过。
