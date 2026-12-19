# Orca MattPocock Deck：多 Agent 切换与共享技能同步（实施规格）

- **状态**：定稿待立实施票（2026-12-19）。排在「界面贴合 Orca 宿主」（规格 `#47`）四片合入之后开工。
- **依据**：规划地图 `#52`「Orca MattPocock Deck 多 Agent 切换与共享技能同步规划地图」（维护者原话为最高要求）；调研票 `#56`（`docs/research/agent-skills/orca-shared-skills.md`，`research/agent-skills @ 536ada0`）；默认 Agent 裁决 `#57`（Q1–Q8 全定案）；技能真源与迁移裁决 `#54`（Q1–Q7 全定案）；窄侧栏粗样 `#53`（30/30 格零溢出审定通过，对比图位于 `/tmp/orca-deck-agent-skills/prototype/compare/`）。
- **术语**：遵循仓库根目录 `GLOSSARY.md`（本规格同步补入 `Effective Agent`、`Canonical Skill Root`、`Managed Symlink`、`Skill Projection` 四条术语）。
- **开工前提**：
  1. 规格 `#47`（界面贴合 4 个切片）已合入工作分支，使 `Callout`、`icons.tsx`、28/32/36 px 控件高度、r8/r10/r14 圆角与 `--orca-*` 令牌可直接复用；
  2. 本地分支 `research/agent-skills` 已合并进工作分支（本规格与 `GLOSSARY.md` 均在此分支上）。
- **路径约定**：`worker/` 指 `plugins/mattpocock-deck/src/`，`panel/` 指 `packages/mattpocock-deck/src/panel/`。

---

## 1. 问题陈述与目标

1. **默认 Agent 难切换，且同一张地图需要按票选用不同 Agent**：
   - `defaultAgent` 默认写死 `'claude'`；当 Claude Code 额度用完需切到 `antigravity` 等其他 Orca 已安装 Agent 时，面板内没有改全局默认的入口，派发菜单无法单票直发指定 Agent，Confirm Dispatch 里 T1/T2 只是文本输入框且 T2 漏绑 `<datalist>`。
2. **多 Agent 技能环境割裂与两处现网缺陷**：
   - 27 个随包技能只落在 `~/.claude/skills/`，Antigravity（全局只扫 `~/.gemini/config/skills/`）完全读不到；
   - `evaluateSkillState()` 对所有软链一刀切返回 `symlink-blocked`，导致按 Orca 模式建的托管软链全部报错并拒绝安装；
   - `skill-install.tsx` 按跨 5 级目录合并后的 `deck.skills.list` 算 `pending`，一旦 `~/.claude/skills/` 装满，切去其他目标目录或补齐 Antigravity 软链时安装按钮全部置灰。

**本规格目标**：交付一套可直接开工的 4 切片实现方案，使维护者在 Claude 额度耗尽或同图分票并行时，能在面板内无缝切换 Agent、单票按需直发、并一键将 27 个技能统一落盘 `~/.agents/skills/` 且自动软链同步到本机已安装 Agent 目录。

---

## 2. 共享技能真源、托管软链与迁移规则（AS-01…AS-07）

### 2.1 技能真源（Canonical Skill Root）与目标模型（AS-01）

- **全局默认目标合并**：将原有 `global-claude` 与 `global-agents` 两个全局目标合并为单一默认目标 **`global-shared`**（UI 文案：「共享目录 + 同步已安装 Agent」 / `Shared root + sync installed agents`）：
  - **技能真源**：固定为 `<realHome>/.agents/skills/`（复数 `.agents`，绝不是 `.agent`）；
  - **托管清单**：`<realHome>/.agents/skills/.matt-deck-skills.json`（schema 升级为兼容扩展，保留原有 `schemaVersion: 1` 字段，新增可选 `projections` 记录各 Agent 投影根目录、技能名单与模式 `'link' | 'copy'`）。
  - 兼容性：RPC 层面若外部旧调用仍传 `global-claude` / `global-agents`，由 `worker/skill-installer.ts` 平滑兼容或映射为显式目标；面板 UI 默认且优先展示 `global-shared` + 两个工作区级目标。
