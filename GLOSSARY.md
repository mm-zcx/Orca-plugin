# Orca MattPocock Deck

The Orca-native task deck, skill workflow, and agent coordination experience for working with issue trackers and Matt Pocock's engineering skills inside Orca.

## Language

**Quick Dispatch**:
A single-click action from a ticket, map, skill, or check that sends a prepared prompt directly to the preferred target and focuses it, without interrupting the user with a multi-step confirmation modal.
_Avoid_: Prompt injection, one-click inject, fast send

**Confirm Dispatch**:
An explicit review-before-send flow used when the user chooses to edit the prompt, pick a non-default target, or perform a guarded high-impact action.
_Avoid_: T4 modal, delivery wizard

**Ticket Worktree**:
An isolated Git worktree and agent session created for a single ticket so multiple tickets can be worked concurrently in separate Orca workspaces.
_Avoid_: Worker branch, task sandbox

**WorkRoute**:
The live view of which agent sessions, terminals, and Orchestration Runs are working on, waiting for input on, blocked on, or finished with specific tickets in the workspace.
_Avoid_: Running markers, session list, status bar

**Onboarding Card**:
A progressive, self-dismissing first-run guide shown inside the deck until local skills, a tracker backend, and workspace initialization are all ready.
_Avoid_: Setup banner, init wizard

**Runtime Coordination**:
Passive, zero-file-edit awareness of active agent sessions, tool activity, and ticket progress derived from Orca host events and hooks.
_Avoid_: Auto-hook, background tracking

**Explicit Rule Opt-in**:
User-initiated writing or removal of a bounded, idempotent workflow rules block in project or user instructions (such as workspace `AGENTS.md`) so manually typed agent conversations also follow plugin conventions without silent repo edits.
_Status_: Deferred in `mattpocock-deck` (v0.2/v0.3, see `docs/specs/orca-mattpocock-deck-v0.2.md` 附录 C.2); adopted in `team-agent-router` (`#75`) as an explicit panel action using marker comments.
_Avoid_: Auto-AGENTS injection, silent rules

### Sessions

**Chat Session**:
An agent session that lives in Orca's chat interface rather than in a terminal.
_Avoid_: chat mode, structured session, T3c

**Terminal Session**:
An agent session that lives in an Orca terminal.
_Avoid_: CLI session, terminal agent

**Surface**:
Which kind of session a dispatched prompt opens: a Chat Session or a Terminal Session. "Auto" follows the person's own chat-or-CLI choice for that agent in Orca.
_Avoid_: launch mode, session kind, launchSurface

**Session Resume**:
Reopening an exited Terminal Session in its own workspace with its conversation intact.
_Avoid_: restore session, reopen session, resume

### Orchestration

**Coordinator Chat**:
The Chat Session that plans and drives an Orchestration Run on the person's behalf and is the one to speak to about it.
_Avoid_: 领队 Chat, leader chat, orchestrator agent

**Orchestration Run**:
A unit of parallel agent work owned by Orca, made of a task graph, Workers, and Decision Gates.
_Avoid_: orchestration, run, DAG

**Worker**:
An agent session that a Coordinator Chat starts for one task of an Orchestration Run.
_Avoid_: child agent, sub-agent

**Decision Gate**:
A point in an Orchestration Run where Workers wait for a person's ruling before they continue.
_Avoid_: gate, approval

### Links and checks

**Reference**:
Orca's own link between a workspace and an issue, pull request, or merge request.
_Avoid_: 挂接, attach, link

**Deck Checks**:
The environment checks the Deck runs to show whether a workspace is ready to work in.
_Avoid_: checks (unqualified), 体检

**Orca Checks**:
The host's own panel showing review and CI status for a workspace's linked pull requests.
_Avoid_: PR checks, Checks panel, sidebar checks

### Status bar and navigation

**Navigation Intent (导航意图)**:
A short-lived, worker-held request to direct a plugin panel to a specific view when a status bar item or command is clicked — delivered immediately if the panel is open, or surfaced as an honest status-bar prompt and consumed once when the person opens the panel.
_Avoid_: panels.open, 状态栏弹窗, 盲切换侧栏

### Notifications

