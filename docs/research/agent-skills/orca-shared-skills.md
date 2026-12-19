# 调研笔记：Orca 共享技能模式与本机多 Agent 技能目录约定（#56）

- **关联规划地图**：`mm-zcx/Orca-plugin#52`（Orca MattPocock Deck 多 Agent 切换与共享技能同步规划地图）
- **调研子票**：`mm-zcx/Orca-plugin#56`（摸清 Orca 的共享技能模式与各 Agent 的技能目录约定）
- **调研时间与环境**：macOS（arm64），Orca CLI `1.4.314`（`/Applications/Orca.app/Contents/Resources/bin/orca`），仓库基线 `433c406`
- **原始只读证据目录**：`/tmp/orca-deck-agent-skills/orca-shared-skills/`

---

## 核心结论速览

1. **Orca 的共享技能模式 = “单一真源落 `~/.agents/skills/<name>` + 按需建相对软链（Windows 为 `junction`）到各 Agent 目录”**。在 Orca 1.4.314 内置的 44 个 `SKILL_INSTALL_PROVIDERS` 中，仅有 **11 个** Agent 需要独立链接目录（含 `claude` → `~/.claude/skills`、`antigravity` → `~/.gemini/config/skills`），其余 **33 个**（含 `dsh`、`codex`、`gemini` 等）标记 `globalSegments: null`，直接共享 `~/.agents/skills`。
2. **本机 5 个已装 Agent 的目录差异很大**：
   - `claude` 与 `claude-agent-teams` **完全共用** `~/.claude/skills`（`claude-agent-teams` 是 `orca claude-teams` 包装同一 `claude` 二进制）；
   - `antigravity` 全局读 `~/.gemini/config/skills`（与可选 `~/.gemini/config/skills.json`），工作区直接读 `.agents/skills`；
   - `dsh`（DeepSeek Harness）**原生读 5 级目录**，其中全局包含 `~/.dsh/skills`（rank 400）与 `~/.agents/skills`（rank 500），因此 Orca 不往 `~/.dsh/skills` 建链（但本机 `~/.dsh/profiles/desktop/cordis.patch.yml` 在 rank 300 挂载了旧副本 `~/.dsh/agent-skills/mattpocock`，会遮蔽 rank 500）；
   - `hermes` **不在** Orca `SKILL_INSTALL_PROVIDERS` 中，且其全局默认只扫 `~/.hermes/skills`（`skills.external_dirs` 默认注释掉，**默认不读 `~/.agents/skills`**），工作区 `.agents/skills` 也需列入 `skills.trusted_project_dirs` 才生效。
3. **宿主无第三方建链 API，插件必须自建链接层**：Orca Host API 1.10（`orca-host.d.ts`）没有任何 `skills.*` 方法；`orca skills install/update` 仅接受 Orca 自带的 11 个技能名。插件**可借用** `orca agent installed --json` 做 Agent 探测，以及遵循 `~/.agents/skills/` + 相对软链/Windows junction 约定（使 `orca skills installed --json` 自动发现并去重）；但落盘、建链、托管清单、冲突避让与幂等更新必须由 `skill-installer.ts` 自己实现。
4. **两处代码事实已核清**：
   - #56 原文写错路径：`settings-logs-service.ts` 实际位于 `packages/mattpocock-deck/src/engine/services/settings-logs-service.ts`（非 `plugins/...`），其 `setSettings` 写的是遗留 DSH 核心配置 `~/.dsh/mattskillsdeck/settings.yaml`，白名单严格只认 `version / ui / workspaces / debug / templates`（传 `defaultAgent` 会被 `unknown-keys` 拒绝），与 Orca 宿主设置 `orca.settings`（`plugins/mattpocock-deck/src/delivery-options.ts`）完全分属两套存储；
   - `packages/mattpocock-deck/src/panel/shell/delivery-modal.tsx` 中 Ticket Worktree 模式的第二个 Agent 输入框（**第 785–792 行**，`id="orca-delivery-wt-agent"`）确实**未绑定** `list="orca-installed-agents"`，且 `<datalist id="orca-installed-agents">`（**第 684–690 行**）仅挂载在 `mode === 'launch'` 分支内（第 656–692 行）。

---

## 1. Orca 技能安装与发现机制

### 1.1 版本与只读命令观测

- `orca --version`：`1.4.314`（证据：`/tmp/orca-deck-agent-skills/orca-shared-skills/orca-version.txt`）。
- `orca skills` 子命令集：`installed`、`share`、`list`、`get`、`install`、`update`（证据：`/tmp/orca-deck-agent-skills/orca-shared-skills/orca-skills-help.txt`）。
- Orca 1.4.314 内置 11 个技能（证据：`/Applications/Orca.app/Contents/Resources/skills/current-manifest.json` 与 `/tmp/orca-deck-agent-skills/orca-shared-skills/orca-skills-list.json`）：
  `jira-tickets`、`linear-tickets`、`orca-cli`、`orca-computer-use`、`orca-emulator`、`orca-emulator-android`、`orca-jira`、`orca-linear`、`orca-per-workspace-env`、`orca-plugin-authoring`、`orchestration`。

### 1.2 Orca 如何决定同步到哪些 Agent

一手源码出处：
- `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/shared/skills/installation/skill-install-providers.js`（`L6-L286`）
- `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli/skills/bundled-skill-install-command.js`（`L24-L53`, `L118-L135`）
- `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/main/chunks/node-cli-desktop-CDXH3HWF.js`（`d0`/`f0`/`k0` 约偏移 `259381–262400`，`Gy` 约偏移 `341265–343000`）

核心机制如下：