- **工作区级目标保持原样**：保留 `workspace-agents`（`<cwd>/.agents/skills`）与 `workspace-claude`（`<cwd>/.claude/skills`），**不自动跨目录建软链**，避免在项目 Git 仓库中制造未跟踪软链（Antigravity 与 DSH 在工作区本身直读 `.agents/skills`）。

### 2.2 本机各 Agent 技能同步矩阵（AS-02）

通过现有 `listInstalledAgentsViaCli`（`worker/orca-cli.ts`，执行 `orca agent installed --json`）获取本机已安装 Agent 列表，按以下四类规则执行投影（`Skill Projection`）：

| Agent 类别 | 对应 Agent ID | 全局目录解析 | 同步动作 | 备注 |
|---|---|---|---|---|
| 独立目录链接型（Claude 系） | `claude`、`claude-agent-teams` | `CLAUDE_CONFIG_DIR ? path.join(env, 'skills') : path.join(home, '.claude', 'skills')` | 去重后统一建 **POSIX 相对软链** `../../.agents/skills/<name>`（Windows 为绝对 `junction`，无链接能力降级 `copy`） | 两 ID 完全共用同一目录，只建一次链 |
| 独立目录链接型（Antigravity） | `antigravity` | `path.join(home, '.gemini', 'config', 'skills')` | 建 **POSIX 相对软链** `../../../.agents/skills/<name>`（Windows 为 `junction`，降级 `copy`） | 不修改用户 `~/.gemini/config/skills.json`；严禁出现 `.gemini/antigravity` 字面量 |
| 共享根直读型 | `dsh`（及 `codex`、`gemini`、`opencode`、`droid` 等） | 原生读 `<realHome>/.agents/skills` | **不建冗余软链**，状态标为 `reads-canonical`（「直读共享目录」） | 对 `dsh` 只读检测 `~/.dsh/skills/<name>` 与常见旧副本是否遮蔽 Rank 500；有遮蔽时在诊断/环境检查卡片给提醒，不擅动其目录 |
| 自管目录型 | `hermes` | `$HERMES_HOME/skills`（默认 `~/.hermes/skills`） | **不自动建链、不改配置**，状态标为 `manual-config`（「需手动配置」） | 选中 `hermes` 时在环境检查卡片提示在 `~/.hermes/config.yaml` 启用 `skills.external_dirs: [~/.agents/skills]` 并提供一键复制片段 |

- **相对软链算法**（对齐 Orca 1.4.314）：
  - `await fs.mkdir(linkParentDir, { recursive: true })`
  - POSIX：`const rel = path.relative(await fs.realpath(linkParentDir), path.join(await fs.realpath(canonicalRoot), skillName)); await fs.symlink(rel, linkPath, 'dir')`
  - Windows：`await fs.symlink(path.resolve(canonicalRoot, skillName), linkPath, 'junction')`
  - 幂等：`lstat` 已是软链且 `realpath(linkPath) === realpath(path.join(canonicalRoot, skillName))` 时直接判 `ready` / `keep`（no-op）。

### 2.3 托管软链判定与外部软链安全拦截（AS-03）

在 `worker/skill-installer.ts` 中拆分两类软链：
1. **合法托管软链（Managed Symlink）**：满足全部三条才放行——
   - `lstat(destDir).isSymbolicLink() === true`；
   - `realpath(destDir)` 可解析且**精确等于** `realpath(path.join(canonicalRoot, name))`（Windows 不区分大小写）；
   - 该真源目录为真实目录（非二次逃逸软链）且含有效 `SKILL.md`。
   - **判定结果**：按真源目录做树哈希与版本比对，正常返回 `ready` / `outdated` / `conflict`，**绝不再误报 `symlink-blocked`**。
2. **非托管 / 不安全软链**：指向真源之外任意路径（如 `ego-browser`）、悬空软链、路径穿越或指向非目录 → **保持 `symlink-blocked`**，绝不覆写、绝不删除。
3. `assertNoSymlinkComponents` 仅检查**到技能目录父级**的路径组件防越界，允许叶子 `<agentSkillsDir>/<name>` 为合法托管软链。

