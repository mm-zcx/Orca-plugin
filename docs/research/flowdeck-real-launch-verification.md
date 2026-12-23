# 协调者故障转移：真实启动验证记录（T1）

- 日期：2026-12-23 09:59–10:24（北京时间）
- 票：#162（规格 #161 的第一片 T1）；要验证的五项来自地图 #150 的调研 #158
- 宿主：Orca `1.4.318`；接替者：Antigravity 对话；旧协调者：本 Claude Code 会话
- 性质：在一次性工作区 `/private/tmp/fd-integ-proto/repo` 上做的真实启动，没有改业务代码
- 原始输出：`/tmp/fd-t1/`（临时目录，未入库）

## 问题

规格第 5 节假设：协调者额度耗尽以后，插件可以新开一个 Antigravity 对话，由它执行 `orca orchestration run-use` 接过同一个运行，读未读邮件，调用 `flowdeck_*` 工具，并且插件自己能给它发消息。这五件事只有真实启动才能确认（#158 的未验证项 1、2、4、5、7）。

## 结论

五项都成立。协调者故障转移可以按规格第 5 节做，不需要走方案 B（由插件按规则驱动运行、接替者只回答决策门）。

有四处和预想不同，实施时要带上，见「和预想不同的地方」。未读邮件一共试了七次，六次取到，一次没取到；没取到的那次原因没有查明，但它的条件在真实运行里不会出现，见「第 3 项的七次试验」。

## 做法

1. 一次性工作区上新建一个运行 `run_bc160377883c`（`orca orchestration run-create --objective "T1 real-launch verification for spec #161 (ticket #162). Throwaway. Safe to ignore." --json --environment local`）。
2. 往运行邮箱留一封邮件（`orca orchestration send --to run:<run_id> …`）。邮件同时被送进了旧协调者的对话，出现在当前这一轮里。
3. 新开一个 Antigravity 对话，提示词只让它做四件事：`run-use`、`check --json`、`run-current --json`、调用 `flowdeck_context`，最后写一行标记。
   `orca agent launch --agent antigravity --surface chat --worktree path:/private/tmp/fd-integ-proto/repo --prompt "<提示词>" --json --environment local`
4. 之后用 `orca agent send <会话 id> "<指令>" --json --environment local` 给同一个对话下指令，重复试验；`orca agent wait <request-id> --json --environment local` 等它做完。
5. 复制一份 `~/Library/Application Support/orca/orchestration.db`，查 `messages`、`deliveries`、`runs` 三张表。

## 逐项结果

| 项 | 通过标准 | 结果 | 证据 |
| --- | --- | --- | --- |
| 1 邮件唤醒接替者 | 发往运行的邮件让已绑定的 Antigravity 对话开始新一轮，回复里引用主题 | 通过 | `--type question`、主题 `T1-WAKE`，`msg_fa1010929949`；对话记录从 7 条到 10 条，回复「收到 T1-WAKE」并贴出 `run-current` 的输出 |
| 2 `run-use` 重绑 | 新对话成为协调者，代数加一 | 通过，一处不同 | `consumer_generation` 从 1 到 2；新对话的 `run-current` 返回这个运行，旧协调者的不再返回。`run-show --full` 的 `coordinator_handle` 前后都是 `null`，见第 1 点 |
| 3 未读邮件留给接替者 | 重绑后新协调者的 `check --json` 取到之前的邮件 | 通过，六比一 | 见下节 |
| 4 插件给对话发消息 | 退出码 0 | 通过，一处不同 | `env -i HOME=… PATH=… ORCA_ENVIRONMENT=local orca agent send …`：退出码 0，`status: accepted`，`delivery: admitted_submitted`；`orca agent wait` 返回 `{"status":"done","turn":"own","outcome":"success"}`。审计日志没有新行，见第 4 点 |
| 5 `flowdeck_*` 工具 | 在 Antigravity 对话里调得通 | 通过 | `flowdeck_context`（`flowdeck_647241cb`）回答：「这个工作区还没有后端（既没有手动选过，也没有识别到锚文件）。先在面板上选一个后端。」 |

接替者没有做清单以外的任何事：七轮都是照编号执行、贴原始输出、写标记、停下。

## 第 3 项的七次试验

