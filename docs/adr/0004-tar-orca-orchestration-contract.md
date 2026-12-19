# ADR-0004: Team Agent Router × Orca Native Orchestration Run Collaboration Contract

- **Status**: Accepted
- **Date**: 2026-12-19
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`, aligned with ADR-0002)
- **Deciding Ticket**: [与 Orca 原生 Orchestration Run 的协作契约设计](https://github.com/mm-zcx/Orca-plugin/issues/76)
- **Parent Map**: [Team Agent Router × Orca 深度融合优化规划地图](https://github.com/mm-zcx/Orca-plugin/issues/71)
- **Upstream Architectural Anchor**: [第一性原理定位与核心模块重组裁决](https://github.com/mm-zcx/Orca-plugin/issues/74)（`docs/adr/0002-team-agent-router-thin-enhancement-layer.md`）
- **Supporting Primary Research**:
  - [实测 Orca 1.4.314 原生编排、Agent 会话控制、技能与观测数据边界](https://github.com/mm-zcx/Orca-plugin/issues/72)（`research/orca-1.4.314-orchestration-and-observability`）
  - [盘点 Team Agent Router 现存六大模块与 Orca 原生能力重叠及断层矩阵](https://github.com/mm-zcx/Orca-plugin/issues/73)（`research/team-agent-router-v0.3-audit-and-gaps`）
  - [实测 Orca 1.4.308 原生能力、权限矩阵与 Hooks 真实语义](https://github.com/mm-zcx/Orca-plugin/issues/4)（`docs/research/orca-1.4.308-capabilities-and-hooks.md`）
- **Maintainer Sign-off**: `Q1=A / Q2=A / Q3=B / Q4=B` (2026-12-19)

---

## Context

Under ADR-0002 (`#74`), `team-agent-router` is refocused as a **Team Advisor (编排顾问层)** and **Skill Evolution Layer** over Orca 1.4.314 (Host API 1.10), with MCP `tar_dispatch`, `tar_session_mode`, and `tar_skillopt_apply` removed. Primary-source audits (`#72`, `#73`, `#4`) established four hard host realities that any collaboration contract must obey without workarounds:

