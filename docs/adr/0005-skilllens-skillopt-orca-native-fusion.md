# ADR-0005: Orca-Native Fusion of the SkillLens & SkillOpt Evolution Loop

- **Status**: Superseded / Extracted for Future Standalone Plugin (decided in [剥离 SkillLens / SkillOpt 后的 TAR v0.5 边界、数据留存与架构瘦身裁决](https://github.com/mm-zcx/Orca-plugin/issues/93), Parent Map [#92](https://github.com/mm-zcx/Orca-plugin/issues/92); original text preserved as reference for a future standalone SkillLens/SkillOpt plugin)
- **Original Status**: Accepted (2026-12-19, amended [ADR-0003](./0003-tar-trigger-and-skill-projection.md) §4.2)
- **Date**: 2026-12-19
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [SkillLens 与 SkillOpt 进化闭环的 Orca 原生深度融合设计](https://github.com/mm-zcx/Orca-plugin/issues/77)
- **Parent Map**: [Team Agent Router × Orca 深度融合优化规划地图](https://github.com/mm-zcx/Orca-plugin/issues/71)
- **Upstream Architectural Contracts**:
  - [ADR-0002: Refocus `team-agent-router` as a Thin Enhancement Layer over Orca Native Orchestration](./0002-team-agent-router-thin-enhancement-layer.md)（`#74`）
  - [ADR-0003: Trigger Entry Points, Shared Skill Projection, and Honest Status Feedback](./0003-tar-trigger-and-skill-projection.md)（`#75`）
  - [ADR-0004: Team Agent Router × Orca Native Orchestration Run Collaboration Contract](./0004-tar-orca-orchestration-contract.md)（`#76`）
- **Supporting Primary Research**:
  - [实测 Orca 1.4.314 原生编排、Agent 会话控制、技能与观测数据边界](https://github.com/mm-zcx/Orca-plugin/issues/72)（`research/orca-1.4.314-orchestration-and-observability`）
  - [盘点 Team Agent Router 现存六大模块与 Orca 原生能力重叠及断层矩阵](https://github.com/mm-zcx/Orca-plugin/issues/73)（`research/team-agent-router-v0.3-audit-and-gaps`）
- **Maintainer Sign-off**: `Q1=B / Q2=A / Q3=B / Q4=A` (2026-12-19)

---

## Context

`SkillLens` and `SkillOpt` (~4,865 production lines across `diagnostics.js`, `harvester.js`, `gate-evaluator.js`, `proposal-store.js`, `overlay-manager.js`, `noise-filter.js`, and `tar-log.js`) form Pillar 4 of `team-agent-router` under ADR-0002 (`#74`). However, primary-source audits (`#72`, `#73`) uncovered **four structural root causes** that prevented the evolution loop from functioning in Orca `1.4.314`:

1. **Starved Telemetry Pipeline**: `agent.tool.after` filtered strictly to `tool.includes('tar_')` without `input`/`output`/`error`; `skillName` was emitted in 0 places (making `skill:*` permanently invisible); `agent.listSessions` (`history:read`) was discarded after reading `.length`; `agent.status.changed` lacked error stacks and model IDs and depended on a volatile 50-entry in-memory `dispatches[]` array that vanished on restart; and `resolve_member` events inflated `clean_success` counts.
2. **Complete `harvester.js` ↔ `diagnostics.js` Schema Disconnect**: `buildSyntheticSessionsFromEvents` emitted `conversationId`, `lastEventAtMs`, `outcomeTier`, and `activations[]`, while `diagnostics.js` expected `sessionId`, `lastActivityMs`, `nonNoiseErrorCount`/`infraNoiseCount`/`terminalError`/`retryBurstCount`/`toolCallCount`, and `targetObservations[]`. Consequently, the 1,208-line `runSkillLensDiagnostics` engine permanently returned `buckets: []`, falling back to a crude loop in `harvester.js:320-485` that mixed models under Agent IDs (`'claude'`, `'dsh'`) and hardcoded `recommendedAgent: 'claude'` for P2 mismatch.
3. **Skill Overlay Cross-Plugin & Symlink Integrity Hazards**: `overlay-manager.js` dropped `.tar-origin.json` directly inside `~/.agents/skills/<name>/` (immediately breaking `mattpocock-deck`'s recursive `hashTree`), allowed Tier B writes to traverse a **Managed Symlink** in `~/.claude/skills/<name>` into `~/.agents/skills/<name>`, lacked any guard for Orca's 11 reserved built-in skill names, and did not project newly evolved/incubated global skills via **Skill Projection**.
4. **Dead Approval Bridge & Disconnected Weekly Scheduling**: `tar_skillopt_apply` required an in-memory 120s `approvalToken` that `panel.tsx` never issued (0 call sites); `automation:read` had 0 callers so disabled (`enabled: false`) weekly automations became invisible after creation; staged proposals triggered neither status-bar indicators nor desktop notifications; and spawning an LLM session weekly just to run `$0` diagnostics wasted tokens and delayed P1 regression detection until Monday.

Building directly on the locked contracts of ADR-0002 (`#74`), ADR-0003 (`#75`), and ADR-0004 (`#76`), this ADR establishes the Orca-native architecture for **SkillLens** and **SkillOpt** under maintainer rulings `Q1=B / Q2=A / Q3=B / Q4=A`.

---

## Decision

### 1. Stratified `$0` Telemetry Architecture, Unified Schema & Honest Coverage (`Q2=A`)

#### 1.1 Three-Layer Sanctioned-Surface Observation Pipeline

**Hard Privacy & Stability Red Line (`Q2=A`)**: SkillLens MUST ONLY consume official Orca CLI, Host API, Host Event, Host Hook, and plugin-private ledger surfaces. It is **strictly forbidden** to directly scrape private provider transcript files (`~/.claude/projects/*.jsonl`, `~/.codex/sessions/`, `agy-sessions/.../transcript.jsonl`) or read Orca's private internal SQLite databases (`profile-state.db`, `agent-model-catalog.db`).

| Layer | Data Sources | Surface & Host Coverage | Extracted Signals | Correlation & Persistence |
| --- | --- | --- | --- | --- |
| **L1: Orchestration High-Fidelity Primary** (Main `$0` evidence source) | `orca orchestration worker-list --json`<br>`orca orchestration run-show / task-list --json`<br>`orca orchestration worker-read --dispatch <id> --cursor <c> --json`<br>`orca orchestration brief --dispatch <id>` | **All supervised Workers**: Chat + Terminal unified, local desktop + paired Orca servers (Antigravity, Claude, Codex, DSH, etc.) | Full `tool-call` (`name`, `input`, `state`, `callId`, `exitCode`), `tool-result` (`output`, `isError`, `callId`), assistant text, exact `actualAgent`/`actualModel`, final `outcome`/`stopReason`, and read-only `SKILL.md` reads inside Worker transcripts | Parse line-2 `<!-- TAR-META: {...} -->` (`#76`) from `worker-read`/`brief` and join with `<dataDir>/plans/<planId>/plan.json` to obtain deterministic `(run_id, task_id, dispatch_id)` ↔ `(planId, planTaskId, roleKey, track, personaSha256, plannedModel vs actualModel)`. Store per-dispatch read cursor in `watermark.json`. |
| **L2: Real-Time Zero-Cost Live Telemetry** | `agent.status.changed` (Host Event)<br>Broadened `agent.tool.after` (observe-only Hook)<br>`tar.ndjson` (`plan_created`, `quick_dispatch`) | **Local desktop**: `agent.status.changed` covers Chat (`paneKey: structured-agent-session-*`) + Terminal; `agent.tool.after` covers local HTTP-hooked Agents (Claude, Antigravity hooks, Pi/OMP/Copilot) | `agent.status.changed`: terminal outcomes (`success`/`failure`/`cancellation`) & duration.<br>`agent.tool.after` (strictly O(1) sanitized metadata, zero secret dumps): `tar_*` calls, `Read`/`view_file`/`read_file` targeting `SKILL.md` (classified by `classifySkillRead` into `runtime_load` vs `repo_source_audit`), explicit `Skill` tool calls, tool failure flags, error head (≤256 chars redacted), and retry bursts | Persisted append-only to `tar.ndjson` + indexed by `session-index.json` (replacing volatile in-memory `dispatches[]`). Never counts `tar_plan_team` / `tar_catalog_search` planning calls as `clean_success` executions! |
| **L3: Session Cost & Free-Session Supplement** | Host API `agent.listSessions({ limit: 200 })` (`history:read`)<br>On-demand read-only `orca agent list --json` & `orca agent read --limit 50 --json`<br>Conditional `orca search` (only if `--index-status` reports `enabled === true`) | `agent.listSessions`: local + WSL (excludes Antigravity IDE, subagents, SSH).<br>`orca agent list/read`: current host Chat + Terminal | `agent.listSessions`: `sessionId`, `agent`, `workspaceId`, `branch`, `updatedAt`, **`messageCount`**, **`totalTokens`**, `running` → feeds `avgMarginalTokens`, P1 `tokenGrowthRatio`, and P2 cost/mismatch.<br>`orca agent read`: conversation-level summary & `{ kind: "tool", name, state }` (no `input`/`output`/`exitCode`) for non-orchestrated sessions | Joined by `(sessionId)` or `(workspaceId, branch, timeWindow)` with L2 `quick_dispatch` / `agent_status` records; never invents missing tool inputs/outputs. |

#### 1.2 Unified Diagnostic Session Schema (`SkillLensSessionRecord`) — Eliminating Root Cause 2

`harvester.js` is rewritten into a pure multi-source normalizer that emits canonical `SkillLensSessionRecord` objects matching `diagnostics.js` **1:1**, permanently deleting the broken fallback loop (`harvester.js:320-485`):

```ts
type SkillLensSessionRecord = {
  // Primary identity & provenance
  sessionId: string                    // Canonical key: "orch:<dispatch_id>" | "qd:<quickDispatchId>" | "sess:<sessionId>"
  sourceLayer: 'L1_orchestration' | 'L2_live_hook' | 'L3_agent_read'
  origin: 'orchestration_plan' | 'quick_dispatch' | 'free_session'
  correlation: {
    runId?: string | null
    taskId?: string | null
    dispatchId?: string | null
    planId?: string | null
    planTaskId?: string | null
    roleKey?: string | null
    track?: 'deep' | 'balanced' | 'execution' | null
  }

  // Model & cost attribution (never conflate agent ID with model ID)
  agent: string                        // e.g., "claude", "antigravity", "dsh", "codex"
  model: string                        // Exact observed model ID (e.g., "claude-sonnet-4-6", "gemini-4-neon"), or "unknown"
  plannedModel?: string | null         // From TAR-META/plan.json for planned-vs-actual drift tracking
  totalTokens?: number | null          // From agent.listSessions / transcript usage when available
  messageCount?: number | null

  // Exact fields consumed by diagnostics.js::classifySessionOutcome & runSkillLensDiagnostics
  startedAtMs: number
  lastActivityMs: number               // Replaces mismatched lastEventAtMs
  effectiveTurns: number               // Actual user/assistant/tool turns (never fake Math.max(2, ...))
  toolCallCount: number
  nonNoiseErrorCount: number           // Real non-infra tool/command/test failures
  infraNoiseCount: number              // Rate limit, network reset, auth/transient infra aborts (via noise-filter.js)
  lastStepIsInfraNoise: boolean
  terminalError: boolean               // Unresolved failure outcome or fatal unrecovered error
  hasSuccessfulCompletion: boolean
  recoveredAfterLastError: boolean
  retryBurstCount: number              // Repeated failing calls to same tool/target within sliding window

  // Behavioral 3-axis proxies (computed from L1 tool-call/tool-result sequences when available)
  readBeforeEditRatio?: number | null
  verifyAfterEditRatio?: number | null
  bundledAssetDepth?: number | null

  // Exact targetObservations[] consumed by diagnostics.js (with 15-step linear decay)
  targetObservations: Array<{
    targetKey: string                  // "prompt:<ns>/<slug>" | "skill:<name>"
    targetType: 'prompt' | 'skill'
    targetName: string
    assetSha256: string                // personaSha256 from TAR-META or live SKILL.md sha256
    triggerCount: number               // Excludes repo_source_audit reads and planning-only events
    defectCount: number
    defectSignalScore: number          // Weighted by 15-step linear decay from runtime activation
    readonlyReadFileEnoentCount: number
    retryBurstCount: number
    failureExcerpts: string[]          // Redacted <untrusted_transcript_excerpt> snippets with real tool/error/exitCode
    successExcerpts: string[]
  }>
}
```

**Three Critical `diagnostics.js` Upgrades**:
1. **Real Model Tier Classification (`classifyModelTier`)**: Resolve `(agent, model)` tier rank (`deep=3`, `balanced=2`, `execution=1`) first against the user's configured 3-track routing (`config.routing.tracks` + live `orca-catalog` probe), falling back to expanded model-family regexes (`opus|gpt-5\.[34]|pro|carbon|o3` → `deep`; `sonnet|neon|codex|glm-5` → `balanced`; `haiku|flash|mini|lite|hydrogen` → `execution`). Never pass Agent IDs (`'claude'`, `'dsh'`) as `model`, and replace hardcoded `recommendedAgent: 'claude'` with the actual healthy higher-tier `(agent, model, track)` observed in `detectTargetModelMismatch`.
2. **Strict Separation of Planning vs Execution**: `tar_plan_team` (`plan_created`) and `tar_catalog_search` NEVER count as skill/prompt execution triggers (`triggerCount`) or `clean_success`. Only actual Worker runs (`L1_orchestration`), launched Quick Dispatches with terminal outcomes, or `classifySkillRead(..., { workspaceDirs }).isRuntimeLoad === true` skill activations enter `targetObservations[]`.
3. **Persistent Watermark & Session Index (Eliminating In-Memory `dispatches[]` Loss)**:
   - `<dataDir>/skillopt/watermark.json` (`schemaVersion: 2`) stores: `lastRunAt`, `windowDays`, `tarLogOffset` (byte offset + inode/archive key), `orchestrationCursors: Record<dispatchId, { cursor, settled, lastReadAt, planId? }>`, `referencedPlanIds: string[]` (pinned against `#76`'s 7-day plan GC), and `notifiedKeys: { regressions: Record<key, isoTs>, proposals: Record<key, isoTs> }`.
   - `<dataDir>/skillopt/session-index.json` (`schemaVersion: 1`, `0600`, bounded LRU of 500 entries, 30-day TTL) persists `(terminalId | paneKey | sessionId | dispatchId)` → `{ origin, roleKey, planId, personaSha256, agent, model, startedAtMs }` so Orca restarts never sever attribution for ongoing local Quick Dispatches or live hook events.

#### 1.3 Honest Observation Coverage & Blind-Spot Reporting (`coverageReport`)

Every `harvest-summary.json`, `tar_skillopt(action="harvest")` response, and Panel SkillLens status header MUST include an explicit `coverageReport`:

```jsonc
{
  "coverageReport": {
    "orchestrationWorkers": { "level": "full", "scannedDispatches": 14, "note": "完整覆盖受监管 Chat/Terminal Worker（含配对服务器）的工具入参、退出码与结果" },
    "localHookedTools": { "level": "partial", "hookedAgents": ["claude", "antigravity"], "note": "仅覆盖本机接入 HTTP Hook 的工具调用；不含原生 ACP Chat 直调与未挂钩 Agent" },
    "sessionTokenMetadata": { "level": "partial", "scannedSessions": 42, "note": "来自 agent.listSessions（本机+WSL）；不含 Antigravity IDE、subagent 与 SSH" },
    "freeSessionsSummary": { "level": "summary_only", "note": "orca agent read 仅含对话摘要与工具名/状态，不含工具入参/输出/退出码" },
    "explicitBlindSpots": [
      "native_chat_acp_free_sessions_without_hooks",
      "ssh_and_wsl_remote_agent_tool_after_hooks",
      "private_provider_transcript_files_intentionally_unread"
    ]
  }
}
```

When a target has zero observations in blind-spot surfaces, the UI MUST frame it as「未观测到缺陷（当前仅覆盖受监管编排与本机已挂钩工具）」，never as「100% 全局健康」。

---

### 2. Skill Overlay & Skill Projection Strict Isolation Contract (`Q1=B`)

> **Cross-ADR Amendment**: This section formally **supersedes and tightens** the `.matt-deck-skills.json` override clause and Tier B global Antigravity in-place write clause in [ADR-0003](./0003-tar-trigger-and-skill-projection.md) §4.2. Global writes inside `~/.agents/skills/` are restricted strictly to `.tar-skills.json`-owned skills; `mattpocock-deck`-managed skills and symlink targets are unconditionally read-only to SkillOpt.

#### 2.1 Asset Ownership & Write-Permission Matrix (`Q1=B`)

Before any `adopt` or `rollback` touches disk, `overlay-manager.js` evaluates the target against this strict closed-world matrix (fail-closed on any ambiguity):

| Asset Category | Identification Rule | Allowed Adopt Mode | Exact Disk Target | Post-Adopt Action & Guardrails |
| --- | --- | --- | --- | --- |
| **1. Orca Built-in Reserved Skills (11+)** | Name in static `ORCA_RESERVED_SKILL_NAMES` (`jira-tickets`, `linear-tickets`, `orca-cli`, `orca-computer-use`, `orca-emulator`, `orca-emulator-android`, `orca-jira`, `orca-linear`, `orca-per-workspace-env`, `orca-plugin-authoring`, `orchestration`) ∪ dynamic `orca skills list --json` | **HARD REJECT** (`RESERVED_ORCA_SKILL_NAME`) | None (cannot even generate overlay; `stage_proposal` rejects early) | Zero disk contact; protects Orca host updater & `.orca-skill-backups/`. |
| **2. `mattpocock-deck` Managed Skills** | Name listed in read-only `~/.agents/skills/.matt-deck-skills.json` | **Read-only `patch` ONLY** (`DECK_OWNED_SKILL_PATCH_ONLY`) | `<dataDir>/skillopt/patches/<runId>-<proposalId>.patch` | **Absolute ban** on mutating `~/.agents/skills/<name>` or `<ws>/.agents/skills/<name>` global/shared tree; guarantees `mattpocock-deck` recursive `hashTree` integrity is **100% untouched**. |
| **3. Any Symlink / `Managed Symlink` Target** | `lstat(targetDir).isSymbolicLink()` OR `lstat(targetPath).isSymbolicLink()` OR any intermediate segment under skills root is a symlink | **HARD REJECT** (`SYMLINK_TRAVERSAL_FORBIDDEN`) | None | **Absolute ban** on traversing any symlink (including `Managed Symlink` inside `~/.claude/skills/` or `~/.gemini/config/skills/`). Edits to TAR-owned skills MUST address the real directory in `~/.agents/skills/<name>` directly. |
| **4. TAR-Owned Global Skills** | Name explicitly declared as owned in `~/.agents/skills/.tar-skills.json` (TAR bundled skills `team-router`/`team-role`/`skillopt-review`, TAR-incubated skills, or skills explicitly opted into TAR management by the user in Panel) AND real directory (not symlink) | **Global Canonical Overlay** (`global-tar-managed`) | `<realHome>/.agents/skills/<name>/SKILL.md` | 1. Store backup in `<dataDir>/skillopt/backups/<runId>/<proposalId>/` & provenance in `<dataDir>/skillopt/origins/<runId>/<proposalId>/origin.json` (**ZERO `.tar-origin.json` inside `~/.agents/skills/<name>/`**).<br>2. Update `.tar-skills.json` entry with `evolved: true`, `evolvedSha256`, `originRef` so `activate()` auto-sync (`#75`) skips overwriting the evolved skill.<br>3. Call `SkillProjectionService.projectSkillToInstalledAgents(name, { reason: 'skillopt-overlay' })` (`#75`) so `claude` & `antigravity` Managed Symlinks stay current. |
| **5. Unmanaged User-Authored Skills** | Not in `.tar-skills.json`, not in `.matt-deck-skills.json`, not in `ORCA_RESERVED_SKILL_NAMES` (e.g., user's own `~/.agents/skills/<custom>`, `~/.claude/skills/<custom>`, `~/.gemini/config/skills/<custom>`) | **Read-only `patch`** (default) OR **Workspace-scoped real-dir overlay** (`<ws>/.agents/skills/<name>/SKILL.md`, local workspace only, non-symlink) | `<dataDir>/skillopt/patches/<runId>-<proposalId>.patch` OR `<ws>/.agents/skills/<name>/SKILL.md` | **Forbidden** from mutating global `~/.agents/skills/<name>` (or `~/.claude/skills/`, `~/.gemini/config/skills/`) in place unless the user first executes an explicit Panel action **「纳入 TAR 技能托管」** (which verifies non-reserved, non-Deck, real dir in `~/.agents/skills/<name>` and registers ownership in `.tar-skills.json` with `ownership: 'user-opted-in'`). |
| **6. Built-in Role Personas (Tier C)** | `prompt:builtin/<slug>` | **L2 Global Override** | `<dataDir>/prompts/overrides/builtin/<slug>.md` | Never touches `pluginRoot/prompts/default/`. Hot-reloads Role Roster immediately after adopt/rollback. |
| **7. User-Imported Role Personas (Tier D)** | `prompt:<ns>/<slug>` | **L2 Global Override** (default) or **L3 Workspace Override** (`<ws>/.tar/prompts/<ns>/<slug>.md`, local workspace only) | `<dataDir>/prompts/overrides/<ns>/<slug>.md` or `<ws>/.tar/prompts/<ns>/<slug>.md` | Never mutates `prompts/packs/` snapshots or linked external source directories. Hot-reloads Role Roster immediately. |

#### 2.2 Provenance Isolation, Upstream Drift & Lossless Rollback Invariants

1. **Zero Pollution of Canonical Skill Root**:
   - Delete all code writing `.tar-origin.json` into `~/.agents/skills/<name>/` or `<ws>/.agents/skills/<name>/` (`overlay-manager.js:1143,1192`).
   - All provenance records live exclusively in `<dataDir>/skillopt/origins/<runId>/<proposalId>/origin.json` (`0600`), with byte-exact pre-adopt backups in `<dataDir>/skillopt/backups/<runId>/<proposalId>/original.md` (+ `subdirs/**` if any).
2. **Upstream Drift Detection (`tar_skillopt(action="check_drift")`)**:
   - Folded from deleted `tar_skillopt_apply` into read-only `tar_skillopt` (`#74`).
   - Checks active `origin.json` entries against: (a) current source pack / bundled skill hash (`sourceSha256` drift — e.g., plugin upgrade updated bundled `team-router` while an `evolved` overlay is active, surfacing in `tar-status` `P1 warning` `TAR: 漂移(N)`); (b) current target file hash vs `candidateSha256` (local manual edit drift).
3. **Lossless Rollback Contract**:
   - **Pre-check**: Compare current target bytes SHA-256 against `origin.candidateSha256`. On mismatch, abort cleanly with `TARGET_MODIFIED_SINCE_ADOPT` without writing a single byte; only proceed if the human clicks a second explicit confirmation (**「强制回滚（覆盖手工修改）」**, passing `force: true` via Panel-only RPC).
   - **Target restoration**:
     - If `targetExisted === true`: atomically restore `backupPath` (`original.md`) and any backed-up subdirs; if TAR-managed global skill, clear `evolved` flag in `.tar-skills.json` (restoring bundled/previous hash tracking) and keep projections intact.
     - If `targetExisted === false` (newly created L2/L3 override or newly incubated TAR skill): atomically remove the created file/dir; for a TAR-incubated global skill, call `SkillProjectionService.removeSkillProjection(name, { backupRoot, onlyManagedSymlinks: true })` and remove its `.tar-skills.json` entry.
   - Mark `origin.active = false`, `rolledBackAt = <iso>`, update proposal status to `rolled_back`, and immediately reload Role Roster / refresh `tar-status`.

---

### 3. Approval, Passive `$0` Background Harvest & P1 Regression Loop (`Q3=B`, `Q4=A`)

#### 3.1 Structural Closure of Root Cause 4 (Eliminating `approvalToken` & Weekly Automations)

| Legacy v0.3.0 Mechanism | Verdict (`#74` + `#77` Q3=B/Q4=A) | Orca-Native Replacement |
| --- | --- | --- |
| MCP `tar_skillopt_apply` + 120s in-memory `approvalToken` + `router.skilloptApprovalToken` | **Permanently Deleted** | Physical privilege isolation: LLMs can ONLY call `tar_skillopt` (`harvest`, `list`, `get`, `stage_proposal`, `reject`, `check_drift`). `adopt` and `rollback` exist exclusively as Panel-only human RPC (`router.skilloptApply`). |
| Weekly Orca Automation (`automation-template.js`, `router.automations`, `automation:read`, `automation:write`) | **Permanently Deleted (`Q3=B`)** | Replaced by **Worker-driven `$0` passive background harvest** + **on-demand Panel 1-click `/skillopt-review`** (zero wasted weekly LLM wakes, zero invisible disabled automations, two high-privilege capabilities removed). |
| Silent staged proposals & manual-only harvest | **Replaced** | Real-time `SkillOptAttentionSnapshot` feeding `tar-status` (`P0`/`P1`) + strictly budgeted deduplicated desktop notifications (`#75`). |

#### 3.2 End-to-End Human Experience Loop (5-Stage Closed Circuit)

```mermaid
flowchart LR
    S1["1. Worker 被动 $0 增量采集\n(防抖 >=15m / 6h 兜底，0 LLM)"] --> S2{"SkillLens P0-P3 分流\n(diagnostics.js)"}
    S2 -->|"P0 no_op"| S0["静默更新覆盖率报告\n(零通知)"]
    S2 -->|"P1 POST_ADOPT_REGRESSION"| R1["tar-status 置顶 P0 danger\n+ 1 条去重高优通知\n+ 面板置顶对比卡片"]
    R1 --> R2["人工 1-Click 一键无损回滚\n(若文件被手改则二次确认强制回滚)"]
    S2 -->|"P2 TARGET_MODEL_MISMATCH"| M1["面板提示真实健康高轨模型\n一键跳转三轨路由升轨 (禁改文本)"]
    S2 -->|"P3 SKILL_CONTENT_DEFECT (Top 2)"| P1["面板展示缺陷卡片与失败证据\n用户手动 1-Click 拉起 /skillopt-review"]
    P1 --> P2["Agent 反思改写 + Gate 1-3 (AB/BA 双盲)\n-> tar_skillopt(stage_proposal)"]
    P2 --> P3["tar-status P1 warning + 1 条去重通知\n-> 面板审阅 Diff / 三维分 / 覆盖率"]
    P3 --> P4["人工 1-Click 采纳落盘 (router.skilloptApply)\n-> 冻结 postAdoptBaseline -> 回到 1 持续观察 30 天"]
```

#### 3.3 Throttled Passive `$0` Background Harvest Spec (`Q3=B`)

- **Triggers (All `$0` LLM Cost)**:
  1. **Event-driven debounced trigger**: Whenever `agent.status.changed` transitions to a terminal state (`done` / `failure` / `cancellation`), schedule an incremental `harvest` debounced with a **15-minute cooldown** (minimum interval between automatic harvests) and a **30-second settle delay** (allowing `worker-read` transcript flush and `agent.listSessions` index refresh).
  2. **Periodic idle sweep**: Every **6 hours** while Orca is open (catching Orchestration Runs settled while no local hook fired, or upstream drift checks).
  3. **Manual immediate trigger**: Panel 「立即运行 $0 诊断」 button or Command Palette `team-router.runSkilloptHarvest` (bypasses cooldown).
- **Zero-Noise Execution Guarantees**:
  - Runs asynchronously in `trusted-worker` with a single-flight lock (never concurrent overlapping harvests) and strict wall-clock budget (per-dispatch `worker-read` incremental cursor + bounded batch size ≤ 20 new dispatches per background tick so CPU/IO stays imperceptible).
  - `P0 no_op` produces **zero** desktop notifications and keeps `tar-status` at `P4 neutral` (`TAR: 就绪`).
  - `P2 TARGET_MODEL_MISMATCH` surfaces inside the Panel SkillOpt & 3-Track Routing views with the concrete observed healthy model (zero desktop notification spam).
  - `P3 SKILL_CONTENT_DEFECT` surfaces in the Panel SkillOpt view with a **Defect Ready** banner (showing target name, `S_obs`, failure count, redacted failure excerpts, and `coverageReport`) plus a 1-click **「运行 `/skillopt-review` 生成提案」** button (local desktop Quick Dispatch invoking `/skillopt-review` with `--focus`; copyable `/skillopt-review` prompt on remote workspaces).

#### 3.4 Human-Confirmed 1-Click P1 Regression Rollback Contract (`Q4=A`)

- **Detection Conditions (Strict `diagnostics.js` Rules)**:
  - Active `origin.json` with frozen `postAdoptBaseline` and `adoptedAt` within the last **30 days** (`POST_ADOPT_WINDOW_DAYS = 30`).
  - At least **3 post-adopt valid sessions** (`POST_ADOPT_MIN_SESSIONS_PER_SIDE = 3`) on the **same model** (preventing false alarms when a different model is used after adopt).
  - Any regression threshold breached: `deltaObs <= -0.15`, or significant failure-rate / non-noise-error-rate surge, or abnormal `tokenGrowthRatio` (powered by `history:read` `agent.listSessions`).
- **Alerting & Status Bar Linkage (`#75` Contract)**:
  - `SkillOptAttentionSnapshot` immediately sets `regressionCount > 0` and emits deterministic `activeRegressionKeys: ["regression:<runId>/<proposalId>:<model>"]`.
  - `tar-status` transitions to **`P0 danger`** (`TAR: 回归(N)` / `TAR: Regress(N)`), clicking routes directly via Navigation Intent (`#75`) to `view: 'skillopt', filter: 'regressions'`.
  - Emit **exactly 1 high-priority desktop notification** per unique regression key (persisted in `watermark.json.notifiedKeys.regressions` so restarts never re-spam).
- **Strict Human-Confirmed Rollback (`Q4=A`)**:
  - **Never silently auto-rollback** on disk.
  - Panel pins a high-contrast **P1 Regression Card** at the top of the SkillOpt view showing: target asset, model, sample counts (`pre` vs `post`), `S_obs` (`pre` → `post`, `deltaObs`), failure rate delta, token growth ratio, and a primary **「一键无损回滚」** button.
  - Clicking rollback invokes `router.skilloptApply({ action: 'rollback', runId, proposalId, force: false })`. If `candidateSha256` matches disk, rollback completes atomically in 1 click; if the user manually edited the file after adopt (`TARGET_MODIFIED_SINCE_ADOPT`), the panel displays a clear inline diff/warning and requires a second explicit click (**「强制回滚（覆盖手工修改）」**, `force: true`).

#### 3.5 Updated `/skillopt-review` Skill & Gate 1 Contract

Update bundled `skills/skillopt-review/SKILL.md` and `gate-evaluator.js`:
- Purge all mentions of deleted `tar_skillopt_apply`, `approvalToken`, and weekly Automations.
- Document the new ownership boundaries (`Q1=B`): do not waste reflection calls on `ORCA_RESERVED_SKILL_NAMES`; for `.matt-deck-skills.json` or unmanaged global skills, note that staging will adopt as a read-only `patch` (or workspace overlay for unmanaged skills).
- Keep Gate 1 (contract & prompt-injection escalation blocklist — still blocking any candidate attempting to invoke disk-write commands or bypass approval), Gate 2 (bounded edit: line diff ≤ 30%, net growth ≤ 25%, zero ellipsis placeholders), and Gate 3 (`skilllens-3dim-v1` independent AB/BA double-blind judge, zero per-dimension regression, strict total score improvement, `≤ 10 LLM calls/run`, Top `maxTargets = 2`).

---

### 4. Minimal Permissions Recalculation & v0.3 → v0.4/v1.0 Migration Impact

#### 4.1 Consolidated Minimal Capability Set (Across `#74` + `#75` + `#76` + `#77`)

Combining all four settled ADRs reduces `orca-plugin.json` capabilities from **9 → 6** (cutting 4 legacy/unused capabilities and adding 1 justified capability):

| Capability | v0.3.0 | Target (`v0.4.0`/`v1.0.0`) | Justification & Source ADR |
| --- | --- | --- | --- |
| `workspace:read` | Declared | **KEEP** | Workspace context, `hostId` environment classification (`#76`), workspace list. |
| `workspace:write` | Missing | **ADD** | Unlocks `terminal.focus` & `workspace.open` for Panel Quick Dispatch & active session click-to-focus (`#74`, `#76`). |
| `agent:read` | Declared | **KEEP** | `agents.list` + `agent.status.changed` subscription (`#75`, `#77`). |
| `history:read` | Declared (idle) | **KEEP (Activated)** | `agent.listSessions` `totalTokens`/`messageCount` actively powers `avgMarginalTokens`, P1 `tokenGrowthRatio`, and P2 mismatch (`#77` Q2=A). |
| `notifications:show` | Declared | **KEEP (Budgeted)** | P1 regression alerts, staged proposal notifications, closed-panel 300ms Navigation Intent guide, command palette feedback (`#75`, `#77`). |
| `settings:own` | Declared | **KEEP** | Required for `contributes.settings` (`dataDir`, etc.). |
| `workspace:create` | Declared (fallback) | **CUT** | Local Quick Dispatch uses local CLI `orca worktree create`; remote Host API fallback deleted (`#76` Q4=B). |
| `agent:launch` | Declared (fallback) | **CUT** | Local Quick Dispatch uses local CLI `orca agent launch --focus`; remote Host API fallback deleted (`#76` Q4=B). |
| `automation:read` | Declared (dead) | **CUT** | Weekly Orca Automation retired in favor of Worker `$0` passive harvest (`#77` Q3=B). |
| `automation:write` | Declared | **CUT** | Weekly Orca Automation retired (`#77` Q3=B). |

*(Hooks shrink from 2 → 1: remove `agent.prompt.before`, retain observe-only `agent.tool.after`. MCP tools shrink from 9 → 6: `tar_catalog_search`, `tar_plan_team`, `tar_prompt_manage`, `tar_config`, `tar_status`, `tar_skillopt`.)*

#### 4.2 v0.3.0 → Target Migration Impact Inventory (SkillLens / SkillOpt Assets)

| Legacy Asset / Location | Migration Priority | Deterministic Migration Action |
| --- | --- | --- |
| `<dataDir>/skillopt/origins/<runId>/<proposalId>/origin.json` & `<dataDir>/skillopt/backups/**` | **P0 Preserve** | Retain intact; rewrite absolute paths only if `dataDir` moved. Never break rollback for `active: true` origins. |
| `<dataDir>/skillopt/proposals/**` | **P1 Preserve** | Retain all `staged` and `adopted` proposals so Panel displays historical decisions & pending approvals seamlessly. |
| Legacy `~/.agents/skills/<name>/.tar-origin.json` & `<ws>/.agents/skills/<name>/.tar-origin.json` | **P0 Clean & Relocate** | On activation/migration: scan for legacy `.tar-origin.json` sidecars; ensure canonical copy exists in `<dataDir>/skillopt/origins/<runId>/<proposalId>/origin.json` (clearing `metadataPath`), then atomically remove the stray `.tar-origin.json` inside `<name>/` to immediately restore `mattpocock-deck` `hashTree` cleanliness. |
| Legacy `.tar-skills.json` vs existing active global SkillOpt overlays | **P1 Reconcile** | If an active `origin.json` points to a TAR bundled skill (`team-router`/`skillopt-review`), mark that entry `evolved: true` in `.tar-skills.json` so activation auto-sync does not overwrite the user's adopted overlay. |
| `<dataDir>/skillopt/watermark.json` & `harvest-summary.json` | **P3 Safe Upgrade** | Upgrade `watermark.json` from `schemaVersion: 1` → `2` cleanly; rebuild `harvest-summary.json` on first `$0` harvest (preserving pre-existing `postAdoptBaseline` already frozen inside `origin.json`). |
| `<dataDir>/tar.ndjson` & archives | **P2 Read-Compatible** | Parser gracefully reads legacy v0.3 events while ignoring obsolete Antigravity event types and excluding `resolve_member` from execution triggers. |
| Legacy Orca Automations (`creationKey: team-agent-router:skillopt-weekly:*`) | **P2 User Notice** | Because `automation:read`/`automation:write` are removed (`Q3=B`), the plugin cannot inspect or delete host automations directly; show a one-time dismissible upgrade banner in Panel SkillOpt view advising upgrading v0.3 users to disable/delete any legacy `Team Agent Router Weekly SkillOpt Review` task in Orca Settings → Automations. |

---

## Considered Options

1. **Q1 Option A (Allow unmanaged user-authored global skills in `~/.agents/skills/`, `~/.claude/skills/`, `~/.gemini/config/skills/` without opt-in) & Option C (Retain ADR-0003 §4.2 Deck override with confirmation)**:
   - *Rejected by Maintainer (`Q1=B`)*: Restricting global `~/.agents/skills/` writes strictly to `.tar-skills.json`-declared ownership creates an unambiguous, auditable write boundary with zero risk of accidentally mutating `mattpocock-deck` skills, third-party installed skills, or unmanaged user folders outside explicit user opt-in.
2. **Q2 Option B (Cut `history:read`) & Option C (Opt-in local provider transcript scraping)**:
   - *Rejected by Maintainer (`Q2=A`)*: Keeping `history:read` unlocks real `totalTokens`/`messageCount` for P1 token-growth and P2 model-mismatch diagnostics without ever reading conversation bodies, whereas direct provider transcript scraping violates the plugin's privacy pledge and creates brittle maintenance coupling to third-party CLI file layouts.
3. **Q3 Option A (Keep Weekly Orca Automation + `automation:read/write` alongside Worker `$0` scan)**:
   - *Rejected by Maintainer (`Q3=B`)*: Background `$0` Worker scanning already solves continuous regression & defect monitoring at zero LLM cost; eliminating weekly Automations removes two privileged capabilities (`automation:read`, `automation:write`), deletes dead scheduling UI, and ensures LLM tokens for `/skillopt-review` are spent only when the human intentionally launches a review.
4. **Q4 Option B (Optional automatic rollback on severe P1 regression)**:
   - *Rejected by Maintainer (`Q4=A`)*: Silent automated disk rollbacks undermine user trust and risk clobbering concurrent manual edits; immediate `P0 danger` status bar + 1 deduplicated high-priority notification + 1-click Panel rollback achieves fast recovery while keeping all file mutations strictly human-initiated.

---

## Consequences

### Positive
- **Turns 4,865 lines of starved/dead code into a working `$0` evolution loop**: L1 `worker-read` + L2 broadened hooks + L3 `agent.listSessions` feed a single canonical `SkillLensSessionRecord` directly into `diagnostics.js`, unlocking real `skill:*` detection, real tool failure excerpts, real model-tier mismatch triage, and cross-restart persistence.
- **Zero cross-plugin corruption**: Hard ownership gating on `.tar-skills.json`, hard rejection of 11 Orca reserved names and `.matt-deck-skills.json`, hard ban on symlink traversal, and zero `.tar-origin.json` sidecars inside skill directories permanently eliminate `mattpocock-deck` `hashTree` breakage.
- **Leanest possible permission & UX surface**: Deleting `approvalToken`, `tar_skillopt_apply`, and weekly Automations shrinks plugin capabilities to 6 (cutting 4 legacy capabilities) while shortening the human loop to `P0/P1 status bar → 1-click review / adopt / rollback`.

### Trade-offs & Mitigations
- **Free Chat ACP sessions without hooks and SSH/WSL tool calls remain unobserved (`Q2=A`)**:
  - *Mitigation*: Explicitly surfaced via `coverageReport` in every harvest output and Panel view; Orchestration Runs (`worker-read`) already achieve full tool-level observability across both Chat and Terminal Workers (including paired servers).
- **User-authored skills outside `.tar-skills.json` cannot be overwritten globally by default (`Q1=B`)**:
  - *Mitigation*: Users still get read-only `patch` exports or local workspace overlays immediately, and can explicitly click「纳入 TAR 技能托管」in the Panel for any verified real-dir, non-reserved, non-Deck skill they want SkillOpt to evolve globally.
- **Existing v0.3 users with manually enabled `skillopt-weekly` Automations must disable them in Orca Settings (`Q3=B`)**:
  - *Mitigation*: Surface a clear one-time migration banner in the Panel SkillOpt view with exact navigation steps to Orca Settings → Automations.

---

## Handoff Input for Parent Map `#71` Remaining Items

With `#74`, `#75`, `#76`, and `#77` all resolved, two final items remain on `#71` before implementation handoff:
1. **Panel UI Form (`components` vs `html`)**: Now that all 4 panel views are locked — (1) Role Roster & Local Quick/Confirm Dispatch, (2) 3-Track Routing & Live Probe, (3) SkillOpt Approval / Unified Diff / P1 Regression Comparison / Coverage & Skills Projection Workbench, and (4) Read-Only Active Orchestration Status — evaluate whether Orca's `ui: "components"` DSL can cleanly render side-by-side Unified Diffs, 3-dim Gate 3 score cards, P1 pre/post metric comparisons, and Explicit Rule Opt-in / Skill Ownership management, or whether upgrading to a host-fitted `ui: "html"` panel (reusing `mattpocock-deck`'s host token fit discipline) is justified.
2. **Final Consolidated Implementation Spec (`v0.4.0` / `v1.0.0`) & Migration Runbook**: Combine ADR-0002 through ADR-0005, the recalculated 6-capability manifest, the 6-tool MCP contract, and the P0–P3 data migration runbook (`prompts/registry.json` ∪ `config.json` merge, `.tar-origin.json` relocation, `/team-on` & `/team-off` backup retirement, `skillopt-weekly` notice) into a single executable specification with a core-scenario acceptance matrix.
