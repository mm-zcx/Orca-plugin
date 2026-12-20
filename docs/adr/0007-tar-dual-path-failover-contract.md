# ADR-0007: `team-agent-router` Dual-Path Failover Contract (Path A Coordinator `--retry-of` & Path B Panel Quick Dispatch)

- **Status**: Accepted
- **Date**: 2026-12-20
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [双执行面故障转移契约（Path A 编排顾问 --retry-of 与 Path B 面板 Quick Dispatch）](https://github.com/mm-zcx/Orca-plugin/issues/97)
- **Parent Map**: [Team Agent Router 备用路由容灾与架构瘦身规划地图（v0.5）](https://github.com/mm-zcx/Orca-plugin/issues/92)
- **Prerequisite Decisions & Primary Research**:
  - [剥离 SkillLens / SkillOpt 后的 TAR v0.5 边界、数据留存与架构瘦身裁决](https://github.com/mm-zcx/Orca-plugin/issues/93)（`D1`：`Q1=A / Q2=C / Q3=A / Q4=A`；5 MCP 工具、5 项最小权限 0 Hook、删除 `<dataDir>/skillopt/`、纯 7 天/200 份 TTL 清理与最小 `TAR-META`）
  - [实测 Orca 1.4.314 跨 Agent 重试、额度/并发失败信号与跨工作区活跃计数边界](https://github.com/mm-zcx/Orca-plugin/issues/94)（`R1`：`research/orca-1.4.314-fallback-and-concurrency:docs/research/orca-1.4.314-fallback-and-concurrency.md`）
  - [备用链三层配置模型、并发上限溢出分流与双粒度冷却熔断机制设计](https://github.com/mm-zcx/Orca-plugin/issues/95)（`D2` / `ADR-0006`：`Q1=A / Q2=A / Q3=A / Q4=A / Q5=A`；`config.json` v5 三层备用链、跨跳保真、本机跨工作区并发计数与溢出分流、`<dataDir>/cooldowns.json` 双粒度冷却）
  - ADR-0002（`Team Advisor` 薄增强层定位）与 ADR-0004（Path A 编排顾问 + Path B 本机面板 Quick Dispatch 双执行面、`Q3=B` Surface 保真、`Q4=B` 非本机硬禁）
- **Maintainer Sign-off**: `Q1=A / Q2=A / Q3=A / Q4=A / Q5=A`（2026-12-20）

---

## Context

ADR-0006 (`#95`) locked the static and runtime data model for `team-agent-router` v0.5: a three-layer **Fallback Chain** (max 4 compiled hops: 1 primary + up to 3 backups), cross-workspace **Concurrency Cap** with **Concurrency Spillover**, and dual-granularity **Agent Cooldown** persisted in `<dataDir>/cooldowns.json`. However, `team-agent-router` operates across two strictly separated execution surfaces (ADR-0004):

1. **Path A (Coordinator-driven Orchestration Run)**: Because Orca `1.4.314` enforces `session_caller_chat_not_declarable`, the plugin MUST NEVER invoke `orca orchestration worker-start` directly; instead the Coordinator Chat/Terminal executes commands compiled by `tar_plan_team`, follows `/team-router` and `/team-role` operational rules, and coordinates retries via `--retry-of`.
2. **Path B (Local Desktop Panel Quick Dispatch / Confirm Dispatch)**: The plugin `trusted-worker` directly invokes local `orca agent launch --focus` or `orca worktree create` for standalone unsupervised sessions (hard-disabled on non-local workspaces per `Q4=B`).

Primary-source findings from `#94` and the v0.5 slimming ruling (`#93`) impose five non-negotiable constraints on how both surfaces execute failover:

1. **Worktree Reuse & Cross-Agent `circuit_broken` Ceiling (`#94` §1)**: Same-host `--retry-of` automatically inherits `id:<worktree_id>` (`createsWorktree === false`) when `--worktree` is omitted, making `opencode --model` legal on retry reuse unless `worker_workspace_gone` forces re-passing `--worktree new-child`; `U0`/`W0` asynchronously release naturally `failed` owned terminals (but not `worker-abandon` terminals); and `failure_count >= 3` (`circuit_broken`) accumulates **across Agents on the same Task** without resetting when `--agent` changes.
2. **Structured Failure Signals vs Host Blind Spots (`#94` §2)**: `orca agent launch` / `worktree create` only catch synchronous Pre-Launch refusals; Host API `agent.status.changed` explicitly strips `mainAgent.failure` (exposing only `outcome: "failure"`); `worker-show` lacks structured `failureKind`; while Structured Chat `worker-read --json` / `orca agent read --json` and Run Mailbox `escalation` carry authoritative `blocks[].failure` (`kind`, `usageLimit.resetsAt`, `retry.status: 429`, `detail.text`). All `uncertain` states (`outcome_unknown`, `agent_session_operation_unknown`, `worktreeCreateOutcome: "unknown"`, `replayed === true`, `providerRetrying`, `modelWait`, bare `agent.status.changed` failure, live Terminal text) MUST NEVER trigger auto-retry or auto-cooldown.
3. **Strict 5-Tool MCP Budget (`#93` `Q1=A`)**: TAR v0.5 retains exactly 5 MCP tools (`tar_catalog_search`, `tar_plan_team`, `tar_config`, `tar_prompt_manage`, `tar_status`) and 5 manifest capabilities / 0 hooks — no 6th failover MCP tool may be added.
4. **Honest User Control on Path B**: One-click Quick Dispatch must transparently switch around impaired Agents without silent focus-hidden surprises, while Confirm Dispatch must honor explicit human overrides rather than silently diverting away.
5. **Zero SkillLens/SkillOpt Residue (`#93` `Q2=C`)**: `--spec-file` line-2 `TAR-META`, `plan.json`, `plans/` GC, and `tar.ndjson` must drop all SkillLens/SkillOpt coupling and retain only minimal troubleshooting and failover audit data.

---

## Decision Summary (Maintainer Sign-off)

| ID | Topic | Ruling | Summary |
| --- | --- | --- | --- |
| **Q1** | Path A `tar_plan_team` failover output & `--retry-of` templates | **A** | Keep `task.routing` & `orchestrationCommands` on effective selected hop; add compact `task.failover` block (`routingDecision`, `selectedHopIndex`, `plannedPrimary`, `skipReasons[]`, `fallbackCandidates[<=3]`); pre-compile `retryCommand` (omit `--worktree` same-host, `createsWorktree: false` fidelity) + `retryRecreateWorktreeCommand` (`new-child` non-SSH only, for `worker_workspace_gone`, `createsWorktree: true`); add top-level `orchestrationRecipe.failoverPlaybook`. |
| **Q2** | 5-tool MCP extensions (`tar_config`/`tar_status`) & Worker passive cooldown probe | **A** | Strictly 5 MCP tools: `tar_config` adds `cooldown_set`/`cooldown_clear` backed by server-side `classifyFailureForCooldown` (deterministically maps scope/TTL, rejects `uncertain`/business failures with `applied: false`, deduplicates by `dispatchId`); `tar_status` adds optional `view: "full" \| "routing_health"`; plugin Worker runs debounced read-only Structured Chat probe on local `agent.status.changed(outcome=failure)` (zero WSL wakeup, never live Terminal text) to auto-cool mid-turn 429/quota hits. |
| **Q3** | `/team-router` & `/team-role` failover iron rules & 3-strike `circuit_broken` stop | **A** | Lock 5-step skill protocol: evidence first (`worker-show`+`worker-read`/Mailbox) → `uncertain` hard halt → business failures never cool/switch → `tar_config(cooldown_set)` then `--retry-of` (`U0`/`W0` async release; explicit `worker-release` on `worker-abandon`/give-up) → honor 3-strike cross-Agent `circuit_broken` (FORBID auto `task-create` bypass; escalate / Decision Gate); check `tar_status(view="routing_health")` before next wave. |
| **Q4** | Path B Quick Dispatch failover state machine, Confirm override & disclosure | **A** | Quick Dispatch skips unavailable/cooled/`cap_full(spillover)` pre-flight and auto-advances on Agent-level deterministic `pre-launch` refusals (aborts on workspace-level errors like `NOT_A_GIT_REPO`, halts on `uncertain`, hard-disabled on non-local `Q4=B`, never auto-intervenes post-launch, requires explicit confirm on `serialized_all_full`/`degraded_all_cooled`); Confirm Dispatch sets `bypassAutoFailover: true` respecting human pick + shows hop pills & 1-click cooldown; failover (`hopIndex > 0`) emits Panel banner + exactly 1 concise desktop notification. |
| **Q5** | Slimmed `TAR-META` / `plan.json` / `plans/` GC / `tar.ndjson` contract | **A** | `TAR-META` v2 (line 2 `<= 1 KiB`, drops `personaSha256`, adds minimal failover keys, parser accepts `v: 1 \| 2`); `plan.json` `schemaVersion: 2`; `plans/` GC pure 7-day TTL + 200-plan cap (drop `watermark`/`origin` checks & `skillopt/session-index.json`); `tar.ndjson` drops `tool_after`/`agent_status`/`skillopt_*`/`tar/*` noise, keeps 8 low-volume troubleshooting & failover audit event types. |

---

## 1. Path A: `tar_plan_team` Failover Output & `--retry-of` Command Contract (`Q1=A`)

### 1.1 Per-Task Output Structure (Backward-Compatible Effective Hop + Compact `failover` Block)

To preserve full backward compatibility with existing Coordinator workflows and keep 20-task batch responses token-lean:

- `task.routing` and `task.orchestrationCommands` ALWAYS point to the **effective selected hop** (`hopIndex = selectedHopIndex`, resolved by ADR-0006 §3.3 wave quota deduction & cooldown filtering).
- Each task adds a structured `task.failover` block carrying the decision rationale, quota deduction accounting, and up to **3** ordered post-selection `fallbackCandidates[]`:

```ts
export type RoutingDecision =
  | 'primary'
  | 'spilled_over'
  | 'failover_prelaunch'
  | 'serialized_policy'
  | 'serialized_all_full'
  | 'degraded_all_cooled'
  | 'unavailable_all';

export interface HopSkipReason {
  hopIndex: number;
  agent: string;
  model: string;
  effort: string;
  reason: 'unavailable' | 'cooled_agent' | 'cooled_model' | 'cap_full';
  detail: string;                  // e.g. "claude 并发已满 (2/2)" or "agent:claude 冷却中 (剩余 14m)"
  cooldownRemainingMs?: number | null;
}

export interface FallbackCandidateRecipe {
  hopIndex: number;                // 1..3 (original index in compiled Fallback Chain)
  sourceLayer: 'role-override' | 'track' | 'agent-policy';
  agent: string;
  model: string;                   // fidelity-adjusted effective model for reuse ("auto" if stripped)
  effort: string;                  // fidelity-adjusted effective effort for reuse ("auto" if stripped)
  statusAtPlanTime: 'eligible' | 'cap_full' | 'cooled_agent' | 'cooled_model' | 'unavailable';
  statusNote?: string | null;      // concise note when not currently eligible
  /**
   * Ready-to-run `--retry-of` command assuming worktree reuse (`createsWorktree: false`):
   * - Local same-host: omits `--worktree` and `--terminal` so Orca auto-inherits `id:<worktree_id>` (#94 §1.1)
   * - Paired server: retains `--on <server>` and omits `--worktree` to inherit remote worktree
   * - Evaluated via `evaluateRouteFidelity(..., { executionPath: 'worker-start', createsWorktree: false })`
   */
  retryCommand: string | null;
  /**
   * Present ONLY when `workspaceIsolation === 'new-child'` and `hostKind !== 'ssh'`.
   * Re-evaluated with `createsWorktree: true` (e.g., strips `opencode --model`/`--effort`).
   * Strictly annotated: use ONLY if `retryCommand` fails with `worker_workspace_gone` (`effectsApplied: false`).
   */
  retryRecreateWorktreeCommand?: string | null;
  fidelityAdjustments: FidelityAdjustment[]; // reuse-context adjustments tagged with `hopIndex` & `agent`
}

export interface TaskFailoverBlock {
  routingDecision: RoutingDecision;
  selectedHopIndex: number;        // 0..3
  plannedPrimary: { agent: string; model: string; effort: string };
  skipReasons: HopSkipReason[];    // hops skipped before `selectedHopIndex`
  concurrencyDeduction: {
    waveIndex: number;
    agent: string;
    activeAtPlanTime: number;      // live local working + starting (0 for wave > 0)
    waveReservedBefore: number;
    cap: number | null;
    remainingAfter: number | null; // null when cap === null
    serializedAfterTaskId?: string | null;
  };
  degradedAllCooled?: {
    earliestExpiresAt: number | null;
    remainingMs: number | null;
  } | null;
  fallbackCandidates: FallbackCandidateRecipe[]; // ordered remaining hops after selectedHopIndex (len 0..3)
}
```

### 1.2 Exact `--retry-of` Compilation Rules (`#94` Ground Truth)

`buildOrchestrationRetryCommand` in `orca-dispatcher.js` / `brief-builder.js` enforces five hard invariants verified against Orca `1.4.314`:

1. **Same-Host Auto-Inheritance (`createsWorktree: false`)**:
   - Local default `retryCommand`:
     ```sh
     orca orchestration worker-start --environment local [--run <runId>] --task <task_id_from_t1> --retry-of <failed_dispatch_id> --agent <backup> [--model '<m>'] [--effort <e>] --json
     ```
   - **MUST omit `--worktree`, `--terminal`, `--spec`, `--spec-file`, `--name`, `--repo`, `--base-branch`, and `--setup`**. Orca `_0` automatically compiles the failed dispatch's stored `worktree_id` into `id:<worktree_id>` without re-running worktree setup, and `S0 === false` ensures old `--model`/`--effort` never leak across Agents.
2. **Paired-Server Retry (`hostKind === 'paired-server'`)**:
   - `retryCommand` includes `--on <server>` and omits `--worktree` (inherits remote `id:<remote_worktree_id>`; omitting `--on` would be rejected by `C0` with `invalid_argument`).
3. **Pre-Worktree Failure Escape Hatch (`worker_workspace_gone`)**:
   - When `workspaceIsolation === 'new-child'` and `hostKind !== 'ssh'`, TAR also compiles `retryRecreateWorktreeCommand`:
     ```sh
     orca orchestration worker-start --environment local [--run <runId>] --task <task_id_from_t1> --retry-of <failed_dispatch_id> --agent <backup> [--model '<m>'] [--effort <e>] --worktree new-child --json
     ```
     (with `--on <server> --worktree new-child --repo id:<repoId>` on `paired-server`).
   - Re-evaluates `evaluateRouteFidelity(..., { executionPath: 'worker-start', createsWorktree: true })` so `opencode` strips `--model`/`--effort` when recreating a worktree while preserving them in `retryCommand` (`createsWorktree: false`).
4. **SSH Prohibition**:
   - When `hostKind === 'ssh'`, `retryRecreateWorktreeCommand` is omitted (`null`), and `retryCommand` never emits `--worktree new-child`.
5. **Cross-Hop Surface Fidelity (`Q3=B` + ADR-0006 `Q2=A`)**:
   - `dsh` hops ALWAYS strip `--model`/`--effort` on both `retryCommand` and `retryRecreateWorktreeCommand` (`dsh_model_effort_chat_only_stripped_on_worker_start`);
   - `claude` `chatEfforts` step down to the highest cross-surface effort;
   - Every adjustment is tagged with `hopIndex` & `agent` and surfaced in both the candidate block and top-level `fidelityAdjustments[]`.

### 1.3 Top-Level `concurrencySerializationEdges[]` & `orchestrationRecipe.failoverPlaybook`

- Top-level `tar_plan_team` output adds:
  - `concurrencySerializationEdges`: `Array<{ fromTaskId: string, toTaskId: string, agent: string, reason: 'serialized_policy' | 'serialized_all_full' }>` — records synthetic `--deps` edges injected for concurrency cap serialization, cleanly separated from user-authored dependencies and `writeConflictMatrix`.
  - `orchestrationRecipe.failoverPlaybook`: compact 5-line array emitted once per plan (avoiding per-task prose duplication):
    1. 失败取证：`worker-show --dispatch <id> --json --full` + `worker-read --dispatch <id> --json --limit 10`（或查 Run Mailbox `escalation`）；
    2. `uncertain` 禁盲重：`starting` / `outcome_unknown` / `unverifiable` / `providerRetrying` / `modelWait` 严禁 `--retry-of` 与上报冷却；
    3. 先报冷却再重试：确认额度/429/不可用后先调 `tar_config(action="cooldown_set", ...)`，再执行对应 `fallbackCandidates[].retryCommand`（仅报 `worker_workspace_gone` 才改用 `retryRecreateWorktreeCommand`）；
    4. 终端清理：`state=failed` 托管终端由 Orca `U0`/`W0` 异步自动释放；若经 `worker-abandon` 或放弃重试/回执提示残留，需显式执行 `orca orchestration worker-release --dispatch <id>`；
    5. 3 次熔断止损：`failure_count >= 3`（`circuit_broken`）按 Task 跨 Agent 累加，触发后严禁自动新建替代 Task 绕过，须向用户升级或开 Decision Gate。

---

## 2. 5-Tool MCP Budget Extension & Worker Passive Cooldown Probe (`Q2=A`)

TAR v0.5 keeps **strictly 5 MCP tools** (`tar_catalog_search`, `tar_plan_team`, `tar_config`, `tar_prompt_manage`, `tar_status`) and **5 manifest capabilities / 0 hooks** (`#93`). No 6th failover MCP tool is introduced.

### 2.1 `tar_config` Extended Contract (`cooldown_set` & `cooldown_clear`)

`tar_config` supports 6 actions: `get`, `set`, `discover`, `auto_recommend`, **`cooldown_set`**, and **`cooldown_clear`**. In `mcp-server.mjs`, `cooldown_set` and `cooldown_clear` are registered as write calls under `isWriteCall` (protecting against post-send IPC disconnect replay), while `get` and `discover` remain read-only.

#### `action: "cooldown_set"` Input & Server-Side Classification Gate

```ts
export interface TarConfigCooldownSetArgs {
  action: 'cooldown_set';
  agent: string;                        // Required; normalized via normalizeOrcaAgent
  model?: string;                       // Optional concrete model id (for model-level cooldown or failure context)

  // --- Mode A: Structured Failure Report (Coordinator Path A) ---
  failureKind?: string;                 // Raw Orca failureKind / blocks[].failure.kind (e.g., "usageLimitReached", "providerResponseFailed")
  detailText?: string;                  // Raw failure detail.text / error message (required for corroborating 429/billing on providerResponseFailed)
  httpStatus?: number;                  // Optional HTTP status (e.g., 429, 401, 503)
  resetsAt?: string | number;           // Optional provider ISO timestamp or epoch ms
  dispatchId?: string;                  // Optional Orca dispatch_id (idempotency dedup key)
  planId?: string;                      // Optional TAR planId for audit trail

  // --- Mode B: Explicit / Manual Circuit-Break ---
  reasonKind?: 'manual' | 'usage_limit' | 'rate_limit_429' | 'model_unavailable' | 'auth_or_billing' | 'cli_missing';
  scope?: 'agent' | 'model';            // Optional override for manual mode (default: 'agent'; 'model' requires non-'auto' model)
  preset?: '15m' | '30m' | '60m' | 'manual'; // Preset for manual mode (default '30m'; 'manual' => expiresAt: null)
  ttlMs?: number;                       // Optional explicit TTL in ms (clamped to [60_000, 24*60*60*1000])
  message?: string;                     // Concise human-readable summary (sanitized, <= 240 chars)
}

export interface TarConfigCooldownSetResult {
  ok: boolean;
  applied: boolean;                     // false when safely rejected by server-side classifier or idempotently deduplicated
  deduplicated?: boolean;               // true when dispatchId already recorded an active/recent cooldown
  skippedReason?: string | null;        // e.g. "uncertain_signal_rejected" | "business_failure_not_cooldownable" | "uncorroborated_provider_error"
  entry: CooldownEntry | null;
  activeCooldownCount: number;
}
```

**Server-Side `classifyFailureForCooldown` Guardrails (Zero LLM Poisoning)**:
1. Whenever `failureKind` is supplied (Coordinator failure report), TAR runs the canonical `#94` §2.3 / ADR-0006 §4.2 classifier server-side:
   - **Hard-reject `uncertain` signals** (`outcome_unknown`, `agent_session_operation_unknown`, `agent_session_operation_expired`, `worktreeCreateOutcome_unknown`, `providerRetrying`, `modelWait`, `starting`, `unverifiable`) → return `{ ok: true, applied: false, skippedReason: "uncertain_signal_rejected", entry: null }`.
   - **Hard-reject business/normal failures** (`worker_done_failed`, `contextFull`, `providerSafetyStopped`, `cancelled`, `attachmentInvalid`, `commandRefused`, `agentWait`) → return `{ ok: true, applied: false, skippedReason: "business_failure_not_cooldownable", entry: null }`.
   - **Corroborate broad failures**: `providerResponseFailed` or `providerFrame` requires `httpStatus === 429` OR `detailText` matching `429 | rate_limit_error | overloaded_error | RESOURCE_EXHAUSTED | insufficient balance|quota|credits | credit limit exceeded | payment required | billing_error | too many requests | concurrent` (otherwise rejected with `uncorroborated_provider_error`).
   - **Deterministic scope & TTL**: TAR — not the LLM — selects `model` scope (`modelUnavailable` or model-scoped `usageLimitReached` like Antigravity `exhausted your capacity on this model`) vs `agent` scope (default for account quota, 429, auth, billing, CLI missing) and computes `expiresAt` (`resetsAt + 30s` capped at 24h, else ADR-0006 §4.3 tiered backoff ladder).
2. **Idempotent Deduplication**:
   - Each written cooldown tracks a bounded recent `dedupIds` set (or checks `entry.evidence?.dispatchId === dispatchId`). If both the Worker passive probe (§2.3) and the Coordinator call `cooldown_set` for the same `dispatchId` (or same `(key, reasonKind)` within a `15s` window), the second write does **NOT** double-increment `consecutiveHits` or escalate the backoff ladder (returns `{ ok: true, applied: false, deduplicated: true, entry }`; if the second call supplies a fresher provider `resetsAt`, `expiresAt` is refined in place without bumping `consecutiveHits`).

#### `action: "cooldown_clear"` & `action: "get"`

- **`cooldown_clear` input**: `{ action: "cooldown_clear", key?: string, agent?: string, model?: string, includeModels?: boolean, all?: boolean }`.
  - Deletes matching entry/entries from `<dataDir>/cooldowns.json` and clears their `backoffHistory`, logs `cooldown_cleared` to `tar.ndjson`, syncs `tar-status` immediately, and returns `{ ok: true, clearedKeys: string[], remainingCount: number }`.
- **`get` enhancement**: Continues returning `{ ok, config, agentCatalog, meta }` (now `config.json` v5) plus compact `cooldownsSummary: { activeCount, entries }`.

### 2.2 `tar_status` Lightweight Health View (`view: "full" | "routing_health"`)

`tar_status` drops all SkillOpt/SkillLens fields (`skilloptSummary`, `attentionSnapshot`, `skilloptEventCount` per `#93`) and accepts `{ workspace?: string, view?: "full" | "routing_health" }` (default `"full"`):

- **`view: "routing_health"`** (ultra-low-token snapshot for Coordinators before `--retry-of` or Wave `k+1`):
  ```jsonc
  {
    "ok": true,
    "view": "routing_health",
    "probedAt": 1766196000000,
    "hostKind": "local",
    "concurrency": {
      "probedAt": 1766196000000,
      "countWaitingAsActive": false,
      "byAgent": {
        "claude": { "working": 2, "starting": 0, "waiting": 1, "active": 2, "cap": 2, "remaining": 0 },
        "codex": { "working": 0, "starting": 0, "waiting": 0, "active": 0, "cap": null, "remaining": null }
      },
      "omittedHostIds": []
    },
    "cooldowns": {
      "activeCount": 1,
      "entries": [
        { "key": "agent:claude", "scope": "agent", "agent": "claude", "model": null, "reasonKind": "usage_limit", "source": "auto_structured", "expiresAt": 1766199600000, "remainingMs": 3600000, "message": "5-hour usage limit reached" }
      ]
    },
    "availableAgents": [
      { "id": "claude", "available": true, "health": "cooled" },
      { "id": "codex", "available": true, "health": "ready" },
      { "id": "dsh", "available": true, "health": "ready" }
    ]
  }
  ```
- **`view: "full"`**: Includes all `routing_health` fields (`concurrency`, `cooldowns`, `availableAgents`) alongside `pluginVersion`, `environmentCapability`, `catalogSummary`, `skillProjection`, `orchestration` (`runs`/`workers`), `routing` (v5), `recentStats` (slimmed), and `liveAgents`.

### 2.3 Plugin Worker Passive Read-Only Cooldown Probe (Local Structured Chat Only)

Because `orca agent launch` / `worktree create` returns immediately after submitting the prompt (without waiting for the LLM's first turn) and Host API `agent.status.changed` explicitly strips `mainAgent.failure` (`#94` §2.2), a Path B Quick Dispatch (or manual Chat session) that hits 429/usage limit mid-turn would otherwise never populate `cooldowns.json` until a human clicked manually.

TAR bridges this gap cleanly inside the persistent plugin Worker with **six strict safety gates**:

1. **Trigger**: Host event `agent.status.changed` where `payload.mainAgent?.outcome === "failure"`.
2. **Local-Only & Zero-WSL Gate**: Only triggers when the pane belongs to `hostId === "local"` (verified via the cached `orca agent list --json` snapshot). **NEVER** calls `agent.listSessions`, **NEVER** probes remote/SSH/WSL hosts, and **NEVER** wakes stopped WSL distros.
3. **Structured-Chat-Only Gate**: Looks up `payload.paneKey` in the local `orca agent list --json` snapshot; proceeds **ONLY** when `entry.kind === "chat"` (having a valid `orcaSessionId` or `structworker_<uuid>` handle). **NEVER** reads or regex-parses Terminal PTY plain text (`source: "terminal"`).
4. **Debounced Single-Flight Read-Only CLI Probe**: Debounces `500ms` per `paneKey` (single-flight, `5s` timeout):
   - If the pane corresponds to an active Orchestration Worker (`dispatchId` known from `worker-list`), runs `orca orchestration worker-read --dispatch <id> --json --limit 5`;
   - Otherwise runs `orca agent read <orcaSessionId> --json --limit 5`.
5. **Unified Classifier & `uncertain` Exclusion**: Extracts only the newest terminal `role === "system"` message's structured `blocks[].failure` (and `providerFrame` if `tone === "error"`), and passes it through the exact same `classifyFailureForCooldown` function as `tar_config(cooldown_set)`. Missing structured `failure`, `providerRetrying`, `uncertain`, or business failures are silently ignored (`applied: false`).
6. **Observe-and-Cool Only (Zero Execution Side Effects)**: On confirmed match, writes `<dataDir>/cooldowns.json` (`source: "auto_structured"`, deduplicated by `dispatchId` or `orcaSessionId`), logs `cooldown_set` to `tar.ndjson`, immediately updates the `tar-status` **P0 Cooldown badge** (`#93` `Q3=A`), and posts `router.updated` to the Panel. The passive probe **NEVER** launches, retries, stops, or interrupts any Agent session.

---

## 3. Path A Bundled Skills (`/team-router` & `/team-role`) Failover Iron Rules (`Q3=A`)

Both bundled skills (`plugins/team-agent-router/skills/team-router/SKILL.md` and `skills/team-role/SKILL.md`) are updated for v0.5 to remove all SkillLens/SkillOpt/`/skillopt-review` references (`#93`) and embed the following **5-Step Failover Iron Rules** for Coordinators:

1. **铁律 1 — 先双源取证，绝不盲判**：
   - 收到 Worker 失败、异常退出或 `escalation` 后，先执行 `orca orchestration worker-show --dispatch <id> --json --full` 核验 `worker.state`、`dispatch.failureCount`、`projection.liveness.verdict` 与 `projection.stage`；
   - 再读取 `orca orchestration worker-read --dispatch <id> --json --limit 10`（或检查 Run Mailbox `escalation` 载荷）提取结构化 `blocks[].failure` / `failureKind` / `resetsAt` / `detail.text`。绝不凭单句 `worker-show.lastError` 或 `agent.status.changed` 盲断为 429/额度耗尽。
2. **铁律 2 — 严守 `uncertain` 禁盲重硬边界**：
   - 若命中 `#94` 任何 `uncertain` 态（`worker.state` 为 `starting` / `start_unknown`、回执 `state: "outcome_unknown"`、`liveness.verdict === "unverifiable"`、`failure.kind === "providerRetrying"`、或活体仅现 `stage.modelWait`），**严禁执行 `--retry-of`，严禁调用 `tar_config(cooldown_set)`**。须先人工核实或明确 `worker-stop` / `worker-abandon` 确认已终结后再决策。
3. **铁律 3 — 区分业务失败与基础设施/额度故障**：
   - `worker_done --outcome failed`（测试未过、代码报错、评审不通过）、`contextFull`、`providerSafetyStopped`、`cancelled` 与 `observation.agentWait`（等待人工授权）属于正常业务/交互结果：**不触发 Agent 冷却，不切备用链**。
4. **铁律 4 — 先上报冷却，再按备用链 `--retry-of`，分清清理边界**：
   - 确认为额度耗尽 / 429 / 过载 / 认证或余额异常 / 模型不可用后：
     1. **先上报冷却**：调用 `tar_config(action="cooldown_set", agent, model?, failureKind, detailText?, httpStatus?, resetsAt?, dispatchId)`，让服务端分类器锁定冷却粒度与 TTL（同步保护本 Run 后续波次与面板 Quick Dispatch）；
     2. **再按序重试**：选取 `fallbackCandidates[]` 中下一健康候选，直接执行预编译的 `retryCommand`（同机省略 `--worktree` 自动复用 `id:<worktree_id>`；配对机保留 `--on <server>`）；**仅当**收到 `worker_workspace_gone`（`effectsApplied: false`）才改用 `retryRecreateWorktreeCommand`（`--worktree new-child`）；
     3. **终端清理边界**：自然 `failed` 且 `owned` 的旧终端由 Orca `U0`/`W0` 在 `--retry-of` 时自动异步释放，无需手工抢跑；但若前置走了 `worker-abandon`、决定放弃继续重试、或失败回执明确给出 `worker-release` 恢复提示，必须显式执行 `orca orchestration worker-release --dispatch <id>`。
5. **铁律 5 — 尊重跨 Agent 3 次 `circuit_broken` 止损与多波次轻量复用**：
   - Orca 的 `failure_count >= 3`（`circuit_broken`）按 **Task 跨 Agent 累加**（启动失败、进程崩溃、非停止态 `worker-abandon` 各 `+1`；预检拒单 `effectsApplied: false`、`worker-stop`、`worker_done --outcome failed` 为 `+0`）；
   - 一旦 Task 触发 `circuit_broken`，**严禁**技能自动调用 `task-create` 新建替代 Task 绕过宿主 3 次熔断保护！Coordinator 必须立即止损、清理残留终端（若需 `worker-release`），并向用户清晰汇报已尝试的 Agent 与失败证据（或发起 `Decision Gate` 等待人工拍板）；
   - 多波次 Run 中，若波次 `k` 触发了新冷却，拉起波次 `k+1` 前先调用轻量 `tar_status(view="routing_health")` 核对水位与冷却态，直接复用 `tar_plan_team` 已预编译的 `fallbackCandidates[]` 切至健康跳；仅当某任务所有预编译候选全部耗尽时，才重新调用 `tar_plan_team` 重算。

---

## 4. Path B: Local Panel Quick Dispatch & Confirm Dispatch Failover Contract (`Q4=A`)

### 4.1 Hard Red Lines (Non-Negotiable)

1. **Non-Local Hard-Disable (`Q4=B`)**: On `paired-server`, `ssh`, and `wsl` workspaces, Quick Dispatch and Confirm Dispatch remain completely disabled (`REMOTE_HOST_DISPATCH_UNSUPPORTED`), displaying an honest banner directing the user to Path A (`tar_plan_team` + `orca orchestration`).
2. **`uncertain` Immediate Halt**: Any `uncertain` launch result (`agent_session_operation_unknown`, `agent_session_operation_expired`, `worktreeCreateOutcome: "unknown"`, `timeout`, `replayed === true`, or failed receipt carrying `hasLaunchHandle` / `hasResidualResources`) halts the failover loop immediately — **zero automatic retry or hop switch** — and displays the recovery handle / `--retry-launch` inspection guidance.
3. **Zero Post-Launch Auto-Relaunch**: Once `orca agent launch` or `orca worktree create` succeeds (`ok: true`), TAR NEVER automatically relaunches a standalone session if it later exits or errors (to prevent duplicate writes and respect `agent.status.changed` stripping `failure`); protection for *subsequent* dispatches is provided passively by §2.3.
4. **Zero Silent Host-API Fallback**: Never falls back to Host API `agent.launch` / `workspace.create` (which drop `--model`/`--effort`/`--surface` and truncate at 4,096 chars).

### 4.2 Path B Failover State Machine

```mermaid
stateDiagram-v2
    [*] --> CheckHost: Panel Dispatch Request
    CheckHost --> RefusedRemote: hostKind != local (Q4=B)
    CheckHost --> CompileChain: hostKind == local

    CompileChain --> ExplicitConfirmExec: bypassAutoFailover == true (Confirm Dispatch)
    CompileChain --> PreflightWalk: bypassAutoFailover == false (Quick Dispatch)

    PreflightWalk --> ExhaustedConfirm: No eligible hop (all_full / all_cooled)
    PreflightWalk --> UnavailableAbort: All hops unavailable
    PreflightWalk --> ExecuteHop: First eligible hop h_k

    ExecuteHop --> Succeeded: CLI ok == true & hasLaunchHandle
    ExecuteHop --> UncertainHalt: errorClass == uncertain | timeout
    ExecuteHop --> WorkspaceAbort: Workspace-level pre-launch error (e.g. NOT_A_GIT_REPO)
    ExecuteHop --> PrelaunchAdvance: Agent-level pre-launch refusal (effectsApplied == false)

    PrelaunchAdvance --> RecordPrelaunchCooldown: cli_missing / auth / capability
    RecordPrelaunchCooldown --> ExecuteHop: Next eligible hop h_j exists (j <= 3)
    RecordPrelaunchCooldown --> AllAttemptsFailed: No eligible hop left

    ExplicitConfirmExec --> Succeeded: CLI ok == true & hasLaunchHandle
    ExplicitConfirmExec --> UncertainHalt: errorClass == uncertain | timeout
    ExplicitConfirmExec --> ConfirmFailed: Any pre-launch error (no silent divert)

    Succeeded --> DiscloseSwitch: selectedHopIndex > 0
    Succeeded --> DoneQuiet: selectedHopIndex == 0 (zero desktop notification)
    DiscloseSwitch --> [*]
    DoneQuiet --> [*]
```

#### Exact Pre-Launch Failure Classification Split (Path B)

| Failure Category | Representative Error Codes / Signals | Action in Quick Dispatch (`bypassAutoFailover: false`) | Auto-Cooldown Written? |
| --- | --- | --- | --- |
| **Workspace / Invocation Errors** | `NOT_A_GIT_REPO`, `REMOTE_HOST_DISPATCH_UNSUPPORTED`, `SUPERVISED_DISPATCH_FORBIDDEN_IN_PLUGIN`, `LINEAGE_PARENT_AMBIGUOUS`, `Setup decision required`, `selector_not_found`, `selector_ambiguous` | **Abort immediately** (switching Agents cannot fix workspace/Git preconditions) | **No** |
| **Agent-Level Deterministic Pre-Launch Refusals** | `errorClass === 'pre-launch' && !uncertain`: `worker_agent_unavailable` / `not_installed`, `ENOENT`, `capability_unsupported`, `incompatible_runtime`, `authentication_required`, `authentication_unconfigured`, `unauthorized`, first-send `invalid_argument` | **Auto-advance** to next eligible hop in `fallbackChain[0..3]` (bounded by remaining hops, zero loops) | **Yes** (`source: "auto_prelaunch"`, `cli_missing` for `not_installed`/`ENOENT`, `auth_or_billing` for auth codes; **No** for `invalid_argument`/`capability_unsupported` which are param mismatches) |
| **`uncertain` / `timeout`** | `agent_session_operation_unknown`, `agent_session_operation_expired`, `worktreeCreateOutcome: "unknown"`, `runtime_timeout`, `ETIMEDOUT`, `replayed === true`, `hasLaunchHandle` on error | **Halt immediately** (`uncertain: true`); show recovery handle/command | **No** |

#### Exhausted Pre-Flight Handling (Zero Silent Forced Launch)

- **`serialized_all_full`** (all installed healthy hops at `Concurrency Cap` under `spillover`, or primary full under `serial`): Quick Dispatch does **NOT** silently launch; returns `{ ok: false, code: "ALL_CANDIDATES_AT_CONCURRENCY_CAP", requiresConfirmation: true, candidatesStatus }` so the Panel prompts **“等待并发释放 / 仍强制启动（Confirm Dispatch）”**.
- **`degraded_all_cooled`** (all installed hops in active cooldown): Quick Dispatch does **NOT** silently launch; returns `{ ok: false, code: "ALL_CANDIDATES_COOLED", requiresConfirmation: true, earliestExpiresAt, remainingMs, candidatesStatus }` so the Panel prompts **“临时解除冷却并启动 / 手动选择候选”**.

### 4.3 Confirm Dispatch Explicit Override & Panel Cooldown RPCs

1. **Confirm Dispatch Drawer Contract (`ConfirmDispatchDrawer`)**:
   - Displays the compiled **Fallback Chain** (`Primary` + `Backup 1..3`) as compact selectable capsules annotated with live state (`就绪`, `并发 2/2 满载`, `冷却中 12m`, `不可用`), pre-selecting the first healthy hop (with an honest banner if Primary was bypassed).
   - Provides a **1-click “上报冷却 / 立即恢复”** action right inside the drawer and in `StatusView`, backed by two Panel RPCs sharing the exact same `CooldownStore` service as `tar_config`:
     - `router.cooldown.set`: `{ agent, model?, reasonKind?, scope?, preset?, ttlMs?, message? }`
     - `router.cooldown.clear`: `{ key?, agent?, model?, includeModels?, all? }`
   - Submitting from Confirm Dispatch ALWAYS passes **`bypassAutoFailover: true`** on `router.quickDispatch`:
     - Respects the human's exact `(agent, model, effort, surface, workspaceIsolation)` selection and **never silently switches away** on pre-launch failure;
     - Supports optional explicit override flags `forceBypassConcurrency: true` (when launching despite `cap_full`) and `clearCooldownBeforeLaunch: true` (when user explicitly confirms launching a cooled candidate, atomically clearing that hop's cooldown first).
2. **Surface Fidelity on Every Path B Hop**:
   - Every evaluated hop runs `evaluateRouteFidelity(..., { executionPath: 'quick-dispatch', createsWorktree: workspaceIsolation === 'new-child' })`, automatically preserving `dsh` `--model`/`--effort` and Claude `chatEfforts` via `--surface chat` (`Q3=B`), while stripping `opencode --model` on `new-child`.

### 4.4 Explicit Failover Disclosure Contract

- **Primary Launch (`selectedHopIndex === 0`, no failover)**:
  - `failoverDisclosure: null`; **zero desktop notifications** (preserving ADR-0003 §3.3 low-noise rule).
- **Failover Occurred (`selectedHopIndex > 0`, via pre-flight skip OR pre-launch refusal advance)**:
  - `router.quickDispatch` returns a structured `failoverDisclosure`:
    ```ts
    export interface FailoverDisclosure {
      switched: true;
      stage: 'preflight' | 'prelaunch';
      from: { agent: string; model: string; effort: string };
      to: { agent: string; model: string; effort: string; hopIndex: number; surface: string | null };
      reasonCode: 'cooled_agent' | 'cooled_model' | 'cap_full' | 'unavailable' | 'prelaunch_refused';
      reasonSummary: string;           // e.g. "claude 并发已满 (2/2)" or "claude 冷却中 (剩余 12m)"
      skippedHops: HopSkipReason[];
      cooldownKey?: string | null;
    }
    ```
  - **Dual Disclosure**:
    1. **Panel Banner**: Renders a persistent dismissible banner (`已从 <from.agent> 切至 <to.agent>（原因：<reasonSummary>）`) with a quick link to `StatusView` (and 1-click "解除冷却" when applicable);
    2. **Exactly 1 Concise Desktop Notification** (`notifications.show`): Title `"Team Agent Router · 已切换备用路由"`, body `"已从 <from.agent> 切至 <to.agent>（<reasonSummary>）"` — ensuring the user is immediately informed even when `--focus` moves focus from the narrow sidebar to the newly opened terminal/chat.

---

## 5. Slimmed `TAR-META`, `plan.json`, `plans/` GC & `tar.ndjson` Contract (`Q5=A`, Inheriting `#93` `Q2=C`)

With SkillLens and SkillOpt completely removed from `team-agent-router` v0.5 (`#93`), all telemetry-harvesting bloat is stripped while keeping minimal, high-signal troubleshooting and failover audit data:

### 5.1 `--spec-file` Line-2 `TAR-META` (`v: 2`)

- Line 1 remains a clean single-line human title (`# [<Role Name>] <Concise Task Title>`).
- Line 2 advances to **`v: 2`** (strict single-line JSON, `<= 1 KiB`), dropping `personaSha256` and adding minimal failover provenance so `orca orchestration brief --dispatch <id>` alone reveals whether spillover/failover occurred:

```html
<!-- TAR-META: {"v":2,"planId":"plan_1766196000000_a1b2c3","planTaskId":"t1","roleKey":"builtin/reviewer","track":"balanced","isolation":"current","writeTools":false,"plannedPrimaryAgent":"claude","selectedAgent":"codex","selectedModel":"gpt-5.4","selectedEffort":"high","routingDecision":"spilled_over","hopIndex":1} -->
```

- **Backward-Compatible Parser**: `parseTarMetaFromSpec(markdown)` accepts `v === 1 || v === 2` so in-flight v0.4 tasks parse cleanly during upgrade.

### 5.2 `<dataDir>/plans/<planId>/plan.json` (`schemaVersion: 2`) & Pure TTL GC

- **`plan.json` (`0600`)**: Advances to `schemaVersion: 2`, removing `personaSha256` and SkillOpt metadata, retaining:
  - `schemaVersion: 2`, `planId`, `createdAt`, `mode`, `workspacePath`, `hostKind`, `hostId`, `environmentCapability`, `writeConflictMatrix`, `concurrencySerializationEdges`, `fidelityAdjustments`, and `tasks[]` (`planTaskId`, `roleKey`, `roleLayer`, `track`, `plannedPrimary`, `selectedHopIndex`, `routingDecision`, `skipReasons`, `fallbackChainSummary`, `isolation`, `writeTools`, `specFilePath`).
- **Pure 7-Day / 200-Plan Lazy GC (`gcPlansDir`)**:
  - Permanently removes `collectProtectedPlanIds` (`watermark.json` / `origin.json` scanning);
  - Deletes plan directories older than **7 days** (`PLANS_TTL_MS`), then prunes oldest remaining directories beyond **200 plans** (`PLANS_MAX_COUNT`);
  - Permanently removes `<dataDir>/skillopt/session-index.json` (and the entire `<dataDir>/skillopt/` directory per `#93` `Q2=C`). Any transient runtime correlation between recent Path B Quick Dispatch launches and `paneKey` / `sessionHandle` is kept solely in a bounded in-memory LRU map (`max 64 entries`, zero disk I/O).

### 5.3 Slimmed `tar.ndjson` Audit Log (8 Low-Volume Event Types)

- Keeps `atomic-fs` serialized append and `2 MiB` × `max 3` archive rotation (`tar.archive.<epoch>.ndjson`).
- **Permanently removed noisy/obsolete event types**: `tool_after` (hook deleted), `agent_status` (high-frequency status churn), `skillopt_*`, `resolve_member`, `tar/complexity-missing`, `tar/subagent-observed`, `tar/swarm-observed`.
- **Retained 8 low-volume troubleshooting & failover audit event types**:

| Event | Trigger | Minimal Payload Fields |
| --- | --- | --- |
| `plan_created` | `tar_plan_team` success | `planId`, `mode`, `hostKind`, `taskCount`, `spilloverCount`, `failoverCount`, `serializedCount`, `conflictCount`, `fidelityAdjustmentCount` |
| `quick_dispatch` | Path B launch success | `quickDispatchId`, `roleKey`, `track`, `agent`, `model`, `effort`, `surface`, `mode`, `hopIndex`, `routingDecision`, `terminalId`, `workspaceId` |
| `quick_dispatch_failed` | Path B launch abort/halt | `quickDispatchId`, `roleKey`, `agent`, `code`, `errorClass`, `uncertain`, `attemptedHops` |
| `failover_switched` | Any hop substitution (`hopIndex > 0`) | `path` (`path_a_plan` \| `path_b_quick_dispatch`), `refId` (`planId` \| `quickDispatchId`), `stage` (`preflight` \| `prelaunch`), `fromAgent`, `fromModel`, `toAgent`, `toModel`, `toHopIndex`, `reasonCode` |
| `cooldown_set` | Cooldown written (MCP / Panel / Passive Probe / Pre-Launch) | `key`, `scope`, `agent`, `model`, `reasonKind`, `source`, `ttlMs`, `resetsAtSource`, `consecutiveHits`, `dispatchId?` |
| `cooldown_cleared` | Manual recovery (`cooldown_clear` / Panel) | `clearedKeys`, `trigger` (`manual_panel` \| `manual_mcp` \| `clear_all`) |
| `cooldown_auto_healed` | Auto-expiry or catalog probe self-heal | `key`, `agent`, `reasonKind`, `trigger` (`catalog_probe_available` \| `expired`) |
| `config_update` / `config_auto_recommend` | v5 routing/policy mutation | `configVersion: 5`, `action` |

---

## 6. Terminology Alignment & Glossary Check

- **Zero Edits to Root `GLOSSARY.md`**: Per `#97` parallel-branch guardrails, root `GLOSSARY.md` is intentionally NOT modified on branch `mm-zcx/tar-97`.
- **Canonical Term Reuse**: This contract exclusively reuses canonical domain terms already locked in root `GLOSSARY.md` (**Team Advisor**, **Coordinator Chat**, **Orchestration Run**, **Worker**, **Decision Gate**, **Quick Dispatch**, **Confirm Dispatch**, **Surface**, **Chat Session**, **Terminal Session**, **Workspace Isolation**, **Write Conflict Matrix**, **Readonly Workspace Manifest**, **Role Brief**, **Routing Track**) together with the four new routing terms defined in ADR-0006 §5 (**Fallback Chain**, **Concurrency Cap**, **Concurrency Spillover**, **Agent Cooldown**).
- **No Additional Glossary Entries Required**: Contract identifiers introduced here (`fallbackCandidates`, `failoverPlaybook`, `cooldown_set`, `cooldown_clear`, `routing_health`, `bypassAutoFailover`, `failoverDisclosure`, `TAR-META v2`) are protocol/implementation symbols and intentionally excluded from `GLOSSARY.md` per `GLOSSARY-FORMAT.md`.

---

## 7. Alternatives Considered & Consequences

### Alternatives Considered

1. **Flat `candidates[0..3]` array with explicit `--worktree "id:<worktree_id>"` (`Q1-B`) or second `tar_plan_team` call on failure (`Q1-C`)**:
   - *Rejected*: Forcing Coordinators to splice `worktree_id` invites shell mistakes when `#94` proved omitting `--worktree` auto-inherits `id:<worktree_id>`; re-calling `tar_plan_team` wastes an MCP round-trip and creates orphan spec files even though `--retry-of` forbids `--spec`.
2. **Disable Worker passive Structured Chat cooldown probe (`Q2-B`) or trust raw LLM `cooldown_set` without server classifier (`Q2-C`)**:
   - *Rejected*: Disabling the gated passive probe leaves Path B mid-turn 429/quota hits completely uncooled (since synchronous `agent launch` returns before LLM turn 1); removing server-side classification lets Coordinator misjudgments poison `cooldowns.json` with business failures or `uncertain` states.
3. **Auto-create a fresh Task to bypass Orca's 3-strike `circuit_broken` fuse (`Q3-B`)**:
   - *Rejected*: Defeats Orca's intentional 3-failure safety boundary and risks runaway retry loops across broken credentials or bad specs.
4. **Silent auto-switch on Confirm Dispatch & banner-only failover disclosure (`Q4-B`), or no pre-launch advance on Quick Dispatch (`Q4-C`)**:
   - *Rejected*: Overriding an explicit Confirm Dispatch pick violates user intent; suppressing the single failover-only desktop notification causes `--focus` to hide the Panel banner so switches feel silent; halting Quick Dispatch on a deterministic `not_installed` pre-launch refusal wastes an extra click.
5. **Freeze `TAR-META` v1 with `personaSha256` and keep high-frequency `agent_status` logs in `tar.ndjson` (`Q5-B`)**:
   - *Rejected*: Leaves SkillLens residue behind after `#93` and bloats `tar.ndjson` with every status tick while depriving `orca orchestration brief` of immediate spillover/failover visibility.

### Consequences & Downstream Handoff

- **Positive**:
  - Closes the full failover loop across both Path A (`tar_plan_team` → `--retry-of` → `tar_config(cooldown_set)` → `tar_status(view="routing_health")`) and Path B (`Quick Dispatch` pre-flight + pre-launch failover + `Confirm Dispatch` explicit override + passive local Structured Chat mid-turn cooldown detection) within the strict 5-tool / 5-capability / 0-hook v0.5 budget.
  - Preserves every `#94` Orca `1.4.314` safety invariant (`createsWorktree` reuse fidelity, `U0`/`W0` vs `worker-abandon` cleanup, 3-strike `circuit_broken` respect, zero WSL wakeup, and hard `uncertain` halt).
- **Direct Handoff to v0.5 Final Spec Synthesis & Implementation**:
  1. Merge ADR-0006 (`#95`), ADR-0007 (`#97`), `#93` slimming ruling, and `#96` narrow-sidebar prototype into `docs/specs/team-agent-router-v0.5-failover-and-slimming.md`.
  2. Implement `classifyFailureForCooldown` as a single shared pure module (`src/core/failover-classifier.js`) consumed by `tar_config(cooldown_set)`, Path B pre-launch refusal handling, and the Worker passive Structured Chat probe so all three entry points enforce identical `uncertain` and business-failure boundaries.
  3. Update `skills/team-router/SKILL.md` and `skills/team-role/SKILL.md` with §3's 5-Step Failover Iron Rules and zero SkillOpt references, and add unit/integration tests covering `retryCommand` vs `retryRecreateWorktreeCommand` (`opencode`/`dsh`), `dispatchId` idempotent cooldown dedup, Path B `uncertain` halt, `bypassAutoFailover: true`, `failoverDisclosure`, and `TAR-META` `v: 1 | 2` parsing.
