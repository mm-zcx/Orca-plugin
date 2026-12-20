# ADR-0008: Unified Plugin Identity (`Orca FlowDeck`), Single-Switch Modularity, Single-Head Configuration, and Zero-Loss Dual-Plugin Migration

- **Status**: Accepted
- **Date**: 2026-12-20
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [新插件身份命名、模块独立开关、单头配置与双旧插件零损迁移契约](https://github.com/mm-zcx/Orca-plugin/issues/107)
- **Parent Map**: [Orca 统一插件合并与编排并发降本规划地图](https://github.com/mm-zcx/Orca-plugin/issues/105)
- **Prerequisite Research & Preceding ADRs**:
  - [实测 Orca 1.4.315 原生编排兼容面、双 CLI 重叠清单与合并 Token 基线](https://github.com/mm-zcx/Orca-plugin/issues/110)（`research/orca-1.4.315-compat-and-token-baseline:docs/research/orca-1.4.315-compat-and-token-baseline.md`）
  - [Orca 1.4.308 能力与 Hook 实测笔记](../research/orca-1.4.308-capabilities-and-hooks.md) & [Orca 共享技能模式调研](../research/agent-skills/orca-shared-skills.md)
  - ADR-0001（脱离 DSH 上游，Orca 原生插件独立化）、ADR-0002（`Team Advisor` 薄增强层定位）、ADR-0003（触发与技能投影）、ADR-0004（Path A/B 双执行面与 `Q3=B`/`Q4=B` 边界）、ADR-0006（`config.json` v5 三层备用链、并发溢出分流与双粒度冷却）、ADR-0007（双执行面故障转移契约）
  - 既有基线规格：[orca-mattpocock-deck-v0.3.md](../specs/orca-mattpocock-deck-v0.3.md)、[team-agent-router-v0.5-failover-and-slimming.md](../specs/team-agent-router-v0.5-failover-and-slimming.md)
- **Maintainer Sign-off**: `Q1=A / Q2=C / Q3=A / Q4=A / Q5=A`（2026-12-20）
- **Downstream Consumers**: `#111`（单一 Orca 编排兼容层与需求驱动自动分配）、`#108`（窄侧栏合并信息架构原型）、`#109`（MCP 工具面收敛与最小上下文 Token 预算）、`#106`（统一插件实施规格与零冲突实施切片）

---

## Context

`mm-zcx/Orca-plugin` currently ships two separate Orca plugins built by the same maintainer:

1. **`mattpocock-deck` (`v0.3.0`)**: Engineering workbench providing 4-backend issue tracking, Map V2 planning, 27 bilingual skills, Chat-first Quick/Confirm Dispatch, Ticket Worktree + native Reference/Checks linkage, live WorkRoute, Orca native orchestration console, and an 11-tool MCP server (`8` capabilities, `4` events, `1` observe-only hook `agent.tool.after`).
2. **`team-agent-router` (`v0.5.0`)**: Thin routing and failover enhancement layer built specifically to solve concurrency resilience, token savings, and speed for `mattpocock-deck`, providing 3-track routing, 3-layer 4-hop Fallback Chains, cross-workspace Concurrency Spillover, dual-granularity Agent Cooldown, Write Conflict Matrix, Readonly Workspace Manifest, layered Role Roster, and a 5-tool MCP server (`5` capabilities, `2` events, `0` hooks).

Primary-source verification against Orca `1.4.315` (`#110`) surfaced four structural costs of keeping the two plugins split:

1. **Duplicate CLI Adaptation & Token Tax**: Both plugins duplicate ~4,000 lines of `orca` CLI wrappers with complementary defects, inject 16 persistent MCP tool schemas (`22,300 chars` / `~6,378–8,028 tok` per turn) plus 29 skill listings, and force Coordinator Chats through 2–3 extra LLM↔MCP round-trips (`34,879 chars` / `~9.9k tok` for a 5-ticket Map) that drop by **~86%** (`4,992 chars` / `~1.4k tok`, `0` routing MCP round-trips) when unified under Worker deterministic pre-computation.
2. **Split-Brain Configuration**: `mattpocock-deck` stores `defaultAgent` / `defaultModel` / `defaultEffort` / `launchSurface` / `defaultDeliveryMode` in `orca.settings` (plus `ui-prefs.json` workspace overrides), while `team-agent-router` stores `defaultWorkspaceIsolation` in its own `orca.settings` and 3-track/fallback/concurrency policies in `<dataDir>/config.json`. Users editing one setting cannot predict which layer wins.
3. **Host Settings Isolation on Brand-New Plugin ID**: Orca Host API `1.10` (`settings:own`) strictly isolates `orca.settings` per plugin key. A brand-new unified plugin ID cannot cross-read legacy `mattpocock-deck` or `team-agent-router` `orca.settings`, so migration must rely on filesystem pointer discovery (`~/.orca/{mattpocock-deck,team-agent-router}/data-dir.json`) and local state files.
4. **Zero-Increment Permission & Native Orchestration Red Lines**: `team-agent-router`'s 5 capabilities / 2 events / 0 hooks are a strict subset of `mattpocock-deck`'s 8 capabilities / 4 events / 1 observe-only hook (`agent.tool.after`). Merging must hold `<= 8` capabilities and `<= 1` observe-only hook, keep `engines.orca >= 1.4.314`, and treat Orca native `orchestration` compatibility as the supreme architectural constraint (no `--from` spoofing, no custom scheduler, zero WSL wakeup).

---

## Decision Summary (Maintainer Sign-off)

| ID | Topic | Ruling | Binding Contract |
| --- | --- | :---: | --- |
| **Q1** | New plugin identity, repo layout, data dir, MCP server & status bar | **A** | **`Orca FlowDeck`** (panel title `FlowDeck`), plugin ID **`flowdeck`**, catalog ID **`mm-zcx.flowdeck`**, command prefix `flowdeck.*`, MCP server **`flowdeck`**; dual repo layout `packages/flowdeck/` + `plugins/flowdeck/`; data dir `~/.orca/flowdeck/` (`ORCA_FLOWDECK_DATA_DIR` / `ORCA_FLOWDECK_REAL_HOME`); unified skill manifest `~/.agents/skills/.flowdeck-skills.json`; `AGENTS.md` marker `<!-- flowdeck:rules:start v1 -->`; 2 right-aligned status bar items (`flowdeck-work` + `flowdeck-env`); `<= 8` capabilities / `1` observe-only hook `agent.tool.after`. |
| **Q2** | Modular switch granularity & initial default | **C** | **Single master boolean switch `modules.smartRouting`** (default **`true`**) governing both routing/concurrency/failover and Role Roster together. When `true` with unconfigured fallbacks/caps/custom packs, operates silently with zero friction; when `false`, disables routing/failover/concurrency/cooldown/Role Roster UI and probes completely, degrading cleanly to pure ticket & skill workflow. |
| **Q3** | Single-head configuration & precedence hierarchy | **A** | Slim `orca.settings` to **4 host-infrastructure keys** (`dataDir`, `notificationsEnabled`, `dispatchAutoFocus`, `deliveryAutoEnter`). Make **`<dataDir>/config.json`** (`version: 1`) the single source of truth for `modules`, global `dispatch` defaults, `routing` (3 tracks, 3-layer 4-hop Fallback Chain, `agentPolicies`, `concurrency`), and `prompts`, paired with workspace overrides in `ui-prefs.json`. Enforce one deterministic 5-level resolution precedence. |
| **Q4** | Zero-loss dual-plugin migration & local coexistence anti-collision | **A** | First-activate **read-only copy idempotent migration** via `data-dir.json` pointers (never mutates/deletes legacy directories; anchored by `migration-state.json`); read-only merge of `.matt-deck-skills.json` (Object) + `.tar-skills.json` (Array) into `.flowdeck-skills.json`; one-click cleanup/migration of legacy `team-agent-router:rules:*` `AGENTS.md` markers; **non-blocking coexistence warning banner** when legacy plugins remain active locally (with copyable uninstall commands and guarded skill sync). |
| **Q5** | `orca-catalog.json` retirement cadence for legacy plugins | **A** | Add `mm-zcx.flowdeck` as primary recommended entry; keep `mm-zcx.mattpocock-deck` and `mm-zcx.team-agent-router` entries intact with `[Deprecated — 已合并至 Orca FlowDeck (mm-zcx.flowdeck)]` prepended to `description`, freezing new features until after one stable release cycle before evaluating archival. |

---

## 1. Unified Plugin Identity, Packaging, Permissions & Status Bar (`Q1=A`)

### 1.1 Canonical Identifiers & Surface Contracts

All source code, manifests, scripts, tests, and user-facing documentation for the unified plugin MUST use these exact identifiers:

| Dimension | Canonical Value | Notes / Constraints |
| --- | --- | --- |
| **Display Name** | `Orca FlowDeck` | Shown in Orca plugin catalog, Settings, and notifications |
| **Panel Title** | `FlowDeck` | Short label fitting Orca's narrow sidebar header |
| **Plugin ID** | `flowdeck` | `orca-plugin.json` `id` |
| **Catalog ID** | `mm-zcx.flowdeck` | `orca-catalog.json` `plugins[].id` |
| **Minimum Host** | `>=1.4.314` | `engines.orca`; Host API `1.10`, `pluginApi: 1`, `execution: "trusted-worker"` |
| **Command Prefix** | `flowdeck.*` | All `contributes.commands[].id` use `flowdeck.<action>` |
| **Panel ID** | `flowdeck` | Single sidebar panel (`ui: "html"`, `whenHidden: "keep"`, `entry: "panel/index.html"`) |
| **MCP Server Name** | `flowdeck` | Single `contributes.mcpServers[].name` & MCP `serverInfo.name: "orca-flowdeck"` (tool convergence owned by `#109`) |
| **Default Data Dir** | `~/.orca/flowdeck/` | Pointer file `~/.orca/flowdeck/data-dir.json` when custom `dataDir` is set |
| **Environment Variables** | `ORCA_FLOWDECK_DATA_DIR`, `ORCA_FLOWDECK_REAL_HOME` | Replaces `ORCA_MPD_*` and `ORCA_TAR_*`; MCP launcher reads `ORCA_FLOWDECK_DATA_DIR` > `data-dir.json` > default |
| **Canonical Skill Manifest** | `~/.agents/skills/.flowdeck-skills.json` | Single unified manifest in `~/.agents/skills/`; backups dir `~/.agents/skills/.flowdeck-skill-backups/` |
| **`AGENTS.md` Marker Block** | `<!-- flowdeck:rules:start v1 -->` / `<!-- flowdeck:rules:end -->` | Explicit Rule Opt-in block; also detects & migrates/removes legacy `team-agent-router:rules:*` blocks |
| **Diagnostic Export Filename** | `flowdeck-diagnostic-<ts>.txt` | Replaces `mattpocock-deck-diagnostic-*.txt` |

### 1.2 Repository Packaging & Distribution Structure

To preserve deterministic, lean Orca plugin `contentHash` archives while supporting full TypeScript compilation, contract generation, and browser/sandbox gates (panel runtime finalized in `#106` `Q1=C` as a zero-React lightweight `h()` TSX DOM runtime with strict TypeScript throughout):

```text
mm-zcx/Orca-plugin/
├── packages/flowdeck/           # Development workspace (excluded from Orca plugin install hash)
│   ├── src/
│   │   ├── engine/              # Issue tracker backends, Map V2, WorkRoute ledger core
│   │   ├── mcp/                 # Unified thin MCP server source (compiled to plugins/flowdeck/bundle/mcp-server.mjs)
│   │   ├── panel/               # Lightweight h() TSX narrow-pane UI, zero React (#106 Q1=C; compiled to plugins/flowdeck/panel/)
│   │   └── shared/              # Shared types, config schema, token-budgets.ts, pure helpers
│   ├── scripts/                 # Single-chain esbuild, gen-config, gen-contract, skills-manifest, inspect-gate
│   ├── tests/                   # Panel VNode/DOM, token budget, script, and headless Chrome CDP gate tests
│   └── package.json
└── plugins/flowdeck/            # Self-contained installable Orca plugin (`orca-catalog.json` source.path)
    ├── orca-plugin.json         # Manifest (v2, <=8 capabilities, 1 observe-only hook)
    ├── package.json
    ├── src/
    │   ├── worker.ts            # Trusted worker entry
    │   ├── orca-compat/         # SOLE directory allowed to import `node:child_process` (#111)
    │   ├── routing/             # Strict TS Smart Routing pure core (tracks, fallback, concurrency, cooldown, roster; zero allowJs)
    │   ├── migration/           # Zero-loss legacy Deck/TAR migration & coexistence detector
    │   └── ...                  # Delivery, worktree, WorkRoute runtime, onboarding, status bar, RPC router
    ├── bundle/                  # Pre-built core.mjs & mcp-server.mjs
    ├── panel/                   # Pre-built index.html, app.js (<=768 KiB), app.css (<=120 KiB)
    ├── skills/                  # Bundled English skills (27)
    ├── skills-zh/               # Bundled Chinese skills (27)
    └── prompts/                 # Built-in fallback Role Personas
```

> **Build-system fusion (`#106` `Q1=C`, `Q2=A`)**: Finalized in [docs/specs/flowdeck-v1.0.md](../specs/flowdeck-v1.0.md) under this locked two-directory boundary with single-chain esbuild, zero-React lightweight `h()` DOM panel runtime, strict TypeScript throughout, and initial release version `1.0.0`.

### 1.3 Zero-Increment Permission, Event & Hook Budget

Merging `mattpocock-deck` (8 capabilities, 4 events, 1 hook) and `team-agent-router` (5 capabilities, 2 events, 0 hooks — strict subset) MUST strictly maintain zero capability/hook growth:

- **Capabilities (exact 8)**:
  `workspace:read`, `workspace:write`, `workspace:create`, `agent:read`, `agent:launch`, `terminal:send`, `settings:own`, `notifications:show`.
  - `history:read` remains **forbidden** (no `agent.listSessions`; zero WSL wakeup).
- **Events (exact 4)**:
  `workspace.changed`, `workspace.created`, `workspace.removed`, `agent.status.changed`.
- **Hooks (exact 1, observe-only)**:
  `{ "event": "agent.tool.after", "onError": "pass" }` — strictly passive bookkeeping (`< 5 ms`, never mutates tool input/output, never registers `agent.prompt.before`).

### 1.4 Status Bar Convergence (3 Items → 2 Right-Aligned Items)

Orca enforces a maximum of 8 status bar items per plugin without direct panel binding (must invoke a contributed command via **Navigation Intent**). To avoid crowding the footer after merging both plugins, `Orca FlowDeck` contributes **exactly 2 right-aligned items**:

| ID | Alignment | Priority / Display Semantics | Click Target (`Navigation Intent`) |
| --- | :---: | --- | --- |
| **`flowdeck-work`** | `right` | Unified 5-level urgency fusing former `deck-workroute` + `tar-status` (P0 tie-break refined by `ADR-0009` `Q5=A`):<br>**P0a (`danger`)**: Pending Decision Gate (**strictly outranks P0b**; tooltip reports both counts when co-occurring)<br>**P0b (`warning`)**: Active **Agent Cooldown** on primary/active Agent (suppressed when `modules.smartRouting === false`)<br>**P1 (`warning`)**: Ticket or Worker `blocked` / `waiting` for human input<br>**P2 (`accent`)**: Active Orchestration Run or live sessions running (`FlowDeck: 运行中(N)`)<br>**P3 (`neutral`)**: Idle / ready (`FlowDeck: 就绪` or active ticket summary) | Opens the highest-priority target anchor (`workroute#gates`, `routing#cooldowns`, `workroute#active`, or `board`) via `flowdeck.open-status-target` |
| **`flowdeck-env`** | `right` | Issue tracker backend health + Skill Projection status (e.g., `环境 OK` / `技能待同步` / `后端未就绪`) | Invokes `flowdeck.refresh-status` (refreshes checks/snapshot or opens Environment & Settings on fault) |

---

## 2. Single-Switch Modularity (`modules.smartRouting`, `Q2=C`)

### 2.1 Why a Single Master Switch

Maintenance simplicity and user mental model outweigh having two separate switches (`routingFailover` vs `roleRoster`). When a person wants a pure ticket-and-skill workflow, one toggle removes every routing, concurrency, cooldown, and role-persona concern at once. When a person wants demand-driven automatic dispatch ("在需求里提需求 → 系统自动分配解决"), one toggle enables the full automation stack without requiring them to discover a second hidden switch for Role Personas.

### 2.2 Canonical Field & Default Initial State

- **Canonical config field**: `modules.smartRouting: boolean` in `<dataDir>/config.json`.
- **Default initial state**: **`true`** (both for fresh installs and for migrated legacy Deck/TAR users).
- **Zero-Friction Silent Operation when `true` (Unconfigured State)**:
  - On a fresh install or a legacy `mattpocock-deck`-only migration where the user has not yet configured Fallback Chains, Concurrency Caps, or custom prompt packs, `modules.smartRouting === true` runs in a **zero-nagging silent baseline**:
    - Tracks default to the machine's detected installed default Agent (or `claude`), `fallbacks: []`, `maxConcurrent: null`, and built-in role matching remains non-intrusive unless invoked or recommended.
    - No blocking setup modals or mandatory routing forms are forced before creating a ticket or dispatching work.
    - One-click **智能推荐三轨 (`auto_recommend`)** in settings/onboarding lets the user populate multi-Agent tracks & cross-Agent fallback chains whenever ready.

### 2.3 Exact Behavioral Matrix (`true` vs `false`)

| Subsystem | `modules.smartRouting === false` (Pure Ticket & Skill Mode) | `modules.smartRouting === true` (Demand-Driven Smart Routing Mode, Default) |
| --- | --- | --- |
| **Demand Entry ("新建需求") & Board/Map Dispatch** | Single-Agent dispatch using resolved `dispatch` defaults (`Workspace Override > Global dispatch > Machine default`). Map orchestration launches Coordinator Chat with single-Agent defaults only (no multi-track selection, no fallback chain compilation, no Role Persona matching). | Seamlessly takes over demand-driven allocation: Worker deterministically pre-computes 3-track `(agent, model, effort, workspaceIsolation)`, live cross-workspace concurrency deduction & spillover, cooldown avoidance, Write Conflict Matrix, Readonly Workspace Manifest, optional Role Persona briefs, and pre-compiled `--retry-of` recipes for Orca native `orchestration` (`#111`). |
| **Path B Panel Quick/Confirm Dispatch** | Direct dispatch to resolved single default Agent (no pre-flight fallback hopping, no concurrency spillover). | Pre-flight skips `unavailable` / `cooled` / `cap_full(spillover)` hops; auto-advances on deterministic Agent-level `pre-launch` refusals; hard-stops on `uncertain` & workspace errors; Confirm Dispatch honors `bypassAutoFailover: true` with live hop health pills. |
| **Role Roster & Custom Prompt Packs** | Completely inactive: built-in & user prompt packs are not loaded into dispatch briefs; Role Roster search/editing UI is hidden. | Active on demand: layered Role Roster (`builtin` + imported `prompts.sources` + global/workspace overrides) is indexed for automatic specialist matching and panel/skill selection. |
| **Runtime Probes & Background Work** | **Zero routing overhead**: cross-workspace concurrency tracker (`agent list` / `worker-list` quota calculation) and Worker passive Structured Chat cooldown probe are **completely disabled**; existing `cooldowns.json` is neither read nor written (preserved untouched on disk if toggled back on). | Concurrency tracker (≤2s single-flight cache, zero WSL wakeup) and 6-gate passive Structured Chat cooldown probe (`agent.status.changed(outcome=failure)` → local `chat` only) run normally; earliest cooldown expiry timer maintains `flowdeck-work` P0 alert. |
| **UI Surfaces & Status Bar** | Hides Routing / Fallback Chain / Concurrency / Cooldown / Role Roster tabs, sections, and hop pills; `flowdeck-work` omits cooldown alerts; zero extra settings clutter. | Exposes Smart Routing & Role Roster views, live concurrency gauges, cooldown cards, and failover disclosure banners (`#108`). |
| **MCP Context & Brief Payload** | Zero routing/role metadata injected into prompts, `AGENTS.md`, or briefs; startup-filtered `tools/list` omits `flowdeck_routing` (`10` tools, `0` routing tokens in new sessions), while stale/workspace-disabled calls return `{ ok: false, disabled: true, module: "smartRouting", scope }` without mutating state (`ADR-0010` `Q3=A`). | Worker pre-computes routing offline into `--spec-file` and compact Coordinator execution packs; MCP exposes 11 `flowdeck_*` tools (`10` core + `flowdeck_routing`, `ADR-0009` / `ADR-0010`). |
| **Workspace-Level Override** | Optional per-workspace `smartRouting?: boolean` in `ui-prefs.json` allows turning Smart Routing off for a specific repo (e.g., an SSH or single-Agent repo) without altering global `config.json`. | Inherits global `modules.smartRouting` unless explicitly overridden per workspace. |

> **Lossless Toggle Guarantee**: Flipping `modules.smartRouting` between `true` and `false` **never deletes** user-configured tracks, fallback chains, `agentPolicies`, `prompts.sources`, or `cooldowns.json`; re-enabling restores all settings immediately.

---

## 3. Single-Head Configuration Architecture & Precedence (`Q3=A`)

### 3.1 Eliminating Split-Brain Storage

Former `mattpocock-deck` declared 9 keys in `orca.settings` and `team-agent-router` declared 2 keys in `orca.settings` plus `<dataDir>/config.json`. In `Orca FlowDeck`, responsibilities are strictly partitioned with **zero overlapping keys**:

1. **Host Settings (`orca.settings`, exact 4 infrastructure keys)**:
   - `dataDir` (`string`, default `""`, placeholder `"~/.orca/flowdeck"`): Custom root directory; mirrored to `~/.orca/flowdeck/data-dir.json` pointer on activation so MCP stdio processes resolve the identical directory.
   - `notificationsEnabled` (`boolean`, default `true`): Master toggle for throttled desktop notifications (gates, completion, failover disclosure).
   - `dispatchAutoFocus` (`boolean`, default `true`): Whether dispatching focuses the target session/terminal.
   - `deliveryAutoEnter` (`boolean`, default `true`): Initial auto-submit state when typing into an existing terminal.
   - **Explicitly removed from `orca.settings`**: `defaultAgent`, `defaultModel`, `defaultEffort`, `launchSurface`, `defaultDeliveryMode`, `defaultWorkspaceIsolation`. These live exclusively in `<dataDir>/config.json` (eliminating split-brain between Orca Settings and the FlowDeck panel).
2. **Unified Config (`<dataDir>/config.json`, `version: 1`, `0600` atomic write)**:
   - Single source of truth for module switches (`modules`), global dispatch defaults (`dispatch`), Smart Routing tracks/fallback chains/concurrency (`routing`), and Role Roster sources (`prompts`).
3. **Workspace Dispatch Preset (`<dataDir>/ui-prefs.json`, key `flowdeck:ws:<wsHash16>`, LRU-64 cap)**:
   - Lightweight per-workspace overrides that never mutate global `config.json` or `orca.settings`.
4. **Runtime State Files (separate from user config)**:
   - `<dataDir>/cooldowns.json` (`0600`, lazy): Dual-granularity Agent Cooldowns (`agent:<id>` and `model:<id>:<model>`).
   - `<dataDir>/work-route/*.jsonl`: WorkRoute ledger.
   - `<dataDir>/home/`: Engine sandbox home (per-workspace issue tracker backend choice).

### 3.2 Unified `<dataDir>/config.json` v1 Schema

```ts
export type LaunchSurface = 'auto' | 'chat' | 'terminal';
export type DeliveryMode = 'auto' | 'new-terminal' | 'ticket-worktree';
export type WorkspaceIsolation = 'current' | 'new-child';
export type OverflowPolicy = 'spillover' | 'serial';
export type TrackId = 'deep' | 'balanced' | 'execution';

export interface FallbackHop {
  agent: string;   // Normalized Orca agent id (e.g., "claude", "antigravity", "dsh", "codex")
  model: string;   // Concrete model id or "auto"
  effort: string;  // Normalized effort ("auto" | "low" | "medium" | "high" | "xhigh" | "max" | catalog value)
}

export interface TrackProfile {
  agent: string | 'inherit';                // "inherit" falls through to global dispatch.agent
  model: string | 'auto' | 'inherit';       // "inherit" falls through to global dispatch.model
  effort: string | 'auto' | 'inherit';      // "inherit" falls through to global dispatch.effort
  workspaceIsolation: WorkspaceIsolation | 'inherit';
  fallbacks: FallbackHop[];                 // Ordered, max 3 entries, deduped against primary & self
}

export interface RoleOverride {
  track?: TrackId;
  agent?: string;
  model?: string;
  effort?: string;
  workspaceIsolation?: WorkspaceIsolation;
  fallbacks?: FallbackHop[];                // Optional role-scoped fallback chain, max 3 entries
}

export interface AgentPolicy {
  fallbacks: FallbackHop[];                 // Agent-level global fallback mapping, max 3 entries (no same-agent model:"auto" self-loop)
  maxConcurrent: number | null;             // Positive integer >= 1, or null (unlimited)
  overflowPolicy?: OverflowPolicy;          // Optional per-Agent override of routing.concurrency.overflowPolicy
}

export interface PromptSource {
  id: string;
  mode: 'snapshot' | 'link';
  enabled: boolean;
  path?: string;
  snapshotDir?: string;
  label?: string;
  namespace?: string;                       // Reserved: "builtin" is forbidden
}

export interface FlowDeckConfigV1 {
  version: 1;
  modules: {
    smartRouting: boolean;                  // Default: true (single master switch for routing/failover + Role Roster)
  };
  dispatch: {
    agent: string;                          // Default: "" (empty = machine installed default agent, fallback "claude")
    model: string;                          // Default: "" (empty = agent default)
    effort: string;                         // Default: "" (empty = agent default)
    launchSurface: LaunchSurface;           // Default: "auto" (follow Orca Chat | CLI per-agent preference)
    deliveryMode: DeliveryMode;             // Default: "auto"
    workspaceIsolation: WorkspaceIsolation; // Default: "current"
  };
  routing: {
    autoInitialized: boolean;               // Default: false
    tracks: Record<TrackId, TrackProfile>;
    divisions: Record<string, TrackId>;     // Optional division -> track mapping
    agents: Record<string, RoleOverride>;   // Optional roleKey -> override mapping
    agentPolicies: Record<string, AgentPolicy>;
    concurrency: {
      overflowPolicy: OverflowPolicy;       // Default: "spillover"
      countWaitingAsActive: boolean;        // Default: false (only local "working" + unmapped "starting")
    };
  };
  prompts: {
    fallbackMode: 'always-include';
    sources: PromptSource[];
  };
}
```

And the workspace override entry persisted in `<dataDir>/ui-prefs.json` under key `flowdeck:ws:<wsHash16>` (LRU cap `64`):

```ts
export interface WorkspaceDispatchPresetV1 {
  workspacePath: string;
  smartRouting?: boolean;                   // Optional workspace-scoped override of modules.smartRouting
  agent?: string;
  model?: string;
  effort?: string;
  launchSurface?: LaunchSurface;
  deliveryMode?: DeliveryMode;
  workspaceIsolation?: WorkspaceIsolation;
  autoFocus?: boolean;
  baseBranch?: string;
  updatedAt: number;
}
```

### 3.3 Five-Level Deterministic Resolution Precedence

Every dispatch (Path A Orchestration Run planning and Path B Panel Quick/Confirm Dispatch) MUST resolve `(agent, model, effort, launchSurface, deliveryMode, workspaceIsolation)` using this single strict precedence table (highest → lowest):

| Level | Source | Persistence | Applies To | Resolution Rule |
| :---: | --- | --- | --- | --- |
| **1** | **One-off Dispatch / Confirm Dispatch** | Never persisted | Single action | Explicit user choice for this invocation always wins (`bypassAutoFailover: true` on Confirm Dispatch). |
| **2** | **Workspace Dispatch Preset** (`ui-prefs.json` `flowdeck:ws:<wsHash16>`) | Per-workspace (LRU-64) | Single workspace | Any non-empty field set on the workspace preset overrides lower levels. If `workspacePreset.smartRouting === false`, Level 3 is skipped for this workspace. If `workspacePreset.agent` is explicitly set in Path B single-ticket dispatch, it pins that Agent for the workspace unless user initiates a multi-ticket auto-routed Orchestration Run. |
| **3** | **Smart Routing Effective Hop** (`config.json` `routing`) | Global | Active **only when** effective `smartRouting === true` | Compiles up to **4 hops** (`Hop 0 Primary → Role Override → Track → Agent Policy`, BFS cycle-broken depth ≤ 3, deduped by `${agent}::${model}::${effort}`), applies cross-workspace concurrency quota deduction + dual-granularity `cooldowns.json` filtering + cross-hop Surface Fidelity (`dsh` / `opencode` / `claude` / `antigravity`). Any track field set to `"inherit"` falls through to Level 4. |
| **4** | **Global Dispatch Default** (`config.json` `dispatch`) | Global | Always (primary path when `smartRouting === false`, or `"inherit"` fallback) | Provides global `agent`, `model`, `effort`, `launchSurface`, `deliveryMode`, `workspaceIsolation`. |
| **5** | **Machine Fallback** | Ephemeral | Final safety net | `agent`: first `default: true` entry from local `orca agent installed --json`, else `'claude'`; `model: ''`; `effort: ''`; `launchSurface: 'auto'`; `deliveryMode: 'auto'`; `workspaceIsolation: 'current'`. |

> **Workspace Isolation Precedence Note**: For multi-ticket Orchestration Runs with overlapping write targets detected by the Write Conflict Matrix (`#111`), the conflict resolver may escalate a task's `workspaceIsolation` from `current` to `new-child` (or serialize tasks on non-Git / SSH workspaces) and disclose the escalation in the execution pack.

---

## 4. Zero-Loss Dual-Plugin Migration, Skill Ownership & Coexistence Anti-Collision (`Q4=A`, `Q5=A`)

### 4.1 Custom `dataDir` Pointer Discovery & Idempotent Migration Anchor

Because `orca.settings` cannot be read across plugin IDs, on first activation `Orca FlowDeck` resolves each legacy plugin's real data directory via a strict 2-step read-only chain:

1. Check legacy pointer file:
   - Deck: `~/.orca/mattpocock-deck/data-dir.json` → parse `{ dataDir }` (validate non-empty absolute/resolvable path, reject symlink escape outside readable fs).
   - TAR: `~/.orca/team-agent-router/data-dir.json` → parse `{ dataDir }`.
2. Fallback to default directory if pointer file is absent or malformed:
   - Deck: `~/.orca/mattpocock-deck/`
   - TAR: `~/.orca/team-agent-router/`

**Idempotency Anchor (`<flowdeckDataDir>/migration-state.json`, `0600` atomic write)**:

```ts
export interface FlowDeckMigrationState {
  schemaVersion: 1;
  completedAt: string;                      // ISO-8601
  sources: {
    mattpocockDeck: {
      detected: boolean;
      resolvedDir: string | null;
      migratedItems: string[];
      skippedItems: string[];
      warnings: string[];
    };
    teamAgentRouter: {
      detected: boolean;
      resolvedDir: string | null;
      migratedItems: string[];
      skippedItems: string[];
      warnings: string[];
    };
    skillsManifest: {
      mergedFromDeck: boolean;
      mergedFromTar: boolean;
      preservedUserEdits: string[];
    };
  };
}
```

**Hard Safety Invariant**: Migration is **strictly read-only on legacy directories** (copy-only, atomic write into `~/.orca/flowdeck/`). It MUST NEVER delete, rename, or mutate files inside `~/.orca/mattpocock-deck/` or `~/.orca/team-agent-router/`. If `migration-state.json` already records `schemaVersion >= 1`, subsequent activations skip legacy data copying (idempotent) and run only lightweight coexistence detection.

### 4.2 File-by-File Legacy Asset Migration Matrix

#### (1) From Legacy `mattpocock-deck` (`<legacyDeckDir>`)

| Legacy Path | Policy | Exact Migration Behavior |
| --- | :---: | --- |
| `work-route/*.jsonl` | **Copy** | Copy all v4 WorkRoute JSONL ledgers into `<flowdeckDataDir>/work-route/` (preserve filename & line history; ignore unreadable partial trailing lines safely). |
| `ui-prefs.json` | **Transform & Copy** | Copy UI preferences into `<flowdeckDataDir>/ui-prefs.json`; normalize legacy keys `matt-deck:dispatch:ws:<wsHash16>` → `flowdeck:ws:<wsHash16>`, `matt-deck:onboarding:proj:<projHash16>` → `flowdeck:onboarding:proj:<projHash16>`, `matt-deck:onboarding:ws:<wsHash16>` → `flowdeck:onboarding:ws:<wsHash16>`, `matt-deck:locale` → `flowdeck:locale`, and `matt-deck:skill-lang` → `flowdeck:skill-lang` while keeping unknown keys readable without error. |
| `home/` | **Copy** | Recursively copy engine sandbox home (e.g., per-workspace issue tracker backend selection in `home/.dsh/mattskillsdeck/settings.yaml`) into `<flowdeckDataDir>/home/`. |
| `deck-plans/` | **Copy** | Copy `deck_map_plan_create` idempotency marker files so re-running an existing `flowdeck_map_plan_create` plan key remains idempotent. |
| `orchestration-briefs/`, `snapshots/`, `cache/`, `host-workspace.json` | **Skip** | Ephemeral caches rebuilt cleanly on cold start (7-day TTL briefs, remote API caches, focus cache). |
| `sidecar-ipc.json`, `mcp-server.mjs`, `data-dir.json` | **Never Migrate** | Runtime IPC tokens, thin MCP proxy, and pointer files MUST be generated freshly for `flowdeck`. |

#### (2) From Legacy `team-agent-router` (`<legacyTarDir>`)

| Legacy Path | Policy | Exact Migration Behavior |
| --- | :---: | --- |
| `config.json` | **Transform & Copy** | Read v4/v5 TAR `config.json` and map into `<flowdeckDataDir>/config.json` v1: preserve `routing.tracks` (including `fallbacks`), `routing.divisions`, `routing.agents`, `routing.agentPolicies`, `routing.concurrency`, `prompts.sources`, `defaultWorkspaceIsolation` → `dispatch.workspaceIsolation`, and `routing.defaultAgent` → `dispatch.agent` (if not already populated). |
| `prompts/` | **Copy + Rewrite Paths** | Recursively copy imported prompt packs (`prompts/registry.json`, `prompts/packs/...`) into `<flowdeckDataDir>/prompts/`; rewrite any `snapshotDir` paths pointing inside `<legacyTarDir>/prompts` to `<flowdeckDataDir>/prompts` (leave external `mode: "link"` paths untouched). |
| `cooldowns.json` (if present) | **Filter & Copy** | Copy only active entries whose `expiresAt > now` (or `manual` indefinite entries) into `<flowdeckDataDir>/cooldowns.json` (`0600`). |
| `migration-state.json`, `tar.ndjson` | **Read-only Reference / Skip** | Not copied into active state (FlowDeck writes its own `migration-state.json` and log stream). |
| `plans/`, `tmp/`, `sessions.v03.bak.json` | **Skip** | Ephemeral materialized plans and obsolete v0.3 backup. |
| `worker-ipc.json`, `mcp-server.mjs`, `data-dir.json` | **Never Migrate** | Runtime IPC tokens, thin MCP proxy, and pointer files MUST be generated freshly for `flowdeck`. |

#### (3) Bridging Unreadable `orca.settings` Values

Since legacy `orca.settings` keys (`defaultAgent`, `defaultModel`, `defaultEffort`, `launchSurface`, `defaultDeliveryMode`, `notificationsEnabled`, `dispatchAutoFocus`, `deliveryAutoEnter`) cannot be read cross-plugin:
- FlowDeck pre-fills `config.json` `dispatch` from legacy TAR `config.json` (`routing.defaultAgent`, `defaultWorkspaceIsolation`) and the most recently updated workspace preset in legacy Deck `ui-prefs.json` (when global `dispatch` is still empty).
- On first panel open after migration, the Onboarding Card displays a concise **1-step Migration Summary & Settings Confirmation** showing migrated counts (WorkRoute records, workspace presets, tracks/fallbacks, prompt packs) and allowing the user to confirm or tweak `dispatch` defaults in place.

### 4.3 Unified Skill Ownership & Heterogeneous Manifest Merge (`~/.agents/skills/`)

Primary research (`#110` §4.1.3) confirmed a schema mismatch between the two legacy manifests inside `~/.agents/skills/`:
- `.matt-deck-skills.json` (`schemaVersion: 1`, `27` skills): `projections` is an **`Object`** keyed by agent ID (`{ antigravity: {...}, claude: {...} }`).
- `.tar-skills.json` (`schemaVersion: 1`, `2` skills: `team-role`, `team-router`): `projections` is an **`Array`** of projection target objects.

**Unified Manifest Contract (`~/.agents/skills/.flowdeck-skills.json`, `0600`, `schemaVersion: 1`)**:

1. **Normalized Schema**: Adopts a single structured `Object` for `projections` (keyed by normalized agent ID such as `claude`, `antigravity`, `dsh`, `hermes`) and unified `skills` map (`{ [skillName]: { treeSha256, ownership: "bundled" | "user-opted-in", version, lang?, migratedFrom?: "deck" | "tar" } }`).
2. **Read-Only Baseline Merge on First Activation**:
   - Reads `.matt-deck-skills.json` and `.tar-skills.json` (if present) **without deleting or modifying either legacy manifest**.
   - Imports every recorded `treeSha256` baseline into `.flowdeck-skills.json` so `flowdeck`'s conflict detector accurately distinguishes unmodified legacy bundled skills (safe to update/relink) from user-edited skills (preserved untouched, never overwritten).
   - Preserves all 11 Orca reserved skill name rejections (`ORCA_RESERVED_SKILL_NAMES`) and Managed Symlink rules (relative POSIX symlink / Windows junction).
3. **Retired Legacy Skills & Legacy Manifest Cleanup (`ADR-0010` `Q4=A`)**:
   - `ADR-0010` (`#109` `Q4=A`) formally retired both legacy `team-router` and `team-role` skills; FlowDeck registers their exact v0.5.0 LF/CRLF `treeSha256` hashes in `RETIRED_SKILL_NAMES` / `KNOWN_RETIRED_SKILL_HASHES` for hash-safe cleanup after legacy `team-agent-router` is uninstalled (identical to ADR-0006/TAR v0.5 `skillopt-review` retirement).
   - Legacy `.matt-deck-skills.json` and `.tar-skills.json` are **NOT deleted automatically** while legacy plugins may still be installed locally. Once both legacy plugins are uninstalled, Environment & Settings offers a 1-click **"清理旧插件残留清单"** action to remove stale `.matt-deck-skills.json` / `.tar-skills.json` files safely.

### 4.4 `AGENTS.md` Marker Block Migration

`Explicit Rule Opt-in` uses the new bounded marker pair:

```html
<!-- flowdeck:rules:start v1 -->
...
<!-- flowdeck:rules:end -->
```

To prevent orphaned `team-agent-router` rule blocks in user repositories after retiring `team-agent-router`:
- FlowDeck's rule detector parses **both** `flowdeck:rules:*` and legacy `team-agent-router:rules:*` markers (preserving strict malformed-marker refusal so corrupted files are never touched).
- When a workspace `AGENTS.md` contains a valid legacy `team-agent-router:rules` block:
  - Applying FlowDeck rules **atomically replaces** the legacy block with the new `flowdeck:rules:start v1` block (never creating two duplicate rule blocks).
  - Removing rules / clicking **"清理旧 TAR 规则块"** cleanly removes the legacy block without touching surrounding user content.

### 4.5 Local Coexistence Anti-Collision & Graceful Degradation (`Q4=A`)

Running `flowdeck` alongside active legacy `mattpocock-deck` or `team-agent-router` wastes ~8k+ tokens/turn in duplicated MCP tool schemas, crowds the status bar to 5 items, and duplicates `agent.tool.after` hook bookkeeping. FlowDeck applies **non-blocking detection + guarded coexistence**:

1. **Read-Only Legacy Presence Detection**:
   - On activation and environment refresh, FlowDeck checks:
     a. Orca's local plugin registry (`<orcaAppData>/plugins/plugins.lock.json`, e.g., `~/Library/Application Support/orca/plugins/plugins.lock.json` on macOS, equivalent XDG/AppData path on Linux/Windows) for installed entries matching `*.mattpocock-deck` or `*.team-agent-router` (plus `local.mattpocock-deck` / `local.team-agent-router`).
     b. Optional fallback probe of legacy IPC endpoint files (`<legacyDeckDir>/sidecar-ipc.json`, `<legacyTarDir>/worker-ipc.json`) checking live PID / recent mtime if the lock file is unavailable.
2. **Non-Blocking Coexistence Banner (Never Hard-Blocks Activation)**:
   - FlowDeck activates normally so the user can inspect migrated tickets, WorkRoute history, tracks, and prompt packs with zero risk before uninstalling legacy plugins.
   - When either legacy plugin is detected, FlowDeck pins a dismissible-per-session warning banner at the top of the panel explaining the duplicate MCP token cost and providing 1-click copyable CLI commands:
     ```sh
     orca plugin uninstall mattpocock-deck
     orca plugin uninstall team-agent-router
     ```
3. **Coexistence Isolation Guardrails**:
   - **Data & IPC**: `~/.orca/flowdeck/` and MCP server `flowdeck` are 100% disjoint from `~/.orca/mattpocock-deck/` (`mattpocock-deck`) and `~/.orca/team-agent-router/` (`team-agent-router`).
   - **Skill Sync Write Guard**: While a legacy plugin is detected as installed, FlowDeck does **not** perform unprompted background rewrites to `~/.agents/skills/` or delete legacy manifests; skill synchronization remains explicit/user-triggered and serialized via an atomic lock file (`.flowdeck-skills.lock`) to prevent concurrent write races.
   - **Test Contract**: Legacy `coexistence.test.ts` transitions to verifying **new-vs-legacy coexistence & zero-loss migration** (idempotent first-run copy, legacy dir untouched, coexistence warning triggered, clean post-uninstall state with zero orphan symlinks or `AGENTS.md` markers).

### 4.6 `orca-catalog.json` Legacy Retirement Cadence (`Q5=A`)

- Add `mm-zcx.flowdeck` (`source.path: "plugins/flowdeck"`) as the primary entry in `orca-catalog.json`.
- Retain `mm-zcx.mattpocock-deck` and `mm-zcx.team-agent-router` entries in `orca-catalog.json` so existing installations continue validating cleanly without catalog errors:
  - Prepend `[Deprecated — 已合并至 Orca FlowDeck (mm-zcx.flowdeck)] ` to both legacy entries' `description`.
  - Freeze new feature releases on both legacy plugins (critical security/regression hotfixes only).
  - Re-evaluate full archival/removal of legacy catalog entries and `plugins/{mattpocock-deck,team-agent-router}` source directories only after `Orca FlowDeck` completes one full stable release cycle and maintainer Experience Pass.

---

## Considered Options

### Q1: Plugin Naming (`flowdeck` vs `workdeck` vs `orca-pilot`)
- **`workdeck`** emphasized issue tracking at the expense of demand-driven multi-agent routing and orchestration flow.
- **`orca-pilot`** risked confusion with GitHub Copilot and Orca's own first-party branding.
- **`Orca FlowDeck` (`flowdeck`)** preserves continuity with `Deck` while foregrounding demand-to-resolution flow, stays neutral when Smart Routing is toggled off, and avoids locking the plugin to a single author name or sub-module.

### Q2: Two Switches (`routingFailover` + `roleRoster`) vs Single Master Switch (`modules.smartRouting`)
- Splitting routing/failover and Role Roster into two booleans added an extra configuration matrix and UI state (`routing=on, roster=off` vs `routing=off, roster=on` edge cases) for minimal practical benefit.
- Maintainer selected **Option C**: a single master switch (`modules.smartRouting`, default `true`) that keeps the user mental model binary — either full demand-driven Smart Routing + Role Roster (silent when unconfigured) or pure ticket & skill workflow.

### Q3: Retaining `defaultAgent`/`launchSurface` in `orca.settings` vs Single Source in `config.json`
- Keeping `defaultAgent` in `orca.settings` while ignoring it when `smartRouting === true` creates silent "I changed Orca Settings and nothing happened" bugs and cannot survive cross-plugin migration anyway.
- Slimming `orca.settings` to 4 host-infrastructure keys and centering all dispatch/routing configuration in `<dataDir>/config.json` removes split-brain by construction.

### Q4 & Q5: Hard-Blocking Legacy Coexistence / Immediate Catalog Deletion vs Non-Blocking Banner & Deprecation Window
- Hard-blocking activation when legacy plugins exist forces blind uninstallation before users can verify their migrated WorkRoute history and tracks.
- Deleting legacy `orca-catalog.json` entries on day 1 breaks update checks for installed users.
- Non-blocking coexistence warnings + read-only copy migration + one-cycle catalog deprecation provide a zero-risk, reversible transition.

---

## Consequences

### Positive
- **Zero-ambiguity handoff to downstream tickets**: `#111` (single `src/orca-compat/` layer & Worker deterministic pre-computation), `#108` (narrow-pane UI for `FlowDeck` + single `modules.smartRouting` toggle), `#109` (single `flowdeck` MCP server convergence), and `#106` (dual `packages/flowdeck/` + `plugins/flowdeck/` build fusion) share one locked identity, config schema, and precedence contract.
- **Zero capability/hook regression**: Holds exact `8` capabilities / `4` events / `1` observe-only hook (`agent.tool.after`) on Orca Host API `1.10` (`>=1.4.314`).
- **Reversible, zero-loss upgrade path**: Users keep intact legacy directories until satisfied with `Orca FlowDeck`, then uninstall legacy plugins cleanly without orphan skills or `AGENTS.md` markers.

### Trade-offs & Mitigations
- **Unreadable legacy `orca.settings`**: Users who customized `defaultAgent` or `launchSurface` solely in legacy `mattpocock-deck` `orca.settings` (with no TAR `config.json` and no workspace preset) will see the machine default on first launch. *Mitigation*: Onboarding Card surfaces a 1-step post-migration settings confirmation banner.
- **Temporary dual-directory repo footprint during transition**: `plugins/mattpocock-deck`, `packages/mattpocock-deck`, and `plugins/team-agent-router` remain in-repo alongside `packages/flowdeck` and `plugins/flowdeck` during the deprecation cycle. *Mitigation*: Legacy entries are frozen and marked deprecated; archival is tracked explicitly after one stable release cycle.