1. **Agent 探测与白名单过滤**：
   - 未显式传 `--agent` 时，`localBundledSkillInput`（`k0`）调用 `f0()` → `d0()` 按 `TUI_AGENT_CONFIG`（`/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/shared/agent-launch/catalog/tui-agent-config.js`）探测本机 PATH 上的 CLI 可执行文件（含 `detectCmd`、`detectCmdAliases`、`detectRequiredCommands`），再以 `isSkillInstallProviderId` 过滤到 `SKILL_INSTALL_PROVIDERS`（共 44 个 ID）。
   - 注意差异：`orca skills install --help` 明确写明 *"Reads the bundled skill registry locally without contacting the Orca runtime"*（证据：`orca-skills-install-help.txt#L18`）。在本机执行 `orca agent installed --json`（连 Orca 桌面运行时）返回 5 个 Agent：`claude`、`claude-agent-teams`、`antigravity`、`hermes`、`dsh`（证据：`orca-agent-installed-and-digests.txt#L2-L35`）；而离线运行的 `orca skills install --all --dry-run --json` 仅探测到 `claude` 与 `antigravity`（证据：`orca-skills-install-dry-run.json`），因为：
     - `claude-agent-teams` 与 `hermes` **不在** `SKILL_INSTALL_PROVIDERS` 中（实测传 `--agent claude-agent-teams` 或 `--agent hermes` 均返回 `invalid_argument: Unknown --agent value`，见 `orca-agent-and-skills-probes.txt`）；
     - `dsh` 在 `SKILL_INSTALL_PROVIDERS` 中，但其 `detectCmd` 为 `dsh-tui` / `dst` 且要求 `dsh`（`tui-agent-config.js#L335-L338`），三者均不在当前 shell `PATH` 上；且即使显式传 `--agent dsh`，也只归入 `shared` 根而不建额外软链（证据：`orca-agent-installed-and-digests.txt#L36-L65`）。
2. **两类 Provider 放置策略（`SKILL_INSTALL_PROVIDERS`）**：
   - **共享根直读型（`globalSegments: null`）**：33 个 Provider（如 `codex`、`gemini`、`droid`、`opencode`、`dsh`、`copilot` 等）。`Gy()` 将其标为 `readsCanonicalRoot: true`，直接记录到 `role: "shared"`（`~/.agents/skills/<name>`）的 `agents` 数组，**不再在各自 home 下建软链**（例：注释注明 Gemini CLI / Droid 也直读 `~/.agents/skills`，重复放置反而触发重名告警，见 `skill-install-providers.js#L25-L39`）。
   - **独立目录链接型（`globalSegments !== null`）**：仅 11 个 Provider：
     - `claude`：`['.claude', 'skills']`（全局与工作区均同，支持 `CLAUDE_CONFIG_DIR`）
     - `antigravity`：`['.gemini', 'config', 'skills']`（仅全局；`workspaceSegments: null`）
     - `cursor`（`['.cursor', 'skills']`，仅全局）、`continue`、`trae`（全局 `.trae-cn/skills`、工作区 `.trae/skills`）、`grok`（`GROK_HOME`）、`aug`、`zcode`（仅全局）、`codebuddy`、`kiro`（`KIRO_HOME`）、`openclaude`（`OPENCLAUDE_CONFIG_DIR`）。
   - `--agent universal` 对应 `agents = []`，仅写入共享目录 `~/.agents/skills/`（证据：`orca-agent-installed-and-digests.txt#L79-L106`）。
3. **全局 vs `--local`（工作区）规则**：
   - 全局（默认）：写入 `~/.agents/skills/<name>`，并为每个已探测的独立目录型 Agent 建链（即使对应 `~/.claude/skills` 尚不存在也会 `mkdir -p`）。
   - 工作区（`--local`）：写入 `<workspace>/.agents/skills/<name>`；由 `Gy()` 判断 `(n !== 'workspace' || await t.realpath(a.rootPath) !== null)`，**仅向项目中已存在的 Agent 目录建链**（与 `orca skills install --help#L22` *"it links only into agent folders the project already has"* 一致）。本机在仓库根运行 `orca skills install --local --all --dry-run --json` 时，因本仓库无 `.claude/skills`，仅计划写入 `<repo>/.agents/skills/<name>` 且 `agents: ["antigravity"]`（证据：`orca-agent-and-skills-probes.txt`）。

### 1.3 软链形态（相对路径 vs Windows Junction）

一手源码出处：`node-cli-desktop-CDXH3HWF.js` 偏移 `366850–367100`（函数 `z4` / `V4` / `W4`，证据：`orca-createLink-and-detection.txt`）：

```js
async function z4(target, linkPath, resolveTarget) {
  const dir = path.dirname(linkPath);
  await fs.mkdir(dir, { recursive: true });
  if (process.platform === 'win32') {
    await fs.symlink(path.resolve(target), linkPath, 'junction');
    return;
  }
  const realDir = await fs.realpath(dir).catch(() => path.resolve(dir));
  await fs.symlink(path.relative(realDir, await resolveTarget(target)), linkPath, 'dir');
}
```

- **macOS / Linux（POSIX）**：统一使用基于 `realpath` 计算的**相对路径目录软链**（`type: 'dir'`）。本机实测（证据：`local-agent-dirs.txt` 与 `orca-skills-install-dry-run.json`）：
  - `~/.claude/skills/orca-cli -> ../../.agents/skills/orca-cli`（向上 2 层）
  - `~/.gemini/config/skills/orca-cli -> ../../../.agents/skills/orca-cli`（向上 3 层）
- **Windows（`win32`）**：使用**绝对路径目录联接**（`junction`），避免触发普通用户无 `SeCreateSymbolicLinkPrivilege` 权限错误。
- **不支持链接的文件系统降级**：`B2()` 中若 `filesystem.supportsLinks` 为假，则将计划动作从 `kind: 'link'` 降级为 `kind: 'copy'`（直接复制文件）。

### 1.4 同名目录/文件已存在时的判定规则与 `--force` 备份机制

一手源码出处：`node-cli-desktop-CDXH3HWF.js`（`hv` 偏移 `322450–323300`、`B2` 偏移 `353600–355200`、`h2`/`g2`/`v2`/`N2`/`P2`/`I2` 偏移 `347000–352000`）及 `/Applications/Orca.app/Contents/Resources/shared/skills/bundled/bundled-skill-locations.js#L29-L33`（证据：`orca-gy-and-conflict-rules.txt`、`orca-symlink-and-backup-code.txt`）：

