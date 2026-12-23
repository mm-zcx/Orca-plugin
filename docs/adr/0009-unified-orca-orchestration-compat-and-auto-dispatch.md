# ADR-0009: Single Orca Orchestration Compatibility Layer, Demand-Driven Auto-Dispatch, Worker Deterministic Pre-Computation, and Unified Runtime Self-Healing

- **Status**: Accepted
- **Date**: 2026-12-20
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [单一 Orca 编排兼容层与「需求驱动自动分配 + Worker 确定性预计算」契约](https://github.com/mm-zcx/Orca-plugin/issues/111)
- **Parent Map**: [Orca 统一插件合并与编排并发降本规划地图](https://github.com/mm-zcx/Orca-plugin/issues/105)
- **Prerequisite Research & Preceding ADRs**:
  - [实测 Orca 1.4.315 原生编排兼容面、双 CLI 重叠清单与合并 Token 基线](https://github.com/mm-zcx/Orca-plugin/issues/110)（`research/orca-1.4.315-compat-and-token-baseline:docs/research/orca-1.4.315-compat-and-token-baseline.md`）
  - [ADR-0008](./0008-unified-plugin-identity-config-and-migration.md)（`#107`：`Orca FlowDeck` 身份、`modules.smartRouting` 单开关、`<dataDir>/config.json` v1 单头配置与 5 级解析优先级、`flowdeck-work` + `flowdeck-env` 双状态栏、8 权限 / 4 事件 / 1 只观测 Hook）
  - [ADR-0004](./0004-tar-orca-orchestration-contract.md)（Path A/B 双执行面、`Q3=B` Surface 保真、`Q4=B` 非本机硬禁）、[ADR-0006](./0006-tar-fallback-chain-concurrency-cooldown.md)（三层 4 跳备用链、跨工作区并发溢出分流与双粒度冷却）、[ADR-0007](./0007-tar-dual-path-failover-contract.md)（Path A `--retry-of` 与 Path B 故障转移状态机、6 门控被动冷却探针）
- **Maintainer Sign-off**: `Q1=B / Q2=A / Q3=A / Q4=A / Q5=A`（2026-12-20）
- **Downstream Consumers**: `#108`（窄侧栏合并信息架构与交互原型）、`#109`（MCP 工具面收敛与最小上下文 Token 预算）、`#106`（统一插件实施规格与零冲突实施切片）

---

## Context

`Orca FlowDeck` (`ADR-0008`) unifies legacy `mattpocock-deck` (v0.3.0) and `team-agent-router` (v0.5.0) around two maintainer mandates recorded on `#105`:

1. **Orca Native Orchestration Compatibility as Supreme Red Line**: All parallel multi-worker execution MUST ride on Orca `>=1.4.314` (`1.4.315` verified) native `orchestration` — zero `--from` spoofing, zero custom scheduler, zero WSL wakeup, strict `uncertain` halt, and fail-closed non-local boundaries.
2. **Demand-Driven Auto-Dispatch + Concurrency Resilience + Token/Speed Gains**: When a person submits work in Demand/Board/Map ("我在需求里提需求，你来自动分配解决就行"), FlowDeck's persistent Worker should deterministically classify, route, protect against rate limits/saturation, and pre-compute orchestration packs offline in Node code (`0` routing LLM tokens, ~86% Coordinator payload reduction measured in `#110` §3.4).

Primary-source inspection in `#110` exposed four concrete problems that this ADR resolves as one cohesive execution contract:

1. **~4,000 Lines of Duplicated CLI Wrappers with Complementary Defects**: Legacy Deck (`orca-cli.ts`, 1,541 lines) and TAR (`orca-catalog.js` / `orca-dispatcher.js` / `concurrency-tracker.js`, 2,456 lines) duplicated `orca` CLI execution while each missing safety guardrails the other had — Deck lacked `--environment local`, `ORCA_*` env stripping, `uncertain` classification, `dsh`/`chatEfforts` auto `--surface chat`, and 5-level host classification; TAR lacked absolute CLI path probing, 10-minute path cache, UTF-8 argv byte limits, explicit `shell: false`, stderr sanitization, and missed Orca `1.4.315`'s `relayed-wsl:` selector (misclassifying it as `ssh`).
2. **Unclear Boundary Between Direct Single-Ticket Execution and Multi-Worker Orchestration**: Legacy plugins had no unified rule deciding when a submitted demand runs directly as a single session (Path B) versus launching a Coordinator Chat for an Orca Orchestration Run (Path A), nor automatic worktree collision protection when a workspace already has an active `working` ticket.
3. **27k-Char Coordinator Payload Bloat & 2–3 Redundant MCP Round-Trips**: Having a Coordinator Chat call `tar_catalog_search` + `tar_plan_team` + `tar_status` injected `34,879 chars` (`~9.9k tok`) plus `5,601 chars` of `team-router/SKILL.md` before Wave 1 could start. Pre-computing everything deterministically in the Worker collapses Coordinator startup payload to `~4.9k chars` (`-85.7%`) and `0` routing MCP round-trips.
4. **Duplicate Polling, Status Clutter & Double Popups**: Running Deck and TAR side by side polled `orca agent list` independently, split P0 status alerts across `deck-workroute` and `tar-status`, and risked firing overlapping desktop notifications on Worker failure, dwell timeouts, and failover switches.

---

## Decision Summary (Maintainer Sign-off)

| ID | Topic | Ruling | Binding Contract |
| --- | --- | :---: | --- |
| **Compat** | Single Orca CLI & orchestration compat layer (`#110` grounded) | **Locked** | Consolidate all `node:child_process` calls into `plugins/flowdeck/src/orca-compat/` (5 modules, statically audited); strip 6 `ORCA_*` env vars + pin `--environment local`; fix `^relayed-wsl:` 5-level host classification; probe Orca `>=1.4.314` Runtime Capabilities with fail-open baseline & future Host API feature-detection hook; enforce zero `--from` spoofing, `uncertain` hard halt, and full cross-hop Surface Fidelity. |
| **Q1** | 0-Token demand track classification & Role Persona matching | **B** | When `modules.smartRouting === true`, run 3-tier deterministic track classification (explicit labels/metadata → title + first 1,000 chars keyword scoring → fallback default) with Level 1/2 manual override; **unconditionally match and inject the highest-scoring Role Persona (no `>=0.55` confidence gate)** with deterministic 3-step tie-breaking and 0-score track-mapped built-in fallback (`deep→builtin/architect`, `balanced→builtin/researcher`, `execution→builtin/implementer`); reserve offline Role Brief byte budget hook for `#109` (`0` persona body in `coordinator-pack.md`); completely disabled when `modules.smartRouting === false`. |
| **Q2** | Path B single-ticket direct vs Path A Coordinator orchestration threshold | **A** | Local single independent ticket (no open child tree, non-Map, user did not opt into orchestration) runs **Path B** directly with zero Coordinator token overhead, and auto-escalates `current → new-child` Ticket Worktree on local Git repos when another ticket is already `working` in that workspace (non-Git folder stays `current` with notice); `>=2` tickets, Map/parent with `>=2` open children, non-local host, or explicit user opt-in routes to **Path A** (Coordinator Chat + Orca native `orchestration`). |
| **Q3** | Compact `coordinator-pack.md` inline depth & exhaustion gate | **A** | Worker materializes per-ticket `--spec-file` (`[#<n>]` prefix, `FLOWDECK-META v3`, `flowdeck_issue_report` + `worker_done` guardrails per `ADR-0010` `Q2=A`) and full 4-hop `plan.json` offline; `coordinator-pack.md` inlines **only `retry-1`** per ticket (+ 1-line `retry-recreate` only when `new-child` & non-SSH) and embeds the 5-Step Failover Iron Rules (eliminating `team-router/SKILL.md` load); exhaustion of all pre-compiled hops or 3-strike cross-Agent `circuit_broken` MUST hard-gate to human escalation / `Decision Gate` (FORBID random unconfigured Agent fallback & FORBID bypass `task-create`). |
| **Q4** | Coordinator Chat launch routing & failover | **A** | When `modules.smartRouting === true`, Coordinator Chat resolves from the `balanced` track (honoring ADR-0008 5-level precedence; Confirm Dispatch can pin explicitly), skips `unavailable` / `cooled` / `cap_full(spillover)` pre-flight, auto-advances on deterministic Agent-level `pre-launch` refusals (hard-halts on `uncertain`), and discloses any hop switch (`hopIndex > 0`) via Panel banner + 1 throttled desktop notification. |
| **Q5** | `flowdeck-work` P0 tie-break & unified notification anti-double-popup | **A** | `flowdeck-work` P0 tie-break: **Pending Decision Gate > Active Agent Cooldown** (tooltip shows both counts; click opens `workroute#gates` first, then `routing#cooldowns`); background 6-gate passive cooldown probe updates P0 badge + panel banner silently (**zero desktop notification**); active Path B or Coordinator hop switch (`hopIndex > 0`) emits 1 throttled desktop notification via the single `NotificationController` (`30s/key`, `60s <= 3` burst); active orchestration suppresses duplicate single-ticket dwell popups. |

---

## 1. Single Orca Orchestration & CLI Compatibility Layer (`src/orca-compat/`)

### 1.1 Sole `node:child_process` Boundary & Static Audit Rule

All `orca` CLI invocations in `Orca FlowDeck` MUST pass through a single cohesive directory: `plugins/flowdeck/src/orca-compat/`.

- **Static Release-Audit Gate**: A mandatory unit/audit test scans every production source file under `plugins/flowdeck/src/` and `packages/flowdeck/src/` and fails the build if any file outside `plugins/flowdeck/src/orca-compat/` imports `node:child_process` or `child_process` (with explicit exception only for MCP stdio launcher/test harnesses).
- **Zero-Bypass Rule**: Neither the routing engine, WorkRoute runtime, orchestration launcher, nor migration detector may spawn `orca` directly.

### 1.2 Five-Module Interface Contract

Merging Deck `orca-cli.ts` (1,541 lines) and TAR `orca-catalog.js` / `orca-dispatcher.js` / `concurrency-tracker.js` (2,456 lines) yields five strict, non-overlapping modules:

| Module (`src/orca-compat/`) | Responsibility | Key Exported Contracts |
| --- | --- | --- |
| **`cli-transport.ts`** | Binary discovery, argv/UTF-8 guardrails, env sanitization, subprocess execution, error sanitization, host & capability probing | `resolveOrcaCliPath()`, `invalidateOrcaCliCache()`, `checkCliTextGuard()`, `runOrcaCliJson()`, `sanitizeCliErrorText()`, `classifyEnvironmentCapability()`, `probeRuntimeCapabilities()` |
| **`catalog-and-concurrency.ts`** | Agent/model catalog cache and cross-workspace active concurrency snapshot | `getAgentCatalog()`, `invalidateAgentCatalog()`, `getConcurrencySnapshot()`, `invalidateConcurrencySnapshot()` |
| **`session-actions.ts`** | Path B local controlled launch/worktree, chat/terminal send, tab rename, reference attach, `worktree ps`, VM env doctor | `launchAgent()`, `createWorktree()`, `sendChatMessage()`, `sendTerminalPrompt()`, `renameChatTab()`, `attachReference()`, `listWorktreePs()`, `runVmEnvDoctor()`, `classifyOrcaDispatchFailure()`, `classifyPathBPreLaunchFailure()` |
| **`orchestration-observer.ts`** | Path A strictly read-only orchestration observation & `--from`-free cleanup | `listRuns()`, `showRun()`, `listTasks()`, `listWorkers()`, `listGates(runId)`, `readWorker()`, `readStructuredAgentSession()`, `getBrief()`, `stopWorker()`, `releaseWorker()` |
| **`orchestration-templates.ts`** | Pure zero-side-effect CLI command compilers for Coordinator execution packs | `evaluateRouteFidelity()`, `buildRunCreateCommand()`, `buildTaskCreateCommand()`, `buildWorkerStartCommand()`, `buildRetryCommand()`, `buildRetryRecreateWorktreeCommand()` |

#### Hard Transport & Security Invariants (`cli-transport.ts`)

1. **Binary Discovery & Caching**: Resolution order `ORCA_CLI_COMMAND` → `ORCA_DEV_REPO_ROOT` → `PATH` → platform built-in absolute paths (macOS `/Applications/Orca.app/Contents/Resources/bin/orca`, Linux/Windows equivalents) with `X_OK` check, **10-minute TTL cache**, and automatic cache invalidation on `ENOENT`.
2. **UTF-8 Byte Guard & Safe Windows `.cmd` Wrapping**:
   - `checkCliTextGuard()` enforces strict UTF-8 byte limits (**POSIX `65,536 B`**, **Windows `16,384 B`**) on prompt/text argv segments; oversized prompts automatically fall back to atomic `0600` temp/spec file + short pointer prompt.
   - Rejects `CMD_UNSAFE_RE = /[%!\r\n\0]/` before `cmd.exe /d /s /c` wrapping on `.cmd`/`.bat` shims; **ALWAYS passes `{ shell: false }`** to `execFile` on direct binaries.
3. **Environment Variable Stripping & `--environment local` Pinning**:
   - Every child process `env` strips all **6** Orca ambient caller/routing variables before spawning:
     `ORCA_AGENT_SESSION_ID`, `ORCA_AGENT_SESSION_SPAWN_TOKEN`, `ORCA_TERMINAL_HANDLE`, `ORCA_STRUCTURED_SESSION`, `ORCA_ENVIRONMENT`, `ORCA_PAIRING_CODE`.
   - Every local CLI invocation explicitly appends `--environment local` (paired-server commands explicitly use `--on <server>` / `--environment <server>`), eliminating ambient remote-host misrouting.
4. **Tiered Timeouts & Buffer Ceiling**:
   - `maxBuffer`: **`8 MiB`** across all JSON commands (prevents large-repo `agent list` / `worker-list --full` truncation).
   - Timeouts: **`8s`** for `agent list` / `worktree ps` / `run-list` / `worker-list` / `gate-list` / `agent installed`; **`15s`** for `agent models` / `worker-read` / `agent read` / `status`; **`30s`** for `agent launch` / `chat rename` / `reference add`; **`120s`** for `worktree create` (accommodating repo setup hooks without false timeout → `uncertain`).
5. **Dual Error Normalization (Display Sanitization + Failover Classification)**:
   - User-visible error strings ALWAYS pass through `sanitizeCliErrorText()` (stripping `Command failed:`, `--prompt` values, and raw `orca_session_id:*` handles).
   - Failover state machines ALWAYS consume structured `classifyOrcaDispatchFailure()` & `classifyPathBPreLaunchFailure()` outputs preserving `errorClass` (`pre-launch` | `uncertain` | `workspace` | `runtime`), `effectsApplied`, `replayed`, `worktreeCreateOutcome`, `hasLaunchHandle`, and `hasResidualResources`.

### 1.3 Orca `>=1.4.314` / `1.4.315` Runtime Capabilities Probe & Future Evolution Buffer

To insulate `Orca FlowDeck` from future Orca CLI or Host API evolution without over-engineering today:

```ts
export interface OrcaRuntimeCapabilities {
  orcaVersion: string | null;           // e.g. "1.4.315"
  hostApiVersion: string | null;        // e.g. "1.10"
  probedAt: number;
  probeSucceeded: boolean;              // false => fail-open to >=1.4.314 baseline with diagnostic warning
  capabilities: ReadonlySet<string>;    // from `orca status --json` (31 orchestration.* + agent.* caps in 1.4.315)
  features: {
    orchestrationContractV1: boolean;   // orchestration.contract.v1
    workerLaunchPrefsV1: boolean;       // orchestration.worker-launch-preferences.v1
    workerAutoReleaseV1: boolean;       // orchestration.worker-auto-release.v1
    chatLineageV1: boolean;             // orchestration.chat-lineage.v1
    agentLaunchSurfaceV1: boolean;      // agent.launch.surface.v1
    dshModelV1: boolean;                // agent.launch.dsh-model.v1
    opencode2ResumeV1: boolean;         // agent-session.opencode2-resume.v1
    hostChatLaunchApi: boolean;         // Future stablyai/orca#71063 via `orca.host.has('chat.launch')`
    hostOrchestrationApi: boolean;      // Future native Host orchestration read API via `orca.host.has(...)`
  };
}
```

- **Caching & Fail-Open Baseline**: `probeRuntimeCapabilities()` runs `orca status --json` lazily (10-minute TTL, single-flight, `8s` timeout). If the probe fails transiently (timeout / busy host), it fails **open** to the verified `>=1.4.314` capability baseline and logs a single diagnostic warning — never blocking workspace activation. If `orca --version` explicitly reports `< 1.4.314`, Deck Checks surfaces an actionable upgrade banner.
- **Future Host API Buffer**: `session-actions.ts` and `orchestration-observer.ts` keep Host API adapter seams behind `features.hostChatLaunchApi` / `features.hostOrchestrationApi` (`orca.host.has(...)` feature detection). Until Orca ships those Host methods beyond Host API `1.10`, all paths transparently execute through `cli-transport.ts` with identical TypeScript return types.

### 1.4 Iron Guardrails, 5-Level Host Classification & Cross-Hop Surface Fidelity

#### (1) Non-Negotiable Orca Compatibility Red Lines
1. **Zero `--from` Spoofing**: Plugin Worker NEVER calls `run-create`, `task-create`, `worker-start`, `send`, or `gate-resolve` (Orca enforces `session_caller_chat_not_declarable` when caller session env is stripped). All orchestration mutations originate from a real Coordinator Chat/Terminal.
2. **Zero Custom Scheduler**: Parallel execution, dependency gating, mailbox messaging, and 3-strike `circuit_broken` are 100% owned by Orca native `orchestration`.
3. **Zero WSL Wakeup**: NEVER call Host `agent.listSessions` (`history:read` forbidden); NEVER run `agent models` or `agent installed` against a WSL or `relayed-wsl:` target; rely solely on in-memory `orca agent list --json` and `hostScope.omittedHostIds`.
4. **Hard `uncertain` Stop**: Any `outcome_unknown`, `agent_session_operation_unknown`, `agent_session_operation_expired`, `worktreeCreateOutcome: "unknown"`, `replayed === true`, `timeout`, `providerRetrying`, `modelWait`, or failed receipt with `hasLaunchHandle` / `hasResidualResources` halts automatic retry and cooldown recording immediately.

#### (2) 5-Level Host Capability Classification (Fixing `#110` `relayed-wsl:` Gap)

`classifyEnvironmentCapability(hostId)` evaluates selectors in strict order (first match wins):

| Priority | Match Pattern | `hostKind` | Path B Panel Dispatch | Path A `--on` Target | `--worktree new-child` | Local Model/Agent Probe |
| :---: | --- | --- | :---: | :---: | :---: | :---: |
| **1** | Empty / `undefined` / `null` / `'local'` | **`local`** | Allowed | N/A (`--environment local`) | Allowed (Git repo only) | Allowed |
| **2** | **`/^relayed-wsl:/i`** | **`relayed-wsl`** | **Hard-Refused** (`REMOTE_HOST_DISPATCH_UNSUPPORTED`) | **Hard-Refused** (`agent_server_route_refused` in Orca `1.4.315`) | **Forbidden** | **Forbidden** (Zero WSL wakeup) |
| **3** | `/^wsl(?::\|$)/i` | **`wsl`** | **Hard-Refused** | **Hard-Refused** | **Forbidden** | **Forbidden** (Zero WSL wakeup) |
| **4** | `/^(?:paired\|server\|env\|environment\|orca-server):/i` | **`paired-server`** | **Hard-Refused** (`Q4=B`) | Allowed (`--on <server>`, no `--worktree current`) | Allowed with remote `--repo id:<repoId>` | Local probe only; remote retry strips `--model`/`--effort` |
| **5** | Any other non-empty `hostId` | **`ssh`** | **Hard-Refused** (`Q4=B`) | **Forbidden** (`worktree_execution_host_unresolved`) | **Forbidden** | **Forbidden** (never downgrade to local scan) |

#### (3) Cross-Hop Surface Fidelity Matrix (`evaluateRouteFidelity`)

Every candidate hop (`hopIndex = 0..3`) is evaluated independently per execution context (inheriting ADR-0006 §2.2 + Orca `1.4.315` `#110` §1.3):

| Agent | Path A Initial `worker-start` | Path A `--retry-of` Reuse (`createsWorktree: false`) | Path A `--retry-of` Recreate (`worker_workspace_gone`, `createsWorktree: true`) | Path B Panel `launch` / `worktree create` |
| --- | --- | --- | --- | --- |
| **`dsh`** | Strip `--model` & `--effort` (`worker-start` has no `--surface`; Terminal pref rejects) | Strip `--model` & `--effort` | Strip `--model` & `--effort` | Preserve `--model` & `--effort`, force `--surface chat` |
| **`opencode` / `opencode2`** | `new-child`: strip `--model` & `--effort`; `current`: preserve (strip `--effort` on `#variant`; non-default terminal effort requires `opencode2`) | **Preserve `--model` & `--effort`** (`createsWorktree === false` bypasses new-worktree rule; strip `--effort` on `#variant`) | Strip `--model` & `--effort` | `new-child`: strip `--model` & `--effort`; `current`: preserve |
| **`claude` (`chatEfforts`)** | Step down to highest terminal-safe effort in `efforts[]` | Step down to highest terminal-safe effort | Step down to highest terminal-safe effort | Preserve `chatEffort`, force `--surface chat` |
| **`antigravity`** | Preserve `--model`; preserve `--effort` when supported by catalog (`effortsKnown === false` → strip `--effort`) | Same | Same | Same |
| **`pi` / `omp`** | Validate `provider/id` (`pi`) / catalog; strip invalid model + linked effort | Same | Same | Same |
| **`zcode` / `supportsModel: false`** | Strip `--model` & `--effort` (`invalid_argument` guard) | Same | Same | Same |

---

## 2. Demand-Driven Auto-Classification & Auto-Dispatch (`Q1=B`, `Q2=A`, `Q4=A`)

### 2.1 Zero-Token Three-Tier Deterministic Track Classification (`deep` / `balanced` / `execution`)

When `modules.smartRouting === true`, FlowDeck classifies every ticket/demand deterministically in Node (`0` LLM tokens) before compiling its Fallback Chain:

1. **Tier 1 — Explicit Label / Metadata Tag (Highest Priority)**:
   - Explicit track label: `track:deep` → `deep`, `track:balanced` → `balanced`, `track:execution` → `execution` (accepting aliases `heavy/carbon`, `standard/neon`, `fast/light/hydrogen`).
   - Canonical Wayfinder / workflow labels:
     - **`deep`**: `wayfinder:grilling`, `wayfinder:map`, `adr`, `architecture`, `security`, `incident`, `perf-regression`, `diagnosis`.
     - **`balanced`**: `wayfinder:research`, `wayfinder:prototype`, `spec`, `design`, `review`, `audit`, `triage`, `planning`.
     - **`execution`**: `wayfinder:impl`, `implementation`, `bug`, `fix`, `test`, `docs`, `chore`, `refactor`, `migration`.
   - If multiple label tiers appear on the same ticket, **higher reasoning tier wins** (`deep > balanced > execution`).
2. **Tier 2 — Deterministic Keyword Scoring (Title + First 1,000 Chars of Body)**:
   - Scores normalized `title` (weight **`2.0`**) and `body.slice(0, 1000)` (weight **`1.0`**) against the canonical regex sets (`DEEP_PATTERNS`, `BALANCED_PATTERNS`, `EXECUTION_PATTERNS`).
   - Highest non-zero score wins; ties break deterministically by `deep > balanced > execution` to avoid under-provisioning complex demands.
3. **Tier 3 — Deterministic Context Default (When Tiers 1 & 2 Yield No Signal)**:
   - Child implementation ticket (has `parentKey` pointing to a spec/map **or** non-empty `blockedBy` / `deps`) → **`execution`**.
   - Standalone/exploratory demand or ambiguous single ticket → **`balanced`**.
4. **Manual Override Boundary (`ADR-0008` §3.3)**:
   - **Level 1 (One-off / Confirm Dispatch)**: Explicit user-chosen `track`, `roleKey`, or `(agent, model, effort)` ALWAYS overrides auto-classification for that action without mutating config.
   - **Level 2 (Workspace Dispatch Preset)**: If `workspacePreset.smartRouting === false`, auto-classification is bypassed completely for that workspace. If `workspacePreset.agent` is explicitly pinned in Path B single-ticket dispatch, Level 2 pins that Agent directly unless the user invokes multi-ticket Orchestration Run auto-routing.

### 2.2 Unconditional Highest-Score Role Persona Matching (`Q1=B`)

Per maintainer ruling **`Q1=B`**, when `modules.smartRouting === true`, FlowDeck **does NOT apply a `>= 0.55` confidence gate**: every auto-dispatched ticket MUST be deterministically matched to a Role Persona from the active Role Roster (when `modules.smartRouting === false`, Role Persona lookup and injection are completely skipped).

> **2026-12-23 修订（#153，按 ADR-0016）**：本节的 `Q1=B` 被取代。任务默认用轨道默认角色；只有票面落在某个部门的管辖范围内才归部门角色，Step 1 的显式指定（部门、默认或单项成员 skill）仍然优先；工作区可写权限改由票本身决定，不再从角色继承。Step 2 的全名录打分和 Step 3 的平局规则不再用于编排时的归属。成员 skill 不在角色名录里，由 Worker 开工时调「角色选择」skill 加载。

1. **Step 1 — Explicit Role Pin**:
   - Check explicit `roleKey` argument (Confirm Dispatch / Map pre-flight edit) or ticket label `role:<roleKey>` / `role:<slug>`. If present and resolved in the active Role Roster, select it immediately (`matchSource: 'explicit'`).
2. **Step 2 — BM25F Deterministic Scoring (`roster-index.js`)**:
   - Construct query from ticket `title` (repeated 2× for field weight) + normalized `labels` + `body.slice(0, 1000)` and score every member in the active Role Roster (`workspace-override`, `global-override`, imported `prompts.sources`, `builtin`).
   - Select the candidate with the highest strictly positive score (`score > 0`, `matchSource: 'bm25f_top1'`).
3. **Step 3 — Deterministic 3-Level Tie-Breaking (Within `1e-6` Score Tolerance)**:
   - When multiple candidates tie for the top positive score:
     1. **Track Alignment**: Prefer candidates whose declared/configured track matches the ticket's resolved `Routing Track` (`deep` / `balanced` / `execution`);
     2. **Roster Layer Precedence**: `workspace-override > global-override > user-pack > builtin`;
     3. **Lexicographical Stability**: Ascending ASCII code-unit order on canonical `roleKey` (zero randomness, zero run-to-run jitter).
4. **Step 4 — Zero-Score Deterministic Fallback (`score === 0` Across Entire Roster)**:
   - When no term matches any Roster member (e.g., terse demand `"修一下这个问题"` or empty body), select the canonical built-in role mapped to the ticket's resolved `Routing Track` (`matchSource: 'track_default_fallback'`):
     - `deep` → **`builtin/architect`**
     - `balanced` → **`builtin/researcher`**
     - `execution` → **`builtin/implementer`**
   - If the active Roster shadows/overrides that built-in key, resolve through the overriding entry. If a custom roster somehow removed all built-in entries, pick the first lexicographical entry in the active Roster; never yield an undefined role while `modules.smartRouting === true`.
5. **Compact Role Brief Budget (Locked by `ADR-0010` `Q5=A`)**:
   - **Coordinator Isolation**: `coordinator-pack.md` includes **ONLY** `roleKey` + short role display name (e.g. `builtin/implementer`), **0 bytes** of Role Persona body text.
   - **Worker Spec Budget**: Inside each Worker's offline `--spec-file` (Path A, total `<= 12,288 B`) or Path B dispatch prompt (`<= 8,192 B`), the injected Role Persona section is capped by the shared constant **`ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072`** (locked by `ADR-0010` `Q5=A`, exported from `packages/flowdeck/src/shared/token-budgets.ts`). Oversized user-pack personas truncate cleanly at Markdown heading/section boundaries with a read-only pointer `Full persona: <personaPath>` so forced persona injection never causes runaway Worker prompt bloat.

### 2.3 Path B (Single-Ticket Direct) vs Path A (Coordinator Chat Orchestration) Decision Contract (`Q2=A`)

```mermaid
flowchart TD
    Start["Demand / Board / Map: 自动分配解决"] --> HostCheck{"hostKind === 'local'?"}
    HostCheck -- "paired-server" --> PathAPaired["Path A: Coordinator Pack (--on server, 禁 --worktree current)"]
    HostCheck -- "ssh / wsl / relayed-wsl" --> FailClosed["Fail-Closed 拒单: 仅生成只读手工指引 (零 WSL 唤醒)"]
    HostCheck -- "local" --> MultiCheck{"满足任一 Path A 触发条件?\n① 选定工单 >= 2\n② Map 或含 >=2 未关子票的父票\n③ 用户显式勾选编排/多角色/Gate"}
    MultiCheck -- "是" --> PathA["Path A: Worker 0-Token 预计算 → 落盘 specs + plan.json + coordinator-pack.md → 拉起 Coordinator Chat"]
    MultiCheck -- "否 (单张独立工单)" --> SmartCheck{"effective smartRouting?"}
    SmartCheck -- "false" --> PathBPure["Path B 纯净直跑: Global/Workspace 默认单 Agent"]
    SmartCheck -- "true" --> CollisionCheck{"本机 Git 仓 & 当前工作区\n已有另一活跃 working 票?"}
    CollisionCheck -- "是 (Git 仓)" --> EscalateWT["Path B 自动升格 Ticket Worktree (--worktree new-child) 避撞"]
    CollisionCheck -- "否 / 非 Git 目录" --> KeepIso["Path B 按配置 workspaceIsolation (非 Git 维持 current 并提示)"]
    EscalateWT --> PathBFailover["Path B 4 跳备用链 pre-flight + pre-launch 容灾 → launch/worktree + --reference + 诚实披露"]
    KeepIso --> PathBFailover
```

#### Exact Boundary Rules

1. **Path B — Single-Ticket Direct Execution (Zero Coordinator Token Overhead)**:
   - **Trigger**: ALL of the following hold:
     1. `hostKind === 'local'`;
     2. Selected target is a **single standalone ticket/demand** (`ticketCount === 1`), NOT labeled `wayfinder:map`, and has `< 2` open child tickets;
     3. User did NOT explicitly toggle "以编排模式运行 / 多角色协作 / 需人工 Gate".
   - **Active-Workspace Collision Auto-Escalation (`Q2=A`)**:
     - Before launching Path B, Worker checks the cached WorkRoute live bindings + `getConcurrencySnapshot()` for the target workspace.
     - If another distinct ticket (`otherTicketKey !== ticketKey`) is currently `working` in the same workspace AND `workspaceIsolation` resolved to `'current'`:
       - On a verified **local Git repository** (`isGitRepository === true`): automatically escalate to **`new-child` (Ticket Worktree)** with branch/worktree naming `ticket-<key>-<slug>` + native `--reference <ticketUrl>` attachment, and display an inline disclosure (`检测到 #<other> 正在当前工作区运行，已自动为 #<key> 创建独立 Ticket Worktree 避撞`).
       - On a **non-Git folder**: retain `'current'` (cannot create Git worktree) and display a concise non-blocking warning in the panel.
   - **Path B Failover Execution**:
     - Follows ADR-0007 §4 state machine verbatim: pre-flight skips `unavailable` / `cooled` / `cap_full(spillover)` hops; auto-advances on Agent-level deterministic `pre-launch` refusals (`effectsApplied: false`); aborts on workspace errors (`NOT_A_GIT_REPO`, etc.); hard-halts on `uncertain`; requires explicit confirmation on `serialized_all_full` / `degraded_all_cooled`; Confirm Dispatch passes `bypassAutoFailover: true` respecting human selection; `hopIndex > 0` triggers Panel banner + 1 throttled desktop notification.
2. **Path A — Coordinator Chat Driving Orca Native `orchestration`**:
   - **Trigger**: ANY of the following holds:
     1. `ticketCount >= 2` (selected batch on Board, Map sub-tickets, or DAG slice);
     2. Target is a `wayfinder:map` or a parent/spec ticket with `>= 2` open child tickets;
     3. `hostKind !== 'local'` (`paired-server` compiles `--on <server>` Path A pack; `ssh` / `wsl` / `relayed-wsl` fail-closed with honest read-only manual instructions);
     4. User explicitly requests Orchestration Run / multi-role review / Decision Gate supervision.

### 2.4 Coordinator Chat Launch Routing & Failover (`Q4=A`)

When launching a Path A Coordinator Chat (`orca agent launch --surface chat --focus` + `orca chat rename`):

1. **Resolution**:
   - When `modules.smartRouting === true`: resolves Coordinator `(agent, model, effort)` from the **`balanced`** Routing Track under ADR-0008's 5-level precedence (Level 1 Confirm Dispatch can explicitly pin any Agent/model with `bypassAutoFailover: true`).
   - When `modules.smartRouting === false`: resolves directly from Level 4 `dispatch` defaults (or Level 2 Workspace Preset / Level 5 machine default) without fallback hopping.
2. **Pre-Flight & Pre-Launch Failover (`Q4=A`)**:
   - Runs the same deterministic Path B failover state machine against the `balanced` track's 4-hop Fallback Chain:
     - Pre-flight skips `unavailable`, active `cooled` (`agent` or `model` scope), and `cap_full` (under `spillover`) hops;
     - Every hop is evaluated with `executionPath: 'quick-dispatch'` + `surface: 'chat'` (preserving `dsh` `--model`/`--effort` and `claude` `chatEfforts` cleanly);
     - Deterministic Agent-level `pre-launch` refusals (`effectsApplied: false`) record applicable cooldown (`cli_missing` / `auth_or_billing`) and advance to the next healthy hop;
     - Any `uncertain` launch result (`agent_session_operation_unknown`, `replayed: true`, timeout, `hasLaunchHandle`) **halts immediately** — never spawns duplicate Coordinator Chats.
   - If all hops are `cap_full` or `cooled`, returns `requiresConfirmation: true` so the Panel asks the user to confirm before forcing launch.
3. **Honest Disclosure**:
   - If `selectedHopIndex > 0`, displays a dismissible Panel banner (`编排领队已从 <from> 切至 <to>（<reason>）`) AND emits **1** throttled desktop notification (`routing_failover_switched`).
   - Registers the launched Coordinator in `ChatRegistry` + `pendingLaunches` (15-minute TTL) so WorkRoute immediately shows the pending run before the Coordinator executes `run-create`.

---

## 3. Worker Deterministic Pre-Computation & Compact Coordinator Execution Pack (`Q3=A`)

### 3.1 Zero-Token Pre-Computation Pipeline (`0` Routing MCP Round-Trips)

Before launching the Coordinator Chat in Path A, the FlowDeck Worker executes a **7-stage deterministic Node pipeline** (zero LLM calls, zero routing MCP round-trips):

```mermaid
sequenceDiagram
    participant U as User / Panel
    participant W as FlowDeck Worker (Node, 0 LLM Tokens)
    participant OC as src/orca-compat/ (Single-Flight Cache)
    participant FS as <dataDir>/plans/<planId>/ (0600)
    participant C as Coordinator Chat (Orca Native)

    U->>W: 发起需求自动分配 / Map 编排 (N tickets)
    W->>W: 1. Kahn DAG 拓扑分层 + 环检测 (fail-fast on cycle)
    W->>W: 2. 0-Token 分轨 (Q1) + 必选最高分 Role Persona (Q1=B)
    W->>W: 3. 写冲突矩阵 (路径交集 → 升格 new-child 或注入串行边)
    W->>OC: 4. getAgentCatalog() + getConcurrencySnapshot() (<=2s 单飞, 零 WSL 唤醒)
    OC-->>W: 本机可用 Agent、实时 working/starting 水位、hostKind
    W->>W: 5. 跨波次并发扣减 (deep>balanced>execution) + 双粒度冷却过滤 + 4 跳保真编译
    W->>W: 6. 只读任务收集 Readonly Workspace Manifest (<=80 文件 / 2 KiB, .gitignore 安全)
    W->>FS: 7. 原子落盘 specs/<key>.md + plan.json (完整 4 跳) + coordinator-pack.md (~4.7k chars)
    W->>OC: launchAgent(--surface chat, coordinatorPrompt ~290c) + renameChatTab()
    OC-->>C: Coordinator 启动并仅读 coordinator-pack.md (0 路由 MCP 往返)
    C->>C: 直接执行预编译 run-create → task-create --spec-file → worker-start
```

#### Stage-by-Stage Invariants

1. **Kahn DAG & Cycle Gate**: Validates `1..20` tickets (`MAX_TASKS_PER_BATCH = 20`); rejects self-dependencies or cycles immediately (`status: 'cycle_detected'`) before touching disk or launching any session.
2. **Track + Role Resolution**: Runs §2.1 & §2.2 when `modules.smartRouting === true` (or single-Agent global/workspace default when `false`).
3. **Write Conflict Matrix (`dag-planner.js`)**:
   - Normalizes declared/inferred file targets (`normalizeFilePath` / `pathsOverlap`); compares write tasks within the same topological wave.
   - Overlapping write targets on a **local Git repo** automatically escalate `workspaceIsolation` from `current` → `new-child` (explicitly disclosed in the execution pack).
   - On **non-Git folders**, **`ssh`**, or when caller explicitly pinned `current`, injects synthetic serial `--deps` edges (`writeConflictSerializationEdges[]`) so conflicting tasks never execute concurrently in the same directory.
4. **Cross-Workspace Concurrency Deduction & Cooldown Filtering**:
   - Reuses ADR-0006 §3.1–3.3 verbatim: `getConcurrencySnapshot()` merges `orca agent list --json` (`local` `working` + optional `waiting`) with `orca orchestration worker-list --terminal-state active --json --full` (paginated `nextCursor`, deduped by `structured:<orcaSessionId>` / `paneKey`).
   - Intra-wave allocation order is strictly deterministic: **`deep > balanced > execution`**, then input order.
   - Wave 0 deducts live local `active` + prior reservations in Wave 0 against `cap`; Wave `k > 0` caps intra-wave reservations against `cap` (assuming prior wave finished).
   - Under `overflowPolicy: 'spillover'` (default), saturated primary hops divert cleanly to the next healthy under-cap hop in the 4-hop Fallback Chain; under `'serial'` or `serialized_all_full`, injects `concurrencySerializationEdges[]` into `--deps` cleanly separated from user dependencies.
   - Skips hops matching active `agent:<id>` or `model:<id>:<model>` entries in `<dataDir>/cooldowns.json`; if all hops are cooled, marks `degraded_all_cooled` with `earliestExpiresAt`.
5. **Readonly Workspace Manifest (`workspace-manifest.js`)**:
   - For read-only tasks (`enableWriteTools === false`), collects a symlink-safe, `.gitignore`-aware file list capped at **`80` files / `2,048 B` / depth `5` / `200` dirs** (100% fail-open on fs errors, `15s` cache).
6. **Offline Artifact Materialization (`<dataDir>/plans/<planId>/`, dir `0700`, files `0600`)**:
   - `specs/<ticketKey>.md` (1 file per ticket; `0 bytes` injected into Coordinator context)
   - `plan.json` (`schemaVersion: 3`, full 4-hop chains, `retry-1..3`, conflict/concurrency edges, fidelity adjustments)
   - `coordinator-pack.md` (compact execution pack read once by Coordinator Chat)
   - **Pure Lazy TTL GC**: Retains 7-day TTL (`PLANS_TTL_MS`) + 200-plan cap (`PLANS_MAX_COUNT`), zero SkillOpt/watermark coupling.

### 3.2 Offline Per-Ticket `--spec-file` (`FLOWDECK-META v3`) Contract

Every materialized `<dataDir>/plans/<planId>/specs/<ticketKey>.md` strictly adheres to this 4-part layout:

```markdown
# [#111] [Architect] 单一 Orca 编排兼容层契约
<!-- FLOWDECK-META: {"v":3,"planId":"plan_...","ticketKey":"111","roleKey":"builtin/architect","track":"deep","isolation":"new-child","writeTools":true,"plannedPrimary":"claude","selectedAgent":"antigravity","selectedModel":"gemini-4-neon","selectedEffort":"high","routingDecision":"spilled_over","hopIndex":1} -->

## 任务上下文与验收要求
- 工单：#111（<url>）
- 摘要与约束：<ticket body / acceptance criteria>

## 角色指令（builtin/architect，受 `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B` 约束）
<compact Role Persona body <= ROLE_BRIEF_MAX_PERSONA_BYTES>

## 只读工作区清单（仅只读任务注入）
<bounded <= 80 files / 2 KiB>

## 工单与编排汇报护栏（必守）
1. 开工调用 `flowdeck_context`、`flowdeck_issue_get(key="111")`、`flowdeck_issue_report(key="111")`；
2. 结单前同步工单结论并再次调用 `flowdeck_issue_report(key="111")`；
3. 完成后调用 `orca orchestration send --type worker_done --outcome succeeded|failed ...` 回报。
```

> _Namespace Alignment Note (`ADR-0010` `Q2=A`)_: Tool guardrails use the canonical `flowdeck_*` namespace (`flowdeck_context`, `flowdeck_issue_get`, `flowdeck_issue_report`), while FlowDeck's observe-only `agent.tool.after` hook continues normalizing both `flowdeck_*` and legacy `deck_*` prefixes during coexistence.

- **WorkRoute `[#<n>]` Linkage Invariant**: Both `specs/<ticketKey>.md` line 1 AND `task-create --task-title "[#<ticketKey>] <Title>"` MUST retain the `[#<ticketKey>]` prefix so `extractTicketKeyFromTaskTitle()` binds Orchestration Workers directly into FlowDeck's WorkRoute console without extra metadata lookups.
- **Metadata Backward Compatibility**: `FLOWDECK-META` line 2 is single-line JSON `<= 1 KiB` (`v: 3`). FlowDeck's parser (`parseSpecMeta`) accepts legacy `<!-- TAR-META: {"v":1|2,...} -->` and `<!-- FLOWDECK-META: {"v":3,...} -->` seamlessly.

### 3.3 Compact `coordinator-pack.md` & Exhaustion Hard Gate (`Q3=A`)

> _Revision (2026-12-23, `ADR-0015`, decided in [#154](https://github.com/mm-zcx/Orca-plugin/issues/154) & implemented in `#167`/`#168`)_: the wave-by-wave execution described below is superseded. `coordinator-pack.md` now has four fixed sections: (1) Plan Principle Checklist result, (2) Integration Branch, initial start order, and per-ticket start commands with `--base-branch`, (3) embedded 5-Step Failover Iron Rules, and (4) the 15-item Coordinator Handbook (`<= 2,400 chars`; base pack budget updated from `1,500` to `4,200` per Spec §6.3 and ADR-0010, with the startup prompt noting that the handbook is in Section 4). After each merge-back, the Coordinator Chat closes the ticket on the map and re-reads the ready tasks (`frontierOnly` + `task-list --ready`); waves are only the first start order.

To lock in `#110` §3.4's **~86% Coordinator token reduction** (`34,879 chars → ~4,701–5,000 chars` for a 5-ticket 3-wave Map) and **`0` routing MCP round-trips**:

1. **Ultra-Lean Coordinator Startup Prompt (`~290 chars`)**:
   - Contains only the role statement, absolute path to `coordinator-pack.md`, wave count, ticket count, and reminder to stop and wait for Orca reactive wakeup after launching ready workers.
2. **Compact `coordinator-pack.md` Budget & Exact Contents**:
   - **Header (`~300 chars`)**: Objective, workspace path, `hostKind`, `planId`, path to full `plan.json`, and 1-line pre-flight disclosure summary (listing any spillover, cooldown skip, conflict escalation, or fidelity strip).
   - **Pre-Compiled `run-create` (`1 line`)**: Exact `--environment local` (or `--on <server>`) command.
   - **Wave-by-Wave Task Table & Ready Commands (`~3.2k chars` for 5 tickets)**:
     - For each ticket: `task-create --task-title "[#<key>] <title>" --spec-file "<absPath>" [--deps ...]` + `worker-start --task <id_#key> ...` (already surface-fidelity-adjusted for `dsh`/`opencode`/`claude`/`antigravity`) + **ONLY `retry-1`** (the single highest-priority next healthy backup hop's exact `--retry-of` command omitting `--worktree` for same-host worktree reuse; plus 1-line `retry-recreate` **ONLY** when `workspaceIsolation === 'new-child'` AND `hostKind !== 'ssh'`, annotated for `worker_workspace_gone` exclusively).
     - `retry-2` / `retry-3` live exclusively in `plan.json` on disk (consulted by Coordinator only in the rare event `retry-1` is itself cooled or fails), saving `~12.7k chars` vs legacy `tar_plan_team`.
   - **Embedded 5-Step Failover Iron Rules (`~650 chars`, eliminating `5.6k char` `team-router/SKILL.md` read)**:
     1. **双源取证**：Worker 失败或 `escalation` 后先跑 `worker-show --dispatch <id> --json --full` + `worker-read --dispatch <id> --json --limit 10`（或读 Mailbox），绝不凭单句报错盲判。
     2. **`uncertain` 硬停**：命中 `starting` / `outcome_unknown` / `unverifiable` / `providerRetrying` / `modelWait` 严禁 `--retry-of` 与写冷却。
     3. **业务失败不冷却**：`worker_done --outcome failed` / `contextFull` / `cancelled` / `agentWait` 属正常业务结果，不切备用、不写冷却。
     4. **先报冷却再 `--retry-of`**：确认为额度/429/不可用后先上报冷却（调用 `flowdeck_routing(action="cooldown_set", ...)`，服务端统一分类防投毒，`ADR-0010` `Q1=A/Q2=A`），再执行 `retry-1`（仅报 `worker_workspace_gone` 才改用 `retry-recreate`；自然 `failed` 由 Orca 自动回收，`worker-abandon` 或放弃时显式 `worker-release`）。
     5. **耗尽与 3 次 `circuit_broken` 硬门控 (`Q3=A`)**：若 `retry-1` 后需后续备用则读 `plan.json`；一旦预编译备用链全部耗尽 **或** Orca Task 触发跨 Agent `failure_count >= 3`（`circuit_broken`），**严禁自动降级到未配置随机 Agent，严禁新建替代 Task 绕过熔断**，必须立即止损、释放残留终端并通过 `Decision Gate` / 直接回报等待人工拍板；波间若发生新冷却，先查 `flowdeck_routing(action="health")` 再起下一波。

---

## 4. Unified Single-Worker Runtime Self-Healing, WorkRoute 5-Source Console & Status/Notification Throttling (`Q5=A`)

### 4.1 Single `agent.status.changed` Fan-Out & Shared CLI Cache

Merging Deck and TAR into one persistent Worker eliminates duplicate subprocess polling and split event handling:

```mermaid
flowchart LR
    Evt["Host Event: agent.status.changed"] --> FanOut["FlowDeck Single Event Dispatcher"]
    Hook["Observe-Only Hook: agent.tool.after (<5ms M7 pure)"] --> WR["WorkRoute 5-Source Runtime\n(250ms status / 500ms hook debounce)"]
    FanOut --> WR
    FanOut --> SRGate{"modules.smartRouting === true?"}
    SRGate -- "false (Zero Routing Overhead)" --> SB["Status Bar Sync\n(flowdeck-work + flowdeck-env)"]
    SRGate -- "true" --> CCInv["Invalidate Concurrency Cache"]
    SRGate -- "true" --> Probe["6-Gate Passive Structured Chat\nCooldown Probe (500ms/paneKey)"]
    WR <--> SharedCache["src/orca-compat/ Single-Flight Cache\n(agent list / worker-list <=2s TTL, zero WSL)"]
    CCInv -.-> SharedCache
    Probe <--> SharedCache
    Probe --> Classifier["Shared classifyFailureForCooldown()\n(rejects uncertain & business failures)"]
    Classifier --> CDStore["cooldowns.json (0600)\ndedup by dispatchId / orcaSessionId"]
    CDStore --> ExpTimer["Earliest Cooldown Expiry Timer"]
    CDStore --> SB
    ExpTimer --> SB
    WR --> SB
    WR --> Notif["Unified NotificationController\n(30s/key, 60s <= 3 burst)"]
    OrchSnap["Orchestration Observer Snapshot"] --> WR
    OrchSnap --> Notif
    OrchSnap --> SB
    FailoverEvt["Path B / Coordinator Hop Switch (hopIndex > 0)"] --> Notif
```

#### Six-Gate Passive Structured Chat Cooldown Probe (Active Only When `modules.smartRouting === true`)

Inherited from ADR-0007 §2.3 and unified into FlowDeck's single Worker:
1. **Gate 1 — Failure Signal**: `payload.mainAgent?.outcome === 'failure'` AND `effectiveSmartRouting === true`.
2. **Gate 2 — Local-Only & Zero-WSL**: Verifies `hostId === 'local'` via `classifyEnvironmentCapability`; NEVER invokes `agent.listSessions` or probes `ssh`/`wsl`/`relayed-wsl`/`paired-server`.
3. **Gate 3 — Structured Chat Only**: Resolves `paneKey` via the shared `orca-compat` `agent list` snapshot; proceeds **ONLY** when `entry.kind === 'chat'` (valid `orcaSessionId` or `structworker_*`). **NEVER** reads or regex-parses Terminal PTY plain text (`source: 'terminal'`).
4. **Gate 4 — Debounced Single-Flight Read-Only CLI Probe**: `500ms` debounce per `paneKey`, single-flight per `paneKey`, `5s` timeout: uses `orchestration-observer.readWorker(dispatchId, limit=5)` if mapped to an Orchestration Worker, else `readStructuredAgentSession(orcaSessionId, limit=5)`.
5. **Gate 5 — Single Shared Classifier (`classifyFailureForCooldown`)**: Extracts only the newest terminal `role === 'system'` structured `blocks[].failure` (and `providerFrame` with `tone === 'error'`). Rejects all `uncertain` states (`providerRetrying`, `modelWait`, missing failure) and business failures (`contextFull`, `cancelled`, `providerSafetyStopped`, `worker_done_failed`). Requires 429/billing/quota corroboration on `providerResponseFailed`.
6. **Gate 6 — Observe-and-Cool Only (Zero Side Effects, Zero Desktop Popup)**: Writes `<dataDir>/cooldowns.json` (`0600`, `source: 'auto_structured'`, idempotently deduplicated by `dispatchId` or `orcaSessionId` within 15s window so Coordinator MCP reports never double-bump backoff), arms the earliest-expiry timer, immediately refreshes `flowdeck-work` **P0 Cooldown badge**, and posts `flowdeck.routing.updated` to the Panel. **NEVER** launches, retries, stops, or interrupts any session, and **NEVER** raises a desktop notification (`Q5=A`).

### 4.2 WorkRoute Five-Source Live Console Reconciliation

FlowDeck preserves Deck's full 5-source WorkRoute reconciliation while unifying the 5th source onto `src/orca-compat/`:
1. **Source 1 — MCP Write Ledger & Dispatch Receipts**: `<dataDir>/work-route/*.jsonl` (v4 format, migrated losslessly per ADR-0008 §4.2).
2. **Source 2 — Host Live Agent Events**: `agents.list({ workspaceId })` (fail-closed) + `agent.status.changed`.
3. **Source 3 — Observe-Only Hook (`agent.tool.after`)**: Strict M7 purity (`< 5 ms` synchronous O(1) parse + bounded 500-item in-memory queue, zero disk/RPC/log inside hook stack, normalized across `mcp__flowdeck__*` and legacy prefixes).
4. **Source 4 — Ticket Worktree Naming**: `^ticket-([a-z0-9]{1,12})-` directory/branch extraction + native `--reference` metadata.
5. **Source 5 — Unified `orca-compat` Local CLI Snapshot**: Shares the **exact same `<= 2s` single-flight cache** of `orca agent list --json` and paginated `orca orchestration worker-list --terminal-state active --json --full` with `ConcurrencyTracker` (plus `worktree ps`, `run-list`, `gate-list --run <id>`), binding Orchestration Workers to tickets via `[#<n>]` task titles (`extractTicketKeyFromTaskTitle`) and displaying live Worker state, failover hop provenance (`FLOWDECK-META v3`), and Decision Gates in one unified console.

### 4.3 Unified `flowdeck-work` Status Bar Priority & P0 Tie-Break (`Q5=A`)

Reconciling ADR-0008 §1.4's 2-item status bar (`flowdeck-work` + `flowdeck-env`) with `Q5=A`:

| Priority | Trigger Condition | Tone / Icon | Display Label Pattern (`<= 64 chars`) | Click Target (`Navigation Intent`) |
| :---: | --- | :---: | --- | --- |
| **P0a** | `pendingGates > 0` (**strictly outranks P0b**) | `danger` / `error` | `待裁决(${pendingGates})`（若同时有冷却，tooltip 并列展示两项计数） | `workroute#gates` |
| **P0b** | `pendingGates === 0` AND `smartRouting === true` AND active cooldown exists on primary/active Agent | `warning` / `warning` | `冷却中(${cooledCount}·${minRemain})` | `routing#cooldowns` |
| **P1** | `blocked > 0` OR `waiting > 0` (live ticket or failed/lost unreleased Worker) | `warning` / `warning` | `阻塞 #${key}` / `待输入(${waiting})` | `workroute#active`（或直接聚焦最高优终端） |
| **P2** | Active Orchestration Run OR `working > 0` | `accent` / `activity` | `运行中(${working})` / `编排中(${activeRuns})` | `workroute#active` |
| **P3** | Idle / ready | `neutral` / `layers` | `FlowDeck 就绪` | `board` |

- **Tooltip Transparency**: Whenever both `pendingGates > 0` and `cooledCount > 0` occur simultaneously, `flowdeck-work` displays P0a (`待裁决`) while its tooltip (`<= 256 chars`) explicitly reports both counts (`待裁决 Gate: N · 活跃冷却: M (claude 剩余 12m)`). As soon as all Gates resolve, `flowdeck-work` immediately drops to P0b (`冷却中`) without waiting for a poll tick.
- **Earliest Cooldown Expiry Timer**: Whenever `cooldowns.json` holds entries with finite `expiresAt`, the Worker schedules one `unref()`'d timer for `min(expiresAt) + 50ms` to auto-heal expired entries and re-render `flowdeck-work` cleanly.

### 4.4 Unified `NotificationController` & Anti-Double-Popup Matrix (`Q5=A`)

All desktop notifications across FlowDeck route through **one** `NotificationController` governed by `orca.settings.notificationsEnabled`, **`30s` per-`(kind, key)` cooldown**, and a **global `60s` sliding window capped at `3` notifications**:

| Notification Kind | Trigger | Dedup / Suppression Rule | Desktop Popup? |
| --- | --- | --- | :---: |
| **`orchestration_completed`** | Run settles with all tasks completed | Transition-only (baseline seeded on activate), keyed by `runId` | Yes |
| **`orchestration_failed`** | Run settles with `failedTasks > 0` | Consolidated 1 summary per Run; suppresses same-round per-worker `orchestration_worker_exited` for that Run | Yes |
| **`orchestration_gate`** | New `pending` Decision Gate | Keyed by `gateId`; suppresses same-round `orchestration_waiting` for the same task/run | Yes |
| **`orchestration_waiting`** | Worker enters `waitingOnHuman` without a Gate | Keyed by `dispatchId`; suppressed if covered by new Gate | Yes |
| **`orchestration_worker_exited`** | Worker enters `failed`/`lost` while Run still active | Keyed by `dispatchId`; suppressed if Run settled failed in same round | Yes |
| **`ticket_blocked`** | Single ticket dwells in `blocked` `>= 45s` | Keyed by `ticketKey`; **suppressed if `isTicketCoveredByOrchestration(ticketKey)`** | Yes |
| **`ticket_waiting`** | Single ticket dwells in `waiting` `>= 90s` | Keyed by `ticketKey`; **suppressed if `isTicketCoveredByOrchestration(ticketKey)`** | Yes |
| **`routing_failover_switched`** | Path B Quick Dispatch OR Path A Coordinator launch succeeds on **`hopIndex > 0`** | Keyed by `dispatchRefId` (exact **1** concise notification: `FlowDeck · 已切换备用路由`); **never** fires on `hopIndex === 0` | Yes |
| *(Background passive cooldown)* | 6-gate passive probe writes `cooldowns.json` | Silent status bar **P0b badge** + Panel banner/toast only (`Q5=A`); prevents colliding with `orchestration_worker_exited` / `ticket_blocked` | **No** |

---

## Considered Options

### Q1: Confidence-Gated Role Injection (`Q1-A`) vs Unconditional Top-1 Role Persona (`Q1-B`) vs Label-Only Track (`Q1-C`)
- **Maintainer selected `Q1=B`**: Under demand-driven auto-dispatch ("我在需求里提需求，你来自动分配解决就行"), every routed ticket should benefit from an explicit specialist persona rather than silently dropping to a generic blank prompt whenever a user writes a short requirement. Deterministic tie-breaking + track-mapped built-in zero-score fallbacks (`architect` / `researcher` / `implementer`) guarantee zero empty roles and zero random jitter, while keeping Persona bodies strictly offline in `--spec-file` (capped via `#109` budget) preserves the ~86% Coordinator token reduction.

### Q2: Auto-Escalate Ticket Worktree on Collision (`Q2-A`) vs Strict Configured Isolation (`Q2-B`) vs Always Path A (`Q2-C`)
- Always launching Path A for a single ticket wastes Coordinator Chat tokens and startup latency; keeping `current` while another ticket is actively editing the same Git workspace causes branch/file collisions. `Q2=A` delivers zero-overhead single-ticket speed with automatic Git worktree collision protection.

### Q3: Inline `retry-1` + Hard Human Gate (`Q3-A`) vs Inline `retry-1..3` (`Q3-B`) vs Random Unconfigured Agent Fallback (`Q3-C`)
- Inlining all 3 retries wastes ~2k chars per 5 tickets in the common path where `retry-1` suffices; auto-falling back to unconfigured Agents violates user cost/provider boundaries and risks bypassing Orca's 3-strike `circuit_broken` safety net. `Q3=A` preserves both ~86% token savings and explicit human governance.

### Q4: Smart-Routed Coordinator Launch (`Q4-A`) vs Cooldown-Only (`Q4-B`) vs Static `dispatch.agent` (`Q4-C`)
- If a user's primary Agent (e.g., Claude) hits a 5-hour usage limit or concurrency cap, failing to even open the Coordinator Chat breaks the entire "并发抗打" promise. Routing Coordinator launch through the `balanced` track's Fallback Chain with honest disclosure (`Q4=A`) ensures multi-ticket orchestration can always start cleanly.

### Q5: Silent Badge on Passive Cooldown + Gate > Cooldown P0 Tie-Break (`Q5=A`) vs Desktop Popup on Passive Cooldown (`Q5=B`)
- Firing desktop notifications from the background passive probe collides with `orchestration_worker_exited` / `ticket_blocked` notifications on the exact same failure event. Keeping passive cooldown silent on desktop while immediately surfacing P0b badge + Panel banner (`Q5=A`) eliminates double-popup fatigue.

---

## Consequences & Downstream Handoff

### Positive
- **Single Maintainable Compatibility Core**: Eliminates ~4,000 lines of duplicated CLI wrappers and closes all 8 cross-plugin safety/compatibility gaps discovered in `#110` (including `relayed-wsl:` and `ORCA_*` env leakage).
- **Verified Token & Latency Savings**: Worker deterministic pre-computation delivers `0` routing MCP round-trips and ~86% Coordinator payload reduction while preserving WorkRoute `[#<n>]` linkage, `flowdeck_issue_report` discipline, and 5-step failover safety.
- **Zero-Friction Demand-to-Execution Loop**: Users submit a demand once; FlowDeck automatically classifies track + Role Persona (`Q1=B`), picks direct vs orchestrated execution with collision-safe Ticket Worktrees (`Q2=A`), protects Coordinator launch (`Q4=A`), and self-heals via shared caches and throttled alerts (`Q5=A`).

### Direct Handoff Contracts for Wave 3 (`#108`, `#109`) & Implementation Spec (`#106`)
1. **For `#108` (Narrow-Sidebar UI Prototype)**:
   - Demand/Board/Map primary action triggers §2.3 **Demand Auto-Dispatch** with pre-flight preview showing resolved Track, matched Top-1 Role Persona (`Q1=B`), Path B vs Path A badge, any auto-escalated Ticket Worktree notice (`Q2=A`), and live 4-hop Fallback Chain capsules (with Confirm Dispatch `bypassAutoFailover: true` override).
   - `flowdeck-work` status bar & WorkRoute header implement §4.3 P0 tie-break (`Pending Decision Gate > Active Agent Cooldown`, clicking `workroute#gates` → `routing#cooldowns`), plus dismissible failover disclosure banner for Path B and Coordinator switches (`Q4=A`/`Q5=A`).
2. **For `#109` (MCP Convergence & Minimum Token Budget — Completed in `ADR-0010`)**:
   - Coordinator orchestration no longer needs `tar_plan_team` or `tar_catalog_search` MCP calls in the standard Path A flow (pre-computed by Worker into `coordinator-pack.md` + offline `--spec-file`).
   - Finalized in `ADR-0010` (`Q1–Q5=A`): converged to `11/10` canonical `flowdeck_*` tools with single conditional runtime failover tool `flowdeck_routing(action="health" | "cooldown_set" | "cooldown_clear")`, startup-filtered `tools/list`, and locked `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B`.
3. **For `#106` (Final Unified Spec & Implementation Slices)**:
   - Implement `plugins/flowdeck/src/orca-compat/` with the static `node:child_process` boundary audit test, `classifyFailureForCooldown` single shared module, `FLOWDECK-META v3` / `plan.json` v3 writer+parser, and unified single-Worker `agent.status.changed` + `NotificationController` integration tests.