| 次 | 邮件发出时的状态 | 类型 | 接手方式 | `check --json` |
| --- | --- | --- | --- | --- |
| 1 | 运行刚由 `run-create` 建好，同一秒发信 | 未指定 | 新开对话，首轮 `run-use` | 空 |
| 2 | 旧协调者刚 `run-use` 过 | `question` | 已有对话 | 取到 `msg_a30124a774fa` |
| 3 | 同上 | `status` | 已有对话 | 取到 `msg_ba4fd7b7605f` |
| 4 | 同上，发信和接手之间隔 100 秒 | `question` | 已有对话 | 取到 `msg_63e835843632` |
| 5 | 另一个运行 `run_370b1b52d11c` 由 `run-create` 建好，第一次接手之前发信 | `question` | 已有对话 | 取到 `msg_5557db0ee3d2` |
| 6 | 旧协调者刚 `run-use` 过 | 未指定 | 已有对话 | 取到 `msg_66e93649b245` |
| 7 | 旧协调者刚 `run-use` 过 | 未指定 | 新开第二个对话，首轮 `run-use` | 取到 `msg_15e3b8e31531` |

数据库里的对应记录：

- 取到的五封（第 2、3、4、5、6 次）各有一条 `deliveries` 记录：`mailbox_handle` 是 `run:<run_id>`，`consumer_generation` 是接手后的代数（4、6、8、2、11），`status` 是 `acknowledged`，创建和确认在同一秒；邮件的 `read` 变成 1。也就是说 `check --json` 是「取出并确认」，一封邮件只交付一次。
- 第 7 次的邮件在数据库副本里还是未读。副本是直接拷的主文件，没有带 WAL，最后这一轮的记录可能还在 WAL 里，这一点没有再查。
- 第 1 次的邮件 `msg_6a2c0825b1d1` 创建于 01:59:37，和运行创建是同一秒，`read` 是 1，但没有任何 `deliveries` 记录。它被标成已读的原因没有查明。

真实运行里，运行刚建好那一秒不会有邮件：那时还没有任务，也没有 Worker。

## 和预想不同的地方

1. **`run-show --full` 看不到接替者。** 结构化对话做协调者时 `coordinator_handle` 一直是 `null`；绑定记在 `runs.coordinator_orca_session_id`（副本里是第二个对话的 id），命令行不显示。所以插件不能用 `run-show --full` 反查协调者，要在启动对话时记下 `result.outcome.sessionId`；「我还是不是协调者」要按运行 id 查，不能只看 `run-current` 是否为空。
2. **`run-create` 不会解开会话的其他绑定。** 本会话建新运行之后，仍然绑着上一个原型运行。手册第 7 条按「`run-current` 为空」写是错的，要改成「`run-current` 里没有这次运行」。
3. **`check --json` 取出即确认。** 接替者应当只执行一次 `check`，把它返回的每一封都处理掉；在接替者 `run-use` 之前，谁都不该替它读运行邮箱。
4. **审计日志不是这项的判据。** `orca agent send` 从空环境发出照样被接受，`~/Library/Application Support/orca/plugins-data/audit.log` 没有新行；那份日志只记需要授权的宿主调用。判据用退出码加 `orca agent wait` 的结果。
5. **空环境就够。** 除了 `HOME`、`PATH` 和 `--environment local`，不需要任何会话身份或配对码。
6. **邮件会直接进忙碌中的协调者对话。** `status` 和 `question` 两种都会出现在当前这一轮里，同时留在运行邮箱里等下一次 `check`。
7. **启动返回的结构。** `orca agent launch --json` 的 `result.outcome` 是对象，会话 id 在 `result.outcome.sessionId`；`result.prompt.outcome` 是 `journaled`。`orca agent send` 的请求 id 在 `result.mutation.requestId`。

另外记下两条命令行事实：`orca orchestration send` 不写 `--type` 时类型是 `status`；`orca agent wait <request-id> --timeout <秒>` 可以等对话做完这一轮。

## 没有验证的

- DeepSeek Harness 做接替者。本机没有它的对话。
- 接替者处理真实工作：收到 `worker_done` 以后走规格 4.4 的六步。
- 几小时以后邮件是否还在运行邮箱里。
- `orca agent wait` 的上限（命令帮助写的是最长 600 秒）。
- `orca orchestration inbox --terminal run:<run_id>` 是否也会把邮件标成已读。
- 第 1 次试验为什么取不到。

## 留给实施的

- T9：按第 1、2、3、7 点改规格 5.2（记 `runId` 的方式）和手册第 7 条；接替者提示词里 `check` 只出现一次。
- T9：插件给接替者下指令用 `orca agent send` 加 `orca agent wait`，按请求 id 等结果。
- 这份记录发布时，规格 5.7 的「上线门槛」可以标成已通过。

## 清理

保留着供查看，都可以直接关掉或忽略：

- 两个 Antigravity 对话：`bcf23233-21f8-4c3b-95c2-5b8a8d799755`、`d251af9c-1f36-41fa-8587-339200de714b`。
- 两个一次性运行：`run_bc160377883c`（现在绑在第二个对话上）、`run_370b1b52d11c`。都没有任务。
- 隐藏的项目 `repo`（`/private/tmp/fd-integ-proto/repo`），是 #157 的原型留下的。