| 目标路径观测态（`hv` / `B2`） | 默认行为（不带 `--force`） | 带 `--force` 行为 |
|---|---|---|
| `absent` | 共享根 `write`；Agent 根 `link`（或无链接支持时 `copy`） | 同左 |
| `current`（仅含 `SKILL.md` 且 SHA-256 等于当前版本；或软链已指向共享根当前版本） | `keep`（幂等跳过） | `keep` |
| `released`（仅含 `SKILL.md` 且 SHA-256 命中 `released-digests.json` 旧版清单，无多余文件） | `update`（原子 stage → rename 就地更新，旧副本校验为官方版后删除） | `update` |
| `other-build`（仅含 `SKILL.md`，SHA-256 不在当前 `released-digests.json`，但存在于 `~/.agents/.orca-skill-digests/<skill>/<sha256>` 目录标记，说明由更新版本或 dev 版 Orca 写入） | `leave`（`reason: 'other-build'`, **`replaceable: false`**） | **仍拒绝覆盖**（防止老版本 Orca 降级新版本） |
| `edited`（frontmatter `name` 匹配该技能或别名，但字节改动或多了其他文件） | `leave`（`reason: 'edited'`, `replaceable: true`） | **`replace`**：先 `rename` 移入 `~/.agents/.orca-skill-backups/...` 再写/建链 |
| `other`（任意非匹配目录、普通文件、或指向别处的软链） | `leave`（`reason: 'other'`, `replaceable: true`） | **`replace`**：先 `rename` 移入 `~/.agents/.orca-skill-backups/...` 再写/建链 |
| `unreadable` / `busy` / `unwritable` | `leave`（`replaceable: false`） | 不覆盖 |

额外工程护栏：
- **TOCTOU `planDigest` 校验**：规划阶段计算整个计划的 `planDigest`（SHA-256），执行前重新规划比对；若盘上状态中途变化直接中止返回 `changed`（`bundled-skill-install-command.js#L152-L169`，`node-cli-desktop-CDXH3HWF.js#L365600`）。
- **备份目录与权限隔离**：`skillBackupDirectory(home)` 返回 `<home>/.agents/.orca-skill-backups`，移入前 `ensureDirectory` 并将目录权限收紧为 `0o700`（`privatizeBackup`），**绝不直接 `rm -rf` 用户文件**；若 `rename` 跨文件系统触发 `EXDEV`，则**拒绝删除**并返回 `backupRefusal`（`g2` / `n2`）。
- **回滚保证**：`h2()` 将旧目标 `rename` 到备份后，若写入或建链失败，自动把备份 `rename` 回原位；若连回滚都失败则报错并告知备份路径 `backupPath`。
- **已知版本指纹目录**：本机 `~/.agents/.orca-skill-digests/` 已存在空目录标记 `orca-cli/<sha256>`、`orca-computer-use/<sha256>`、`orchestration/<sha256>`（证据：`orca-agent-installed-and-digests.txt#L172-L179`）。

### 1.5 `orca skills installed --json` 的发现范围、`sourceKind` / `providers` 与同名归属

一手源码出处：
- `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/cli/skills/skill-sharing.js#L86-L94`（调用运行时 RPC `skills.discover`）
- `/Applications/Orca.app/Contents/Resources/app.asar` 偏移 `16418700–16425500`（函数 `yS`、`hS`、`mS`、`AS`，证据：`orca-discover-roots-and-dedup.txt`）
- 本机实测输出：`/tmp/orca-deck-agent-skills/orca-shared-skills/orca-skills-installed.json`（共发现 80+ 条记录）

核心事实：

1. **会发现所有第三方/插件写入 `~/.agents/skills/`（及各 Agent 目录）的技能**：
   - `yS()` 扫描的本机全局根包括：`~/.codex/skills`（`Codex home`）、`~/.agents/skills`（`Agent skills home`）、`~/.codex/plugins/cache`（`Codex plugin cache`, `sourceKind: 'plugin'`）、所有 11 个带 `globalSegments` 的 Provider 主目录（如 `~/.claude/skills`、`~/.gemini/config/skills`、`~/.zcode/skills` 等）、`_S` 中的 7 个目录（`.gemini/skills`、`.factory/skills`、`.pi/agent/skills` 等）、`~/.dsh/skills`（`DSH home`，支持 `DSH_HOME`）、`~/.qwen/skills`、`~/.config/muse/skills`、`~/.config/opencode/skills`、`~/.hermes/skills`（`Hermes home`，支持 `HERMES_HOME`）、`~/.cursor/skills-cursor`（`sourceKind: 'bundled'`）、`~/.gemini/antigravity-cli/skills`（`Antigravity CLI home`）。
   - 同时扫描所有已登记本地仓库与当前 `cwd` 下的 `<repo>/.agents/skills`、`<repo>/.claude/skills`、`<repo>/.dsh/skills` 等（`sourceKind: 'repo'`）。
   - 本机证据：`~/.agents/skills/` 中的第三方技能 `banner-design`、`brand`、`design`、`design-system`、`ego-browser`、`slides`、`ui-styling`、`ui-ux-pro-max` **全部**被 `orca skills installed --json` 列出，且标注 `sourceKind: "home"`、`sourceLabel: "Agent skills home"`。
