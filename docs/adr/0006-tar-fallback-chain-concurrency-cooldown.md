# ADR-0006: `team-agent-router` Fallback Chain, Active Concurrency Spillover, and Dual-Granularity Agent Cooldown (`config.json` v5)

- **Status**: Accepted
- **Date**: 2026-12-20
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [备用链三层配置模型、并发上限溢出分流与双粒度冷却熔断机制设计](https://github.com/mm-zcx/Orca-plugin/issues/95)
- **Parent Map**: [Team Agent Router 备用路由容灾与架构瘦身规划地图（v0.5）](https://github.com/mm-zcx/Orca-plugin/issues/92)
- **Prerequisite Decisions & Primary Research**:
  - [剥离 SkillLens / SkillOpt 后的 TAR v0.5 边界、数据留存与架构瘦身裁决](https://github.com/mm-zcx/Orca-plugin/issues/93)（`D1`：`Q1=A / Q2=C / Q3=A / Q4=A`；5 MCP 工具、5 项最小权限 0 Hook、删除 `<dataDir>/skillopt/`、状态栏 4 级新优先级）
  - [实测 Orca 1.4.314 跨 Agent 重试、额度/并发失败信号与跨工作区活跃计数边界](https://github.com/mm-zcx/Orca-plugin/issues/94)（`R1`：`research/orca-1.4.314-fallback-and-concurrency:docs/research/orca-1.4.314-fallback-and-concurrency.md`）
  - ADR-0002（`Team Advisor` 薄增强层定位）与 ADR-0004（Path A 编排顾问 + Path B 本机面板 Quick Dispatch 双路径、`Q3=B` Surface 保真、`Q4=B` 非本机硬禁）
- **Maintainer Sign-off**: `Q1=A / Q2=A / Q3=A / Q4=A / Q5=A`（2026-12-20）

---

## Context

`team-agent-router` v0.4.0 (`config.json` v4) resolves every Routing Track (`deep` / `balanced` / `execution`) and Role Persona override to a single `(agent, model, effort, worktreeMode)` tuple. When a user's primary Agent (typically Claude Code) hits an account usage limit, 429 rate limit, or concurrency ceiling, every subsequent Path A (`tar_plan_team` → `orca orchestration`) and Path B (Panel Quick Dispatch) task keeps targeting the exhausted Agent and fails repeatedly until the user manually edits routing settings.

Primary-source verification against Orca `1.4.314` (`#94`) and the v0.5 slimming ruling (`#93`) established five hard platform realities that shape the v0.5 failover domain model:

1. **Cross-Agent `circuit_broken` Budget (`failure_count >= 3`)**: Orca stores `failure_count` on `dispatch_contexts` per Task and carries it forward across `--retry-of` **without resetting when `--agent` changes**. Pre-launch refusals (`effectsApplied: false`), `worker-stop`, and `worker_done --outcome failed` add **`+0`**, whereas start failures (`failWorkerStart`), runtime crashes (`failDispatch`), and non-stopping `worker-abandon` add **`+1`**. Skipping cooled, unavailable, or saturated hops *before* dispatch preserves the 3-attempt execution budget.
2. **Worktree Reuse & Surface Fidelity Asymmetry**: On same-host `--retry-of`, omitting `--worktree` automatically reuses `id:<worktree_id>` (`createsWorktree === false`), which makes `opencode --model ...` legal on retry reuse even when the task's `workspaceIsolation` is `new-child` (unless pre-worktree failure triggers `worker_workspace_gone` and requires re-passing `--worktree new-child`). Conversely, `dsh` in Terminal preference still hard-rejects `--model`/`--effort` with `capability_unsupported` (`effectsApplied: false`) because `worker-start` has no `--surface` flag.
3. **Structured Failure Signals vs `uncertain` Cliff**: Orca `1.4.314` has no built-in concurrency limiter or `concurrencyLimit` error code. Provider 429 / quota / overload failures surface cleanly as Structured Chat `blocks[].failure` (`worker-read --json`) and Run Mailbox `escalation` payloads (`failureKind`, `usageLimit.resetsAt`), while Claude API non-subscription 429 lands in `providerResponseFailed` (needing `detail.text` corroboration) and DSH/ACP billing exhaustion lands in `stopReason: "error"`. Host API `agent.status.changed` explicitly strips `mainAgent.failure`. Any `outcome_unknown`, `agent_session_operation_unknown`, `worktreeCreateOutcome: "unknown"`, `replayed === true`, `providerRetrying`, `modelWait`, or uncorroborated failure is strictly **`uncertain`** and must never auto-retry or trigger cooldown.
4. **Cross-Workspace Active Concurrency Without Waking WSL**: `orca agent list --json` covers all local workspaces (Git worktree + folder + sidebar-hidden, cap 10,000), both Chat and Terminal, across all Orchestration Runs and manual sessions, without waking stopped WSL distros. Active inference concurrency corresponds to `state === "working"` (excluding `done`, which naturally filters the 2-minute `reclaimable` / `autoReleaseAt` grace state, and excluding human-input `waiting`/`blocked`), patched for the brief `starting` window by `orca orchestration worker-list --terminal-state active --json --full` (deduped via `structured:<orcaSessionId>` / `paneKey`).
5. **Strict v0.5 Slimming Budget (`#93`)**: TAR v0.5 keeps exactly **5 MCP tools** (`tar_catalog_search`, `tar_plan_team`, `tar_config`, `tar_prompt_manage`, `tar_status` — no 6th failover MCP tool), **5 manifest capabilities / 0 hooks** (removing `history:read` and `agent.tool.after`), deletes `<dataDir>/skillopt/` during migration, simplifies `plans/` GC to pure 7-day / 200-plan TTL, and places **Agent Cooldown** at **P0** in the 4-level `tar-status` bar.

---

## Decision Summary (Maintainer Sign-off)

| ID | Topic | Ruling | Summary |
| --- | --- | --- | --- |
| **Q1** | Three-layer Fallback Chain, max length, `auto_recommend` & `v4 → v5` migration | **A** | Strict merge-and-dedup (`Primary → Role → Track → Agent Global`, cycle-broken depth <= 3); max 3 configured per layer, compiled candidate cap **4 hops (1 primary + 3 backups)**; `v4 → v5` zero-surprise migration (empty fallbacks, delete `skillopt/`); `auto_recommend` fills 1–2 cross-Agent backups (same-Agent alt model only if ready Agents < 2). |
| **Q2** | Cross-hop Surface Fidelity (`Q3=B` + `#94` `dsh`/`opencode`) | **A** | Every hop independently evaluated by `evaluateRouteFidelity` (`fidelityAdjustments[]` tagged with `hopIndex` & `agent`): `dsh` stays strict `Q3=B` (strip on Path A, `--surface chat` on Path B); `opencode` differentiates `createsWorktree` (strip on new worktree, preserve on `--retry-of` reuse); unavailable hops skipped live without mutating config. |
| **Q3** | Concurrency Cap defaults & `waiting`/`blocked` accounting | **A** | Unconfigured Agents default to `maxConcurrent: null` (unlimited); active count = local `working` + unmapped `starting`, excluding `done` and `waiting`/`blocked` (with opt-in `routing.concurrency.countWaitingAsActive: false`). |
| **Q4** | Same-wave quota deduction, spillover vs serial, all-exhausted fallback | **A** | Deterministic intra-wave order `deep > balanced > execution` + input order; Wave 0 subtracts live `working` + wave reservations, Wave `k > 0` caps intra-wave against `cap`; default `spillover` with global & per-Agent `serial` override; all-full degrades to sub-wave serialization, all-cooled selects earliest-unlocking hop marked `degraded_all_cooled` (Path B requires manual confirmation). |
| **Q5** | Dual-granularity Agent Cooldown, TTL backoff & recovery | **A** | Auto model-level `(agent, model)` for model-scoped failures, Agent-level `(agent)` default for account/provider/auth/billing failures; persisted only in `<dataDir>/cooldowns.json` (`0600`); provider `resetsAt` (+30s jitter, cap 24h) first, tiered bounded backoff fallback; auto-expiry + 1-click manual recovery; strictly within 5 MCP tools (`tar_status` read + `tar_config` / Panel RPC write). |

---

## 1. Three-Layer Configuration Model (`config.json` v5) & Fallback Chain (`Q1=A`)

### 1.1 Exact `config.json` v5 Schema

`CONFIG_VERSION` advances from `4` to `5`. All v4 fields (`defaultWorkspaceIsolation`, `prompts`, `routing.autoInitialized`, `routing.defaultAgent`, `routing.tracks`, `routing.divisions`, `routing.agents`) remain backwards-compatible, extended by three additive routing blocks:

```ts
export interface FallbackHop {
  agent: string;   // Normalized Orca agent id (e.g., "codex", "antigravity", "dsh")
  model: string;   // Concrete model id or "auto"
  effort: string;  // Normalized effort ("auto" | "off" | "minimal" | "low" | "medium" | "high" | "xhigh" | "max" | "ultra" | "ultracode" | catalog chatEffort)
}

export type OverflowPolicy = 'spillover' | 'serial';

export interface TrackProfileV5 {
  agent: string;
  model: string;
  effort: string;
  worktreeMode: 'current' | 'new-child';
  fallbacks: FallbackHop[];  // Ordered, max 3 entries, deduped against primary & self
}

export interface RoleOverrideV5 {
  track?: 'deep' | 'balanced' | 'execution';
  agent?: string;
  model?: string;
  effort?: string;
  worktreeMode?: 'current' | 'new-child';
  fallbacks?: FallbackHop[]; // Optional role-scoped fallback chain, max 3 entries
}

export interface AgentPolicyV5 {
  fallbacks: FallbackHop[];          // Agent-level global fallback mapping, max 3 entries (input normalization also accepts singular `fallback` object/string)
  maxConcurrent: number | null;      // Positive integer >= 1, or null (unlimited)
  overflowPolicy?: OverflowPolicy;   // Optional per-Agent override of global routing.concurrency.overflowPolicy
}

export interface ConcurrencyConfigV5 {
  overflowPolicy: OverflowPolicy;    // Default: "spillover"
  countWaitingAsActive: boolean;     // Default: false (only "working" + unmapped "starting")
}

export interface TarConfigV5 {
  version: 5;
  defaultWorkspaceIsolation: 'current' | 'new-child';
  prompts: {
    fallbackMode: 'always-include';
    sources: PromptSource[];
  };
  routing: {
    autoInitialized: boolean;
    defaultAgent: string;
    tracks: Record<'deep' | 'balanced' | 'execution', TrackProfileV5>;
    divisions: Record<string, string>;
    agents: Record<string, RoleOverrideV5>;
    agentPolicies: Record<string, AgentPolicyV5>;
    concurrency: ConcurrencyConfigV5;
  };
}
```

#### Normalization & Validation Rules (`config.js`)

1. **`FallbackHop` normalization**:
   - Accept `{ agent, model?, effort? }` or shorthand string `"<agent>"` (expanded to `{ agent, model: 'auto', effort: 'auto' }`).
   - Normalize `agent` via `normalizeOrcaAgent`, `model` via `normalizeModelId` (default `'auto'`), `effort` via `normalizeEffort` (default `'auto'`). Drop entries with invalid `agent`.
   - Deduplicate within each layer by canonical triple key `${agent}::${model}::${effort}` (preserving first occurrence).
   - Drop any hop in a track's `fallbacks[]` that duplicates that track's own primary `(agent, model, effort)`.
   - Enforce **`MAX_CONFIGURED_FALLBACKS_PER_LAYER = 3`** (truncate on load with warning / reject >3 in `validateConfig` when called via `tar_config set` with explicit error message).
2. **`agentPolicies` normalization**:
   - Keys normalized via `normalizeOrcaAgent`.
   - Accept `fallback` (singular) as an input alias merged into `fallbacks[]`; strip self-loop entries where `hop.agent === policyAgent && hop.model === 'auto'` (a same-agent fallback with a concrete distinct `model` IS allowed to support model-tier downgrade).
   - `maxConcurrent`: `null | undefined | ""` normalizes to `null` (unlimited); otherwise must be an integer `>= 1` (reject `<= 0`, NaN, or non-integer in `validateConfig`).
   - `overflowPolicy`: `'spillover' | 'serial' | undefined` (omit when unset so it inherits `routing.concurrency.overflowPolicy`).
   - Prune empty policy entries where `fallbacks.length === 0 && maxConcurrent === null && !overflowPolicy`.
3. **`routing.concurrency` defaults**:
   - `{ overflowPolicy: 'spillover', countWaitingAsActive: false }`.

### 1.2 Three-Layer Resolution Priority, Cycle Guard & Compiled Chain Cap

Given a task request (`member`, optional explicit `track` / `agentOverride` / `modelOverride` / `effortOverride` / `workspaceIsolationOverride`), the static **Fallback Chain** is compiled deterministically in 4 layers:

1. **Hop 0 — Primary Route** (identical to v4 `resolveOrcaRoute` precedence):
   - Agent: `explicitAgent > roleOverride.agent > divisionOverride > track.agent > defaultAgent`.
   - Model & Effort: `explicitOverride > roleOverride > trackProfile` (when `explicitAgent` differs from the inherited agent and no explicit model/effort was passed, reset model/effort to `'auto'` rather than leaking another Agent's model ID).
2. **Layer 1 — Role Override Fallbacks** (`routing.agents[roleKey].fallbacks[]`):
   - Appended in declared order if the matched role override defines `fallbacks[]`.
3. **Layer 2 — Track Fallbacks** (`routing.tracks[resolvedTrack].fallbacks[]`):
   - Appended in declared order after Layer 1.
4. **Layer 3 — Agent-Level Global Fallbacks** (`routing.agentPolicies[agent].fallbacks[]`):
   - Starting from each already-collected distinct Agent (starting with Primary's `agent`, then Layer 1/2 Agents in order), transitively expand `routing.agentPolicies[a].fallbacks[]` using BFS with a visited `(agent, model, effort)` set and a **visited-agent cycle guard** capped at **transitive depth <= 3** (preventing `claude → codex → claude` cycles).

#### Deduplication & Length Budget

- **Dedup key**: `${hop.agent}::${hop.model}::${hop.effort}` (exact normalized triple; **first occurrence wins**, preserving the highest-priority layer's `sourceLayer`: `'primary' | 'role-override' | 'track' | 'agent-policy'`).
- **Compiled candidate pool hard cap**: **`MAX_COMPILED_CHAIN_LENGTH = 4`** (**1 Primary + up to 3 Backups**, indexed `hopIndex = 0..3`).
- **Alignment with Orca `1.4.314` `circuit_broken` (`failure_count >= 3`)**:
  - Pre-launch skips (active `Agent Cooldown`, `Concurrency Cap` saturation, `unavailable` Agent, or `effectsApplied: false` pre-flight refusal) contribute **`+0`** to Orca's `dispatch_contexts.failure_count`.
  - Allowing 4 compiled candidates (instead of 3) ensures that even when 1 candidate is skipped pre-launch (e.g., primary is already in cooldown or full), up to 3 live candidates remain to utilize Orca's full 3-attempt execution budget (`1 initial + 2 --retry-of`), while keeping the narrow sidebar UI (`#96`) and `tar_plan_team` output compact.
  - Runtime `--retry-of` retries remain strictly bounded by Orca's `failure_count < 3` ceiling (at most 2 runtime retries per Task, detailed in `#97`).

### 1.3 "智能推荐三轨" (`auto_recommend`) Fallback Auto-Fill Algorithm

`suggestDefaultTracksFromCatalog(agentCatalog)` is extended to populate `tracks[track].fallbacks` (up to **`AUTO_RECOMMEND_MAX_FALLBACKS = 2`** entries per track) from live `probeOrcaAgentCatalog()` results:

1. **Primary selection**: Unchanged from v4 (`deep` heavy/default non-fast, `balanced` default non-fast, `execution` fast model or fast ready Agent).
2. **Candidate ranking for each track**:
   - **Priority 1 — Cross-Agent ready candidates (strongly preferred)**:
     - Filter `catalog.agents` where `a.available === true && a.id !== primary.agent`, keeping existing `PREFERRED_AGENT_ORDER` (`claude > codex > gemini > antigravity > dsh > opencode > pi > cursor > copilot > kimi > zcode`).
     - For each backup Agent `b`:
       - Select track-appropriate model from `b.models` (if `b.supportsModel && b.models.length > 0`; else `'auto'`):
         - `deep`: `default && !isFastModel` → `isHeavyModel` → first `!isFastModel` → `defaultModel`
         - `balanced`: `default && !isFastModel` → first `!isFastModel` → `defaultModel`
         - `execution`: first `isFastModel` → `defaultModel`
       - Select track-appropriate effort from `modelInfo.efforts` (terminal-safe efforts only, avoiding `chatEfforts` like `ultracode` so Path A works cleanly out of the box):
         - `deep`: `pickEffort(efforts, ['xhigh', 'high', 'max', 'medium'])`
         - `balanced`: `pickEffort(efforts, ['medium', 'high', 'low'])`
         - `execution`: `pickEffort(efforts, ['low', 'medium', 'off'])`
         - If `modelInfo.effortsKnown === false` (e.g. Antigravity) or `efforts.length === 0`, set `effort: 'auto'`.
       - Append up to 2 distinct cross-Agent hops.
   - **Priority 2 — Same-Agent alternative model (last resort only when ready Agents < 2)**:
     - Only triggered when fewer than 2 ready Agents are installed on the machine.
     - If the primary Agent has another concrete model distinct from `primary.model` (e.g., `deep` heavy model → balanced default model; `balanced` default → fast model), append 1 same-Agent alternative model hop to cover model-specific capacity exhaustion (such as `modelUnavailable` or model-scoped quota).
     - Never duplicate the primary triple; if no distinct model exists, leave `fallbacks: []`.
3. **Non-destructive scope**: `auto_recommend` updates `routing.tracks` (primaries + track `fallbacks[]`), `routing.defaultAgent`, and `routing.autoInitialized = true`. It does **not** wipe existing user-configured `routing.agents`, `routing.agentPolicies`, or `routing.concurrency`.

### 1.4 `v4 → v5` Smooth Migration Sequence (`migration.js`)

`MIGRATION_SCHEMA_VERSION` advances from `4` to `5`. Migration runs idempotently on Worker startup (`runV05Migration`) with full audit entries in `<dataDir>/migration-state.json`:

1. **Step 1 — Chain prior migrations**: If `migration-state.json` is missing or `< 4`, execute the existing v3→v4 migration steps first (preserving prompt source merge, `snapshotDir` rewrite, and `defaultDispatchMode → defaultWorkspaceIsolation`).
2. **Step 2 — Upgrade `config.json` v4 → v5 (Zero-Surprise Policy)**:
   - Read existing `config.json` (skip write only if no config exists yet and fresh defaults apply).
   - Preserve 100% of existing `prompts.sources`, `defaultWorkspaceIsolation`, `routing.defaultAgent`, `routing.tracks.<t>.{agent,model,effort,worktreeMode}`, `routing.divisions`, and `routing.agents`.
   - Initialize additive v5 defaults:
     - Each `routing.tracks.<t>.fallbacks = []` (**do NOT auto-invent or probe-inject fallbacks during upgrade**).
     - `routing.agentPolicies = {}`.
     - `routing.concurrency = { overflowPolicy: 'spillover', countWaitingAsActive: false }`.
   - Set `version: 5` and atomically write `config.json`.
3. **Step 3 — Remove `<dataDir>/skillopt/` (`#93` Q2=C)**:
   - Recursively delete `<dataDir>/skillopt/` (`fs.rm(..., { recursive: true, force: true })`); skip cleanly if absent.
4. **Step 4 — Retire `skillopt-review` bundled skill (`#93` Q1=A)**:
   - Move `skillopt-review` to `RETIRED_SKILL_NAMES` with v0.4.0 LF/CRLF `treeSha256` verification; remove unmodified `~/.agents/skills/skillopt-review` and its Managed Symlinks while preserving user-modified copies.
5. **Step 5 — Simplify `<dataDir>/plans/` GC (`#93` Q2=C)**:
   - Remove `collectProtectedPlanIds` (`watermark.json` / `origin.json` checks); enforce pure 7-day TTL + 200-plan cap lazy GC while retaining minimal line-2 `TAR-META` and `plan.json` (extended with v5 failover metadata).
6. **Step 6 — Lazy Cooldown Store**:
   - Do **not** pre-create an empty `<dataDir>/cooldowns.json`; missing file is read as `{ schemaVersion: 1, entries: {} }` and created atomically (`0600`) on first cooldown write.
7. **Step 7 — Persist `migration-state.json`** (`schemaVersion: 5`, per-step status and timestamps).

---

## 2. Cross-Hop Surface Fidelity (`Q2=A`, Extending ADR-0004 `Q3=B`)

### 2.1 Independent Per-Hop Evaluation & Extended `fidelityAdjustments[]`

Every candidate hop `hopIndex = 0..K` in a compiled Fallback Chain MUST pass independently through `evaluateRouteFidelity` — **no silent parameter drops on any backup hop**.

Extended signature and output contract (`routing.js`):

```ts
export interface EvaluateRouteFidelityInput {
  agent: string;
  model?: string;
  effort?: string;
  workspaceIsolation?: 'current' | 'new-child';
  executionPath?: 'worker-start' | 'quick-dispatch';
  /**
   * Explicit worktree creation semantics (#94 R1):
   * - Initial dispatch: `workspaceIsolation === 'new-child'`
   * - Path A `--retry-of` reusing inherited `id:<worktree_id>`: `false`
   * - Path A `--retry-of` recovering from `worker_workspace_gone` with `--worktree new-child`: `true`
   */
  createsWorktree?: boolean;
  agentCatalog?: OrcaAgentCatalog | null;
  taskId?: string | null;
  hopIndex?: number; // 0 = primary, 1..3 = fallback hop
}

export interface FidelityAdjustment {
  taskId?: string;
  hopIndex: number;
  agent: string;
  field: 'model' | 'effort' | 'surface';
  requested: string;
  effective: string;
  reason: string;
  actionHint: string;
}
```

### 2.2 Complete Agent × Execution-Context Fidelity Matrix

| Agent / Rule | Path A Initial `worker-start` (`createsWorktree = (isolation === 'new-child')`) | Path A `--retry-of` Worktree Reuse (`createsWorktree = false`) | Path A `--retry-of` Recreate (`worker_workspace_gone`, `createsWorktree = true`) | Path B Panel `quick-dispatch` (`agent launch` / `worktree create`) |
| --- | --- | --- | --- | --- |
| **`dsh`** (`Q3=B` + `#94` Terminal hard-reject) | **Proactively strip `--model` & `--effort`** (`dsh_model_effort_chat_only_stripped_on_worker_start`) | **Proactively strip `--model` & `--effort`** (same reason: `worker-start` has no `--surface`; Terminal preference fails with `capability_unsupported`) | **Proactively strip `--model` & `--effort`** | **Preserve full `--model` & `--effort`**, set `recommendedSurface: 'chat'` (auto `--surface chat`) |
| **`opencode`** (`#94` `createsWorktree` finding) | If `new-child`: strip `--model` & `--effort` (`opencode_model_forbidden_on_new_worktree`); if `current` + `#variant`: strip `--effort` (`opencode_effort_incompatible_with_variant`) | **Preserve `--model` & `--effort`** (`createsWorktree === false` bypasses new-worktree restriction!); still strip `--effort` if model contains `#variant`. Attach hint: if `worker_workspace_gone` forces `--worktree new-child`, strip `--model`/`--effort`. | **Strip `--model` & `--effort`** (`opencode_model_forbidden_on_new_worktree`) | If `new-child`: strip `--model` & `--effort`; if `current`: preserve (strip `--effort` on `#variant`) |
| **`claude` `chatEfforts`** (e.g. `ultracode`) | Step down to highest cross-surface effort (`chat_only_effort_downgraded_on_worker_start`) | Step down to highest cross-surface effort | Step down to highest cross-surface effort | **Preserve full `chatEffort`**, set `recommendedSurface: 'chat'` |
| **`antigravity`** (`effortsKnown: false`) | Strip `--effort` (`model_efforts_unknown`) | Strip `--effort` | Strip `--effort` | Strip `--effort` |
| **`pi`** (`provider/id` format) | Validate `PI_MODEL_FORMAT_RE` + catalog; strip invalid model & linked effort (`invalid_model_format`) | Same | Same | Same |
| **Non-model Agent** (`supportsModel: false`) | Strip `--model` & `--effort` (`agent_no_model_support`) | Same | Same | Same |
| **`--effort` without `--model`** | Auto-fill catalog default model (`default_model_filled_for_effort`) or strip effort (`effort_requires_model`) | Same | Same | Same |
| **Unavailable / Uninstalled Hop** (`catAgent.available === false`) | **Never mutate `config.json`**; mark hop `eligibility: 'skipped_unavailable'` with `availabilityWarning` during live selection so it auto-recovers once installed/logged in | Same | Same | Same |

---

## 3. Active Concurrency Counting, Batch Quota Deduction & Concurrency Spillover (`Q3=A`, `Q4=A`)

### 3.1 Local Cross-Workspace Active Concurrency Counting Algorithm (`#94` §3)

TAR maintains a lightweight in-memory `ConcurrencySnapshot` inside the persistent plugin Worker (refreshed on demand before `tar_plan_team` / `quick_dispatch` / `tar_status`, and event-driven via `agent.status.changed` with `250–500ms` debounce; TTL cache `<= 2s` to coalesce bursts):

1. **Primary Source (Authoritative Local Baseline)**:
   - Execute `orca agent list --json` via `execOrcaCliCommand` (reads in-memory `getWorktreePs(10000, true, false, ..., { includeSidebarHidden: true })`; **zero WSL wakeup**).
   - Filter to `hostId === "local"` (or unset hostId for local entries); deduplicate within source by non-empty **`paneKey`**.
   - Classification per entry:
     - `state === "working"` → **counts toward active concurrency** (`workingByAgent[agent] += 1`).
     - `state === "waiting" || state === "blocked"` → tracked separately in `waitingByAgent[agent]`; **excluded from concurrency by default** (`countWaitingAsActive: false`), included only when the user explicitly sets `routing.concurrency.countWaitingAsActive: true`.
     - `state === "done"` → **strictly excluded** (automatically excludes all 2-minute `reclaimable` / `autoReleaseAt` grace sessions and idle retained tabs).
   - Record `omittedHostIds` from `hostScope.omittedHostIds` for transparent disclosure in `tar_status`.
2. **Blind-Spot Patch (`starting` Window Only)**:
   - Execute `orca orchestration worker-list --terminal-state active --json --full` (in the unbound plugin Worker, `scope.source === "all"`; follow `nextCursor` if paginated; **zero WSL wakeup**).
   - Select ONLY local rows where `workerState === "starting"` (or `projection.liveness.verdict === "live" && projection.stage.activity === "working"`).
   - Resolve Agent ID via `projection.provider?.id` (fallback to `startOptions?.agent` if present; skip if unknown).
   - **Exact Cross-Source Deduplication**:
     - **Structured Chat Worker**: strip `"structured:"` prefix from `resource.endpointIncarnation` → `<orcaSessionId>`. If `<orcaSessionId>` matches any `orcaSessionId` in Primary Source OR any Primary Source `paneKey` starts with `"structured-agent-session-" + <orcaSessionId> + ":"`, skip (already counted).
     - **Terminal Worker**: if a known `paneKey` mapping exists and is already present in Primary Source, skip; otherwise count `+1` keyed by `dispatchId` under `startingByAgent[agent]` so back-to-back launches do not undercount during the terminal bootstrap window.
3. **Hard WSL Safety Invariant**:
   - Concurrency polling MUST NEVER invoke `agent.listSessions` (removed with `history:read` in `#93`) or `orca agent read` on sleeping WSL workspaces.
4. **Remote Paired Servers (`--on <server>`)**:
   - Local `Concurrency Cap` enforcement applies to `hostKind === 'local'` tasks. For `hostKind === 'paired-server'`, TAR discloses `remote_concurrency_uncounted` (and surfaces `omittedHostIds` in `tar_status`) rather than falsely applying local counts to remote hosts; cross-host distributed concurrency counting remains deferred per `#92`.

### 3.2 Concurrency Cap Defaults (`Q3=A`)

- **Unconfigured Agent**: `maxConcurrent = null` (**unlimited** — no cap enforced, zero surprise throttling for high-tier / Enterprise accounts).
- **Configured Agent**: explicit positive integer `maxConcurrent >= 1` under `routing.agentPolicies.<agent>.maxConcurrent`.
- **Effective active count**: `active(agent) = workingByAgent[agent] + startingByAgent[agent] + (countWaitingAsActive ? waitingByAgent[agent] : 0)`.
- **Remaining slots**: `remaining(agent) = cap === null ? Infinity : Math.max(0, cap - active(agent))`.

### 3.3 Same-Wave Batch Quota Deduction & Spillover Algorithm (`Q4=A`)

During `tar_plan_team` (single task or `tasks[1..20]` batch DAG), after `dag-planner.js` computes dependency waves `waveIndex = 0, 1, ..., W` and the Write Conflict Matrix:

```text
Constants:
  TRACK_PRIORITY = { deep: 0, balanced: 1, execution: 2 }

For each wave w = 0 .. W:
  1. Sort tasks in wave w deterministically by:
       (TRACK_PRIORITY[task.track] ASC, task.inputIndex ASC)

  2. Initialize wave quota ledger `usedInWave`:
       - If w === 0 (immediate wave):
           usedInWave[a] = liveSnapshot.active(a)    // deduct live local working + starting
       - If w > 0 (future wave gated by --deps):
           usedInWave[a] = 0                         // prior wave tasks finish before wave w starts; cap intra-wave parallelism cleanly

     Initialize `lastSerialTaskByAgent = {}`         // tracks synthetic serial chain per Agent within wave w

  3. For each task T in sorted wave w:
       Compile static Fallback Chain H = [h_0, h_1, ..., h_m] (len <= 4)
       Run evaluateRouteFidelity on every h_i (with createsWorktree = (T.workspaceIsolation === 'new-child'))
       Classify each h_i against live catalog & cooldown store:
         - unavailable          (catAgent.available === false)
         - cooled_agent         (active "agent:<h_i.agent>" cooldown)
         - cooled_model         (h_i.model !== 'auto' && active "model:<h_i.agent>:<h_i.model>" cooldown)
         - cap_full             (cap(h_i.agent) !== null && usedInWave[h_i.agent] >= cap(h_i.agent))
         - eligible             (healthy AND has remaining slot)

       Resolve primary overflow policy:
         policy = config.routing.agentPolicies[h_0.agent]?.overflowPolicy
                  ?? config.routing.concurrency.overflowPolicy
                  ?? 'spillover'

       Case 1 — Primary h_0 is `eligible`:
         Select h_0; usedInWave[h_0.agent] += 1;
         routingDecision = 'primary';

       Case 2 — Primary h_0 is `cap_full` (healthy, not cooled/unavailable) AND policy === 'serial':
         Keep h_0 (do NOT switch Agent);
         Inject synthetic dependency on `lastSerialTaskByAgent[h_0.agent]` (splitting into sub-wave);
         Update `lastSerialTaskByAgent[h_0.agent] = T.planTaskId`;
         routingDecision = 'serialized_policy';

       Case 3 — Primary h_0 is NOT eligible (cooled / unavailable, OR cap_full with policy === 'spillover'):
         Find first h_j (j >= 1) with status === 'eligible':
         If found:
           Select h_j; usedInWave[h_j.agent] += 1;
           routingDecision = (h_0.status === 'cap_full') ? 'spilled_over' : 'failover_prelaunch';
           Record skipReasons for h_0 .. h_{j-1};

       Case 4 — No hop is `eligible` (All-Exhausted Tiered Fallback):
         4a. At least one hop is `cap_full` (healthy, merely saturated):
             Pick highest-priority (lowest index) `cap_full` hop h_s;
             Inject synthetic dependency on `lastSerialTaskByAgent[h_s.agent]` (sub-wave serialization);
             Update `lastSerialTaskByAgent[h_s.agent] = T.planTaskId`;
             routingDecision = 'serialized_all_full';
             (Path B Quick Dispatch: surface explicit warning "全部候选 Agent 并发已满", offering Wait or Force Launch.)

         4b. Else, at least one hop is `cooled_agent` or `cooled_model` (all installed hops cooled):
             Pick hop h_e with minimum `cooldown.expiresAt` (treat `expiresAt === null` manual sticky as +Infinity, tie-break by lowest hopIndex);
             Select h_e;
             routingDecision = 'degraded_all_cooled';
             Attach `earliestExpiresAt` & `remainingMs` + high-visibility warning;
             (Path B Quick Dispatch: NEVER auto-launch; require explicit user confirmation or manual cooldown clear.)

         4c. Else (all hops `unavailable` / uninstalled):
             Keep h_0;
             routingDecision = 'unavailable_all';
             Attach actionable installation/login warning.
```

> [!NOTE]
> **Sub-wave serialization (`serialized_policy` & `serialized_all_full`)**: When `tar_plan_team` injects a synthetic `dependsOn` edge for concurrency serialization, it records the edge in `concurrencySerializationEdges[]` (distinct from user-authored `dependsOn` and `writeConflictMatrix`) so the Coordinator can inspect why Orca `--deps` sequences those tasks and `plan.json` preserves full auditability.

---

## 4. Dual-Granularity Agent Cooldown (`Q5=A`)

### 4.1 Persistence Location & Exact Schema (`<dataDir>/cooldowns.json`)

Cooldown state is **strictly runtime-private** and stored solely in `<dataDir>/cooldowns.json` via `atomicWriteJson` with permissions `0600` (`dirMode: 0o700`). It never writes into user project repositories, `~/.agents/skills/`, or Orca host settings.

```ts
export type CooldownScope = 'agent' | 'model';
export type CooldownSource = 'auto_structured' | 'auto_prelaunch' | 'manual';
export type CooldownResetsAtSource = 'provider' | 'backoff' | 'fixed' | 'manual';

export type CooldownReasonKind =
  | 'usage_limit'         // usageLimitReached (account or model quota)
  | 'rate_limit_429'      // providerUnavailable / providerResponseFailed + 429/overloaded/concurrent
  | 'model_unavailable'   // modelUnavailable
  | 'auth_or_billing'     // notSignedIn / antigravityAuthUnreachable / insufficient balance/credits
  | 'cli_missing'         // cliMissing / worker_agent_unavailable (not_installed)
  | 'manual';             // user 1-click circuit-break

export interface CooldownEntry {
  key: string;                        // "agent:<agent>" | "model:<agent>:<model>"
  scope: CooldownScope;
  agent: string;                      // normalized Orca agent id
  model: string | null;               // null when scope === 'agent'; concrete model id when scope === 'model'
  reasonKind: CooldownReasonKind;
  source: CooldownSource;
  message: string;                    // concise human-readable reason (sanitized, <= 240 chars)
  createdAt: number;                  // epoch ms
  updatedAt: number;                  // epoch ms
  expiresAt: number | null;           // epoch ms; null ONLY for manual "until_cleared" sticky break
  resetsAtSource: CooldownResetsAtSource;
  consecutiveHits: number;            // >= 1; drives exponential backoff ladder
  lastTtlMs: number | null;           // last applied TTL window in ms (null if manual sticky)
  evidence?: {
    failureKind?: string;
    httpStatus?: number | null;
    dispatchId?: string | null;
    planId?: string | null;
  };
}

export interface CooldownStoreV1 {
  schemaVersion: 1;
  updatedAt: number;
  /**
   * Active cooldowns keyed by "agent:<agent>" or "model:<agent>:<model>".
   */
  entries: Record<string, CooldownEntry>;
  /**
   * Short-lived backoff memory for recently expired entries so rapid repeat hits escalate
   * along the backoff ladder until a healthy completion or quiet-window reset clears it.
   */
  backoffHistory: Record<string, {
    consecutiveHits: number;
    lastExpiredAt: number;
    lastTtlMs: number;
  }>;
}
```

#### Lookup Precedence

When evaluating a candidate hop `(agent, model)` at timestamp `now`:
1. Check `entries["agent:" + agent]`: if present and (`expiresAt === null || expiresAt > now`), the hop is blocked as **`cooled_agent`** (Agent-level cooldown supersedes all models under that Agent).
2. Else if `model && model !== 'auto'`, check `entries["model:" + agent + ":" + model]`: if present and (`expiresAt === null || expiresAt > now`), the hop is blocked as **`cooled_model`** (other models of the same Agent remain eligible).
3. Otherwise the hop is not in cooldown.

### 4.2 Trigger Classification & Granularity Matrix (`#94` §2 Alignment)

| Observed Signal (Primary Source `#94` §2) | Auto-Cooldown? | Granularity | `reasonKind` |
| --- | --- | --- | --- |
| Structured Chat / Mailbox `failureKind === "modelUnavailable"` | **Yes** | **`model`** `(agent, model)` (falls back to `agent` only if model unknown) | `model_unavailable` |
| Structured Chat / Mailbox `failureKind === "usageLimitReached"` **with model-scoped message** (e.g., Antigravity `exhausted your capacity on this model` / `quota on this model`) | **Yes** | **`model`** `(agent, model)` | `usage_limit` |
| Structured Chat / Mailbox `failureKind === "usageLimitReached"` (account / 5-hour / weekly / org quota) | **Yes** | **`agent`** `(agent)` | `usage_limit` |
| Structured Chat / Mailbox `failureKind === "providerUnavailable"` (429 / overloaded / capacity unavailable) | **Yes** | **`agent`** `(agent)` | `rate_limit_429` |
| `failureKind === "providerResponseFailed"` or `providerFrame` (non-`providerRetrying`) **AND** `detail.text` matches `429 \| rate_limit_error \| overloaded_error \| RESOURCE_EXHAUSTED \| too many requests \| concurrent` | **Yes** | **`agent`** `(agent)` | `rate_limit_429` |
| Billing / balance exhaustion (`insufficient balance\|quota\|credits`, `credit limit exceeded`, `payment required`, `billing_error`, `x-ratelimit-limit-*: 0` — covers DSH/ACP `KNe` `stopReason: "error"`) | **Yes** | **`agent`** `(agent)` | `auth_or_billing` |
| `failureKind` ∈ `{ "notSignedIn", "antigravityAuthUnreachable" }` | **Yes** | **`agent`** `(agent)` | `auth_or_billing` |
| `failureKind === "cliMissing"` OR Pre-Launch `worker_agent_unavailable` (`not_installed`) | **Yes** | **`agent`** `(agent)` | `cli_missing` |
| `worker_done --outcome failed`, `contextFull`, `providerSafetyStopped`, `cancelled`, `attachmentInvalid`, `commandRefused`, `observation.agentWait` | **NO (Business/Normal)** | — | — |
| **All `#94` `uncertain` states**: `agent_session_operation_unknown`, `agent_session_operation_expired`, `worktreeCreateOutcome: "unknown"`, `worker-start` `state: "outcome_unknown"` / `"starting"`, `replayed === true`, `providerRetrying`, `modelWait`, bare `agent.status.changed` `outcome: "failure"` without structured transcript/mailbox corroboration, live Terminal plain text | **NO (Hard Exclusion)** | — | — |

### 4.3 TTL Windows, Bounded Backoff & Recovery Semantics

1. **Provider-Authoritative `resetsAt` First**:
   - Whenever a structured failure carries a valid future `usageLimit.resetsAt` (ISO timestamp or epoch ms > `now`):
     `expiresAt = Math.min(resetsAtMs + 30_000, now + 24 * 60 * 60 * 1000)` (`resetsAtSource = "provider"`).
   - Adding a `30s` jitter avoids thundering-herd retries on the exact reset second while capping malformed far-future timestamps at 24h.
2. **Tiered Bounded Backoff Fallback (when no valid `resetsAt`)**:
   - **`rate_limit_429`** (transient 429 / overloaded): ladder **`[2m, 5m, 15m]`** (cap `15m`; `ttl = ladder[min(consecutiveHits - 1, 2)]`).
   - **`usage_limit`** (account quota without `resetsAt`): ladder **`[15m, 30m, 60m]`** (cap `60m`).
   - **`model_unavailable`**: fixed **`30m`** (`(agent, model)` scope).
   - **`auth_or_billing` / `cli_missing`**: fixed **`60m`** (`agent` scope).
   - **`manual` (1-click circuit-break)**: default **`30m`**, user-selectable presets **`15m | 30m | 60m | manual` (`expiresAt: null`, sticky until manually cleared)**. Both Agent-level (default 1-click) and `(agent, model)`-level manual triggers are supported.
3. **Automatic Expiration, Quiet-Window Reset & Self-Healing**:
   - **Lazy Expiry + Status Bar Sync**: Every read prunes entries with `expiresAt !== null && expiresAt <= now` into `backoffHistory` (pruning `backoffHistory` entries older than `max(2 * lastTtlMs, 30m)`). The persistent Worker schedules a single `setTimeout` to the earliest upcoming `expiresAt` so the `tar-status` **P0 Cooldown badge** (`#93` Q3=A) clears automatically on time without polling.
   - **Backoff Counter Reset**: `consecutiveHits` resets to `0` (deleting `backoffHistory[key]`) upon either (a) a verified healthy completion on that `(agent[, model])` or (b) staying un-triggered for at least `max(2 * lastTtlMs, 30m)` after expiry.
   - **Catalog Probe Self-Heal**: When `probeOrcaAgentCatalog()` observes `catAgent.available === true`, any active auto-cooldown with `reasonKind ∈ {'cli_missing', 'auth_or_billing'}` (excluding billing exhaustion if distinguishable, or `notSignedIn`/`cliMissing`) is automatically cleared with audit event `cooldown_auto_healed`.
4. **Manual 1-Click Recovery ("立即恢复")**:
   - Immediately deletes the target cooldown entry (and when clearing an Agent-level cooldown, optionally clears child `(agent, model)` entries under that Agent if requested — default: clear target key; "全部恢复" clears all entries), clears its `backoffHistory`, logs `cooldown_cleared` to `tar.ndjson`, refreshes `tar-status`, and restores routing immediately with zero restart.

### 4.4 Surface Contract Within the 5-Tool MCP Budget (`#93` Q1=A)

Strict adherence to **5 MCP tools** (no 6th failover tool):

- **`tar_status` (Read-Only)**:
  - Adds `concurrency`: `{ probedAt, countWaitingAsActive, byAgent: Record<string, { working, starting, waiting, active, cap, remaining }>, omittedHostIds: string[] }`.
  - Adds `cooldowns`: `{ activeCount, entries: Array<CooldownEntry & { remainingMs: number | null }> }`.
- **`tar_config` (Read/Write Config & Controlled Cooldown Mutations)**:
  - Existing actions `get`, `set`, `discover`, `auto_recommend` upgraded to `config.json` v5 schema.
  - Adds controlled actions **`cooldown_set`** (parameters: `agent`, optional `model`, `reasonKind`, optional `ttlMs`, optional `resetsAt`, optional `message`, optional `evidence`) and **`cooldown_clear`** (parameters: `agent` or `key` or `all: true`, optional `includeModels: boolean`), sharing the exact same `CooldownStore` service as Panel RPC (`tar.cooldown.set` / `tar.cooldown.clear`).
- **`tar_plan_team` (Advisor Output Extensions)**:
  - Each compiled task carries `fallbackChain[]` (evaluated per hop with `fidelityAdjustments[]`), `routingDecision`, `selectedHopIndex`, `skipReasons[]`, and (when serialized) synthetic `dependsOn` / `concurrencySerializationEdges[]`.
  - `plan.json` and minimal line-2 `TAR-META` preserve `plannedPrimaryAgent` / `selectedHopIndex` / `routingDecision` for auditability (detailed Path A/B runtime failover commands & `--retry-of` recipes are locked in `#97`).

---

## 5. Glossary Increment (For Coordinator Merge into Root `GLOSSARY.md`)

> [!IMPORTANT]
> Per `#95` coordination guardrails, root `GLOSSARY.md` is intentionally NOT edited on branch `mm-zcx/tar-95` to avoid merge conflicts with `#93`'s pending changes on the parent worktree. The Coordinator merges the four entries below verbatim under `### Role routing` in root `GLOSSARY.md` (following `GLOSSARY-FORMAT.md`).

```md
**Fallback Chain (备用链)**:
An ordered, deduplicated list of up to four validated `(agent, model, effort)` candidates compiled from a Routing Track, optional Role Persona override, and Agent-level global fallback mapping so work shifts cleanly when the primary Agent is unavailable, cooled, or saturated.
_Avoid_: 备选池, 重试列表, failover list, backup agents

**Concurrency Cap (并发上限)**:
An optional per-Agent limit on simultaneous locally active sessions (`working` plus unmapped `starting` workers across all local workspaces) configured to prevent provider rate-limit or concurrency-slot exhaustion.
_Avoid_: 并发锁, 最大线程数, 限流阈值, rate cap

**Concurrency Spillover (并发溢出分流)**:
The default proactive routing behavior that diverts a new or same-wave task to the next healthy, under-cap candidate in its Fallback Chain when the primary Agent reaches its Concurrency Cap, instead of letting tasks collide on the saturated Agent.
_Avoid_: 负载均衡, 自动排队, 强制切模型, overflow retry

**Agent Cooldown (Agent 冷却熔断)**:
A temporary, plugin-private exclusion window — scoped either to an entire Agent or to a specific `(agent, model)` pair — triggered by verified quota, 429 rate-limit, availability failures, or manual one-click circuit-breaking so subsequent routes bypass the impaired target until reset or manual recovery.
_Avoid_: 黑名单, 永久禁用, 熔断器状态机, ban list
```

---

## 6. Alternatives Considered & Consequences

### Alternatives Considered

1. **Strict Role Override Without Falling Back to Track/Global Layers (`Q1-B`) & Hard Cap of 3 Total Hops**:
   - *Rejected*: A role that sets a single custom backup would be stranded whenever primary and that single backup share an outage; capping total candidates at 3 leaves only 2 runtime attempts whenever 1 hop is skipped pre-launch for cooldown/concurrency.
2. **Auto-Injecting Fallbacks During `v4 → v5` Migration (`Q1-C`)**:
   - *Rejected*: Silently mutating existing users' routing topology on plugin upgrade violates explicit user control; confining auto-fill to `auto_recommend` (and fresh `autoInitialized: false`) keeps upgrades zero-surprise.
3. **Uniform Conservative Stripping of `opencode --model` on All `new-child` Retries (`Q2-B`)**:
   - *Rejected*: Unnecessarily discards model fidelity on `--retry-of` worktree reuse despite `#94` proving `createsWorktree === false` allows `opencode --model` cleanly.
4. **Hardcoded Default Concurrency Caps (`Q3-B`) or Counting `waiting`/`blocked` by Default (`Q3-C`)**:
   - *Rejected*: Built-in caps mis-throttle high-tier plans; counting human-waiting sessions causes idle approval chats to falsely trigger spillover.
5. **Hard-Failing `tar_plan_team` When All Candidates Are Saturated or Cooled (`Q4-B`)**:
   - *Rejected*: Breaks multi-wave planning and deprives Coordinators of earliest-recovery timestamps; tiered degradation (`serialized_all_full` vs `degraded_all_cooled`) stays informative and safe.
6. **Flat 10-Minute Fixed Cooldown Window Ignoring `resetsAt` (`Q5-B`)**:
   - *Rejected*: Either probes prematurely against known multi-hour reset windows or holds healthy Agents out too long after transient 429 bursts.

### Consequences & Direct Handoff to Downstream Tickets

- **For `#96` (Narrow Sidebar `RoutingView` & `StatusView` Prototype)**:
  1. `RoutingView` models three configuration tiers cleanly in narrow width: Track cards (primary + up to 3 ordered `fallbacks[]` chips with reorder/remove + "智能推荐三轨"), Role override drawer (optional up to 3 `fallbacks[]`), and collapsible Agent Policies section (`maxConcurrent` presets `不限 / 1 / 2 / 3 / 5`, `overflowPolicy` `溢出分流 / 保守串行`, global `fallbacks[]`, and `countWaitingAsActive` toggle).
  2. `StatusView` surfaces per-Agent live concurrency bars (`working + starting / cap`, separate `waiting` count, `omittedHostIds` note) and active **Agent Cooldown** cards (Agent-level vs `(agent, model)`-level badge, countdown to `expiresAt` or sticky manual label, `reasonKind`, 1-click "熔断" with `15m / 30m / 1h / 手动` preset, and 1-click "立即恢复"), wired to the `#93` P0 statusBar badge.
  3. Path B Quick Dispatch confirmation UX must handle `serialized_all_full` (Wait vs Force Launch) and `degraded_all_cooled` (mandatory explicit confirmation, never silent auto-launch).
- **For `#97` (Dual-Surface Failover Contract — Path A `--retry-of` & Path B Quick Dispatch)**:
  1. Path A Coordinator recipes compile per-hop `--retry-of` templates using `evaluateRouteFidelity(..., { createsWorktree: false })` for worktree reuse (preserving `opencode --model`, stripping `dsh --model/--effort`) plus explicit `worker_workspace_gone` fallback instructions (`--worktree new-child` + `createsWorktree: true`).
  2. Path A failure classification strictly maps `#94` Structured Chat `worker-read` / Mailbox signals into `tar_config({ action: "cooldown_set", ... })`, respects Orca's 3-strike cross-Agent `circuit_broken` ceiling, and strictly enforces the `uncertain` no-auto-retry boundary.
  3. Path B Quick Dispatch executes pre-launch failover across `fallbackChain[0..3]` on deterministic Pre-Launch refusal / cooldown / saturation, clearly disclosing the substituted hop and `fidelityAdjustments[]`, while halting immediately on any `uncertain` launch outcome.
