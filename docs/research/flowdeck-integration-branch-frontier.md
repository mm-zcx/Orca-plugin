# FlowDeck × Orca 编排命令：依赖票走集成分支时的能力边界

- 日期：2026-12-23。票：#157（地图 #150 的调研票）。代码基线：`main` `e97d045`。宿主：Orca `1.4.318`。
- 性质：只读调研加一次一次性原型。原型仓库 `/tmp/fd-integ-proto/repo`，Run `run_ba50e9553281`，每步的原始输出在 `/tmp/fd-integ-proto/out/`，不在仓库里。

## 问题

地图接受了上游的做法：每张票在自己的工作区里做，做完合入本次运行的集成分支，下游票基于集成分支开工。要在 Orca 编排命令上确认五件事：子工作区能不能基于集成分支的最新提交；集成分支前进以后，已经在跑的工作区怎么办；谁来合回、冲突怎么处理；能不能不等预编译的波次、依赖就绪就启动；怎样在不打断 Worker 的前提下向维护者提问。

## 结论

五件事都能做，但只有「开工时基于集成分支」和「按依赖就绪启动」是宿主现成的。集成分支前进后不会同步已开工的工作区，合回也没有编排命令，这两件事要靠协调者手册的规则：协调者用普通 git 合回，冲突时把原 Worker 叫回来解决。宿主的「可启动」只说明上游 Worker 做完了，不说明已经合回，所以协调者必须在合回之后才启动下游。向维护者提问时，把裁决门挂在尚未启动的任务上，活动的 Worker 不受影响。

## 逐项结论

### 1. 子工作区基于集成分支的最新提交：可以，每次启动时生效

- 命令：`worker-start --worktree new-child --base-branch <集成分支>`。原型里工作区落在 `/Users/mm-kzl/orca/workspaces/repo/proto-a`，Worker 自己报告 `git merge-base HEAD integ` 等于 `4432f12`，正是启动那一刻的集成分支提交。
- 2026-12-22 的真实验证：带 `--base-branch integrate/flowdeck-ui-fit` 的三个子工作区，分叉点分别是当时的集成分支提交 `dded2d8`、`1e4c499`、`4f315c8`。没带这个参数的 #146 从 `983748c` 分出，比本地 main 落后一个提交。
- 限制：`--base-branch`、`--name`、`--repo`、`--setup` 只在创建新工作区时有效，对已存在的工作区传入会被拒绝。所以每条启动命令都要带，应当由计划里的启动命令直接生成。
- `--repo` 的路径选择器必须和 Orca 登记的路径逐字一致。原型里 `/tmp/fd-integ-proto/repo` 被 Orca 记成 `/private/tmp/fd-integ-proto/repo`，`path:` 选择器两次报 `repo_not_found`，换成 `id:` 才行。
- 宿主另有仓库级默认基线：`orca repo set-base-ref --repo <选择器> --ref <引用>`，说明是「Set the repo's default base ref for future worktrees」。它改的是整个仓库的默认值，运行结束后要改回。没有实测。

### 2. 集成分支前进以后，已开工的工作区不会动

- 原型：`proto-a` 在 `51c9f5a` 时，集成分支前进到 `178aca8`，随后又多了一个合并提交 `810b7c4`。`proto-a` 仍在 `51c9f5a`，`git rev-list --left-right --count integ...proto-a` 的结果是集成分支领先 2、`proto-a` 领先 0。
- 编排命令里没有同步、变基或合并的动词。可用的办法是给原 Worker 追加任务：`orca orchestration send --to dispatch:<派发号> --subject … --body …`。
- 原型验证了追加任务的行为：回执是 `delivery: "follow_up"`，生成新的派发 `ctx_56942b9cc95c` 和新的任务 `task_cfebf81b4e06`，终端和工作区不变。Worker 在同一个工作区执行了追加的命令并发来 `worker_done`，新任务自动变成 `completed`。
- 前提是原 Worker 的终端还开着（`worker-show` 显示 `terminalState: "retained"`）。终端已关时，改用 `--worktree path:<路径>` 或 `name:<名字>` 在原工作区启动新 Worker。后一种没有实测。

### 3. 合回集成分支：没有编排命令，协调者用普通 git