2. **`sourceKind` 与 `providers` 归类及去重规则**：
   - `sourceKind` 枚举：`home`、`repo`、`bundled`、`plugin`。
   - `providers` 映射（`mS` + `yS`）：`~/.claude/skills` 归 `['claude']`，`~/.codex/skills` 归 `['codex']`，而 `~/.agents/skills`、~/.hermes/skills、`~/.dsh/skills`、`~/.zcode/skills`、`~/.gemini/config/skills` 等其余全部归为 `['agent-skills']`。
   - **按 `canonicalSkillFilePath`（`SKILL.md` 的 `realpath`）去重合并（`AS()`）**：
     - 当 `~/.claude/skills/orca-cli` 是指向 `../../.agents/skills/orca-cli` 的软链时，两者 `realpath` 相同，因此合并为**单条记录**：`sourceLabel: "Agent skills home"`，`providers: ["agent-skills", "claude"]`（证据：`orca-skills-installed.json#L670-L680`）；`ego-browser`（两处软链均指向 `/Users/mm-kzl/.local/share/ego/ego-skills`）同样合并为 `providers: ["agent-skills", "claude"]`（`L347-L357`）。
     - 相反，当 `~/.agents/skills/banner-design` 与 `~/.claude/skills/banner-design` 是**各自独立的实体目录**时，两者 `realpath` 不同，在 `orca skills installed --json` 中出现**两条重复记录**（一条 `Agent skills home / ["agent-skills"]`，一条 `Claude Code home / ["claude"]`，见 `L74-L95`）。
     - **启示**：采用“真源放 `~/.agents/skills/` + `~/.claude/skills/` 建软链”不仅省维护成本，还能让 Orca 自身的技能面板自动去重！
3. **与 Orca 自带技能同名时的归属与避让**：
   - Orca 对 `current-manifest.json` 里的 **11 个保留技能名**具有升级/强覆权限：普通 `orca skills install/update` 会把非官方副本判为 `other`/`edited` 并跳过，但用户一旦执行 `orca skills install/update --force`（或点击 UI 的强制替换），Orca 会把同名第三方目录搬进 `~/.agents/.orca-skill-backups` 并用自身副本覆盖。
   - 核实 `plugins/mattpocock-deck/skills/` 全部 **27 个**内置技能名，与 Orca 11 个自带技能名 **0 冲突**；插件仍应在代码中显式维护保留名避让/告警（或动态避开 Orca 管理的 `.orca-skill-digests` / `.orca-skill-backups` 内部目录）。

---

## 2. 本机 5 个已装 Agent 的技能目录与读取方式

`orca agent installed --json` 返回本机已装 5 个 Agent（证据：`orca-agent-installed-and-digests.txt#L2-L35`）：`claude`、`claude-agent-teams`、`antigravity`、`hermes`、`dsh`。

### 2.1 总览对比表

| Agent ID | 全局技能目录 | 工作区技能目录 | 默认是否直读 `~/.agents/skills` | Orca `skills install` 处理 | Orca `skills installed` 发现 | 本机现状 |
|---|---|---|---|---|---|---|
| `claude` | `~/.claude/skills`（受 `CLAUDE_CONFIG_DIR` 覆写） | `<cwd>/.claude/skills` | **否**（需软链） | 建相对软链 `../../.agents/skills/<name>` | 扫 `~/.claude/skills`（`Claude Code home`, `providers: ["claude"]`） | 真目录，38 项：27 个 MattPocock 实体副本 + 7 个设计技能实体副本 + 1 个 `ego-browser` 绝对软链 + 3 个 Orca 相对软链；**无 `.matt-deck-skills.json`** |
| `claude-agent-teams` | **与 `claude` 共用 `~/.claude/skills`** | **与 `claude` 共用 `<cwd>/.claude/skills`** | **否**（同 `claude`） | 不在 `SKILL_INSTALL_PROVIDERS`（走 `claude`） | 同 `claude` | `orca claude-teams` 包装同一 `claude` 二进制，无独立技能目录 |
| `antigravity` | `~/.gemini/config/skills/`（及可选 `~/.gemini/config/skills.json`；CLI 另有 `~/.gemini/antigravity-cli/skills`） | `<cwd>/.agents/skills`（及 `.agent/`、`_agents/`、`_agent/`、`.agents/skills.json`，沿祖先上溯至 `.git` 根） | 全局 **否**（需软链或 `skills.json`）；工作区 **是** | 全局建相对软链 `../../../.agents/skills/<name>`；工作区 `workspaceSegments: null` 直读 `.agents/skills` | 扫 `~/.gemini/config/skills` 与 `~/.gemini/antigravity-cli/skills` | `~/.gemini/config/skills` 为真目录，含 10 个 `../../../.agents/skills/<name>` 软链（3 个 Orca + 7 个设计技能）；**无 `skills.json`，无 MattPocock 技能** |
| `hermes` | `$HERMES_HOME/skills`（默认 `~/.hermes/skills`，支持递归分类子目录）+ 可选 `skills.create_dir` + 可选 `skills.external_dirs` | `<gitRoot>/.hermes/skills` 与 `<gitRoot>/.agents/skills`（**仅当仓库加入 `skills.trusted_project_dirs` 才加载**） | 全局 **否**（`config.yaml` 中 `external_dirs: [~/.agents/skills]` 默认注释掉）；工作区需显式信任 | **不支持**（不在 `SKILL_INSTALL_PROVIDERS`，传 `--agent hermes` 报错） | 扫 `~/.hermes/skills`（`Hermes home`, `providers: ["agent-skills"]`，支持嵌套分类目录） | `~/.hermes` 与 `~/.hermes/skills` 均为真目录；`~/.hermes/skills` 是带 `.git`、`.bundled_manifest`、`.curator_ledger.jsonl` 的受管目录，内有 14 个分类子目录 + 2 个顶层技能 + `ego-browser` 软链；**无 MattPocock 技能** |
| `dsh`（DeepSeek Harness） | Rank 400 `<dshHome>/skills`（`$DSH_HOME/skills` 或 `~/.dsh/skills`）；Rank 500 `<agentsHome>/skills`（`$DSH_AGENTS_HOME/skills` 或 `~/.agents/skills`）；Rank 300 `customSkillDirs` | Rank 100 `<projectRoot>/.dsh/skills`；Rank 200 `<projectRoot>/.agents/skills` | **是**（全局 Rank 500 与工作区 Rank 200 均原生扫描） | `globalSegments: null, workspaceSegments: null`（`readsCanonicalRoot: true`，**不往 `~/.dsh/skills` 建链**） | 扫 `~/.dsh/skills`（`DSH home`, `providers: ["agent-skills"]`） | `~/.dsh/skills` 为真目录，含 `grill-me`、`grilling`、`sag`；另 `~/.dsh/profiles/desktop/cordis.patch.yml#L114-L118` 通过 `customSkillDirs`（Rank 300）挂载了 `~/.dsh/agent-skills/mattpocock`（25 个旧技能），**优先级高于 `~/.agents/skills`（Rank 500）** |