### 2.4 存量 `~/.claude/skills/` 旧实文件迁移与回滚（AS-04）

面向已有旧版实体副本（如 2026-12-14 装在 `~/.claude/skills/` 的 27 个无清单实目录）的用户，迁移仅在用户主动触发安装/同步时执行：
1. 先将随包技能原子写入共享真源 `~/.agents/skills/<name>` 并校验通过；
2. 对目标 Agent 目录（如 `~/.claude/skills/<name>`）中已存在的实体目录计算树哈希：
   - **未修改的随包原版**（树哈希精确匹配随包 `en` 或 `zh` 版本）：
     1. 确保私有备份目录 `<realHome>/.agents/.matt-deck-backups/<YYYYMMDD-HHmmss>/` 存在（目录权限 `0o700`）；
     2. 原子 `fs.rename(oldDir, backupDir)`（遇跨卷 `EXDEV` 立即拒绝删除并报错）；
     3. 在原位创建指向 `~/.agents/skills/<name>` 的托管软链；
     4. 若建链失败，自动 `fs.rename(backupDir, oldDir)` 回滚归位并报告错误。
   - **有本地修改的旧实文件**（树哈希不匹配随包任何版本）：
     - 保持原目录不动，标为 `conflict` 并提供 `diffFiles`，走现有冲突确认弹窗；用户显式确认 `overwrite: true` 时同样先原子备份至 `.matt-deck-backups/` 再替换软链。
3. 安装报告（`SkillsInstallResult`）明确返回：`targetDir`（真源路径）、`syncedAgents`（每个同步 Agent 的目录、模式 `link`/`copy`、新建/迁移/跳过/冲突计数）与 `backupDir`（如有迁移备份）。

> **维护者本机触发步骤（实施并合入后执行）**：
> 1. 重载构建后的 `mattpocock-deck` 插件；
> 2. 打开「技能」页 →「安装技能」→ 确认默认选中「共享目录 + 同步已安装 Agent」→ 点击「同步 27 个技能」；
> 3. 检查安装报告确认 `~/.agents/skills` 写入 27 项、`~/.claude/skills` 迁移为相对软链（原副本备份在 `~/.agents/.matt-deck-backups/<时间戳>/`）、`~/.gemini/config/skills` 补齐 27 条相对软链；
> 4. 新开一个 Antigravity 会话验证 27 个技能已自动发现；旧备份确认无误后可按需手工清理。

### 2.5 非本插件技能与 Orca 保留名避让（AS-05）

- **Orca 11 个保留技能名**（`jira-tickets`、`linear-tickets`、`orca-cli`、`orca-computer-use`、`orca-emulator`、`orca-emulator-android`、`orca-jira`、`orca-linear`、`orca-per-workspace-env`、`orca-plugin-authoring`、`orchestration`）：硬性拒绝写入或覆写。
- **绝不触碰** `~/.agents/.orca-skill-digests` 与 `~/.agents/.orca-skill-backups`。
- 真源或 Agent 目录中其他非托管同名实体目录一律归为 `conflict` 并在安装报告中列明跳过原因，不暗中接管。

### 2.6 按所选目标独立计算待装/待同步项与 Onboarding 判定（AS-06、AS-07）

- **AS-06（技能页修置灰 Bug）**：
  - `deck.skills.list` 支持可选 `targetId`（与 `agent`）参数，或返回 `targetStatuses`；
  - 选中 `global-shared` 时，逐技能检查 ① 真源状态（`missing`/`outdated`/`conflict`）与 ② 需建链已装 Agent（`claude`、`antigravity`）是否缺托管软链或有未迁移旧实文件；任一满足即计入待处理项，按钮亮起并显示明确动作文案（如「同步 27 个技能（2 个 Agent）」或「补齐 Antigravity 软链（27）」）；
  - 选中工作区级目标（`workspace-agents` / `workspace-claude`）时，**仅按该工作区目录本身**计算待装项，绝不被全局 `~/.claude/skills` 已有文件遮蔽。