- 原型：协调者在仓库主工作区切到 `integ`，执行 `git merge --no-ff proto-a`。输出 `CONFLICT (content): Merge conflict in notes.txt`，`git status --short` 显示 `UU notes.txt`。解决后提交，得到合并提交 `810b7c4`。
- 所以「谁来合、合之前查什么、冲突怎么办」全靠协调者手册，宿主不提供任何护栏。
- 协调者不该在维护者正在看的主工作区里切分支。昨天的运行用的是单独的 `flowdeck-integrate` 工作区，这个做法应当保留。
- 冲突的合理分工：先让原 Worker 把集成分支合进自己的分支并解决冲突，它熟悉自己的改动；解决不了再停。原型只验证了追加任务会回到原工作区，没有让它真的解冲突。

### 4. 按依赖就绪启动：可以，门控是宿主做的

- Run 不调度。`run-create` 的帮助原文：A Run is a namespace and home inbox. It never schedules or places workers.
- 依赖未全部完成的任务是 `pending`。对它执行 `worker-start` 报 `task_not_startable`，错误里带 `unmetDependencies`，并提示用 `orca orchestration check --wait --json` 等待。原型里依赖 F 的 E 就是这样被拒的。
- 依赖全部变成 `completed` 以后，任务自动变成 `ready`，`task-list --ready` 能列出来。协调者可以在任何时刻对任何 `ready` 的任务执行 `worker-start`，不需要等一波做完。
- 原型里 A 在几秒内完成，B 随即变成可启动，协调者稍后执行启动命令时 B 直接启动了。这说明解锁是自动的，也说明协调者要看任务状态，不能凭记忆认为某个任务还在等。
- 收尾规则：Worker 发 `worker_done`，任务自动 `completed`。Worker 结束回合但没有发 `worker_done`，派发仍然开着，并触发升级消息（原型里的 B）。对它执行 `worker-stop` 之后任务变成 `blocked`，协调者要用 `task-update --status completed|failed --result …` 收尾。`pending` 和 `blocked` 的任务都不能启动。
- 有效的任务状态只有六个：`pending`、`ready`、`dispatched`、`completed`、`failed`、`blocked`。
- 语义缺口：宿主的 `ready` 只说明上游任务 `completed`，不说明上游的改动已经合入集成分支。合回是协调者做的事，宿主不知道。
- 与 FlowDeck 现状的差别：ADR-0009 把防写冲突的串行化边和并发串行化边也注入 `--deps`（`docs/adr/0009-unified-orca-orchestration-compat-and-auto-dispatch.md:288`、`:293`），宿主看到的是真依赖和防冲突顺序的混合。插件只读任务列表（`plugins/flowdeck/src/orca-compat/orchestration-observer.ts:203-215`、`plugins/flowdeck/src/orchestration.ts:831-841`），不参与门控。波次表只是启动顺序的初始建议（同 ADR `:337-342`）。

### 5. 不打断 Worker 向维护者提问：可以，把裁决门挂在没启动的任务上

- 挂在有活动派发的任务上会被拒：`task_not_startable`，原文 Task … cannot open a gate while supervised Dispatch … is active; stop or settle its worker first。这重现了 2026-12-22 的现象。
- 挂在尚未启动的任务上成功：原型里 F 得到 `gate_68460e67279a`，状态 `pending`，F 变成 `blocked`。此时另一个 Worker 正在跑，它照常完成，任务自动 `completed`。
- 有未决裁决门的任务不能启动：`task_not_startable`，原文 has a pending decision gate; it cannot start until that gate is answered。
- `gate-resolve --id <门号> --resolution yes` 之后，门变成 `resolved`，任务回到 `ready`。
- 没有 Run 级的裁决门。`gate-create` 只接受 `--task`，传 `--run` 报 `invalid_argument`。
- 做法：把问题挂在下游还没启动的任务上。当下没有合适的任务时，建一个专门的「等待裁决」任务来挂。原型里的 F 就是一个从未启动的任务，专用占位任务没有单独测。

## 原型记录