### 2.2 各 Agent 一手证据明细

1. **`claude` 与 `claude-agent-teams`**：
   - `claude-agent-teams` 共用 `~/.claude/skills` 的三重一手判定：
     1. `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/shared/agent-launch/catalog/tui-agent-config.js#L32-L54`：`detectRequiredCommands: ['claude']`、`launchCmd: 'orca claude-teams'`、`expectedProcess: 'claude'`，源码注释明写 *"This launch mode uses Orca's CLI wrapper rather than a separate agent binary... runs the same Claude binary"*；
     2. `/Applications/Orca.app/Contents/Resources/app.asar.unpacked/out/shared/skills/installation/skills-cli-agent-keys.js#L7-L8`：`claude` 与 `claude-agent-teams` 同映射至 `'claude-code'`；
     3. `orca skills install --skill orca-cli --agent claude-agent-teams --dry-run --json` 返回 `invalid_argument`（证据：`orca-agent-installed-and-digests.txt#L66-L78`）。
   - `~/.claude/skills` 现状见 `local-agent-dirs.txt#L47-L92`。

2. **`antigravity`**：
   - 一手规范文档：
     - `/Users/mm-kzl/Library/Application Support/orca/agy-sessions/f6f4daa42a3b385b1d92a3186884b628/builtin/skills/agy-customizations/SKILL.md#L27-L68`：明确工作区发现 `.agents/skills/*/SKILL.md`、`.agents/skills.json`（及 `.agent/`、`_agents/`、`_agent/`），全局发现 `~/.gemini/config/`；优先级：`Workspace > Workspace skills.json > Global ~/.gemini/config/ > Built-in > Global skills.json`。
     - `.../agy-customizations/docs/json_configs.md#L1-L130`：`~/.gemini/config/skills.json` 可用 `entries: [{ path: "~/.agents/skills" }]` 显式挂接外部目录（一层扫描），但本机该文件当前不存在（证据：`local-agent-dirs.txt#L118-L120`）。
   - Orca 做法：`skill-install-providers.js#L103-L108` 将 `antigravity` 设为 `globalSegments: ['.gemini', 'config', 'skills'], workspaceSegments: null`，因此全局走逐技能相对软链（`../../../.agents/skills/<name>`），避免去改写用户可能维护的 `skills.json`；工作区直读 `.agents/skills`。

3. **`hermes`**：
   - 一手源码：`/Users/mm-kzl/.hermes/hermes-agent/agent/skill_utils.py#L305-L485`：
     - 搜索优先级（`L366-L396`）：`TIER_PROJECT (0) > TIER_LOCAL (1) > TIER_CREATE_DIR (2) > TIER_EXTERNAL (3)`。
     - `TIER_LOCAL` 指向 `$HERMES_HOME/skills`（即 `~/.hermes/skills`，真目录），支持递归扫描分类子目录（`iter_skill_index_files`），并有防歧义规则：同一 tier 内两份内容不同的同名技能会判为 `ambiguous` 并拒绝加载（`L368-L370`, `L402-L433`）。
     - `TIER_EXTERNAL` 读取 `~/.hermes/config.yaml` 的 `skills.external_dirs`，本机 `~/.hermes/config.yaml#L1076-L1078` 中 `external_dirs: [~/.agents/skills]` 处于注释关闭状态（证据：`hermes-and-dsh-details.txt`）。
     - `TIER_PROJECT` 扫描 `PROJECT_SKILLS_SUBDIRS = (".hermes/skills", ".agents/skills")`（`L482`），但注释明确说明（`L476-L480`）：为防 prompt injection，仅当项目根在 `skills.trusted_project_dirs` 中才加载。
   - **风险提示**：`~/.hermes/skills` 本身是一个 Hermes 内部管理的 git 仓库（含 `.git`、`.bundled_manifest`、`.curator_ledger.jsonl`、`.locks`），且支持软链（本机已有 `ego-browser -> /Users/mm-kzl/.local/share/ego/ego-skills`）。但若向 `~/.hermes/skills/<name>` 建软链，需注意两件事：(a) 不会污染 `~/.hermes/skills/.git` 的受跟踪文件（但会成为 untracked 软链）；(b) 若某技能已在分类子目录（如 `software-development/`）下存在同名且内容不同，同 tier 冲突会触发 Hermes `Ambiguous skill name` 拒绝加载！

4. **`dsh`（DeepSeek Harness）**：
   - 一手包文档：`/Applications/DeepSeek Harness.app/Contents/Resources/app.asar` 内 `@deepseek-ai/dsh-skill-filesystem/README.md`（提取备份：`/tmp/orca-deck-agent-skills/orca-shared-skills/dsh-skill-filesystem-readme.md#L48-L80`）：
     - 默认按 Rank 升序（数值越小优先级越高）扫描 5 个根：
       - `100` `project-dsh`: `<projectRoot>/.dsh/skills`
       - `200` `project-agents`: `<projectRoot>/.agents/skills`
       - `300` `custom`: `Config.customSkillDirs`
       - `400` `user-dsh`: `<dshHome>/skills`（`$DSH_HOME` 或 `~/.dsh`）
       - `500` `user-agents`: `<agentsHome>/skills`（`$DSH_AGENTS_HOME` 或 `~/.agents`）
     - 仅做一层扫描（`<name>/SKILL.md` 或 `<name>.md`），支持软链并由 Chokidar 热监听变更。
   - **本机遮蔽隐患实证**：
     - `~/.dsh/profiles/desktop/cordis.patch.yml#L114-L118` 配置了 `customSkillDirs: ["/Users/mm-kzl/.dsh/agent-skills/mattpocock"]`（Rank 300，内含 2026-10-18 安装的 25 个 MattPocock 技能）；
     - `~/.dsh/skills/`（Rank 400）另有 `grill-me`、`grilling`（2026-10-17）。
     - 即使插件将最新 27 个技能写入 `~/.agents/skills/`（Rank 500），DSH 仍会优先命中 Rank 300 / Rank 400 的老副本！后续 UI/诊断提示中应对此给出可见提示（而非静默以为同步成功）。