- **AS-07（Onboarding Stage 1 口径）**：
  - `worker/onboarding.ts` 的 Stage 1（`skills:installed`）以**当前生效 Agent**可读到全部 27 个随包技能且无缺失/待更新/未解决冲突为准（`claude`/`claude-agent-teams` 查 `~/.claude/skills`、`antigravity` 查 `~/.gemini/config/skills`、`dsh` 等直读型查 `~/.agents/skills`；`hermes` 查真源并附配置提示）。老用户继续用 Claude 升级不会被强弹引导卡；切换到缺软链的 Antigravity 时，环境检查卡片与技能页立即可见缺口。

---

## 3. 多 Agent 存储、生效链与切换入口（AG-01…AG-06）

### 3.1 存储与生效优先级（AG-01）

- **全局默认**：沿用 Orca 宿主插件设置 `orca.settings` 中的 `defaultAgent`（声明于 `plugins/mattpocock-deck/orca-plugin.json`，读取于 `worker/delivery-options.ts`）。**严禁**写入 `deck.settings.set`（那是遗留 `~/.dsh/mattskillsdeck/settings.yaml` 且白名单拒收 `defaultAgent`）。
- **单工作区覆写**：沿用 `<dataDir>/ui-prefs.json` 中的 `matt-deck:dispatch:ws:<wsHash16>`（`WorkspaceDispatchOverride.agent`）。
- **不新增票级持久化存储**：单票按需换 Agent 为单次派发参数，会话启动后由 WorkRoute 账本记住该会话对应的 Agent，后续「继续处理 / 恢复会话」自动沿用原 Agent。
- **生效优先级**：`本次指定 > 工作区覆写 > 全局默认 > 'claude'`。
- **生效时机**：修改全局默认或工作区覆写**仅影响之后新发起的派发与会话**（Quick Dispatch、新建需求、新开智能体会话、新 Ticket Worktree、Map 编排默认领队），绝不重启或打断在跑会话。

### 3.2 新增 / 扩展 Worker RPC（AG-02）

- **`deck.agents.setDefault`**：`{ agent: string }` → 校验非空字符串，调用 `orca.settings.set('defaultAgent', agent.trim())`，返回更新后的 `{ ok: true, defaultAgent }`；供偏好页与环境检查卡片直接写全局默认。
- **`deck.agents.catalog`**：继续复用 `listInstalledAgentsViaCli`（`orca agent installed --json`），补充返回 `defaultAgent`（全局默认）、`workspaceOverrideAgent`（当前工作区覆写，若有）、`effectiveAgent`（当前生效 Agent）及 `effectiveSource`（`'workspace-override' | 'global-default' | 'fallback'`）。
- **`deck.skills.agentReadiness`**（或合并入 `deck.skills.targets` / `deck.checks.agentSkills`）：针对给定 `agent` 与 `cwd` 返回该 Agent 的同步类型（`'symlink' | 'reads-canonical' | 'manual-config'`）、目标目录路径、目录是否存在、真源就绪数、Agent 目录就绪数、缺失/待迁移/冲突/遮蔽提示（含 `dsh` 旧副本遮蔽检测与 `hermes` 配置片段）。

### 3.3 共用选择器组件 `AgentSelector`（AG-03）

新建 `panel/shared/AgentSelector.tsx`，被偏好页、Confirm Dispatch（T1 & T2）、环境检查卡片与 DAG 编排四处复用：
- 拿到已安装 Agent 列表时渲染 UI-fit 32 px `<select>`（r8、`shadow-xs`、`--orca-input` 边、右端 Lucide `chevron-down`），按 `orca agent installed --json` 原样全列，不做硬编码白名单过滤；
- 若当前保存的值不在已安装列表里，保留该值为当前选中项并展示 `「<id>（未检测到）」`，绝不静默改回 `claude`；
- 远端工作区或 `deck.agents.catalog` 拉取失败时，自动退回 32 px `<input>` 文本输入框（保留原值可手动编辑，附 12 px 说明文字）；同步消除 `delivery-modal.tsx:785–792` 第二个输入框漏绑 `<datalist>` 的缺陷。

### 3.4 四处界面入口分工与粗样微调落实（AG-04、AG-05、AG-06）

全部采用 `#53` 审定通过的粗样版式（`/tmp/orca-deck-agent-skills/prototype/compare/1..5.png`）与 3 处微调：