| 步骤 | 命令 | 结果 |
| --- | --- | --- |
| 建运行 | `run-create --objective …` | `run_ba50e9553281`，不需要已登记的仓库 |
| 建任务 | `task-create` A；B 带 `--deps ["A"]` | A `ready`，B `pending` |
| 登记仓库 | `orca repo add --path /tmp/fd-integ-proto/repo` | 仓库号 `f7731dbb-…`，只能隐藏，不能注销 |
| 启动 A | `worker-start --worktree new-child --base-branch integ …` | 派发 `ctx_bb4f22375eef`，分叉点 `4432f12` |
| 启动 B | `worker-start --task B …` | A 已完成，B 直接启动，派发 `ctx_56634299d3a2` |
| 给 A 追加任务 | `send --to dispatch:ctx_bb4f22375eef …` | 新派发、新任务，同一终端 |
| 建占位任务 | `task-create` F；E 带 `--deps ["F"]` | F `ready`，E `pending` |
| 依赖未就绪时启动 | `worker-start --task E …` | `task_not_startable`，`unmetDependencies: ["F"]` |
| 对运行中的任务开裁决门 | `gate-create --task <追加任务> …` | `task_not_startable` |
| 对 F 开裁决门 | `gate-create --task F …` | `gate_68460e67279a`，F 变 `blocked` |
| 门未决时启动 | `worker-start --task F …` | `task_not_startable` |
| 回答裁决门 | `gate-resolve --id gate_68460e67279a …` | 门 `resolved`，F 回到 `ready` |
| 停止空闲的 B | `worker-stop --dispatch ctx_56634299d3a2` | 派发 `stopped`，B 变 `blocked` |
| 推进集成分支 | 在 `integ` 上提交 `178aca8` | 改动与 `proto-a` 冲突 |
| 合回 | `git merge --no-ff proto-a` | `CONFLICT (content)`，解决后 `810b7c4` |

原型的 Worker 用 `--agent claude --model 'glm-5.4[1m]' --effort low`，三个 Worker 一共只跑了几条 git 命令和一次 `sleep 150`。

## 留给定稿票的决定

给 #152（运行阶段与协调者手册）：

1. 每次运行一条集成分支，单独占一个工作区，在第一张实现票启动之前建好。协调者不在主工作区里切分支。
2. 每条启动命令都带 `--worktree new-child --base-branch <集成分支>`，由计划直接生成。不用仓库级默认基线。
3. 合回由协调者做，用普通 git，`--no-ff`。合回之前重跑这张票声明的检查。
4. 合回冲突时，先给原 Worker 追加任务，让它把集成分支合进自己的分支并解决；解决不了再停下来报告。
5. 下游票的启动条件是「上游已合回集成分支」，不是「上游 Worker 报告完成」。协调者在合回之后才执行启动。
6. 向维护者提问一律挂在尚未启动的任务或专用的「等待裁决」任务上，不在有活动派发的任务上开裁决门。
7. 每张票收尾时核对任务状态是 `completed`。Worker 没发 `worker_done` 的，停掉 Worker 后用 `task-update` 收尾。

给 #154（计划原则清单）：

8. 计划里把真实依赖和防冲突的串行化边分开标注，协调者只把真实依赖当作启动顺序。
9. 波次表只是初始顺序。协调者每轮用 `task-list --ready` 看当前能启动什么。

## 未验证

- `orca repo set-base-ref` 没有实测。
- 让原 Worker 解决真实的合并冲突没有实测，只验证了追加任务会回到原终端和工作区。
- 两张票并行、先后合回的情形没有实测。第二次合回之前，后者需要先同步集成分支。
- 终端已关闭时用 `--worktree path:<路径>` 在原工作区启动新 Worker 没有实测。
- 专用「等待裁决」占位任务没有单独实测。
- 原型仓库只有一个文件，三个 Worker 都是秒级任务。

## 清理

原型里的五个任务都已到终态（三个 `completed`，两个 `failed`，结果是 cancelled）。两个原型工作区和它们的分支已经用 `orca worktree rm --delete-branch` 删除，原型仓库已经用 `orca repo hide` 隐藏。Run `run_ba50e9553281` 仍在 Orca 里，创建它的协调者会话仍绑定在它上面；它不在任何仓库的工作区里，不影响真实仓库的运行。