**Deck Notification**:
A desktop notification the Deck raises only when orchestration needs the person's attention.
_Avoid_: toast, push, system notification

### Judging a release

**Experience Pass**:
Using a build the way its maintainer does, to judge whether it can be trusted for daily use. It is neither Acceptance nor Audit.
_Avoid_: 体验 (unqualified), dogfooding, trial run

**Acceptance**:
Checking a build criterion by criterion against its specification.
_Avoid_: 验收走查, experience pass

**Audit**:
Checking that decisions recorded across tickets agree with one another.
_Avoid_: review, 审校走查

**Release Verdict**:
The decision that ends an Experience Pass: release as is, repair a wave of findings first, or hold.
_Avoid_: go/no-go, ship decision

**Must-fix List**:
The findings a Release Verdict requires to be repaired before release.
_Avoid_: blockers, bug list

**Friction**:
The extra clicks, waiting, or attention a flow costs compared with the previous release.
_Avoid_: 费劲, UX issue, papercut

### Fitting the host interface

**贴合 (UI fit)**:
A Deck panel that reads as a page Orca shipped itself: tokens, control shapes, colour use, type scale and density all come from the host and can each be measured. 贴合 is judged per screen against the host reference, not by overall impression.
_Avoid_: 视觉统一, 界面一致, 风格对齐, 和 Orca 一样

**令牌映射表 (Token Map)**:
The table that lists, for every token or alias a wave changes, its current value and place in the source, its new value (host variable or measured value, light and dark), and the finding ids the change closes.
_Avoid_: 令牌对照表, 变量表, palette

**同屏验收矩阵 (Side-by-side Acceptance Matrix)**:
The set of surface × width × theme screenshot cells that counts as acceptance, each closed one by one against a 贴合前 | 改后 | 宿主参照 triptych and a measured value.
_Avoid_: 截图清单, 验收表, 对比图

**信得过 (Trust Rider)**:
A repair outside 贴合 itself that rides along with the wave because it is small and clearly makes the panel more honest (a failure no longer shown as success, an error drawn differently from an empty state, copy that says what happened).
_Avoid_: 顺手修, 附带修复, 信任项

**推迟清单 (Deferral List)**:
The changes the verdict explicitly leaves out of this wave, each with its finding ids; they are not counted as debt at acceptance.
_Avoid_: 待办, 后续, backlog

**例外清单 (Exception List)**:
The situations where a 贴合 rule deliberately does not apply (type colour appears only in a 6 px dot; the 36 px control height is reserved for Confirm Dispatch). Used to settle reviews that disagree.
_Avoid_: 特例, 除外, 豁免

**结构候选 (Structure Candidate)**:
A proposed change to DOM structure rather than to styling. It enters an implementation ticket only after a prototype triptych and the maintainer's confirmation.
_Avoid_: 结构改动（指已确认的）, 布局方案, 重排

### Multi-agent switching and shared skills

**Effective Agent (生效 Agent)**:
The agent that will actually be launched for the next dispatch in a workspace, resolved in strict order: explicit per-dispatch pick, workspace override, global `defaultAgent` setting, or `claude` fallback.
_Avoid_: 当前模型, 默认终端, active provider

**Canonical Skill Root (技能真源)**:
The single machine-global directory (`~/.agents/skills/`) shared by plugins to store bundled or evolved skills alongside plugin-isolated manifests (`.matt-deck-skills.json`, `.tar-skills.json`), so multiple agents discover one copy without duplication.
_Avoid_: 通用目录, `.agent/skills`, 公共仓库

**Managed Symlink (托管软链)**:
A relative directory symlink (or Windows junction) inside an agent-specific skills folder whose resolved real path points directly to a valid skill directory inside the Canonical Skill Root, allowing hash verification instead of being rejected as an unsafe external link.
_Avoid_: 软链接（不区分内外）, 代理链接

**Skill Projection (技能投影)**:
The synchronization of bundled skills from the Canonical Skill Root into each installed agent's discovery location — creating Managed Symlinks for agents with dedicated folders (`claude`, `claude-agent-teams`, `antigravity`), recognizing canonical-root readers (`dsh`), or surfacing setup guidance for self-managed agents (`hermes`).
_Avoid_: 技能拷贝, 多份安装, 强制同步