1. **Unbypassable Coordinator Chat Identity Wall (`session_caller_chat_not_declarable`)**: Orca 1.4.314 (`packed-backend-BzwI6jRJ.js::Jfn`) forbids any external process — including a plugin worker invoked over MCP → loopback IPC — from passing `--from orca_session_id:<chat>` on behalf of a **Coordinator Chat**. Omitting `--from` fails (`no_active_sender_terminal`) or silently hijacks a single unrelated terminal as Run Coordinator, breaking `worker_done` wakeups and causing `consumer_fenced` on follow-up `send`.
2. **Surface & Routing Asymmetries**:
   - `orca orchestration worker-start` intentionally has **no `--surface` flag** (it follows the user's Orca Settings `Chat | CLI` preference for that agent), and Host API 1.10 provides no way for a plugin to read that preference.
   - `--effort` always requires `--model`.
   - `dsh` (`isStructuredOnlyWorkerLaunchPreferences('dsh') === true`) only supports `--model` and `--effort` in **Chat Session** mode; Terminal mode hard-rejects them.
   - Claude `chatEfforts` (e.g., `ultracode`) are stripped/rejected when compiled into CLI argv (`terminalAgentChoices`).
   - Host API `agent.launch` / `workspace.create` have a **4,096-character prompt cap**, cannot carry `--model` / `--effort` / `--surface chat`, and Host API 1.10 has no API to focus a pure **Chat Session** (`terminal.focus` requires `terminalId`, which Chat lacks).
3. **Cross-Restart Telemetry Blindness**: Once `tar_dispatch` is removed, the Coordinator runs `orca orchestration worker-start` directly outside the plugin process. Volatile in-memory `dispatches[]` cannot survive restarts and cannot correlate native Orca `dispatch_id` / `task_id` / `run_id` records back to TAR `Role Persona` (`roleKey`), `Routing Track`, and `personaSha256` for downstream `#77` (**SkillLens**).
4. **Remote Environment Asymmetries**: Local desktop Orca (`hostId === 'local'`) is the primary tier. Paired Orca servers support Coordinator-driven `worker-start --on <server> --worktree new-child|new-top-level --repo id:<repoId>` (forbidding `--worktree current`), while SSH targets cannot create new worktrees via `worker-start` and neither remote type can be scanned by local filesystem tools (`Readonly Workspace Manifest` / L3 `.tar/prompts/`) or observed by local `agent.tool.after` hooks.

---

## Decision

### 1. MCP Team Advisor Contract & Dual-Path Execution Boundary (`Q1=A`)

#### 1.1 Structural Separation of the Two Execution Paths

`team-agent-router` strictly enforces two non-overlapping paths so LLMs never accidentally spawn orphan unsupervised terminals while coordinating work:

| Dimension | Path A: Coordinator Supervised **Orchestration Run** | Path B: Panel Standalone **Quick Dispatch** |
| --- | --- | --- |
| **Trigger & Caller** | **Coordinator Chat** or Coordinator Terminal via MCP `tar_plan_team` + direct CLI execution | Human click inside Team Agent Router Panel (`router.quickDispatch` internal RPC; **never exposed to MCP**) |
| **Plugin Role** | **Team Advisor** (plan, match Role Personas, compute Routing Tracks & Write Conflict Matrix, materialize `--spec-file`, emit ready `orca orchestration` commands) | Single-session launcher + focus helper on **local desktop workspaces only** (hard-disabled on remote/SSH, see §4) |
| **Execution Engine** | Coordinator directly invokes `orca orchestration run-create` / `task-create` / `worker-start` / `send` / `reply` / `gate-*` under its own authentic `ORCA_AGENT_SESSION_ID` / `ORCA_TERMINAL_HANDLE` | Plugin `trusted-worker` invokes local CLI `orca agent launch --focus` (or `orca worktree create` + focus) |
| **Surface Control** | Governed by Orca user Settings (`worker-start` has no `--surface`; chat-only parameters strictly stripped/downgraded per §3) | Explicit `--surface chat\|terminal` supported; chat-only `dsh` model/effort and Claude `chatEfforts` preserved via automatic `--surface chat` |
| **Result Wakeup & DAG** | Native Orca `worker_done` automatic wakeup, `--deps` ready unlocking, `send --to dispatch:<id>` follow-up, Decision Gates | **None** — explicitly labeled in UI as a standalone unsupervised session (no Coordinator return path) |
| **Prohibited Actions** | Plugin MCP/worker MUST NEVER call supervised `run-create`/`task-create`/`worker-start`/`send`/`ask`/`reply`/`gate-*` | Panel MUST NEVER silently fall back to Host API dropping `--model`/`--effort` or truncating Role Briefs at 4,096 chars |

#### 1.2 Primary Planning MCP Tool: `tar_plan_team` (Renamed from `tar_resolve_member`)

Under the breaking v0.4.0/v1.0.0 refactor, `tar_resolve_member` is renamed to **`tar_plan_team`**. It handles both single-task planning and batch DAG planning (`tasks[1..20]`) with a single unified terminology aligned to `GLOSSARY.md` (`workspaceIsolation: "current" | "new-child"`, eliminating the four conflicting legacy aliases `workspaceMode`, `worktreeMode`, `dispatchMode`, and `workspaceStrategy`, and removing dead `config.selection` fields).

**Input Schema (`tar_plan_team`)**:
- `workspace?: string` — Optional target workspace path/selector (defaults to focused Orca workspace).
- `targetServer?: string` — Optional paired Orca server name/id when Coordinator intends `--on <server>` placement.
- `runId?: string` — Optional existing Orca `run_id` to include in generated command hints (`--run <runId>`).
- `includeInlineBrief?: boolean` — Default `false` (returns `specFilePath` + compact `briefSummary` to save Coordinator tokens); `true` also returns full `briefMarkdown` inline for inspection.
- **Single-task fields** (mutually exclusive with `tasks[]`):
  - `roleKey?: string` (alias accepted during transition only if needed: none in breaking v0.4; canonical field is `roleKey`), `taskTitle?: string`, `taskDescription: string`, `track?: "deep" | "balanced" | "execution"`, `agent?: string`, `model?: string`, `effort?: string`, `workspaceIsolation?: "current" | "new-child"`, `enableWriteTools?: boolean`, `files?: string[]`, `constraints?: string[]`, `acceptanceCriteria?: string[]`, `dependencyContext?: string`, `manifestMode?: "auto" | "force" | "off"`.
- **Batch DAG field** (`tasks[1..20]`):
  - Array of objects with `{ id: string, roleKey?: string, taskTitle?: string, taskDescription: string, dependsOn?: string[], track?, agent?, model?, effort?, workspaceIsolation?, enableWriteTools?, files?, constraints?, acceptanceCriteria?, dependencyContext?, manifestMode? }`.

**Spec-File Materialization Contract (`Q1=A`)**:
1. On every successful `tar_plan_team` call, the plugin generates a unique `planId` (`plan_<epochMs>_<rand6>`) and atomically writes each compiled **Role Brief** to:
   - `<dataDir>/plans/<planId>/<sanitizedTaskId>.md` (`mode: 0o600`, inside plugin-private `dataDir`; **never** inside the user's Git repository).
   - `<dataDir>/plans/<planId>/plan.json` (`mode: 0o600`, structured plan ledger for `#77` SkillLens join and auditing).
2. **Retention & Hygiene**: Lazy garbage collection on `tar_plan_team` and plugin startup prunes plan directories older than **7 days** (or exceeding a bounded cap, e.g., 200 plans) while never deleting any plan referenced by an active SkillOpt origin/harvest watermark.
3. **Why Materialize Instead of Inline Placeholder**: Orca's own orchestration skill prohibits shell heredocs (`<<`) and requires multiline specs to be passed via `--spec-file <path>`. Materializing immutable spec files in `<dataDir>/plans/` eliminates `N` redundant `write_file` round-trips by the Coordinator LLM, saves thousands of output tokens per batch, and guarantees verbatim preservation of the **Role Persona**, **Readonly Workspace Manifest**, and **`TAR-META`** telemetry correlation block.

**Output Schema (`tar_plan_team`)**:
```jsonc
{
  "ok": true,
  "planId": "plan_1766147000000_a1b2c3",
  "planDir": "/Users/.../.orca/team-agent-router/plans/plan_1766147000000_a1b2c3",
  "mode": "single | batch-dag",
  "environmentCapability": {
    "hostKind": "local | paired-server | ssh | wsl",
    "hostId": "local | <hostId>",
    "workspacePath": "<absPath | null>",
    "isGitRepo": true,
    "degradedCapabilities": [],
    "prohibitedClaims": []
  },
  "writeConflictMatrix": [
    {
      "waveIndex": 0,
      "taskIds": ["t1", "t2"],
      "severity": "high | medium",
      "reason": "overlapping_files | unspecified_write_scope",
      "overlappingFiles": ["src/a.ts"],
      "recommendation": "isolate_new_child | serialize_via_deps"
    }
  ],
  "waves": [
    { "waveIndex": 0, "taskIds": ["t1", "t2"], "parallelCount": 2, "isolatedWriteCount": 1 }
  ],
  "fidelityAdjustments": [
    {
      "taskId": "t1",
      "field": "model | effort",
      "requested": "ultracode",
      "effective": "max",
      "reason": "chat_only_effort_downgraded_on_worker_start | dsh_model_effort_chat_only_stripped_on_worker_start | ...",
      "actionHint": "..."
    }
  ],
  "warnings": [],
  "tasks": [
    {
      "planTaskId": "t1",
      "taskTitle": "[Code Reviewer] 评审认证模块边界",
      "role": { "roleKey": "builtin/reviewer", "name": "Code Reviewer", "layer": "L0|L1|L2|L3", "personaSha256": "..." },
      "routing": {
        "track": "balanced",
        "agent": "claude",
        "model": "claude-sonnet-4-6",
        "effort": "high",
        "workspaceIsolation": "current",
        "enableWriteTools": false
      },
      "dependsOn": [],
      "workspaceManifest": { "injected": true, "fileCount": 42, "truncated": false, "reason": null },
      "specFilePath": "/Users/.../.orca/team-agent-router/plans/plan_.../t1.md",
      "briefSummary": { "bytes": 2410, "lines": 68, "sha256": "..." },
      "briefMarkdown": "(only present when includeInlineBrief=true)",
      "orchestrationCommands": {
        "taskCreate": "orca orchestration task-create --environment local --task-title '...' --spec-file '/.../t1.md' --json",
        "workerStartStandalone": "orca orchestration worker-start --environment local --agent claude --model ... --effort high --worktree current --spec-file '/.../t1.md' --json",
        "workerStartFromTask": "orca orchestration worker-start --environment local --task <task_id_from_t1> --agent claude --model ... --effort high --worktree current --json"
      }
    }
  ],
  "orchestrationRecipe": {
    "notes": [
      "必须由 Coordinator Chat / Terminal 在自身环境中直接执行，严禁通过 --from 冒充 Chat 身份。",
      "批量依赖任务：先 run-create，再按拓扑波次执行 task-create（将上游返回的真实 task_id 填入下游 --deps JSON 数组），每轮唤醒后用 task-list --ready 拉起就绪任务。"
    ],
    "runCreate": "orca orchestration run-create --environment local --objective '...' --json",
    "readyCheck": "orca orchestration task-list --environment local --ready --brief"
  }
}
```

#### 1.3 `tar_status` Alignment

`tar_status` becomes a pure read-only snapshot backed by Orca native state (`orca orchestration run-list --json` / `worker-list --json` + `agents.list`) plus Role Roster & SkillOpt counts (pending proposals, P1 regressions). The volatile in-memory `dispatches[]` ledger and dead Antigravity counters (`tar/subagent-observed`, `tar/swarm-observed`, etc.) are permanently deleted.

---

### 2. Worker Lifecycle Closure, Ownership Matrix & `#77` Telemetry Correlation (`Q2=A`)

#### 2.1 Lifecycle Ownership Boundary (Zero Overlap)

| Lifecycle Stage | Owner | Exact Mechanism / Primitives | Explicit Prohibition |
| --- | --- | --- | --- |
| **Role Matching & 3-Track Routing** | **TAR (`tar_catalog_search` / `tar_plan_team`)** | L0–L3 Role Roster BM25F + live `orca agent installed/models` probe | Never hardcode static runbook keyword tables (`rules.js` deleted in `#74`) |
| **Static DAG Validation & Write Conflict Matrix** | **TAR (`tar_plan_team`)** | Cycle & dangling-dep rejection; overlapping `files[]` (`high`) & unspecified write scope (`medium`) & >4 isolated writers warning → recommends `workspaceIsolation: "new-child"` or sequential `dependsOn` | Never execute a runtime wave scheduler or hold file locks |
| **Readonly Workspace Manifest & Role Brief Compilation** | **TAR (`tar_plan_team`)** | `.gitignore`-aware, symlink-safe bounded manifest + `brief-builder` → `<dataDir>/plans/<planId>/<taskId>.md` | Never inject manifest on remote/SSH workspaces or write into user repo |
| **Run Creation & Runtime DAG Scheduling** | **Orca Native (driven by Coordinator)** | `orca orchestration run-create`, `task-create --deps '[...]'`, `task-list --ready` | TAR never stores a second runtime DAG state machine |
| **Worker Spawn & Auto-Release** | **Orca Native (driven by Coordinator)** | `orca orchestration worker-start` (`--spec-file` or `--task`); auto-release ~2m idle after `worker_done` unless `--keep-open` | TAR never spawns or tracks supervised Workers |
| **Result Wakeup & Settlement** | **Orca Native** | Worker sends `orca orchestration send --type worker_done --outcome succeeded\|failed`; Orca wakes Coordinator Chat/Terminal automatically | Never poll `check` from plugin worker (stealing Coordinator FIFO mail) |
| **Follow-up & Reopen** | **Orca Native (driven by Coordinator)** | `orca orchestration send --to dispatch:<id>` (queues or `--interrupt`; transparently handles `follow_up` / `reopened` / `started_fresh` even after auto-release) | Never spawn a duplicate Worker on a workspace that already has a Worker for this Run |
| **Worker Questions & Decision Gates** | **Orca Native** | Worker `ask` (non-blocking under `ask-returns-at-once.v1`) ↔ Coordinator `reply --id <msg_id>`; human blocking gates via `gate-create` / `gate-resolve` / `gate-list` | Never prompt user via local `AskUserQuestion` inside a headless Worker |
| **Failure & Crash Recovery** | **Orca Native + Coordinator** | Distinguish `stopReason` (`exited` vs `lost`) and `liveness` (`live` / `exited` / `unverifiable`); **must inspect `worker-show` before retrying**; retry via `--retry-of <dispatch_id>` (3 consecutive dispatch failures trip `circuit_broken`); stop/cleanup via `worker-stop` / `worker-release` / `worker-abandon` | Never blind-relaunch when liveness is `unverifiable` or receipt state is `starting`/`outcome_unknown` |
| **Post-Hoc `$0` Telemetry Harvest & Evolution** | **TAR SkillLens / SkillOpt (`#77`)** | Read-only `worker-list` + `worker-read --dispatch <id> --json` + `brief --dispatch <id>` + `agent.status.changed` + broadened `agent.tool.after` + `agent.listSessions` | Never read Orca internal private SQLite `.db` files; never call destructive `check` |

#### 2.2 Canonical `--spec-file` Layout & `brief-builder` Contract

`brief-builder` is rewritten to remove all legacy `领队` / `tar_dispatch` / `subagent` phrasing and comply strictly with Orca's spec conventions (`placement-and-remote.md` step 5: *"because the spec's first line becomes its title"*):

```markdown
# [<Role Name>] <Concise Task Title>
<!-- TAR-META: {"v":1,"planId":"plan_...","planTaskId":"t1","roleKey":"builtin/reviewer","track":"balanced","personaSha256":"9f86d08...","isolation":"current","writeTools":false,"plannedAgent":"claude","plannedModel":"claude-sonnet-4-6","plannedEffort":"high"} -->

## Role Persona (`builtin/reviewer`)
<resolved L0/L1/L2/L3 persona markdown>

## Collaboration Guardrails
- 严格遵循宿主注入的 Orchestration Preamble 与本任务范围边界；遇阻塞通过 `orca orchestration ask` 或 `escalation` 如实回报，不臆测绕过。
- 完成后按宿主约定执行 `worker_done`（`--body` 保持三句摘要：做了什么、发现什么、剩余什么），并在正文中给出结构化交付：1) 核心结论/改动摘要；2) 验证命令与实测证据；3) 遗留风险与待决项。
- （若 `writeTools === false`）只读护栏（提示词级守则，非宿主强制禁写）：严格按 Readonly Workspace Manifest 真实路径读取文件，禁止盲猜路径或修改代码；缺路径立即回报。

---

## Task Scope
- **目标**：<taskDescription>
- **文件范围**：`path/a`, `path/b`
- **硬约束**：...
- **前置依赖上下文**：...

## Acceptance Criteria
- ...

## Readonly Workspace Manifest
（仅 `writeTools === false` 或 `manifestMode === "force"` 且 `environmentCapability.hostKind === "local"` 时注入）
...
```

Key invariants:
- **Line 1** is ALWAYS a clean, single-line human-readable title so Orca's Task title is never polluted by HTML comments or boilerplate.
- **Line 2** is ALWAYS the compact single-line `<!-- TAR-META: {...} -->` JSON payload (≤ 1 KiB, strict JSON, `v: 1`).
- Never duplicates or contradicts Orca's dynamically injected `=== CLI COMMANDS ===` / `--task-id` / `--dispatch-id` preamble.

#### 2.3 Cross-Restart Telemetry Correlation Key Contract (Handoff to `#77`)

To guarantee `#77` (**SkillLens**) achieves 100% deterministic attribution without `tar_dispatch` and across Orca restarts / log rotations:

1. **Self-Describing Spec Key (`TAR-META`)**: Every Orca Task started from a `tar_plan_team` `--spec-file` carries `<!-- TAR-META: {...} -->` verbatim inside Orca's persisted Task spec, readable at any time (even after Worker auto-release) via `orca orchestration brief --dispatch <id>` or the initial spec entry in `orca orchestration worker-read --dispatch <id> --json`.
2. **Dual-Write Planning Ledger**:
   - `<dataDir>/plans/<planId>/plan.json` (`0600`): immutable snapshot of `planId`, `createdAt`, `workspacePath`, `hostKind`, `writeConflictMatrix`, `fidelityAdjustments`, and per-task `{ planTaskId, roleKey, roleLayer, personaSha256, track, plannedAgent, plannedModel, plannedEffort, isolation, writeTools, specSha256 }`.
   - `tar.ndjson` (`event: "plan_created"`): lightweight append-only summary referencing `planId` and its planned `(planTaskId, roleKey, track, personaSha256, plannedAgent, plannedModel, plannedEffort)`.
3. **Deterministic Join Formula for `#77`**:
   - For Orchestration Runs (`origin: "orchestration_plan"`): `harvester.js` lists dispatches via `orca orchestration worker-list --json` → extracts `(run_id, task_id, dispatch_id, actualAgent, actualModel, outcome, liveness)` → parses `<!-- TAR-META: ... -->` from `worker-read --dispatch <id> --json` (or `brief --dispatch <id>`) → joins `(run_id, task_id, dispatch_id)` ↔ `(planId, planTaskId, roleKey, track, personaSha256)` and detects **planned-vs-actual model drift** directly (`plannedModel` vs `actualModel`) for `TARGET_MODEL_MISMATCH` triage!
   - For Panel Quick Dispatch (`origin: "quick_dispatch"`): `worker.ts` logs `event: "quick_dispatch"` to `tar.ndjson` with `{ origin: "quick_dispatch", quickDispatchId, roleKey, personaSha256, track, agent, model, effort, surface, terminalId, sessionHandle, workspaceId }` so `agent.status.changed` can still attribute non-orchestrated local panel launches.

---

### 3. 3-Track Routing × Surface Fidelity Protocol & Panel Focus (`Q3=B`)

#### 3.1 Zero Silent Drop Invariant

Routing MUST NEVER silently discard or corrupt a requested `(agent, model, effort, workspaceIsolation)` tuple. Every adjustment, step-down, or strip performed to satisfy Orca 1.4.314's Surface and CLI constraints MUST emit a structured record in `fidelityAdjustments[]` (`{ taskId, field, requested, effective, reason, actionHint }`) and surface visibly to the Coordinator (in `tar_plan_team` output) or human (in Panel UI).

#### 3.2 Agent × Parameter × Execution Path Fidelity Matrix (`Q3=B`)

| Agent / Constraint | Orca 1.4.314 Ground Truth (`#72`) | Path A: `orca orchestration worker-start` (No `--surface`) | Path B: Panel **Quick Dispatch** (`orca agent launch` / `worktree create`, local-only) |
| --- | --- | --- | --- |
| **Universal `--effort` rule** | `--effort` strictly requires `--model` | If `effort !== 'auto'` and `model === 'auto'`, fill agent's probed default model ID; if agent `!supportsModel`, strip both with `reason: "agent_no_model_support"` | Identical |
| **Claude `chatEfforts`** (e.g., `ultracode`) | Stripped/rejected on CLI argv (`terminalAgentChoices`); valid only in Chat Session | **Deterministic step-down**: downgrade to highest cross-surface effort in `efforts[]` (e.g., `max` / `xhigh`) + emit `fidelityAdjustments[]` (`reason: "chat_only_effort_downgraded_on_worker_start"`) | **Full fidelity**: preserve `ultracode` and automatically append `--surface chat` |
| **`dsh` (`--model` / `--effort`)** | `isStructuredOnlyWorkerLaunchPreferences('dsh') === true`; Terminal mode hard-rejects `--model`/`--effort` | **Proactive strip (`Q3=B`)**: strip BOTH `--model` and `--effort` from `worker-start` commands + emit `fidelityAdjustments[]` (`reason: "dsh_model_effort_chat_only_stripped_on_worker_start"`, actionHint noting Panel Quick Dispatch `--surface chat` or manual override after confirming `dsh` is set to Chat in Orca Settings) | **Full fidelity**: preserve `--model` & `--effort` and automatically append `--surface chat` |
| **`opencode`** | Model selection forbids `new-child`/`new-top-level`; `--effort` cannot mix with `#variant` | If `workspaceIsolation === 'new-child'`, strip `--model`/`--effort` with `reason: "opencode_model_forbidden_on_new_worktree"`; if `model` contains `#`, strip `--effort` with `reason: "opencode_effort_incompatible_with_variant"` | Identical validation before invoking CLI |
| **`antigravity` unknown efforts** | Some models report `efforts: [], effortsKnown: false` | Omit `--effort` and record `fidelityAdjustments[]` (`reason: "model_efforts_unknown"`) rather than guessing | Identical |
| **`pi`** | Requires `provider/id` model format | Validate against live `orca agent models --agent pi --json`; strip invalid format with `reason: "invalid_model_format"` | Identical |
| **Unavailable / unlogged Agent** | `available === false` in live probe | Keep warning prominent in `warnings[]` (`AGENT_UNAVAILABLE`) with `unavailableReason`; never silently substitute another Agent without Coordinator/user choice | Disable Quick Dispatch button for unavailable Agent with explicit reason |

#### 3.3 Panel Focus & Launch Mechanics (Local Desktop)

1. **Manifest Capability**: Add `workspace:write` to `team-agent-router`'s manifest (anchored in `#74`) to unlock `terminal.focus` and `workspace.open`.
2. **Panel Quick Dispatch Launch Path (Local Desktop Only)**:
   - **Current workspace (`workspaceIsolation: "current"`)**: Invoke local CLI `orca agent launch --environment local --worktree path:<ws> --agent <agent> [--model <m>] [--effort <e>] [--surface chat|terminal] --prompt <brief> --focus --json`.
     - Advantage: Local CLI `--focus` focuses **both new Chat Sessions and new Terminal Sessions natively** (solving Host API 1.10's Chat-focus blind spot), supports `--model`/`--effort`/`--surface`, and supports up to 16 MiB prompts (eliminating Host API's 4,096-character truncation crash!).
   - **Child Git worktree (`workspaceIsolation: "new-child"`)**: Verify target is a Git repo (hard-refuse `new-child` on folder projects with clear message); invoke local CLI `orca worktree create --environment local --parent-worktree path:<ws> --name <branch> --agent <agent> [--model <m>] [--effort <e>] [--surface chat|terminal] --prompt <brief> --json`, then focus using `terminal.focus({ terminalId })` (for Terminal) or `workspace.open({ workspaceId })` (for Chat).
   - **No Silent Degraded Fallback**: Remove v0.3.0's silent fallback from local CLI to Host API `agent.launch`/`workspace.create`. Preserve `classifyOrcaDispatchFailure`: if `uncertain === true` (`starting` / `outcome_unknown` / timeout / residual handles), **never** auto-retry (show dispatch/handle inspection hint); if `pre-launch`, surface the exact error and remediation.
3. **Clicking Active Sessions in Panel**:
   - Terminal Session (`terminalId !== null`): Call `terminal.focus({ terminalId })` (cross-workspace focus + pane highlight).
   - Pure Chat Session (`terminalId === null`): Call `workspace.open({ workspaceId })` and show a concise, honest status hint ("已切换到对应工作区；Orca Host API 1.10 暂不支持直接聚焦纯 Chat 窗格").

---

### 4. Remote / SSH / Paired Server Explicit Degradation Policy (`Q4=B`)

#### 4.1 4-Tier Environment Classification (`environmentCapability`)

`tar_plan_team` inspects workspace metadata (`hostId`, `kind`, `path`) and optional `targetServer` to classify execution into one of four explicit tiers:

| `hostKind` | Detection Signal | `tar_plan_team` (Coordinator MCP) Behavior | Panel **Quick Dispatch** Behavior (`Q4=B`) |
| --- | --- | --- | --- |
| **`local`** | `hostId === 'local'` (or null) and non-WSL local desktop path | Full capabilities: local live model probe, local L3 `.tar/prompts/`, **Readonly Workspace Manifest**, local `--environment local` recipes | Full capabilities (local CLI `--focus` + `--surface` + `--model`/`--effort`) |
| **`paired-server`** | Coordinator specifies `targetServer` (`--on <server>`) or workspace belongs to a paired Orca server (`kind: 'environment'`) | 1. Disable **Readonly Workspace Manifest** (`injected: false, reason: "remote_environment_unavailable"`) and local L3 scan.<br>2. **Forbid `--worktree current` with `--on`** (auto-require `new-child` or `new-top-level`).<br>3. Emit `--on <server> --worktree new-child --repo id:<repoId> --spec-file <localPath>` template (local CLI transmits `--spec-file` content over RPC) with checklist reminding Coordinator to verify `<repoId>` via `orca project setups --environment <id> --json` and keep local-only file paths & unpushed commits out of the spec.<br>4. Mark model/effort availability as `unverified_on_remote` unless probed against `--environment <id>`. | **Hard-disabled (`Q4=B`)**: Hide/disable Quick Dispatch controls; render explicit degradation banner stating Quick Dispatch is local-desktop-only and display copyable guidance for running a local Coordinator with `orca orchestration worker-start --on <server> ...` |
| **`ssh`** | Workspace `hostId !== 'local'` and not a paired Orca server (e.g., `ssh:...`) | 1. Disable **Readonly Workspace Manifest** (`reason: "remote_environment_unavailable"`) and local L3 scan.<br>2. **Hard-refuse generating `worker-start --worktree new-child\|new-top-level`** (Orca cannot create new worktrees on SSH targets per `placement-and-remote.md`).<br>3. Mark model/effort routing as `unverified_on_remote` and `agent.tool.after` / `agent.listSessions` as unavailable on SSH. | **Hard-disabled (`Q4=B`)**: Render explicit degradation banner explaining SSH workspaces do not support local CLI routing (`--model`/`--effort`/`--surface`), Readonly Manifest, or safe Quick Dispatch; provide zero half-baked fallback buttons |
| **`wsl`** | Windows WSL workspace path/host | Probe with `--worktree` without waking stopped WSL; if remote filesystem inaccessible, disable Manifest (`reason: "wsl_fs_unavailable"`); explicitly warn that `agent.tool.after` hook does not fire on WSL (`#72`). | **Hard-disabled (`Q4=B`)** unless resolved as native local host; render explicit degradation banner |

#### 4.2 Anti-Misleading Red Lines (禁止误导规则)

1. **Never fabricate or leak local paths into remote specs**: On `paired-server` / `ssh`, `Readonly Workspace Manifest` MUST remain `injected: false` with an explicit `reason`.
2. **Never silently fall back to Host API without routing**: Because Host API `agent.launch` / `workspace.create` cannot honor `--model`, `--effort`, or `--surface chat` and truncates/fails above 4,096 chars, Panel Quick Dispatch MUST NOT offer a degraded Host API launch on non-local workspaces (`Q4=B`).
3. **Never emit invalid Orca remote flags**: `tar_plan_team` MUST NEVER combine `--on <server>` with `--worktree current`, MUST NEVER omit the `--repo id:<repoId>` reminder for remote `new-child`/`new-top-level`, and MUST NEVER emit `worker-start --worktree new-child` for an SSH target.
4. **Never claim remote hook observability**: `environmentCapability.prohibitedClaims` explicitly records that local `agent.tool.after` hooks do not observe SSH/WSL/paired-server workers (directing `#77` SkillLens to rely on `orca orchestration worker-read --dispatch <id> --json` for paired-server supervised workers).

---

## Alternatives Considered

1. **Keep `tar_resolve_member` name & pure-memory inline prompt with `./task-spec.md` placeholder (`Q1-B`)**:
   - *Rejected*: Forces the Coordinator LLM to burn `N` extra `write_file` turns and thousands of output tokens copying the Role Brief verbatim, inviting truncation or paraphrasing of the Readonly Workspace Manifest and `TAR-META` correlation header.
2. **Rely solely on `tar.ndjson` time-window / title fuzzy matching for `#77` correlation (`Q2-B`)**:
   - *Rejected*: Fragile under log rotation, concurrent tasks with similar titles, or Orca restarts; embedding single-line `<!-- TAR-META: {...} -->` on line 2 of `--spec-file` makes every Orca Task self-describing while keeping line 1 clean for Orca's Task title.
3. **Keep `dsh` `--model`/`--effort` on `worker-start` with a warning + fallback command (`Q3-A`)**:
   - *Rejected by Maintainer (`Q3=B`)*: Because `worker-start` lacks `--surface` and plugins cannot inspect Orca Settings, keeping `dsh` `--model`/`--effort` creates a runtime failure trap whenever `dsh` is set to CLI mode. Proactively stripping `dsh` `--model`/`--effort` (and stepping down Claude `chatEfforts`) on `worker-start` guarantees first-try execution safety while making every adjustment explicit via `fidelityAdjustments[]`, and retaining full fidelity on Panel Quick Dispatch (`--surface chat`).
4. **Allow degraded Host API Quick Dispatch on SSH / remote workspaces behind a warning banner (`Q4-A`)**:
   - *Rejected by Maintainer (`Q4=B`)*: A half-working launch that drops `--model`, `--effort`, `--surface`, and Readonly Manifest—and hits a 4,096-character cliff—violates the trust bar ("宁可明确不支持，也不提供半残误导"). Hard-disabling Panel Quick Dispatch on non-local workspaces keeps the local desktop experience honest and clean.

---

## Consequences

### Positive
- **Permanent closure of the "two skins" & identity cliff**: Coordinator Chat/Terminal owns 100% of supervised Orchestration Run execution under authentic Orca identity; `worker_done` wakeups, `--deps` unlocking, follow-up `send`, and Decision Gates work natively without `session_caller_chat_not_declarable` or unrelated-terminal hijacking.
- **Zero-friction spec handoff & deterministic `#77` join**: Materialized `<dataDir>/plans/<planId>/<taskId>.md` + line-2 `TAR-META` + `plan.json` turn `tar_plan_team` into a single-call planner that feeds both Orca `task-create`/`worker-start --spec-file` and `#77` SkillLens `$0` harvesting seamlessly across restarts.
- **Zero silent parameter drops or broken remote launches**: `Q3=B` and `Q4=B` eliminate every silent degradation path across `worker-start`, Panel Quick Dispatch, and SSH/paired-server workspaces.

### Negative & Mitigations
- **Disk cleanup responsibility for `<dataDir>/plans/`**: Materializing spec files adds plugin-private disk state.
  - *Mitigation*: Strict `0600` permissions inside `<dataDir>/plans/`, never touching user repos, with 7-day TTL + count-capped lazy GC.
- **`dsh` Orchestration Workers cannot pass `--model`/`--effort` from `tar_plan_team` defaults (`Q3=B`)**: They inherit the user's configured default `dsh` model/effort in Orca Settings.
  - *Mitigation*: Explicitly reported in `fidelityAdjustments[]` with clear guidance; Panel Quick Dispatch (`--surface chat`) retains full `dsh` model/effort control.

---

## Terminology & Downstream Handoff

- **Terminology Alignment**: All domain concepts in this contract reuse the canonical terms locked in `GLOSSARY.md` by ADR-0002 (`#74`) — **Team Advisor**, **Coordinator Chat**, **Orchestration Run**, **Worker**, **Decision Gate**, **Surface** (`Chat Session` / `Terminal Session`), **Quick Dispatch**, **Role Roster**, **Role Persona**, **Routing Track**, **Workspace Isolation**, **Write Conflict Matrix**, **Readonly Workspace Manifest**, **Role Brief**, **SkillLens**, **SkillOpt**. Protocol identifiers (`tar_plan_team`, `TAR-META`, `plan.json`, `fidelityAdjustments`, `environmentCapability`) are implementation contracts and intentionally excluded from `GLOSSARY.md` per `GLOSSARY-FORMAT.md`.
- **Direct Handoff to `#77` (SkillLens & SkillOpt Fusion)**:
  1. Parse line-2 `<!-- TAR-META: {...} -->` from `orca orchestration worker-read --dispatch <id> --json` / `brief --dispatch <id>` and join with `<dataDir>/plans/<planId>/plan.json` + `tar.ndjson` (`plan_created` / `quick_dispatch`) to map `(run_id, task_id, dispatch_id)` ↔ `(planId, planTaskId, roleKey, track, personaSha256, plannedAgent/Model/Effort vs actualAgent/Model)`.
  2. Consume `worker-read` structured `tool-call` / `tool-result` blocks for both local and paired-server supervised Workers (bypassing the local-only `agent.tool.after` Chat/remote blind spot).
  3. Preserve plans referenced by active `watermark.json` / `origin.json` when running 7-day plan GC.
