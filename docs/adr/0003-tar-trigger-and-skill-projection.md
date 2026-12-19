# ADR-0003: Trigger Entry Points, Shared Skill Projection, and Honest Status Feedback for `team-agent-router`

- **Status**: Accepted
- **Date**: 2026-12-19
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [触发入口、技能投影与日常心智流设计](https://github.com/mm-zcx/Orca-plugin/issues/75)
- **Parent Map**: [Team Agent Router × Orca 深度融合优化规划地图](https://github.com/mm-zcx/Orca-plugin/issues/71)
- **Upstream Architectural Verdict**: [ADR-0002: Refocus `team-agent-router` as a Thin Enhancement Layer over Orca Native Orchestration](./0002-team-agent-router-thin-enhancement-layer.md)（`#74`）
- **Supporting Primary Sources**:
  - [实测 Orca 1.4.314 原生编排、Agent 会话控制、技能与观测数据边界](https://github.com/mm-zcx/Orca-plugin/issues/72)（`research/orca-1.4.314-orchestration-and-observability`）
  - [盘点 Team Agent Router 现存六大模块与 Orca 原生能力重叠及断层矩阵](https://github.com/mm-zcx/Orca-plugin/issues/73)（`research/team-agent-router-v0.3-audit-and-gaps`）
  - [实测 Orca 1.4.308 原生能力、权限矩阵与 Hooks 真实语义](https://github.com/mm-zcx/Orca-plugin/issues/4)（`docs/research/orca-1.4.308-capabilities-and-hooks.md`）
  - [Orca MattPocock Deck：多 Agent 切换与共享技能同步（实施规格）](../specs/orca-mattpocock-deck-agent-switch-skills-sync.md)

---

## Context

Primary-source verification of Orca `1.4.314` (Host API `1.10`) and `plugins/team-agent-router` `v0.3.0` exposed why everyday usage felt disconnected ("开启团队模式像没开 / 关了还是那样"):

1. **Human input is never intercepted by `agent.prompt.before`**: Orca gates `agent.prompt.before` strictly behind `inputSource === 'programmatic'`. Toggling `Team: ON` in the status bar or panel had zero effect on manual Chat Sessions or Terminal Sessions, while `MENTION_RE` (`@a/b`) misfired on `@owner/repo` references inside programmatic dispatches from sibling plugins.
2. **Bundled skills were undiscoverable out of the box**: `contributes.skills` remains a reserved empty contribution point in Orca `1.4.314`. Because `team-agent-router` had no skill installer/projector, `/team-router` and `/skillopt-review` were unavailable after plugin installation unless users copied folders manually — and manual copies caused duplicates or failed discovery on Antigravity (`~/.gemini/config/skills/`).
3. **Coexistence hazards in `~/.agents/skills/`**: Sibling plugin `mattpocock-deck` validates every managed skill directory in `~/.agents/skills/<name>/` via recursive `hashTree`. Dropping `.tar-origin.json` inside `<name>/` or overwriting a sibling-managed skill silently breaks `mattpocock-deck`'s integrity checks; overwriting any of Orca's 11 built-in reserved skill names breaks Orca's own skill updater.
4. **Status bar & command feedback were silent and misleading**: Clicking a status bar item or running a command palette action discards the command return value in Orca Host API `1.10`. Furthermore, Host API `1.10` exposes no `panels.open` method, and repo policy forbids blind `sidebar.right.toggle` or host-admin CLI `orca plugin open` workarounds.

Following `#74` (which permanently retired `Team: ON/OFF`, `agent.prompt.before`, `prompt-gate.js`, `session-store.js`, `tar_session_mode`, `/team-on`, and `/team-off`), maintainer rulings on `#75` (`Q1=B`, `Q2=B`, `Q3=A`) lock the trigger entry points, shared skill projection protocol, and honest status feedback model below.

---

## Decision

### 1. Canonical Skill Root, Activation Auto-Projection & Coexistence Protocol (`Q1=B`)

#### 1.1 Storage Layout & Hard Ownership Boundaries

| Asset / Path | Owner | Purpose & Isolation Rule |
| --- | --- | --- |
| `<realHome>/.agents/skills/` | Shared **Canonical Skill Root** | Single machine-global source of truth (plural `.agents`, never `.agent`). Individual skill folders live at `<root>/<skillName>/`. |
| `<realHome>/.agents/skills/.tar-skills.json` | `team-agent-router` | Plugin-isolated managed manifest (`schemaVersion: 1`, recording bundled skill `treeSha256`, `pluginVersion`, and per-agent `projections[]`). Sits at root level beside `.matt-deck-skills.json` — invisible to `hashTree(<root>/<name>)` and skill discovery (`^[a-z0-9][a-z0-9-]{0,63}$`). |
| `<realHome>/.agents/.tar-skill-backups/<YYYYMMDD-HHmmss>/` | `team-agent-router` | Isolated migration/retire/conflict backup root (`0o700`). Never touches `~/.agents/.matt-deck-backups/` or `~/.agents/.orca-skill-backups/`. |
| `<dataDir>/skillopt/origins/<runId>/<proposalId>/origin.json` | `team-agent-router` (`#77`) | Sole home for **Skill Overlay** provenance metadata. **Strictly forbidden** to write `.tar-origin.json` or any extra file inside `~/.agents/skills/<name>/`. |
| `<realHome>/.agents/skills/.matt-deck-skills.json` | `mattpocock-deck` | **Read-only ownership signal** for `team-agent-router` (never mutated). Any skill name listed in `.matt-deck-skills.json` is never overwritten by TAR's bundled sync. |
| `<realHome>/.agents/.orca-skill-digests` & `.orca-skill-backups/` | Orca host | **Strictly untouchable** (zero reads/writes). |

#### 1.2 Bundled Skills, Namespace Collision Prevention & Reserved Name Guard

- **Bundled Skill Set (3 skills)**:
  1. `team-router` — multi-role **Orchestration Run** planning and coordination entry point;
  2. `team-role` — fast single-role consultation or single-worker delegation entry point;
  3. `skillopt-review` — SkillLens `$0` diagnostics, P0–P3 triage, and Gate 1–3 proposal staging.
- **Namespace Rule**: All `team-agent-router` bundled skills MUST carry the `team-*` or `skillopt-*` prefix, guaranteeing zero overlap with `mattpocock-deck`'s 27 bundled skills and Orca's built-in skills.
- **Orca 11 Reserved Skill Names Hard-Reject Guard**: Maintain the static `ORCA_RESERVED_SKILL_NAMES` set (`jira-tickets`, `linear-tickets`, `orca-cli`, `orca-computer-use`, `orca-emulator`, `orca-emulator-android`, `orca-jira`, `orca-linear`, `orca-per-workspace-env`, `orca-plugin-authoring`, `orchestration`) plus optional dynamic union from `orca skills list --json`. Any bundled sync, SkillOpt overlay, or skill incubation targeting a reserved name MUST fail closed before touching disk.

#### 1.3 4-Class `Skill Projection` Matrix

Using `orca agent installed --json` (same discovery path as `mattpocock-deck`), project every ready skill from `<realHome>/.agents/skills/<name>` across installed agents:

| Agent Class | Agent IDs | Target Directory | Projection Action | Safety & Coexistence Rule |
| --- | --- | --- | --- | --- |
| **Claude Group** (`symlink`, deduped) | `claude`, `claude-agent-teams` | `CLAUDE_CONFIG_DIR ? path.join(env, 'skills') : path.join(home, '.claude', 'skills')` | Relative POSIX symlink `../../.agents/skills/<name>` (Windows `junction`; `EPERM`/`ENOTSUP` falls back to atomic copy) | Deduplicate `groupKey: 'claude'`; never overwrite non-managed symlinks (`symlink-blocked`) or locally edited real directories (`conflict`). |
| **Antigravity** (`symlink`) | `antigravity` | `path.join(home, '.gemini', 'config', 'skills')` | Relative POSIX symlink `../../../.agents/skills/<name>` (Windows `junction`; copy fallback) | Construct path via `path.join`; never edit `~/.gemini/config/skills.json`. |
| **Canonical Readers** (`reads-canonical`) | `dsh`, `codex`, `gemini`, `opencode`, `droid`, etc. | Reads `<realHome>/.agents/skills` natively | **No redundant symlink**; status `reads-canonical` | For `dsh`, run read-only shadow detection against `$DSH_HOME/skills/<name>` (`~/.dsh/skills/<name>`) and surface a non-destructive warning if shadowed. |
| **Self-Managed** (`manual-config`) | `hermes` | `$HERMES_HOME/skills` (`~/.hermes/skills`) | **No symlink, no config edits**; status `manual-config` | Surface `~/.hermes/config.yaml` (`skills.external_dirs: [~/.agents/skills]`) copyable snippet in panel. |

- **Managed Symlink Validation**: A target entry is a **Managed Symlink** iff `lstat().isSymbolicLink()` is true, `realpath()` resolves identically to `realpath(<canonicalRoot>/<name>)` (case-insensitive on Windows), and the canonical target is a real directory containing `SKILL.md`. All other symlinks (external, dangling, escaping) are classified `symlink-blocked` and never modified.
- **Workspace Targets**: Workspace-scoped skill folders (`<cwd>/.agents/skills`, `<cwd>/.claude/skills`) are NEVER auto-symlinked across directories, avoiding untracked symlinks inside user Git repositories.

#### 1.4 Activation Auto-Projection & Legacy `/team-on`, `/team-off` Retirement (`Q1=B`)

- **Auto-Sync on `activate()`**: On plugin activation (executed asynchronously so startup never blocks Orca), `team-agent-router` automatically runs `syncBundledSkills({ trigger: 'activate', overwriteConflicts: false })`:
  - Writes/updates unmodified or missing bundled skills (`team-router`, `team-role`, `skillopt-review`) into `~/.agents/skills/` and updates `.tar-skills.json`.
  - Projects **Managed Symlinks** to installed `claude`/`antigravity` directories (migrating any unmodified real-dir copy of a TAR bundled skill via atomic `fs.rename` into `~/.agents/.tar-skill-backups/<ts>/`, rolling back on symlink failure, and refusing deletion on `EXDEV`).
  - **Strict Conflict Skip**: Any pre-existing directory with local edits, any `symlink-blocked` entry, or any skill listed in `.matt-deck-skills.json` is **skipped untouched** and recorded in the projection health report (`conflict` / `symlink-blocked`), surfacing in the `tar-status` `P2` state and panel.
- **Automatic Retirement of `/team-on` & `/team-off`**: During activation sync (and manual re-sync), scan `~/.agents/skills/` and projected agent folders for legacy `team-on` and `team-off`:
  - If content hash matches a known TAR v0.3.0 bundled hash or `.tar-skills.json` ownership: atomically `fs.rename` the canonical directory to `~/.agents/.tar-skill-backups/<ts>/retired-<name>` (refuse on `EXDEV`) and unlink only verified **Managed Symlinks** (or unmodified real copies backed up identically).
  - If locally modified by the user: leave untouched and report `deprecated-modified` in the panel so the user decides whether to remove it.
- **Manual Re-Sync & Conflict Resolution**: Panel Skills view and Command Palette (`team-router.syncSkills`: "Team Agent Router: Sync Bundled Skills") expose manual re-sync, per-agent projection readiness, drift inspection, and explicit human-confirmed conflict resolution (`overwriteConflicts: true` after atomic backup).

---

### 2. Human Daily Invocation Mental Flow & Legacy Gate Retirement (`Q2=B`)

#### 2.1 Primary & Secondary Invocation Paths (Chat Session & Terminal Session)

| Scenario | Primary Entry Point | Surface Coverage | Behavior & Mental Model |
| --- | --- | --- | --- |
| **Multi-role collaboration / parallel work** | Slash skill `/team-router <task>` | Chat Session & Terminal Session | Coordinator uses `tar_catalog_search` + `tar_resolve_member` (Team Advisor) to get Role Personas, Routing Tracks, Write Conflict Matrix, Readonly Workspace Manifest, and spec templates, then drives Orca native `orca orchestration` directly. |
| **Quick single-role help in current conversation** | Slash skill `/team-role <role-or-intent> <task>` | Chat Session & Terminal Session | Lightweight single-role path: resolves 1 Role Persona via `tar_catalog_search` / `tar_resolve_member` (single-task mode) without full multi-task DAG ceremony; lets the Coordinator either adopt the persona inline for immediate review/advice or delegate a single supervised Worker with the routed `(agent, model, effort, Workspace Isolation)`. |
| **Weekly or on-demand skill evolution** | Slash skill `/skillopt-review` | Chat Session & Terminal Session (and Weekly Automation) | Runs `$0` `tar_skillopt(harvest)`, P0–P3 triage, bounded 3-dim edits, independent AB/BA Gate 3, and `stage_proposal`. Never writes skill files directly; approval/adopt/rollback happens strictly in Panel. |
| **Launch a standalone specialist directly from UI** | Panel **Quick Dispatch** / **Confirm Dispatch** | Panel → launches standalone Terminal or Chat Session + auto-focus (`terminal.focus` / `--focus`) | Explicitly framed as a **standalone non-orchestrated specialist session** (not bound to a Coordinator Chat's Orchestration Run). Quick Dispatch uses resolved track defaults in 1 click; Confirm Dispatch lets the user edit prompt, Agent, Model, Effort, or Workspace Isolation before launch. |
| **Natural freeform chat without typing `/team-*`** | **Explicit Rule Opt-in** (Panel button) | Chat Session & Terminal Session (project-scoped) | User explicitly clicks **「写入项目 AGENTS.md 团队规则」** / **「移除规则区块」** in Panel Settings (or copies snippet for global rules). Writes/updates/removes an idempotent marker-delimited block in `<workspace>/AGENTS.md`. **Never** written silently on activate or workspace switch. |

#### 2.2 Explicit Rule Opt-in (`AGENTS.md`) Idempotent Marker Contract

- **Trigger**: Strictly manual Panel RPC (`router.rulesOptIn({ action: 'status' | 'write' | 'remove', workspacePath })`). Zero automatic writes during `activate()`, `workspace.changed`, or MCP tool calls.
- **Target File**: `<workspaceRoot>/AGENTS.md` (resolved via realpath inside the active local workspace; remote/SSH workspaces show read-only "Copy Rule Snippet" fallback).
- **Idempotent Marker Block**:
  ```markdown
  <!-- team-agent-router:rules:start v1 -->
  ## Team Agent Router (Orca)
  - When a task clearly benefits from a specialist persona or parallel multi-role split, check available roles via `tar_catalog_search` or suggest `/team-role` (single specialist) / `/team-router` (multi-role Orchestration Run).
  - Use `tar_resolve_member` for routing tracks, write-conflict checks, and readonly file manifests; execute supervised orchestration directly with `orca orchestration` from this session.
  - Never modify skill or persona files directly on disk for SkillOpt; stage proposals via `tar_skillopt` for panel approval.
  <!-- team-agent-router:rules:end -->
  ```
- **Write / Update Semantics**:
  - If `AGENTS.md` exists and contains both start & end markers: replace only the slice between start and end markers atomically, preserving all surrounding bytes and line endings.
  - If `AGENTS.md` exists without markers: append `\n\n<block>\n` atomically.
  - If `AGENTS.md` does not exist: create it with `<block>\n`.
  - If markers are malformed (e.g., start without end): refuse write with an actionable error instead of corrupting the file.
- **Remove Semantics**: Strip only the marker block and clean up adjacent extra blank lines; preserve all user-authored content untouched.

#### 2.3 Complete Legacy Gate Retirement Checklist (Aligned with `#74`)

| Legacy Surface / File | Final Fate | Reason |
| --- | --- | --- |
| `statusBarItems[id="team-mode"]` (`Team: ON/OFF`) | **Retire & Replace** with `tar-status` | Created false control feeling; replaced by honest read-only health/attention indicator. |
| `contributes.hooks[event="agent.prompt.before"]` | **Remove permanently** | Never intercepts human input (`inputSource === 'programmatic'`); caused cross-plugin latency and prompt collisions. |
| `src/core/prompt-gate.js` (`MENTION_RE`, `LEAD_ACTIVATION_MESSAGE`) | **Delete** | Eliminates `@owner/repo` cross-plugin misfires on `mattpocock-deck` dispatches. |
| `src/core/session-store.js` & `dataDir/sessions.json` | **Delete** (leave stale `sessions.json` ignored or archived during migration) | No per-workspace/global Team Mode toggle state exists anymore; eliminates `defaultEnabled` snap-back bug. |
| MCP tool `tar_session_mode` | **Remove permanently** | Retired in `#74` (Q2=A). |
| Bundled skills `/team-on`, `/team-off` | **Retire & Auto-backup on sync** | Replaced by `/team-router`, `/team-role`, and Explicit Rule Opt-in. |
| Command `team-router.toggleWorkspaceMode` | **Remove permanently** | Replaced by `team-router.openStatusTarget` and `team-router.syncSkills`. |

---

### 3. Honest Status Bar (`tar-status`), Navigation Intent & Notification Budget (`Q3=A`)

#### 3.1 Single Status Bar Item & 5-Level Priority State Machine

Replace `team-mode` with a single right-aligned item `id: "tar-status"` (disjoint from `mattpocock-deck`'s `deck-workroute` and `deck-env`), bound to `command: "team-router.openStatusTarget"`.

| Priority | Trigger Condition | Text (`zh` / `en`) | Icon | Tone | Click Target (`view`, `filter?`) |
| --- | --- | --- | --- | --- | --- |
| **P0** | SkillOpt P1 post-adopt regression (`regressionCount > 0`) | `TAR: 回归(N)` / `TAR: Regress(N)` | `warning` | `danger` | `view: 'skillopt'`, `filter: 'regressions'` |
| **P1** | SkillOpt staged proposals (`stagedCount > 0`) or upstream drift (`driftCount > 0`) | `TAR: 待审(N)` / `TAR: Staged(N)` (or `TAR: 漂移(N)` / `TAR: Drift(N)`) | `sparkles` (staged) / `warning` (drift) | `warning` | `view: 'skillopt'`, `filter: 'staged' \| 'drift'` |
| **P2** | Bundled skill projection gap, conflict, or `symlink-blocked` (`skillIssueCount > 0`) | `TAR: 技能待处理` / `TAR: Skills(N)` | `warning` | `warning` | `view: 'skills'` |
| **P3** | Active Orca `Orchestration Run` / running Workers in workspace (`activeWorkers > 0`, read-only from Orca native state) | `TAR: 运行中(N)` / `TAR: Active(N)` | `bot` | `accent` | `view: 'status'` |
| **P4** | Healthy idle state | `TAR: 就绪` / `TAR: Ready` | `bot` | `neutral` | `view: 'roster'` |

- **Temporary Click Guide Override (15s TTL)**: When clicked while the panel is closed (no ACK within 300ms), `tar-status` temporarily displays an `accent` guidance label (e.g., `打开右侧 TAR 面板 · 待审(2)`) for 15s (or until panel bootstrap consumes the intent).
- **Tooltip**: Always honest and informative — shows active workspace summary, Role Roster count, Skill Projection readiness (`3/3`), and any active P0–P3 counts; never implies a "Team Mode ON/OFF" switch.

#### 3.2 Status Bar Click Handshake (Strict Host API 1.10 Compliance)

Because Host API `1.10` has no `panels.open` API and repo rules forbid both blind `commands.run('sidebar.right.toggle')` and host-admin CLI `orca plugin open`, `team-router.openStatusTarget` reuses `mattpocock-deck`'s proven **Navigation Intent + 300ms ACK Handshake**:

1. **Dual-write**: Compute target `{ id, view, filter?, createdAt, expiresAt: now + 15_000 }` from the current highest-priority state (or consume an already-pending unexpired intent), store in worker memory `pendingNavigationIntent`, and broadcast `orca.panels.post('router.navigate', intent)`.
2. **300ms Liveness ACK**: If the TAR panel is open, it switches directly to `intent.view` (+ `filter`), calls `router.intent.ack({ id })`, and the worker clears `pendingNavigationIntent` with **zero desktop notification**.
3. **Closed-Panel Honest Fallback**: If no ACK arrives within 300ms, the worker keeps `pendingNavigationIntent` for 15s, updates `tar-status` to the `accent` guide state via `statusBar.update`, and sends **one** concise `notifications.show` ("请点击右侧栏 Team Agent Router 图标打开面板，已为您定位到「<目标页>」").
4. **Cold-Start One-Shot Consumption**: When the user opens the panel within 15s, `router.bootstrap` returns and immediately clears `pendingNavigationIntent`, landing directly on the target view.

#### 3.3 Command Palette & Desktop Notification Low-Noise Budget

Because Orca discards command return values from both the status bar and command palette (only Settings → Plugins Run button renders them as toasts), feedback rules are strictly budgeted:

| Event / Action | `statusBar.update` | `notifications.show` | Deduplication & Quiet Rule |
| --- | --- | --- | --- |
| **Passive: New SkillOpt P1 Regression** | Immediate → `P0 danger` | **YES** (high priority) | Deduplicate by `regression:<originId>:<detectedAtBucket>` (once per distinct regression alert). |
| **Passive: New SkillOpt Staged Proposal** (Weekly Automation or `/skillopt-review`) | Immediate → `P1 warning` | **YES** (low noise) | Deduplicate by `proposal:<runId>/<proposalId>` (persisted watermark so restart never re-notifies). |
| **Manual Click: `tar-status` when panel closed (300ms no-ACK)** | 15s `accent` guide | **YES** (1 short guide) | Never fires when panel is already open and ACKs within 300ms. |
| **Manual Command Palette**: `team-router.reloadCatalog`, `team-router.syncSkills`, `team-router.runSkilloptHarvest` | Immediate refresh | **YES** (1 concise summary) | Compensates for Orca discarding command palette return values. |
| **Activation Auto-Sync (healthy / conflict)** | Immediate (`P4` or `P2`) | **NO** | Never spam desktop notifications on Orca startup; conflicts surface honestly via `P2` status bar + panel banner. |
| **Panel Quick Dispatch / Confirm Dispatch** | Refresh (`P3` if active) | **NO** (panel inline toast + focus) | Desktop focus (`terminal.focus` / `--focus`) + panel toast already gives direct visual confirmation; only notify on async failure if panel closed. |
| **Routine `workspace.changed` / `agent.status.changed` healthy updates** | Throttled update | **NO** | Zero notification noise. |

---

### 4. Downstream Interface Contracts Handed Off to `#77` (SkillLens & SkillOpt)

1. **Reusable `SkillProjectionService` Contract**:
   - `syncBundledSkills({ trigger: 'activate' | 'manual', overwriteConflicts?: boolean }) -> SkillSyncReport`
   - `projectSkillToInstalledAgents(skillName, { reason: 'bundled' | 'skillopt-overlay' | 'incubation', installedAgents? }) -> SingleSkillProjectionReport`
   - `removeSkillProjection(skillName, { backupRoot, onlyManagedSymlinks: true }) -> SkillRemoveReport`
   - `inspectSkillProjections({ installedAgents? }) -> SkillProjectionHealthSnapshot`
   - `#77` MUST invoke `projectSkillToInstalledAgents` whenever SkillOpt adopts a new global **Skill Overlay** or incubates a new global skill in `~/.agents/skills/<name>`, so `claude` and `antigravity` discover it immediately without manual symlinking.
2. **Zero-Pollution Overlay & Cross-Plugin Ownership Contract**:
   - SkillOpt provenance (`origin.json`) MUST reside exclusively under `<dataDir>/skillopt/origins/<runId>/<proposalId>/origin.json` and backups under `<dataDir>/skillopt/backups/<runId>/<proposalId>/`. **Never** write `.tar-origin.json` inside `~/.agents/skills/<name>/`.
   - `#77` migration tooling MUST detect legacy `.tar-origin.json` files inside `~/.agents/skills/<name>/` and relocate them into `<dataDir>/skillopt/origins/` to restore `mattpocock-deck` `hashTree` cleanliness.
   - Before adopting any Skill Overlay, `#77` MUST run: (a) 11 `ORCA_RESERVED_SKILL_NAMES` hard reject; (b) `.matt-deck-skills.json` read-only ownership check — **Amended by [ADR-0005](./0005-skilllens-skillopt-orca-native-fusion.md) (`#77` `Q1=B`)**: global `~/.agents/skills/` writes are restricted strictly to `.tar-skills.json`-owned skills (with `evolved` marking), `.matt-deck-skills.json` skills are strictly read-only (`patch` export only, never mutated globally), symlink/`Managed Symlink` traversal is unconditionally forbidden, and unmanaged user skills default to `patch` or workspace-scoped real-dir overlays unless explicitly opted into `.tar-skills.json` management in Panel.
3. **Status Bar & Notification Feed Contract**:
   - `#77` exposes a read-only `SkillOptAttentionSnapshot`:
     ```ts
     type SkillOptAttentionSnapshot = {
       regressionCount: number
       stagedProposalCount: number
       driftCount: number
       activeRegressionKeys: string[]
       stagedProposalIds: string[]
     }
     ```
   - `tar-status` consumes this snapshot for `P0`/`P1`, routes clicks to `view: 'skillopt'` with `filter: 'regressions' | 'staged' | 'drift'`, and feeds `activeRegressionKeys` / `stagedProposalIds` into the shared notification deduplicator.

---

## Considered Options

1. **Q1 Option A (Explicit 1-click skill sync only, read-only on activate)**:
   - *Rejected*: While matching `mattpocock-deck`'s manual sync discipline, `team-agent-router` bundles only 3 small core skills and its #1 pain point is "installed plugin feels dead out of the box". Auto-projecting on `activate()` with strict conflict-skipping, reserved-name guards, and atomic backup of unmodified `/team-on` & `/team-off` delivers true zero-friction discovery without risking user modifications or sibling plugin integrity.
2. **Q2 Option A (2 slash skills + read-only copyable snippet) & Option C (no Explicit Rule Opt-in)**:
   - *Rejected*: Many daily tasks only need one specialist persona without full multi-task Orchestration Run ceremony (`/team-role` fills this exact gap cleanly), and power users who want natural freeform chat awareness benefit from a 1-click idempotent `AGENTS.md` opt-in/remove button rather than manual copy-pasting — while keeping it strictly user-triggered preserves zero unsolicited repository edits.
3. **Q3 Option B (Two status bar items `tar-runs` + `tar-skillopt`) & Option C (Shell out to `orca plugin open` on click)**:
   - *Rejected*: Two status bar items crowd Orca's narrow bottom bar alongside `mattpocock-deck`'s 2 items; invoking `orca plugin open` violates Orca's `host-admin` boundary and `mm-zcx/Orca-plugin`'s static audit redlines. A single prioritized `tar-status` item with the proven 15s Navigation Intent + 300ms ACK handshake is compact, honest, and fully compliant with Host API `1.10`.

---

## Consequences

### Positive
- **Zero-click discoverability across all installed agents**: Users installing or upgrading `team-agent-router` immediately get `/team-router`, `/team-role`, and `/skillopt-review` projected across Claude, Antigravity, DSH, Codex, and Gemini (with clear guidance for Hermes), eliminating the primary "feels inactive" cliff.
- **Crisp, honest daily mental model**: Every entry point maps 1:1 to a real, working mechanism — slash skills for in-conversation orchestration/role help, Panel Quick/Confirm Dispatch for standalone sessions, explicit `AGENTS.md` opt-in for freeform chat awareness, and a single truthful `tar-status` indicator.
- **Safe coexistence with `mattpocock-deck` and Orca**: Disjoint manifests (`.tar-skills.json`), disjoint backup roots (`.tar-skill-backups/`), zero sidecar files inside skill trees, 11 reserved name guards, and disjoint status bar IDs (`tar-status`) make dual-plugin operation conflict-free.

### Trade-offs & Mitigations
- **Activation writes to `~/.agents/skills/` and agent symlink dirs**: Runs automatically on `activate()`.
  - *Mitigation*: Strictly fail-closed on conflicts, unmanaged symlinks, reserved names, and `.matt-deck-skills.json`-owned skills; atomic rename backups (`0o700`, `EXDEV`-safe) for any migrated real directory or retired `/team-on`/`/team-off`; full transparency and manual re-sync in Panel.
- **Breaking removal of `Team: ON/OFF`, `/team-on`, `/team-off`, and `agent.prompt.before`**:
  - *Mitigation*: Explicitly authorized by `#71` & `#74`; unmodified `/team-on` and `/team-off` are backed up cleanly during upgrade rather than deleted blindly.