1. **偏好页（`PrefsSection.tsx`，AG-04a）**：
   - 新增「默认启动 Agent」卡片/分区，使用 `AgentSelector` 改全局默认（调 `deck.agents.setDefault`）；
   - 当存在单工作区覆写时，不静默清除，而是展示 `Callout(tone="warning")`：「当前工作区覆写为 `X`（优先于全局默认 `Y`）」+ 一键 28 px 描边钮「恢复跟随全局」。
2. **派发按钮 `[▾]` 菜单（`SplitDispatchButton.tsx`，AG-04b）**：
   - 主操作段增加 **「用指定 Agent 派发此票（不改默认）」**：直接列出已安装 Agent（≤ 5 个直接展开，**> 5 个时超出部分收进可展开子组**），点选后**两步零弹窗**以 `agent` 参数单次直发此票，绝不修改全局默认或工作区覆写；
   - 菜单底部展示当前生效来源行（`当前生效：X（全局默认）` 或 `当前生效：X（工作区覆写）` + 一键恢复跟随全局）。
3. **Confirm Dispatch 与 Map V2 DAG 编排（`delivery-modal.tsx`、`MapOrchestrationSheet.tsx`，AG-05）**：
   - Confirm Dispatch 的 T1（新终端）与 T2（Ticket Worktree）均改用共用 `AgentSelector`（仅本次生效；勾选「设为本工作区默认」才写工作区覆写）；
   - `MapOrchestrationSheet` 领队继续用 `AgentSelector`，每张勾选工单旁增加轻量可选下拉（默认「跟随领队」；≥380 px 并排右侧、≤340 px 折行占满；标题在 320 px 下简写为「按票指定 Worker Agent」）；仅显式指定时写入编排简报，不改 Orca 底层编排接口。
4. **环境检查页「当前 Agent 与技能就绪」卡片（`checks/index.tsx`，AG-06）**：
   - 位于环境检查页顶部（Onboarding 入口卡下方），展示 `AgentSelector`（改全局默认，若有覆写附 `Callout` 标注与一键恢复全局）+ 刷新图标钮 + 6 px 语义点状态徽章；
   - 明确区分 **4 种状态**：
     1. **就绪**：绿色 6 px 点 + `27/27 就绪` + 生效来源与路径说明（路径 `<code class="p-code">` 按 `/` 用 `<wbr>` 断行，**禁用 `word-break: break-all`**）；
     2. **缺软链 / 缺技能**：`Callout(tone="warning")` 说明缺口数量 + 主按钮「一键补齐 `<Agent>` 软链（N）」/「一键安装并同步」；
     3. **目录尚未创建**：`Callout(tone="info")` 说明目标目录尚未建立 + 主按钮「创建目录并同步 27 个技能」；
     4. **特殊 Agent 指引**：`hermes` 用 `Callout(tone="info")` 提示 `~/.hermes/config.yaml` 配置 `skills.external_dirs: [~/.agents/skills]` +「复制配置片段」描边钮；`dsh` 检测到旧副本遮蔽时用 `Callout(tone="warning")` 提示遮蔽路径，不改 DSH 目录。

---

## 4. 改法与可验收对照表