---

## 3. 宿主能力与插件自建软链工程约束

### 3.1 宿主 API / CLI 能力边界核实

逐一核查以下一手文件，确认**没有任何**可供插件借用的“登记第三方技能”或“代建 Agent 软链”入口：

1. **Orca 插件宿主类型定义**（`/Applications/Orca.app/Contents/Resources/plugins/types/orca-host.d.ts` Host API 1.10 与 `orca-worker.d.ts`）：
   - 全部 `HostMethods`（`orca-host.d.ts#L34-L280`）仅覆盖 `workspace.*`、`terminal.*`、`notifications.*`、`storage.*`、`secrets.*`、`settings.*`、`shell.openExternal`、`files.saveAs`、`plugin.request`、`agents.list`、`events.subscribe`、`statusBar.update`、`appearance.*`、`project.*`、`agent.launch`、`agent.resume`、`agent.listSessions`、`editor.*`、`commands.run`、`automation.*`——**零 `skills.*` 方法，零 `skills:*` capability**。
2. **插件清单与现有封装**：
   - `plugins/mattpocock-deck/orca-plugin.json#L172-L181`：`capabilities` 仅包含 `workspace:read/write/create`、`agent:read/launch`、`terminal:send`、`settings:own`、`notifications:show`。
   - `plugins/mattpocock-deck/src/orca-types.ts#L229-L315`：目前仅定义 4 个写目标（`global-claude`、`global-agents`、`workspace-claude`、`workspace-agents`），无 Agent 软链投影模型。
   - `plugins/mattpocock-deck/src/orca-cli.ts#L939-L968`：已封装 `listInstalledAgentsViaCli`（调 `orca agent installed [--worktree ...] --json`），**可直接复用**于探测本机已装 Agent（比离线扫描 PATH 更准，能覆盖 `dsh`、`claude-agent-teams`、`antigravity` 等桌面态识别结果）。
3. **Orca CLI `skills` 子命令**：
   - `orca skills install` / `update`：`bundled-skill-install-command.js#L55-L76` 强制按 `loadCanonicalGuides()` 校验 `--skill`，仅允许 Orca 自带 11 个技能名，无法安装第三方目录。
   - `orca skills installed` / `share`：只读发现与打包分享，无“注册技能”或“建链”写操作。

### 3.2 插件自建软链必须遵守的工程约束

参考 Orca 自身实现（`z4`/`V4`/`h2`/`B2`）并结合 `plugins/mattpocock-deck/src/skill-installer.ts` 现状（该文件目前在 `L233-L235`、`L489`、`L550-L558`、`L601-L606`、`L639-L641`、`L697-L700` 对一切软链一刀切拒绝为 `symlink-blocked`），插件若引入“共享真源 `~/.agents/skills/<name>` + 多 Agent 软链投影”，必须满足以下 7 项硬约束：

1. **链接形态与跨平台兼容**：
   - POSIX（macOS / Linux）：按 Orca 同款算法写**相对路径目录软链**：`path.relative(await fs.realpath(linkParentDir), path.join(await fs.realpath(canonicalParentDir), skillName))`，`fs.symlink(rel, linkPath, 'dir')`（确保目录可移植且与 Orca `../../.agents/skills/<name>`、`../../../.agents/skills/<name>` 风格一致）。
   - Windows（`win32`）：使用**绝对路径 `junction`**（`fs.symlink(path.resolve(canonicalSkillDir), linkPath, 'junction')`），避免普通权限下 `EPERM`；若 `EPERM` / 不支持链接，保留显式降级为“受管复制（copy）”并在结果里标注 `projectionMode: 'copy'`。
2. **严格幂等性**：
   - 建链前对目标位执行 `lstat`；若已是软链，读取 `readlink` 并结合 `realpath` 解析其最终落点，只要与规范真源 `<canonicalRoot>/<name>` 的 `realpath` 一致（Windows 不区分大小写），立即判定为 `ready` / `keep`（no-op，不删重建）。
3. **区分“本插件托管软链”与“外部软链/用户实体目录”**：
   - 当前 `skill-installer.ts` 对任何软链均返回 `symlink-blocked`（`L489`），升级后必须拆分：
     - 指向本插件托管的 `~/.agents/skills/<name>`（且该真源登记在 `~/.agents/skills/.matt-deck-skills.json` 中）的软链 → 视为**受管投影（managed-link）**，不再报错为 `symlink-blocked`；
     - 指向外部任意路径的软链（例如本机 `~/.claude/skills/ego-browser -> ~/.local/share/ego/ego-skills`）→ **保持 `symlink-blocked`，绝不覆写、绝不删除**；
     - Agent 目录中已存在的同名实体目录（例如本机 `~/.claude/skills/` 里已有的 27 个无 manifest 的 MattPocock 实体副本）：
       - 若树哈希完全等于插件某内置版本（en/zh），可在用户确认“迁移到共享模式”时原子替换为指向 `~/.agents/skills/<name>` 的软链（替换前按 Orca 模式先 `rename` 移入插件私有备份目录，或确认内容一致后再清理）；
       - 若存在本地改动（`conflict`），默认**跳过（leave）**并展示 diff，仅在用户显式 `overwrite: true` 且先备份后替换，绝不静默丢弃。
4. **共享真源与投影目录的托管清单边界**：
   - `~/.agents/skills/.matt-deck-skills.json` 作为真源清单（记录 `schemaVersion`、`pluginVersion`、`skillsVersion`、`lang`、`skills[name]` 哈希），可扩展记录各 Agent 投影状态或链接目标（例如 `projections?: Record<AgentRootKey, { mode: 'link' | 'copy', skills: string[] }>`），确保未来卸载/清理时**只回收本插件建立的软链**，绝不误删 Orca 自带链接（`orca-cli` 等）或其他工具链接（`ego-browser` 等）。
   - **严禁触碰 Orca 私有内部目录**：绝不读写 `~/.agents/.orca-skill-digests` 与 `~/.agents/.orca-skill-backups`；绝不写入 Orca 11 个保留技能名。
