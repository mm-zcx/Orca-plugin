# ADR-0002: Refocus `team-agent-router` as a Thin Enhancement Layer over Orca Native Orchestration

- **Status**: Accepted (amended by [剥离 SkillLens / SkillOpt 后的 TAR v0.5 边界、数据留存与架构瘦身裁决](https://github.com/mm-zcx/Orca-plugin/issues/93): Pillar 4 SkillLens/SkillOpt extracted out of `team-agent-router` in v0.5 for a future standalone plugin)
- **Date**: 2026-12-19
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [第一性原理定位与核心模块重组裁决](https://github.com/mm-zcx/Orca-plugin/issues/74)
- **Parent Map**: [Team Agent Router × Orca 深度融合优化规划地图](https://github.com/mm-zcx/Orca-plugin/issues/71)
- **Supporting Primary Research**:
  - [实测 Orca 1.4.314 原生编排、Agent 会话控制、技能与观测数据边界](https://github.com/mm-zcx/Orca-plugin/issues/72)（`research/orca-1.4.314-orchestration-and-observability`）
  - [盘点 Team Agent Router 现存六大模块与 Orca 原生能力重叠及断层矩阵](https://github.com/mm-zcx/Orca-plugin/issues/73)（`research/team-agent-router-v0.3-audit-and-gaps`）
  - [实测 Orca 1.4.308 原生能力、权限矩阵与 Hooks 真实语义](https://github.com/mm-zcx/Orca-plugin/issues/4)（`docs/research/orca-1.4.308-capabilities-and-hooks.md`）

---

## Context

`plugins/team-agent-router` v0.3.0 (47 files, 20,330 lines; 16,790 production lines) was ported into Orca from a pre-Orca multi-agent router design. Primary source audits across Orca 1.4.314 (`#72`, `#4`) and the v0.3.0 codebase (`#73`) exposed why everyday use feels broken ("开启团队模式像没开" and "与 Orca 原生编排两张皮"):

1. **Unbypassable Coordinator Chat Identity Wall (`session_caller_chat_not_declarable`)**: Orca 1.4.314's backend (`Jfn`) forbids any external process — including a plugin's MCP-to-Worker IPC process — from invoking `orca orchestration worker-start --from orca_session_id:<chat>` on behalf of a **Coordinator Chat**. Omitting `--from` either fails (`no_active_sender_terminal`) or silently hijacks an unrelated terminal as the Run Coordinator, causing `worker_done` wakeups to miss the real Coordinator Chat and triggering `consumer_fenced` on follow-up `send` calls. Meanwhile, v0.3.0's `dispatchMember` defaulted to `supervised: false`, spawning unmanaged terminals whose outputs never returned to the coordinator.
2. **Phantom "Team Mode" Gate & Cross-Plugin Misfires**: Orca's `agent.prompt.before` hook strictly requires `inputSource === 'programmatic'` and never intercepts human typing in Chat or Terminal. Toggling `Team: ON` in the status bar or panel had zero effect on daily manual conversations, while its `MENTION_RE` (`@a/b`) misfired on `@owner/repo` and `@types/node` references in programmatic dispatches from sibling plugins such as `mattpocock-deck`.
3. **Dead Paths & Silent Contract Mismatches**:
   - `prompt-registry.js` misread `loadConfig` / `mergeConfigPatch` return shapes, preventing imported prompt sources from persisting to `config.json`.
   - `router-service.js` passed flat fields instead of a `selection` object into `rules.js`, making `rules/runbooks.json` (`rule-table` / `fixed-default`) a 100% dead path.
   - `panel.tsx` bound the global switch to `defaultEnabled` while writes mutated `sessions.global`, causing the switch to snap back to OFF.
   - `tar_skillopt_apply` required an in-memory `approvalToken` that `panel.tsx` never issued (0 call sites), while `skillopt-review/SKILL.md` explicitly forbade LLMs from calling the tool.
4. **Starved & Disconnected SkillLens / SkillOpt Loop**: `agent.tool.after` filtered strictly to `tar_*` tools with no `output`/`error`, `skillName` was emitted in 0 places, `agent.listSessions` was discarded after reading `.length`, and `harvester.js` passed mismatched schema fields (`conversationId`/`lastEventAtMs`/`activations`) into `diagnostics.js` (`sessionId`/`lastActivityMs`/`targetObservations`), leaving the 1,208-line diagnostic engine returning empty `buckets: []`. Additionally, Tier A/B overlay writes could place `.tar-origin.json` inside `~/.agents/skills/<name>/` or overwrite via Managed Symlinks, breaking `mattpocock-deck`'s `hashTree` verification and lacking guards for Orca's 11 reserved built-in skill names.

Under the locked constraints of `#71` (local desktop Orca 1.4.314 priority, SkillLens/SkillOpt retained and deepened as core, breaking v0.4.0/v1.0.0 structural refactor allowed with smooth migration of imported prompt packs and core config, single-plugin focus on `team-agent-router` without modifying `mattpocock-deck`), we make a clean first-principles architectural reset.

---

## Decision

### 1. Product Unique Irreplaceable Value Boundary

`team-agent-router` is positioned strictly as the **Team Advisor (编排顾问层)** and **Skill Evolution Layer** on top of Orca's native orchestration runtime.

**What `team-agent-router` owns exclusively (4 Irreplaceable Pillars)**:
1. **Layered Role Roster & CJK Retrieval (`Role Roster`)**: L0 built-in fallback roles + L1 user-imported packs (`link`/`snapshot`) + L2 global overrides + L3 workspace overrides (`.tar/prompts/`), searchable via BM25F + CJK bigram indexing.
2. **Dynamic 3-Track Routing & Live Capability Probe (`Routing Track`)**: Mapping Role Personas and task divisions (`deep` / `balanced` / `execution`) to live, validated Orca `(agent, model, effort, Workspace Isolation)` tuples via `orca agent installed` / `orca agent models`, enforcing Orca 1.4.314 Surface asymmetries (`--effort` requires `--model`, `dsh` Chat-only model/effort, Claude `ultracode` Chat-only exclusion on `worker-start`).
3. **Pre-Dispatch Static Safety & Context Enrichment**:
   - **Write Conflict Matrix** across planned tasks (`high`/`medium` target-path overlap → recommending child worktree isolation or sequential `--deps`);
   - **Readonly Workspace Manifest** (`.gitignore`-aware, symlink-safe, bounded file summary for read-only roles);
   - **Role Brief** & ready-to-run `orca orchestration` command / spec-file compilation.
4. **SkillLens + SkillOpt Continuous Evolution Loop**: $0-LLM-cost observation harvesting over Orca-native telemetry (`worker-read`, `agent.status.changed`, broadened `agent.tool.after`, `agent.listSessions`), P0–P3 triage, 3-gate bounded revision + AB/BA double-blind judge, human-approved **Skill Overlay** adoption with **Canonical Skill Root + Skill Projection** compatibility, post-adopt regression watching, and lossless rollback.

**What `team-agent-router` MUST NEVER DO (Handed Over to Orca Native / Sibling Plugins)**:
- **No Orchestration Run execution or proxy dispatch**: Never spawn, own, track, or proxy supervised **Workers** (`run-create`, `task-create`, `worker-start`, `send`, `ask`/`reply`, `gate-create`, `worker_done` settlement) from the plugin worker/MCP process. The **Coordinator Chat** (or Coordinator Terminal) invokes `orca orchestration` directly under its own authentic Orca identity.
- **No runtime task-graph scheduler or volatile dispatch ledger**: Do not maintain a parallel in-memory `dispatches[]` runtime table or DAG executor competing with Orca's native `Orchestration Run` (`task-list` / `worker-list`).
- **No prompt-rewriting interception (`agent.prompt.before`) or fake "Team Mode ON/OFF" state**: Never rewrite prompts behind the user's back or claim a toggle intercepts manual typing.
- **No duplicate host capability**: Never build custom Git worktree lifecycle managers, terminal multiplexers, full-text search indexers, automation schedulers, or issue-tracker / ticket-deck views (owned by Orca native and `mattpocock-deck`), and never read Orca's internal private SQLite databases (`profile-state.db`, `agent-model-catalog.db`).

---

### 2. Six-Module Keep / Integrate / Refine / Cut Verdict Matrix

| # | Module (v0.3.0 Scope) | Verdict | Concrete Action & Target Boundary |
| --- | --- | --- | --- |
| **①** | **Role Roster & Prompt Registry** (`prompt-registry.js`, `catalog.js`, `roster-index.js`, `prompts/default/`) | **留 + 修 (Keep & Fix)** | Retain as Pillar 1. Fix `persistSourcesToConfig` contract mismatch with `config.js`; guarantee migration merges `prompts/registry.json` and `config.json`. Keep L0–L3 layering, Zip-Slip protection, and CJK BM25F index. |
| **②** | **3-Track Routing & Model Probe** (`routing.js`, `orca-catalog.js`, `config.js`, `rules.js`, `rules/runbooks.json`) | **留 + 改 + 砍 (Keep Core / Cut Rules)** | Retain `routing.js`, `orca-catalog.js`, and `config.js` as Pillar 2. **Cut** `rules.js`, `rules/runbooks.json`, and `config.selection` (`self-judge`/`rule-table`/`fixed-default`) completely — role selection belongs to the Coordinator LLM + `tar_catalog_search`. Upgrade model probe & routing to model `chatEfforts` / `dsh` Chat-only constraints explicitly so `worker-start` (which has no `--surface`) never receives invalid CLI efforts. Unify `workspaceMode`/`worktreeMode`/`dispatchMode`/`workspaceStrategy` into **Workspace Isolation**. |
| **③** | **DAG Planner, Write Conflict Matrix & Readonly Manifest** (`dag-planner.js`, `brief-builder.js`, `workspace-manifest.js`) | **融 + 改 (Integrate & Refocus)** | Retain **Write Conflict Matrix**, cycle/dangling-dep pre-check, and **Readonly Workspace Manifest** as Pillar 3. Demote `dag-planner.js` from an independent DAG runner into an **Orchestration Run compiler** that maps task graphs onto `orca orchestration task-create --deps` + `worker-start --spec-file` + `--worktree current\|new-child`. Rewrite `brief-builder.js` to emit clean **Role Briefs** using `GLOSSARY.md` terms and native `orca orchestration` hints (removing `领队`/`tar_dispatch` legacy copy). |
| **④** | **Dispatch Executor, Team Mode Gate & 9 MCP Tools** (`orca-dispatcher.js`, `prompt-gate.js`, `session-store.js`, `mcp-server.mjs`, `worker.ts`, `skills/`) | **大砍 + 重构 (Major Cut & Refocus)** | **Cut** `prompt-gate.js`, `session-store.js`, `agent.prompt.before` hook, `/team-on`, `/team-off`, MCP `tar_session_mode`, MCP `tar_dispatch`, MCP `tar_skillopt_apply`, and `approvalToken` bridge. **Retain & slim** a lightweight internal Panel-only `Quick Dispatch` path (launching a single standalone role session via `agent.launch` / `workspace.create` + `terminal.focus`, clearly distinct from an Orchestration Run). **Converge MCP from 9 tools to 6** (see §3). Move remaining bundled skills (`/team-router`, `/skillopt-review`) onto **Canonical Skill Root + Skill Projection** (detailed in `#75`). |
| **⑤** | **SkillLens & SkillOpt Evolution Loop** (`skilllens/diagnostics.js`, `skillopt/{harvester,gate-evaluator,proposal-store,overlay-manager,noise-filter,automation-template}.js`, `tar-log.js`) | **核心保留并深化 (Core Keep & Deepen)** | Retain as Pillar 4 and anchor `#77`: (a) fix `harvester.js` ↔ `diagnostics.js` schema disconnect & purge obsolete Antigravity event names; (b) upgrade $0 ingestion to 3-layer Orca-native telemetry (`worker-read` + `agent.status.changed` + broadened `agent.tool.after` + `agent.listSessions` tokens); (c) align **Skill Overlay** with **Canonical Skill Root + Skill Projection**, storing all provenance in plugin `dataDir/skillopt/origins/` (zero `.tar-origin.json` inside `~/.agents/skills/<name>/`), guarding all 11 Orca reserved skill names, and adding Antigravity `~/.gemini/config/skills` to Tier B; (d) keep `adopt`/`rollback` strictly Panel-triggered human RPCs and surface pending proposals, P1 regressions, and Orca Automations directly in UI + notifications. |
| **⑥** | **Right Panel, Status Bar & Permissions** (`panel.tsx`, `orca-plugin.json`) | **方向锚定 (Re-anchor Scope)** | Re-anchor panel as a clean **Roster, 3-Track Config, Quick Dispatch & SkillOpt Approval Workbench** (no competing Orchestration Run runtime clone; click-to-focus via `workspace:write`). Re-anchor status bar from deceptive `Team: ON/OFF` to an honest low-noise **Health & Attention Indicator** paired with `notifications.show` / `statusBar.update` feedback. Final UI mode (`components` vs `html`) and exact minimal capabilities are recalculated after `#75`/`#76`/`#77`, with direction locked: add `workspace:write` for focus/open, retain `history:read` & `automation:read` **only** because `#77` actively consumes them, keep `terminal:read`/`secrets:own`/`appearance:write` excluded. |

---

### 3. MCP Tool Surface Consolidation (9 → 6 Tools)

| v0.3.0 MCP Tool | Verdict | Target Role & Boundary |
| --- | --- | --- |
| `tar_catalog_search` | **留 (Keep)** | Read-only CJK BM25F role discovery returning Role Persona metadata + recommended `(agent, model, effort, Workspace Isolation)`. |
| `tar_resolve_member` | **留 + 改 (Keep & Evolve)** | Primary **Team Advisor** planner (single role or batch `tasks[1..20]`): resolves 3-track routing (Surface-safe), **Write Conflict Matrix**, **Readonly Workspace Manifest**, **Role Brief**, and ready-to-run `orca orchestration` spec/command hints. (`#76` finalizes exact schema & whether to keep name `tar_resolve_member` or rename to `tar_plan_team`.) |
| `tar_prompt_manage` | **留 + 修 (Keep & Fix)** | Manage L1/L2/L3 prompt packs & overrides (`import`, `list`, `enable`/`disable`, `remove`, `reload`, `read_persona`, `export_override`) with `persistSourcesToConfig` fixed. |
| `tar_config` | **留 + 改 (Keep & Refine)** | Read/update 3-track routing (`deep`/`balanced`/`execution`), division/role overrides, live `discover` (`installed` + `models` + `efforts`/`chatEfforts`), and `auto_recommend`. Drop `config.selection` fields. |
| `tar_status` | **改 (Refocus)** | Read-only health & context snapshot backed by Orca-native state (active Orchestration Runs / agents, Role Roster count, SkillOpt pending proposals & P1 regressions) — dropping volatile in-memory `dispatches[]` and dead Antigravity counters. |
| `tar_skillopt` | **留 + 融 (Keep & Absorb `check_drift`)** | $0 `harvest` (upgraded multi-source Orca telemetry), `list`/`get`, `stage_proposal`, `reject`, `automation_template`, plus read-only **`check_drift`** folded in from removed `tar_skillopt_apply`. |
| `tar_dispatch` | **砍 (Remove)** | Eliminated from MCP due to `session_caller_chat_not_declarable` and "two skins" root cause. Orchestrated execution is invoked directly by Coordinator Chat/Terminal via `orca orchestration`; human single-click launch moves to Panel-only `Quick Dispatch` RPC. |
| `tar_session_mode` | **砍 (Remove)** | Eliminated along with retired "Team Mode ON/OFF", `prompt-gate.js`, `session-store.js`, and `agent.prompt.before` rewriting. |
| `tar_skillopt_apply` | **砍 / 融 (Remove Write Surface)** | Removed from MCP completely (together with `approvalToken`). `check_drift` folds into `tar_skillopt`; `adopt` and `rollback` become **Panel-only human RPCs**, physically isolating LLMs from disk writes to skill/prompt files. |

---

### 4. Terminology Alignment & Retired Misnomers

Root `GLOSSARY.md` is updated inline (single-context layout) to unify `team-agent-router` vocabulary with Orca native and `mattpocock-deck`:

- **Adopted Canonical Host/Deck Terms**: **Coordinator Chat**, **Orchestration Run**, **Worker**, **Decision Gate**, **Surface** (`Chat Session` / `Terminal Session`), **Quick Dispatch**, **Canonical Skill Root**, **Managed Symlink**, **Skill Projection**.
- **Added Canonical Router/Evolution Terms**: **Team Advisor**, **Role Roster**, **Role Persona**, **Routing Track**, **Workspace Isolation**, **Write Conflict Matrix**, **Readonly Workspace Manifest**, **Role Brief**, **SkillLens**, **SkillOpt**, **Skill Overlay**.
- **Retired / Banned Legacy Terms**: `领队` / `lead`, `团队模式` / `Team Mode`, `受监管派发` / `supervised dispatch`, `动态 DAG` (as a standalone runtime), `成员进程` / `subagent`, and the four conflicting field aliases `workspaceMode` / `worktreeMode` / `dispatchMode` / `workspaceStrategy`.

---

## Alternatives Considered

1. **Keep `tar_dispatch` as an explicit "unsupervised standalone launch only" MCP tool (Q1 Option B)**:
   - *Rejected*: Even with prompt warnings, LLMs coordinating multi-step work reliably fall back to calling a visible `tar_dispatch` tool instead of `orca orchestration worker-start`, re-creating unmanaged orphan sessions with no `worker_done` return path. Removing `tar_dispatch` enforces the boundary structurally.
2. **Downgrade Team Mode (`tar_session_mode` + `agent.prompt.before`) to "programmatic dispatches only" (Q2 Option B)**:
   - *Rejected*: Still cannot intercept human Chat/Terminal input, still risks stacking system headers with `mattpocock-deck` in the hook chain, and perpetuates a misleading mental model. Explicit skill projection + Quick Dispatch + optional Explicit Rule Opt-in (`#75`) is honest and works identically across Chat and Terminal.
3. **Keep `tar_skillopt_apply` MCP tool and build a 120s `approvalToken` copy button in the Panel (Q3 Option B)**:
   - *Rejected*: Forces users to click "copy token" in the panel, switch back to chat, and paste it so an LLM can write files — when clicking "Adopt" directly in the panel is both one click shorter and provides hard physical isolation against prompt-injected LLM writes.
4. **Fix and retain `rules.js` + `rules/runbooks.json` keyword role selection (Q4 Option A)**:
   - *Rejected*: In an Orca Coordinator Chat workflow, an LLM searching `tar_catalog_search` (CJK BM25F) outperforms static keyword regexes; the module was 100% dead in v0.3.0 with zero user demand. Removing it trims ~420 lines and eliminates a confusing 3-mode `selection` config surface.

---

## Consequences

### Positive
- **Eliminates both root pains structurally**: Removing `tar_dispatch` ends the Coordinator Chat identity cliff (`session_caller_chat_not_declarable`) and "two skins" split; retiring `Team Mode` + `agent.prompt.before` ends the "toggle ON does nothing" illusion and `@owner/repo` cross-plugin misfires.
- **Hardens SkillOpt security while cutting dead code**: Physical MCP/Panel separation removes the unused `approvalToken` machinery while making LLM unauthorized file modification impossible by construction.
- **Unlocks real SkillLens diagnostics**: Anchoring `#77` on `worker-read`, `agent.status.changed`, broadened `agent.tool.after`, `agent.listSessions`, and fixed `diagnostics.js` turns 4,865 lines of starved code into a genuine closed-loop evolution engine.
- **Single shared vocabulary across `mm-zcx/Orca-plugin`**: Eliminates naming friction between `mattpocock-deck` and `team-agent-router`.

### Negative & Mitigations
- **Breaking MCP & Skill Contract (requires v0.4.0 / v1.0.0 bump)**: Existing prompts or custom automations referencing `tar_dispatch`, `tar_session_mode`, `tar_skillopt_apply`, `/team-on`, or `/team-off` will break.
  - *Mitigation*: Explicitly permitted by `#71`. Migration tooling must detect existing `team-agent-router:skillopt-weekly:*` Orca Automations and prompt users to refresh their prompt templates, and uninstall/deprecate obsolete `/team-on` & `/team-off` projected skills cleanly.
- **Data Migration Complexity from v0.3.0 Bugs**: Because `persistSourcesToConfig` was broken in v0.3.0, user imported prompt sources may exist only in `prompts/registry.json` and not `config.json`, while legacy `.tar-origin.json` sidecars may reside inside `~/.agents/skills/<name>/`.
  - *Mitigation*: Migration spec MUST union `prompts/registry.json` + `config.json` as P0 source of truth, preserve `prompts/packs/`, `prompts/overrides/`, `<ws>/.tar/prompts/`, and active `skillopt/origins/` + `skillopt/backups/`, and migrate any legacy `.tar-origin.json` sidecars out of `~/.agents/skills/<name>/` into `dataDir/skillopt/origins/`.

---

## Downstream Hard Constraints (Wave 2 & Wave 3)

- **For `#75`（触发入口、技能投影与日常心智流设计）**:
  - Do NOT resurrect `Team: ON/OFF`, `agent.prompt.before` rewriting, `session-store.js`, `/team-on`, or `/team-off`.
  - Adopt `Canonical Skill Root` (`~/.agents/skills/`) + 4-class `Skill Projection` (`Managed Symlink` for `claude`/`antigravity`, `reads-canonical` for `dsh`/`codex`/`gemini`, `manual-config` for `hermes`) for bundled skills (`/team-router`, `/skillopt-review`) using isolated plugin manifest/backup paths (`~/.agents/.tar-skill-backups/`) and guarding all 11 `ORCA_RESERVED_SKILL_NAMES`.
  - Redefine the status bar as an honest, low-noise health/attention indicator paired with explicit `statusBar.update` / `notifications.show` feedback.
- **For `#76`（与 Orca 原生 Orchestration Run 的协作契约设计）**:
  - MCP is strictly **Pure Advisor** (no `tar_dispatch`); all supervised `run-create` / `task-create` / `worker-start` / `send` / `reply` / `gate-*` calls are executed directly by the **Coordinator Chat / Terminal**.
  - Design the exact planning output contract of `tar_resolve_member` (or renamed `tar_plan_team`), including spec-file handoff, `--deps` + Write Conflict Matrix mapping, Surface-safe `(agent, model, effort, Workspace Isolation)` validation (`dsh` Chat-only, Claude `ultracode` exclusion on `worker-start`), Panel-only `Quick Dispatch` + `terminal.focus` flow, and explicit SSH / paired-server degradation rules.
- **For `#77`（SkillLens 与 SkillOpt 进化闭环的 Orca 原生深度融合设计）**:
  - `adopt` / `rollback` are strictly Panel-only human RPCs (no `tar_skillopt_apply`, no `approvalToken`); `check_drift` lives in `tar_skillopt`.
  - Build the 3-layer $0 Orca-native telemetry pipeline (`worker-read` + `agent.status.changed` + broadened `agent.tool.after` + `agent.listSessions` tokens; never touch Orca private SQLite `.db`) and close the `harvester.js` ↔ `diagnostics.js` schema gap.
  - Store all **Skill Overlay** provenance inside `dataDir/skillopt/origins/` (never drop `.tar-origin.json` into `~/.agents/skills/<name>/`), guard 11 Orca reserved skill names, support Antigravity `~/.gemini/config/skills` in Tier B, and trigger **Skill Projection** on new global overlays/incubations.