| 编号 | 改哪个文件 | 改什么 | 对照测试 / 对比图 | 达标条件 |
|---|---|---|---|---|
| AS-01 | `worker/skill-installer.ts`, `worker/orca-types.ts` | 新增 `global-shared` 全局真源 `~/.agents/skills/` + 清单 `projections` 扩展；工作区级保持原样 | `skill-installer.test.ts` | 默认目标为 `global-shared`；工作区级不建软链；`.matt-deck-skills.json` 落在真源 |
| AS-02 | `worker/skill-installer.ts`, `worker/rpc-router.ts` | 四类 Agent 同步矩阵（Claude 系、Antigravity、直读共享根、Hermes）+ POSIX 相对软链 / Windows `junction` / `copy` 降级 | `skill-installer.test.ts`, `rpc-router.test.ts` | Claude 相对链 `../../.agents/skills/<n>`、Antigravity `../../../.agents/skills/<n>`、重复调用幂等、`dsh` 不建冗余链、`hermes` 不写盘 |
| AS-03 | `worker/skill-installer.ts` | 托管软链 `realpath` 精确落回真源放行校验；外部/悬空/穿越软链仍拦 `symlink-blocked` | `skill-installer.test.ts` | 合法托管软链返回 `ready`/`outdated`/`conflict`；`ego-browser` 类外部软链与悬空链返回 `symlink-blocked` |
| AS-04 | `worker/skill-installer.ts` | 存量未修改实文件先原子 `rename` 备份至 `~/.agents/.matt-deck-backups/<ts>/`（`0o700`）再换软链，失败回滚，`EXDEV` 拒删；本地改动走 `conflict` | `skill-installer.test.ts` | 故障注入建链失败时原目录完整回滚；本地修改零覆盖；报告含 `backupDir` 与 `syncedAgents` |
| AS-05 | `worker/skill-installer.ts` | Orca 11 保留名硬性禁写；不碰 `.orca-skill-digests`/`.orca-skill-backups` | `skill-installer.test.ts` | 保留名写入拒绝；Orca 内部目录零访问 |
| AS-06 | `worker/skill-installer.ts`, `worker/rpc-router.ts`, `panel/features/skills/skill-install.tsx` | 按所选目标独立计算待装/待迁移/待补齐项 | `skill-installer.test.ts`, `panel` 单测, `compare/5-skills-sync.png` | `~/.claude/skills` 装满 27 个实文件时，选 `global-shared` 按钮可点并提示迁移+补齐 Antigravity；选工作区目标独立算 27 缺 |
| AS-07 | `worker/onboarding.ts`, `panel/shell/OnboardingCard.tsx` | Stage 1 按当前生效 Agent 可读 27 技能判定 | `onboarding.test.ts`, `onboarding-card.test.mts` | 生效为 `claude` 且 `~/.claude/skills` 就绪时通过；切 `antigravity` 且缺软链时报告未就绪 |
| AG-01/02 | `worker/delivery-options.ts`, `worker/rpc-router.ts`, `worker/delivery.ts` | `deck.agents.setDefault` 写 `orca.settings`；`deck.agents.catalog` 返回生效来源；`deck.skills.agentReadiness` | `rpc-router.test.ts`, `delivery.test.ts` | 切全局默认立即生效于后续派发；不写 `settings.yaml`；在跑会话不受影响 |
| AG-03 | `panel/shared/AgentSelector.tsx` | 统一 `<select>` + 未知值保留标注 + 远端/失败退回 `<input>` | `panel` 单测, `compare/1,3,4.png` | 32 px 高、r8、`--orca-input`；未知值不静默重置；目录失败自动退回可编辑输入框 |
| AG-04 | `panel/features/settings/PrefsSection.tsx`, `panel/shared/SplitDispatchButton.tsx`, `panel/shell/AppShell.tsx` | 偏好页默认 Agent + 覆写 `Callout`；单票 `[▾]` 菜单两步直发指定 Agent（>5 折叠）+ 生效来源行 | `panel` 单测, `compare/1,2.png` | 单票指定 Agent 派发不改全局/工作区默认；存在覆写时醒目标注+一键恢复全局 |
| AG-05 | `panel/shell/delivery-modal.tsx`, `panel/features/map-v2/MapOrchestrationSheet.tsx`, `worker/orchestration.ts` | Confirm Dispatch T1/T2 换 `AgentSelector`；DAG 编排按票指定 Worker Agent 透传简报 | `v03-panel-ui.test.mts`, `compare/3-confirm-dispatch.png` | T1/T2 均能选全部已装 Agent；DAG 简报按票写入指定 Agent；320 px 标题无截断 |
| AG-06 | `panel/features/checks/index.tsx` | 「当前 Agent 与技能就绪」卡片（4 态 + `/` 断行 + 一键同步） | `panel` 单测, `compare/4-checks-agent-card.png` | 4 态完整呈现；路径不断词；一键同步后刷新为 27/27 就绪 |
| RED-01 | `plugins/mattpocock-deck/src/__tests__/release-audit.test.ts` | 补全静态禁词守卫，覆盖所有红线字面量与架构边界 | `npm run test:deck` | 构建产物 0 命中禁词；`node:child_process` 仅在 `orca-cli.ts` |