5. **路径安全与原子替换**：
   - 保留现有 `assertInside`、`isValidSkillName` 校验；`assertNoSymlinkComponents` 应仅检查**到技能目录父级**的路径组件防逃逸，而允许叶子 `<agentSkillsDir>/<name>` 本身为受管软链。
   - 替换已有条目采用“先 `rename` 到同卷备份 → 再建链/落盘 → 失败自动回滚”模式，遇 `EXDEV` 跨卷移动时拒绝直接删除并报错。
6. **环境变量与主目录解析一致**：
   - 主目录继续以插件现有 `realHomeDir`（`ORCA_MPD_REAL_HOME || os.homedir()`）为准；
   - 对独立目录型 Agent 遵循其官方环境变量覆写（`CLAUDE_CONFIG_DIR`、`HERMES_HOME`、`DSH_HOME`、`DSH_AGENTS_HOME`），并校验环境变量值为绝对路径且不越界（参考 Orca `b0`/`y0`）。
7. **不盲目往所有 Agent 目录建链**：
   - 遵循 Orca 的 `readsCanonicalRoot` 分类：对原生读取 `~/.agents/skills` 的 Agent（如 `dsh`、`codex`、`gemini` 等）**不建冗余软链**；
   - 对 `hermes` 需谨慎处理（见第 5 节建议）：若往 `~/.hermes/skills/<name>` 建链，先检测 `~/.hermes/skills/**/<name>/SKILL.md` 是否已存在同名分类技能以防触发 Hermes `Ambiguous skill name` 拒绝加载。

---

## 4. 两处代码事实核实

### 4.1 `settings-logs-service.ts` vs `orca.settings`（及 `ui-prefs.json`）

- **路径更正**：#56 原文写成了 `plugins/.../settings-logs-service.ts`（该路径不存在）；实际路径为：
  **`packages/mattpocock-deck/src/engine/services/settings-logs-service.ts`**（由 `plugins/mattpocock-deck/src/rpc-router.ts#L434-L436` 透传给 `deck.settings.get` / `deck.settings.set`）。
- **`settings-logs-service.ts` 实际读写链与接受的键**：
  - `getSettings()` / `setSettings()`（`settings-logs-service.ts#L118-L157`）调用 `assembly.settings.handleGetSettings` / `handleSetSettings`（`packages/mattpocock-deck/src/engine/host/settingsPhones.ts#L171-L234`）→ `readLocalSettings` / `writeLocalSettings`（`packages/mattpocock-deck/src/engine/host/configStore.ts#L34-L37, L267-L295`）→ schema 定义于 `packages/mattpocock-deck/src/shared/config-store/src/settings.ts`。
  - **落盘文件**：**`<home>/.dsh/mattskillsdeck/settings.yaml`**（`settings.ts#L35`：`SETTINGS_REL_SEGMENTS = ['.dsh', 'mattskillsdeck', 'settings.yaml']`，`configStore.ts#L35-L37` 拼接 `homeDir + '/.dsh/mattskillsdeck/settings.yaml'`）。
  - **严格白名单键**（`settings.ts#L51-L65, L104-L233, L414-L434`，任何未知键都会被 `parseSettings` / `mergeSettingsPatch` 直接拒收并返回 `reason: 'unknown-keys'`）：
    - 顶层 `TOP_KEYS`：`version`（仅认 `1`）、`ui`、`workspaces`、`debug`、`templates`
    - `ui`（`UI_KEYS`）：`stateFilter`、`sortKey`、`sortDir`、`labelClicks`（仅读兼容、写出时丢弃）
    - `workspaces[<root>]`（`WS_KEYS`）：`statusBar`（`show`|`hide`）、`deckTools`（`on`|`off`）、`suggest`（`on`|`off`）、`bannerFolded`（旧字段读兼容）、`noRepoDismissed`、`subwsMarkAutoShown`、`unopened`
    - `debug`（`DEBUG_KEYS`）：`enabled`（boolean）、`sampleRate`（0..1）
    - `templates`：`Record<string, string>`
  - 同文件还提供 `getPrefs` / `setPrefs` / `removePrefs`（`settings-logs-service.ts#L159-L202`），经 `SharedUiPrefsStore`（`packages/mattpocock-deck/src/engine/services/shared.ts#L236-L242`）读写 **`<dataDir>/ui-prefs.json`**（默认 `~/.orca/mattpocock-deck/ui-prefs.json`），用于界面语言、技能安装语言以及单工作区派发覆写键 `matt-deck:dispatch:ws:<wsHash16>`（`orca-types.ts#L32-L44`）。
- **与 Orca 宿主设置 `orca.settings` 的本质区别**：
  - `plugins/mattpocock-deck/orca-plugin.json#L88-L162` 声明、`plugins/mattpocock-deck/src/delivery-options.ts#L18-L164` 读写的 **`orca.settings`** 属于 Orca 宿主托管的插件设置（capability `settings:own`），直接呈现在 Orca 的插件设置页，包含 9 个键：`dataDir`、`defaultAgent`、`defaultDeliveryMode`、`dispatchAutoFocus`、`deliveryAutoEnter`、`launchSurface`、`defaultModel`、`defaultEffort`、`notificationsEnabled`。
  - **关键区别**：`defaultAgent` 归属 **`orca.settings`**（全局默认）与 **`<dataDir>/ui-prefs.json`**（单工作区覆写 `WorkspaceDispatchOverride.agent`），与 `settings-logs-service.ts` 管辖的 `~/.dsh/mattskillsdeck/settings.yaml` 完全无关——绝不能试图往 `deck.settings.set` 塞 `defaultAgent`。

### 4.2 `delivery-modal.tsx` 第二个 Agent 输入框与 `<datalist>` 核实

文件：`packages/mattpocock-deck/src/panel/shell/delivery-modal.tsx`

