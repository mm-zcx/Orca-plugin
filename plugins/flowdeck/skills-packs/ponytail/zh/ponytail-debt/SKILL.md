---
name: ponytail-debt
description: >
  扫描仓库中全部 `shortcut:`（及旧版 `ponytail:`）注释并整理为只读技术债账本，标出缺少复审触发条件的
  `no-trigger` 条目。一次性报告，不修改任何文件。
disable-model-invocation: true
---

每一处有意为之的精简妥协都会用 `shortcut:` 注释标明其上限与升级触发条件（旧代码可能写作 `ponytail:`）。本技能将它们汇总成一份统一账本，防止临时妥协悄无声息地变成永久债。

## 扫描方式

在仓库中 grep 注释标记，自动跳过 `.git` 及 `.gitignore` 忽略的所有目录（依赖、构建产物、缓存等，适用于任何技术栈）：

`git grep --no-index --exclude-standard -nE '(#|//|/[*]) ?(shortcut|ponytail):'`（若所用语言使用其他注释前缀，请一并补充）

若用户指定了自定义标记词（如 `/ponytail-debt TODO`），则改为 grep 该标记词。

每条命中对应账本中的一行。注释前缀可过滤掉仅在正文里提及该约定的普通文字。请跳过并非技术债妥协的误报（例如关于键盘快捷键的说明）。

## 输出格式

每条标记占一行，按文件分组：

`<file>:<line>, <what was simplified>. ceiling: <the limit named>. upgrade: <the trigger to revisit>.`

注释约定为 `shortcut: <ceiling>, <upgrade path>`（或 `shortcut: <compromise> — revisit when <trigger>`），请直接从注释中提取上限与复审触发条件。若需要附带每行责任人，可配合 `git blame -L<line>,<line>`。

标出腐化风险：凡是未写明升级路径或复审触发条件的标记，一律加注 `no-trigger` 标签——这类妥协最容易悄然腐化。

结尾输出 `<N> markers, <M> with no trigger.`；若未发现任何条目，输出 `No shortcut debt. Clean ledger.`。

## 边界

仅读取与汇报，不修改任何文件。如需持久化，需由用户显式确认后再写入指定文件（例如 `PONYTAIL-DEBT.md`）。一次性执行。