---

## 5. 红线清单与 5 条验收命令

1. **构建产物零禁词**（`bundle/core.mjs`、`bundle/mcp-server.mjs`、`panel/app.js`）：严禁出现 `.gemini/antigravity`、`.gemini/config/plugins`、`antigravity-session`、`ANTIGRAVITY_`、`com.google.antigravity`、`window.confirm`、`terminal.close`、`team-agent-router`。Antigravity 全局技能目录一律用 `path.join(home, '.gemini', 'config', 'skills')` 拼接。
2. **架构边界**：`node:child_process` 仅限 `plugins/mattpocock-deck/src/orca-cli.ts`；面板侧严禁 `window.localStorage` 与直接引入 Node 内置模块；严禁跨插件导入。
3. **窄侧栏硬门禁**：5 处界面 × `320 / 380 / 460 px` × `明 / 暗`（30 格）实测 `scrollWidth <= clientWidth`、0 嵌套纵向滚动、0 禁用字形（`▶`/`▾`），并抽查英文文案不撑破 320 px。
4. **必须全部通过的 5 条验收命令**：
   1. `npm run build:deck`
   2. `npm run test:deck`
   3. `npm run test:deck:panel`
   4. `npm run test:deck:scripts`
   5. `npm run validate`

---

## 6. 实施切片拆分与依赖关系（4 切片，3 波次）

| 波次 | 切片标题 | 阻塞关系 | 文件独占边界 |
|---|---|---|---|
| 波次 1 | **Agent-Skills-1：后端契约——共享技能真源、托管软链同步与默认 Agent 设置 RPC** | 无（排在规格 `#47` 合入后即可开工） | `plugins/mattpocock-deck/src/{skill-installer,orca-types,rpc-router,onboarding,delivery-options,delivery,orchestration}.ts` 及对应后端单测与 `release-audit.test.ts` |
| 波次 2（并行） | **Agent-Skills-2：面板 Agent 切换——共用选择器、偏好页、派发菜单、Confirm Dispatch 与 DAG 按票指定** | 被切片 1 阻塞 | `panel/shared/{AgentSelector.tsx,SplitDispatchButton.tsx}`、`panel/features/settings/PrefsSection.tsx`、`panel/shell/{delivery-modal.tsx,AppShell.tsx}`、`panel/features/map-v2/MapOrchestrationSheet.tsx` 及对应面板单测 |
| 波次 2（并行） | **Agent-Skills-3：面板技能就绪与同步——环境检查卡片、技能页合并目标与按目标待装列表** | 被切片 1 阻塞（与切片 2 并行；只读消费 `AgentSelector` props 约定，零文件冲突） | `panel/features/checks/index.tsx`、`panel/features/skills/skill-install.tsx`、`panel/shell/OnboardingCard.tsx`、相关样式与面板单测 |
| 波次 3 | **Agent-Skills-4：整包构建、静态审计、窄侧栏同屏验收与存量迁移验证** | 被切片 2、3 阻塞 | 整包构建产物、5 条验收命令、320/380/460 px × 明/暗 + 英文台架验收、隔离假 HOME 迁移演练 |

---

## 7. 推迟清单与 Out of scope

- **推迟清单**：
  - 卸载插件时自动清理已登记软链的独立卸载器（本波先在 `.matt-deck-skills.json` 记录 `projections` 为其留好所有权锚点）；
  - `dsh` 旧副本一键清理工具（本波仅诊断提示，不擅动 `~/.dsh`）；
  - `hermes` 自动改写 `~/.hermes/config.yaml`（本波仅提供复制片段指引）。
- **Out of scope**（沿用地图 `#52`）：
  - 额度耗尽自动切换（另有 `.scratch/engine-failover/` 设计，本规格只做手动切换）；
  - 安装或卸载 Agent 本身；
  - 管理非本插件自带技能（Orca 自带技能、用户自有技能一律避让）；
  - 界面贴合重做（直接复用规格 `#47` 产出的令牌与原语）。