1. **第一个 Agent 输入框（`mode === 'launch'`，新终端 T1）**：
   - 分支范围：**第 656–692 行**（`{mode === 'launch' && (...)}`）
   - `<input id="orca-delivery-agent" ... list="orca-installed-agents" ... />`：**第 661–669 行**（`list="orca-installed-agents"` 在 **第 665 行**）
   - `<datalist id="orca-installed-agents">`：**第 684–690 行**，**仅渲染在 `mode === 'launch'` 分支内部**。
2. **第二个 Agent 输入框（`mode === 'ticket-worktree'`，Ticket Worktree T2）**：
   - 分支范围：**第 769–808 行**（`{mode === 'ticket-worktree' && canWorktree && (...)}`）
   - `<input id="orca-delivery-wt-agent" className="orca-input" data-testid="orca-delivery-agent" value={agent} onChange={(event) => setAgent(event.target.value)} spellCheck={false} />`：**第 785–792 行**。
   - **确认两项缺陷**：
     1. 第 785–792 行的输入框确实**未绑定 `list="orca-installed-agents"`**；
     2. 由于 `<datalist id="orca-installed-agents">`（第 684–690 行）被包裹在 `{mode === 'launch' && (...)}` 内部，切换到 Ticket Worktree 模式时该 `<datalist>` **根本不在 DOM 中**——修复时不仅要给 `#orca-delivery-wt-agent` 补上 `list="orca-installed-agents"`，还必须把 `<datalist>` 提到两个模式分支之外（或改为统一的 Agent 下拉选择器）。

---

## 5. 对 `mattpocock-deck` 插件的具体建议

1. **共享技能模型对齐 Orca 模式（面向 #57 / #58）**：
   - 将全局默认落点从“按 `defaultAgent` 二选一写入 `~/.claude/skills` 或 `~/.agents/skills`”升级为 **Canonical Root + Agent Projections**：
     - 真源统一写 `~/.agents/skills/<name>`（并写 `~/.agents/skills/.matt-deck-skills.json`）；
     - 借助已有 `listInstalledAgentsViaCli`（`orca agent installed --json`）按 Agent 能力矩阵决定投影动作：
       - `claude` / `claude-agent-teams` → 投影相对软链 `~/.claude/skills/<name> -> ../../.agents/skills/<name>`（共享同一目录，去重执行一次）；
       - `antigravity` → 全局投影相对软链 `~/.gemini/config/skills/<name> -> ../../../.agents/skills/<name>`（工作区直读 `.agents/skills`，无需建链）；
       - `dsh` → 标为 `readsCanonicalRoot`（原生读 `~/.agents/skills` Rank 500），**不建软链**，但可只读检测 `~/.dsh/skills` 与 `customSkillDirs` 是否存在旧副本遮蔽并给出提示；
       - `hermes` → 二选一由裁决票定案（推荐默认**可选建链**至 `~/.hermes/skills/<name>` 且先做递归重名预检，或提供一键提示用户在 `~/.hermes/config.yaml` 启用 `skills.external_dirs: [~/.agents/skills]`——前者零改用户配置、后者不污染 `~/.hermes/skills/.git`）。
2. **平滑兼容已存在的 `~/.claude/skills` 实体副本**：
   - 本机（及所有 v0.2/v0.3 存量用户）的 `~/.claude/skills/` 里已有 27 个无 manifest 或旧 manifest 的实体目录。升级 `skill-installer.ts` 时需提供“哈希匹配内置版本 → 一键转为共享软链”的迁移路径，对有本地改动的技能严格保留并走 `conflict` 提示，绝不静默覆盖。
3. **默认 Agent 写路径必须走 `orca.settings` + `ui-prefs.json`**：
   - 面板内若新增“切换默认 Agent”入口，需在 Worker 新增专用 RPC（经 `orca.settings.set('defaultAgent', id)` 写全局默认，或经 `WorkspaceDispatchOverride` 写单工作区覆写），**切勿复用 `deck.settings.set`**（那是 `~/.dsh/mattskillsdeck/settings.yaml` 的受限 schema）。
4. **`DeliveryModal` 立即补齐 Ticket Worktree 的 Agent 候选列表**：
   - 将 `<datalist id="orca-installed-agents">` 从 `delivery-modal.tsx#L684-L690` 移出 `mode === 'launch'` 分支，并绑定至 `delivery-modal.tsx#L785-L792`（或在多 Agent 改造中统一替换为受控下拉/组合框组件）。

---

## 附录：原始证据文件清单

全部只读采集证据保存在 `/tmp/orca-deck-agent-skills/orca-shared-skills/`：

- `orca-version.txt`：`orca --version` 输出（`1.4.314`）
- `orca-help.txt` / `orca-skills-help.txt` / `orca-skills-install-help.txt` / `orca-skills-installed-help.txt`：Orca CLI 帮助全文
- `orca-skills-install-dry-run.json`：`orca skills install --all --dry-run --json` 完整计划
- `orca-skills-installed.json`：`orca skills installed --json` 本机发现结果
- `orca-skills-list.json`：`orca skills list --json` 内置 11 技能清单
- `orca-agent-and-skills-probes.txt`：`--agent` 非法值/`hermes`/`--local` dry-run 与 `.orca-skill-digests` 探查
- `orca-agent-installed-and-digests.txt`：`orca agent installed --json`、`--agent dsh`/`claude-agent-teams`/`universal` dry-run 与 `skills update`/`share` 帮助
- `local-agent-dirs.txt`：本机 `~/.agents`、`~/.claude`、`~/.gemini/config`、`~/.hermes`、`~/.dsh` 只读目录清单
- `hermes-and-dsh-details.txt` / `dsh-profile-probe.txt` / `dsh-config-details.txt` / `dsh-skill-filesystem-readme.md`：Hermes 与 DSH 技能加载与配置证据
- `orca-app-resources.txt` / `orca-createLink-and-detection.txt` / `orca-symlink-and-backup-code.txt` / `orca-gy-and-conflict-rules.txt` / `orca-discover-roots-and-dedup.txt`：Orca 1.4.314 内部建链、备份、Agent 探测与发现源码摘录
