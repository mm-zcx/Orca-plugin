# ADR-0013: Lean Coding L4 Code Hygiene Observability, Read-Only External Band Bridge, Honest Observation Coverage, and SkillLens Boundary

- **Status**: Accepted
- **Date**: 2026-12-21
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [裁决 L4 Band & Board 观测能力归属（FlowDeck 内嵌 vs 外部桥接 vs SkillLens 边界）](https://github.com/mm-zcx/Orca-plugin/issues/126)
- **Parent Map**: [Orca FlowDeck 下一版本升级：Ponytail（L1–L4）集成规划地图](https://github.com/mm-zcx/Orca-plugin/issues/121)
- **Prerequisite Research & Preceding ADRs**:
  - [调研 Ponytail Band & Board 遥测实现与 Orca FlowDeck 宿主观测面](https://github.com/mm-zcx/Orca-plugin/issues/123)（`research/ponytail-band-board-and-orca-observability:docs/research/ponytail-band-board-and-orca-observability.md`）
  - [ADR-0005](./0005-skilllens-skillopt-orca-native-fusion.md)（`Superseded / Extracted`：`SkillLens` / `SkillOpt` 独立插件边界、三层管道与 `Observation Coverage` 原则）
  - [ADR-0008](./0008-unified-plugin-identity-config-and-migration.md)（精确 8 权限、禁 `history:read`、1 只观测 Hook `agent.tool.after`、2 状态栏项、单头配置 `config.json` v1）
  - [ADR-0009](./0009-unified-orca-orchestration-compat-and-auto-dispatch.md)（单一 `src/orca-compat/` `node:child_process` 边界、5 级宿主分类、零 WSL 唤醒、`WorkRoute` 5 源融合）
  - [ADR-0010](./0010-mcp-surface-convergence-and-token-budget.md)（`11 / 10` MCP 工具面与 6 项 CI 硬门禁）
  - [ADR-0011](./0011-lean-coding-module-and-optional-skill-packs.md)（`Lean Coding Module` / `modules.leanCoding` 默认 `false`、工作区覆写与关态零开销不变式）
  - [ADR-0012](./0012-lean-coding-runtime-levels-and-injection.md)（`Lean Coding Level`、`shortcut:` 注释契约、零新 Hook 跨 Agent 注入与延后窄侧栏原型决策至 `#126`）
- **Maintainer Sign-off**: `Q1=A / Q2=A / Q3=A / Q4=A / Q5=A`（2026-12-21）
- **Downstream Consumers**: `#128`（`wayfinder:prototype`：280–380px 窄侧栏 L4 编码卫生条与暗/亮双主题 CDP 验证）、`#127`（Orca FlowDeck 下一版本最终实施 Spec 与验证口径）

---

## Context

Primary-source investigation of `DietrichGebert/ponytail@c018488` (`v5.4.0`) against Orca `1.4.315` (Host API `1.10`) in `#123` established four structural facts that govern L4 observability in `Orca FlowDeck`:

1. **Composite Nature of Ponytail Band & Board**: Ponytail's code-discipline metrics (`reuse_pct`, `reused`/`new`, `callers_open`, post-edit `tests`) live in ~356 lines of portable Git/regex logic (`metrics.ts` + `definition-search.mjs`) and work across any Agent operating in a local Git repository. By contrast, its financial and session-ledger metrics (`cost_usd`, `tokens_total`/`tokens_output`, 5m/1h cache splits, `agent_minutes`, subagent attribution, bipartite max-flow fork dedup, and `AbovePrompt` rendering) span **>3,300 lines** tightly bound to Claude Code `2.1.290+` private plugin APIs, `~/.claude/projects/` JSONL transcripts, Claude Desktop session metadata, hardcoded model pricing tables, and cross-process dual-lock CSV writers (`ledger.js`).
2. **Hard `ADR-0008` / `ADR-0009` / `ADR-0010` Host Boundaries**: FlowDeck is locked to exact `8` capabilities (with `history:read` forbidden to prevent Windows WSL wakeup), exact `1` observe-only hook (`agent.tool.after`, synchronous `< 5 ms` bounded queue), exact `2` right-aligned status bar items (`flowdeck-work`, `flowdeck-env`), `11 / 10` MCP tools, `3` top-level **Workbench** tabs (`Board`, `Map`, `WorkRoute`), and a single `node:child_process` boundary in `plugins/flowdeck/src/orca-compat/`.
3. **Asymmetric Cost of Relaxing Constraints**: Adding `agent.prompt.before` still cannot intercept human keyboard input or native **Chat Session** prompts (`orca-host.d.ts:333`); enabling `history:read` (`agent.listSessions`) still lacks `cost_usd`, cache splits, subagents, Antigravity IDE sessions, and SSH while waking sleeping Windows WSL distributions (`orca-host.d.ts:278`); and adding a 3rd status bar item crowds narrow panes with stale `—` noise on remote or unhooked workspaces.
4. **Sharp Boundary with Deferred Standalone `SkillLens` (`#93` / `ADR-0005`)**: Multi-session 30-day diagnostics (`S_obs`, **Post-Adopt Baseline**, P1 regression, `tokenGrowthRatio`, P2 model mismatch, P3 defect excerpts, `readBeforeEditRatio`, `verifyAfterEditRatio`) were explicitly extracted out of daily workbench plugins in `#93` and must not creep back into FlowDeck under an L4 label.

---

## Decision Summary (Maintainer Sign-off)

| ID | Topic | Ruling | Binding Contract |
| --- | --- | :---: | --- |
| **Q1** | Host surface, capability & chrome budget compliance | **A** | Strictly uphold **`ADR-0008` & `ADR-0010`**: **0** new capabilities (stay at exact `8`; keep `history:read` & WSL wakeup forbidden), **0** new hooks (keep exact `1` observe-only `agent.tool.after` `< 5 ms`; keep `agent.prompt.before` forbidden), **0** new status bar items (keep `flowdeck-work` + `flowdeck-env`), **0** new MCP tools (`11 / 10`), and **0** new top-level **Workbench** tabs (keep `3` tabs). |
| **Q2** | Three-domain L4 metric ownership matrix | **A** | Partition L4 cleanly across **3 non-overlapping domains**: ① **FlowDeck Native (`Code Hygiene Snapshot`)** for cross-Agent local Git `reuse_pct` / `reused` / `new`, `callers_open`, `shortcut:` debt & `no-trigger` count, plus hook/`worker-read` post-edit `tests` (`none \| pass \| fail \| stale`), gated by `effectiveLeanCoding(W)`; ② **Optional Read-Only `External Band Bridge`** (`config.json` v1 `leanCoding.bandBridge?: boolean`, default `false`) parsing `~/.config/ponytail/band/` read-only for Claude Code `cost_usd`, tokens, `agent_minutes`, 12-week trend, and `board.html` path reference with hard ban on writes/locks/pricing tables; ③ **Deferred Standalone `SkillLens`** retaining all 30-day cross-session attribution and `history:read`. |
| **Q3** | Execution timing, subprocess boundary & fail-closed guardrails | **A** | Never scan Git on keystrokes or tight background loops; compute asynchronously ONLY on `agent.status.changed` → `done`/`waiting` (debounced `>= 3s`, single-flight, `15s` TTL cache) or manual refresh, and ONLY on `hostKind === 'local'` Git repos when `effectiveLeanCoding(W) === true`. Keep all `git` subprocesses strictly inside `plugins/flowdeck/src/orca-compat/` (`shell: false`, 6 `ORCA_*` vars stripped, `3s` timeout, fail-open). Fail-closed (skip scan, zero WSL wakeup) on `relayed-wsl` / `wsl` / `ssh` / `paired-server` / non-Git; large diffs (`> 50` files or `> 500 KiB`) truncate deterministically and report `partial`. |
| **Q4** | Honest three-state `Observation Coverage` contract | **A** | Enforce an explicit 3-state enum (`observed \| partial \| unobserved`) paired with structured reason codes (`local_git_and_hook`, `git_only_no_test_hook`, `diff_truncated`, `non_git_workspace`, `remote_host_skipped`, `module_disabled`, `external_claude_band_only`). Binding honesty rule: **never** render `unobserved` (or `< 3` symbols) as `0%`, `0 issues`, `tests: pass`, or `$0.00` — render `—` plus an explicit coverage badge and reason. |
| **Q5** | Restrained dual-surface narrow-pane UI & prototype `#128` | **A** | Place L4 strictly inside **2 existing surfaces**: ① a compact 1-line collapsible **Code Hygiene** strip at the top of `WorkRoute` right below the Smart Routing concurrency/cooldown strip (**0 DOM** when `effectiveLeanCoding(W) === false`); ② opt-in `bandBridge` toggle, full `Observation Coverage` breakdown, and coexistence notice inside **Environment & Settings**. Spawn `wayfinder:prototype` ticket **`#128`** for `280–380px` dark/light CDP verification prior to `#127` implementation. |

---

## 1. Strict `ADR-0008` & `ADR-0010` Host Surface Lock (`Q1=A`)

L4 observability introduces **zero expansion** across every manifest, protocol, and top-level navigation surface:

| Surface | Locked Ceiling | L4 Delta | Hard Prohibition |
| --- | :---: | :---: | --- |
| **Capabilities (`orca-plugin.json`)** | Exact `8` | **`+0`** | `history:read` remains strictly forbidden (zero `agent.listSessions`, zero Windows WSL wakeup). |
| **Host Hooks (`orca-plugin.json`)** | Exact `1` observe-only (`agent.tool.after`) | **`+0`** | `agent.prompt.before` remains strictly forbidden; `agent.tool.after` stays M7-pure (`< 5 ms` sync stack, bounded async queue). |
| **Status Bar Items (`statusBarItems`)** | Exact `2` (`flowdeck-work`, `flowdeck-env`) | **`+0`** | No 3rd status bar item (no `flowdeck-band`). |
| **MCP Tools (`tools/list`)** | `11` (`smartRouting=true`) / `10` (`false`) | **`+0`** | Zero new MCP tools, zero MCP schema token delta (`ADR-0010` ceilings untouched). |
| **Top-Level Workbench Tabs** | Exact `3` (`Board`, `Map`, `WorkRoute`) | **`+0`** | No 4th `Band` / `Analytics` tab. |

**Off-State Zero-Overhead Invariant (`ADR-0011` continuity)**: Whenever `effectiveLeanCoding(W) === false`, workspace `W` runs **0** Git hygiene subprocesses, enqueues **0** code-hygiene hook records, performs **0** external band file reads, and renders **0** L4 DOM nodes in `WorkRoute`.

---

## 2. Three-Domain L4 Metric Ownership Matrix & `Unified Config` v1 Extension (`Q2=A`)

### 2.1 `Unified Config` v1 Backward-Compatible Extension

Building directly on `ADR-0011` and `ADR-0012` without bumping `version: 1`:

```ts
export interface FlowDeckConfigV1 {
  version: 1;
  modules: {
    smartRouting: boolean;             // Default: true (ADR-0008)
    leanCoding?: boolean;              // Default: false (ADR-0011)
  };
  leanCoding?: {
    defaultLevel?: LeanCodingLevel;    // Default: "full" (ADR-0012)
    bandBridge?: boolean;              // Default: false (ADR-0013, opt-in read-only external bridge)
  };
  // ...dispatch, routing, prompts unchanged
}
```

### 2.2 Three-Domain Ownership Partition

| Domain | Owned Metrics / Signals | Source & Cross-Agent Reach | Hard Guardrails & Exclusions |
| --- | --- | --- | --- |
| **1. FlowDeck Native**<br>(`Code Hygiene Snapshot`, gated by `effectiveLeanCoding(W)`) | • **`reuse_pct`**, **`reused`**, **`new`**<br>• **`callers_open`** (`file:line` list)<br>• **`tests`** (`none \| pass \| fail \| stale` + optional pass/fail counts)<br>• **`shortcut:`** debt count & **`no-trigger`** count | • `reuse_pct` & `callers_open`: Local `git diff` + `git grep` (**100% cross-Agent** on local Git repos).<br>• `tests`: Existing observe-only `agent.tool.after` (local HTTP-hooked Agents) + read-only `worker-read` extraction (all supervised **Orchestration Run** Workers).<br>• `shortcut:`: Read-only local scan of workspace / changed files. | • `reused + created < 3` → `reuse_pct = undefined` (rendered `—`, never fake `0%`).<br>• Never claims global test coverage on unhooked free ACP Chats or Codex CLI (marks `git_only_no_test_hook`). |
| **2. Optional Read-Only `External Band Bridge`**<br>(`leanCoding.bandBridge === true`, default `false`) | • **`cost_usd`**<br>• **`tokens_total`**, **`tokens_output`**<br>• **`agent_minutes`**<br>• **12-week trend summary**<br>• Local **`board.html`** path reference | • Read-only Node `fs` reads of `${XDG_CONFIG_HOME:-$HOME/.config}/ponytail/band/<project>.csv` (17-col RFC 4180) and `board-threads.json`.<br>• Covers local Claude Code sessions (and any user-installed external Ponytail adapters) only. | • **0** new Orca capabilities; **0** auto-scan when `bandBridge === false` (only passive directory-existence probe in **Environment & Settings** to offer 1-click enable).<br>• **HARD BAN**: never write CSV, never port `ledger.js` locks (`.ponytail-writer` / `.agy-band.lock`), never maintain model pricing tables, never scrape `~/.claude/projects/*.jsonl`. Fail-open on missing/corrupt/upgraded schemas. |
| **3. Deferred Standalone `SkillLens`**<br>(Strict `#93` / `ADR-0005` boundary) | • 30-day cross-session attribution (`S_obs`, **Post-Adopt Baseline**)<br>• P1 regression & `tokenGrowthRatio`<br>• P2 `TARGET_MODEL_MISMATCH`<br>• P3 `SKILL_CONTENT_DEFECT` excerpts<br>• `readBeforeEditRatio`, `verifyAfterEditRatio`, `bundledAssetDepth` | • Future standalone plugin owning `history:read` (`agent.listSessions`), persistent L1 `worker-read` cursors, and `SkillOpt` proposals. | • **Strictly excluded from FlowDeck**: zero 30-day session ledgers, zero `watermark.json` / `session-index.json`, zero `history:read`, zero regression/evolution engine re-entry. |

### 2.3 Native `Code Hygiene Snapshot` Metric Algorithms

1. **Symbol Reuse (`reuse_pct`, `reused`, `new`)**:
   - Uses Ponytail's proven 5-language top-level definition regex set covering **Python** (`.py`), **JS/TS** (`.js/.jsx/.ts/.tsx/.mjs/.mjsx/.mts/.mtsx/.cjs/.cjsx/.cts/.ctsx`), **Go** (`.go`), **Rust** (`.rs`), and **Ruby** (`.rb`).
   - Preserves the identical `SKIP_DIR` (`node_modules`, `.git`, `dist`, `build`, `out`, `vendor`, `venv`/`.venv`, `__pycache__`, `coverage`, `.next`, `target`, `migrations`, `fixtures`, `test(s)`/`__tests__`/`spec`), `SKIP_FILE` (`test_*`, `*_test.*`, `*.test.*`, `*.spec.*`, `*.gen.*`, `*.min.*`, `*.d.*`), and 24-name `GENERIC` exclusion list (`main`, `init`, `run`, `get`, `set`, `test`, `setup`, `open`, `close`, `read`, `write`, `start`, `stop`, `load`, `save`, `update`, `create`, `delete`, `handle`, `render`, `index`, `new`, `call`, `apply`).
   - Compares local working-tree `git diff` added/removed lines against the repository's existing top-level definitions from `git grep -I --untracked -nE`.
   - Applies the exact low-sample threshold: `reused + created < 3` → `reusePct: undefined` (rendered `—`), else `Math.round((reused / (reused + created)) * 100)`.
2. **Dangling Callers (`callers_open`)**:
   - For every symbol removed or renamed in the local diff (present in old definitions, absent in new definitions), runs `git grep -I --untracked -nw -e <name>`; if zero definitions remain in the repository while call sites matching `(?<![\w$])<name>\s*\(` still exist, records each `file:line` entry in `openCallers[]`.
3. **Post-Edit Test State (`tests`: `none | pass | fail | stale`)**:
   - **Observe-Only `agent.tool.after` Extension**: Broadens the O(1) tool-name whitelist inside `work-route-runtime.ts` (`handleToolAfterHook`) to accept `Bash`, `Edit`, and `Write` (alongside `flowdeck_*` / `deck_*`) **only when** `effectiveLeanCoding` is active for the workspace (or cheaply checked via an in-memory boolean flag updated on config/preset change).
   - **Sync-Stack `< 5 ms` Contract**: Inside the synchronous hook callback, NEVER run regexes, disk I/O, RPC, or logging, and NEVER clone full tool outputs. Extract ONLY bounded primitive fields into the existing `HOOK_QUEUE_MAX = 500` async queue:
     - `tool` (normalized canonical name), `workspaceId`, `terminalId`, `agent`, `at`;
     - `command`: string truncated to **`<= 256` chars** (for `Bash`);
     - `filePath`: string truncated to `<= 512` chars (for `Edit` / `Write`);
     - `isError`: boolean;
     - `outputTail`: last **`<= 4 KiB` (`4,096` bytes)** of test output (only when `tool === 'Bash'`).
   - **Async Consumer & `worker-read` Fusion**: On `queueMicrotask` drain (and on read-only `worker-read` polls for supervised **Orchestration Run** Workers), classify `Bash` commands via Ponytail's 18-runner `TEST_CMD` regex and parse pass/fail counts via `testCounts`. A test run sets state to `pass` (`!isError`) or `fail` (`isError`); any subsequent successful `Edit`/`Write` touching a 5-language code file (including test files) transitions `pass | fail` → **`stale`**.
4. **`shortcut:` Technical Debt Scan**:
   - Read-only local scan of workspace / changed source files for `shortcut:` comments matching `ADR-0012` & `/ponytail-debt` conventions, counting total `shortcut:` markers and flagging entries lacking a concrete revisit trigger (`no-trigger`).

---

## 3. Execution Timing, Single Subprocess Boundary & Fail-Closed Guardrails (`Q3=A`)

### 3.1 Trigger, Debounce & Cache Discipline

- **Forbidden Triggers**: NEVER execute Git or debt scans on keystrokes, rapid `fs.watch` bursts, panel tab switches within TTL, or tight background timers.
- **Permitted Triggers (Asynchronous Only)**:
  1. `agent.status.changed` transitioning a local session in workspace `W` to **`done`** or **`waiting`**, debounced **`>= 3s`**, single-flight per workspace, backed by a **`15s` TTL cache**;
  2. Explicit manual refresh button clicked by the user in the `WorkRoute` Code Hygiene strip or **Environment & Settings** (bypasses TTL, remains single-flight).
- **Pre-Conditions**: Runs ONLY when `effectiveLeanCoding(W) === true` AND `hostKind === 'local'` AND `W` is a verified local Git repository.

### 3.2 Single `node:child_process` Boundary & Security Rules

- **Strict Directory Ownership (`ADR-0009` §1.1)**: All `git` subprocess calls (`git rev-parse`, `git diff`, `git grep`) MUST reside inside `plugins/flowdeck/src/orca-compat/` (e.g., `plugins/flowdeck/src/orca-compat/git-hygiene.ts` sharing `cli-transport.ts` sanitization helpers). FlowDeck's static release-audit test forbidding `node:child_process` outside `src/orca-compat/` remains 100% intact.
- **Mandatory Subprocess Invariants**:
  - Always invoke `execFile` with **`{ shell: false }`**;
  - Strip all **6** ambient `ORCA_*` environment variables (`ORCA_AGENT_SESSION_ID`, `ORCA_AGENT_SESSION_SPAWN_TOKEN`, `ORCA_TERMINAL_HANDLE`, `ORCA_STRUCTURED_SESSION`, `ORCA_ENVIRONMENT`, `ORCA_PAIRING_CODE`), and pass `GIT_LITERAL_PATHSPECS=0`, `GIT_ICASE_PATHSPECS=0` for pathspec globs;
  - Enforce a hard **`3s` timeout** per git command with bounded `maxBuffer` (`<= 4 MiB`);
  - **100% Fail-Open**: Any timeout, non-zero git exit, or parse error degrades gracefully to an honest `partial` / `unobserved` snapshot without throwing or blocking `WorkRoute`.

### 3.3 Fail-Closed Non-Local & Large-Diff Guardrails

- **Non-Local & Non-Git Fail-Closed**: Workspaces classified by `classifyEnvironmentCapability(hostId)` as **`relayed-wsl`**, **`wsl`**, **`ssh`**, or **`paired-server`** — as well as local non-Git folders — MUST skip local Git and debt scans completely (zero subprocesses, zero WSL wakeup) and emit an explicit `unobserved` coverage reason (`remote_host_skipped` or `non_git_workspace`).
- **Large-Diff Guard**: Before symbol/caller scanning, inspect changed-file count and diff byte size. If local diff exceeds **`> 50` changed files** OR **`> 500 KiB` diff size**, truncate deterministically to the first `50` sorted source files / `500 KiB` slice, compute bounded hygiene metrics over the included slice, and mark coverage **`partial`** with reason **`diff_truncated`**.

---

## 4. Honest Three-State `Observation Coverage` Contract (`Q4=A`)

Every `CodeHygieneSnapshot` returned from Worker to Panel MUST carry an explicit `Observation Coverage` descriptor:

```ts
export type ObservationCoverageState = 'observed' | 'partial' | 'unobserved';

export type ObservationCoverageReason =
  | 'local_git_and_hook'
  | 'git_only_no_test_hook'
  | 'diff_truncated'
  | 'non_git_workspace'
  | 'remote_host_skipped'
  | 'module_disabled'
  | 'external_claude_band_only';

export type CodeHygieneTestState = 'none' | 'pass' | 'fail' | 'stale';

export interface CodeHygieneSnapshot {
  workspacePath: string;
  computedAt: number;
  level: LeanCodingLevel;
  coverage: {
    state: ObservationCoverageState;
    reasons: ObservationCoverageReason[];
    gitObserved: boolean;
    testsObserved: boolean;
    externalBandObserved: boolean;
  };
  reuse: {
    reusePct: number | null;             // null when unobserved OR reused + created < 3 (never fake 0%)
    reused: number | null;
    created: number | null;
  };
  callers: {
    openCount: number | null;            // null when unobserved (never fake 0 issues)
    locations: Array<{ symbol: string; file: string; line: number }>;
  };
  tests: {
    state: CodeHygieneTestState | null;  // null when unobserved (never fake 'pass')
    passed?: number;
    failed?: number;
    updatedAt?: number;
  };
  debt: {
    shortcutCount: number | null;
    noTriggerCount: number | null;
  };
  externalBand?: {                       // Present ONLY when leanCoding.bandBridge === true && project matched
    sourceLabel: 'External Ponytail Ledger (Claude Code only)';
    projectKey: string;
    costUsd: number | null;
    tokensTotal: number | null;
    tokensOutput: number | null;
    agentMinutes: number | null;
    twelveWeekSummary: { sessions: number; activeWeeks: number };
    boardHtmlPath: string | null;        // Local path reference only (never auto-opened via http-only openExternal)
  } | null;
}
```

### Binding Honesty Rules

1. **Zero Fake Zeros / Zero Fake Green**:
   - `unobserved` (e.g., `remote_host_skipped`, `non_git_workspace`, `module_disabled`) MUST NEVER render as `0%`, `0 issues`, `tests: pass`, or `$0.00`. Every unobserved metric renders **`—`** alongside an explicit coverage pill and reason tooltip/caption.
   - When local Git is observed but no `agent.tool.after` or `worker-read` test hook has fired (such as free ACP Chat or Codex CLI sessions), `coverage.state` is **`partial`** with reason **`git_only_no_test_hook`**: `reuse_pct`, `callers_open`, and `shortcut:` render honestly while `tests` renders `—` (unobserved) rather than `pass`.
   - When `reused + created < 3`, `reuse.reusePct` is `null` and renders **`—`** (avoiding misleading `0%` on tiny 1–2 helper edits).
2. **Explicit External Attribution**:
   - Any data supplied by `External Band Bridge` MUST carry reason **`external_claude_band_only`** and display the explicit label **`External Ponytail Ledger (Claude Code only)`** / **`外部 Ponytail 账本（仅 Claude Code）`** so users never mistake Claude-only historical totals for cross-Agent Orca spend.

---

## 5. Restrained Dual-Surface Narrow-Pane UI & Prototype Spawn (`Q5=A`)

To protect FlowDeck's `280–380px` narrow-pane ergonomics (`ADR-0008`, `GLOSSARY.md` `贴合`), L4 surfaces strictly inside two existing views:

1. **Surface 1 — `WorkRoute` Top Compact 1-Line Collapsible Code Hygiene Strip**:
   - **Zero DOM When Off**: Not mounted at all when `effectiveLeanCoding(W) === false`.
   - **Exact Placement**: Directly below the Smart Routing concurrency/cooldown strip at the top of `WorkRoute`.
   - **Collapsed (1-line)**:
     - Active `Lean Coding Level` badge (`lite` / `full` / `ultra`);
     - `reuse_pct` (or `—`);
     - `tests` badge (`pass` / `fail` / `stale` / `—`);
     - Dangling callers warning badge (**shown ONLY when `openCount > 0`**);
     - `shortcut:` debt count (or `—`).
   - **Expanded**:
     - Dangling caller `file:line` list;
     - `shortcut:` total + `no-trigger` violation count;
     - Manual refresh button;
     - Explicit `Observation Coverage` state (`observed` / `partial` / `unobserved`) & reason badges;
     - Conditional 1-row read-only `External Band Bridge` summary (rendered **only** when `leanCoding.bandBridge === true` and a matching project CSV exists) showing `cost_usd`, tokens, `agent_minutes`, 12-week trend, and local `board.html` path reference, explicitly labeled **`External Ponytail Ledger (Claude Code only)`** / **`外部 Ponytail 账本（仅 Claude Code）`**.
2. **Surface 2 — `Environment & Settings` (`环境与设置`)**:
   - Hosts the opt-in `leanCoding.bandBridge` toggle (default `false`; passively checks whether `~/.config/ponytail/band/` exists on local hosts to offer 1-click enable without scanning CSVs beforehand);
   - Displays the per-signal `Observation Coverage` breakdown (`Git 符号/调用`, `工具/编排测试态`, `外部 Ponytail 账本`, and explicit blind spots) alongside the existing read-only external Ponytail coexistence notice (`ADR-0012` §2.3).
3. **Mandatory Narrow-Pane Prototype (`#128`)**:
   - This ADR formally spawns **`wayfinder:prototype` ticket `#128`** to validate the collapsed/expanded `WorkRoute` Code Hygiene strip (including `observed`, `partial`, `unobserved`, `openCount > 0`, and optional `External Band Bridge` row) across **`280–380px`** widths in both **dark and light themes** via headless Chrome CDP before `#127` implementation locks DOM structure (`GLOSSARY.md` `结构候选`).

---

## 6. Additive CI Gates (For `#127` Spec)

Implementation slices in `#127` MUST add `lean-coding-l4-hygiene.test.ts` enforcing all five contracts:

1. **Native Hygiene Algorithms & State Machine**:
   - Verifies 5-language top-level definition extraction (Python, JS/TS, Go, Rust, Ruby), `SKIP_DIR` / `SKIP_FILE` / 24-word `GENERIC` exclusions, `< 3` symbol `null` (`—`) threshold, dangling `callers_open` `file:line` detection, `shortcut:` + `no-trigger` counting, and `tests` (`none` → `pass`/`fail` → `stale` after code edit) transitions across both `agent.tool.after` and `worker-read` fixtures.
2. **`agent.tool.after` `< 5 ms` M7 Purity Benchmark**:
   - Runs `200` synthetic `Bash` / `Edit` / `Write` / `flowdeck_*` hook events carrying oversized `128 KiB` outputs and asserts `avg < 5 ms`, `P95 < 5 ms`, bounded truncation (`command <= 256 chars`, `outputTail <= 4 KiB`), bounded queue cap (`<= 500`), and zero synchronous regex or disk I/O.
3. **Subprocess Security, Large-Diff & Fail-Closed Guardrails**:
   - Extends the static `node:child_process` audit test to assert all `git` hygiene calls live strictly inside `plugins/flowdeck/src/orca-compat/`, pass `shell: false`, strip all 6 `ORCA_*` env vars, enforce `3s` timeout fail-open, truncate diffs `> 50` files or `> 500 KiB` deterministically to `partial` (`diff_truncated`), and fail-closed with `0` subprocesses and `0` WSL wakeups on `relayed-wsl` / `wsl` / `ssh` / `paired-server` / non-Git workspaces (`unobserved` + `remote_host_skipped` / `non_git_workspace`).
4. **Read-Only `External Band Bridge` & Honesty Assertions**:
   - Verifies 17-column RFC 4180 CSV + `board-threads.json` parsing, fail-open handling on missing/corrupted/extra-column files, **zero disk writes** (source file mtime unchanged, zero `.ponytail-writer` / `.agy-band.lock` files created), explicit `External Ponytail Ledger (Claude Code only)` attribution, and strict honesty assertions proving `unobserved` never renders as `0%`, `0 issues`, `tests: pass`, or `$0.00`.
5. **Off-State & Manifest Lock Assertions**:
   - Verifies `orca-plugin.json` remains locked at `8` capabilities (no `history:read`), `1` hook (`agent.tool.after`), `2` status bar items, and `11 / 10` MCP tools; verifies `effectiveLeanCoding(W) === false` produces `0` Git calls, `0` Band reads, and `0` Code Hygiene DOM nodes in `WorkRoute`.

---

## Considered Options

- **Enabling `history:read` (`agent.listSessions`) in FlowDeck vs keeping it strictly forbidden**: Rejected because `agent.listSessions` still omits `cost_usd`, cache splits, subagents, Antigravity IDE, and SSH while waking sleeping Windows WSL distributions and triggering sensitive permission re-approval, directly violating `ADR-0008` §1.3 and `ADR-0009` §1.4.
- **Porting Ponytail's full CSV writer & multi-vendor pricing ledger vs Read-Only `External Band Bridge`**: Porting >3,300 lines of Claude-specific JSONL parsing, bipartite max-flow fork dedup, pricing tables, and `ledger.js` dual locks into FlowDeck would create brittle maintenance debt and cross-process write races for a single Agent. Opt-in read-only bridging delivers the same Claude Code financial visibility at zero permission cost and zero write risk.
- **Adding a 3rd status bar item (`flowdeck-band`) or 4th Workbench tab vs compact collapsible strip in `WorkRoute`**: A 3rd status bar item violates `ADR-0008` §1.4's 2-item convergence and adds stale `—` chrome in narrow panes; a 4th top-level tab over-weights an opt-in module. A 1-line collapsible strip in `WorkRoute` (0 DOM when disabled) keeps daily ergonomics clean and verifiable in `#128`.
- **Absorbing 30-day behavioral ratios (`readBeforeEditRatio`, `verifyAfterEditRatio`, `S_obs`) into FlowDeck L4 vs holding the `#93` `SkillLens` boundary**: Re-introducing 30-day cross-session ledgers would undo `#93`'s slimming verdict. Keeping FlowDeck scoped strictly to the active workspace's live Code Hygiene Snapshot preserves clean modularity for a future standalone `SkillLens` plugin.

---

## Consequences

### Positive
- **Zero permission or token regression**: Exact `8` capabilities, `1` `< 5 ms` observe-only hook, `2` status bar items, `11 / 10` MCP tools, and `3` Workbench tabs remain locked.
- **True cross-Agent code hygiene**: `reuse_pct`, `callers_open`, and `shortcut:` debt work identically across Claude Code, Codex, Antigravity, Gemini, DSH, OpenCode, and Hermes on any local Git workspace, while supervised Orchestration Workers also gain `worker-read` test-state visibility.
- **Honest, non-misleading observability**: Strict 3-state `Observation Coverage` (`observed | partial | unobserved`) eliminates fake-zero/fake-green dashboards and cleanly isolates Claude-only external Ponytail spend.
- **Clean `SkillLens` separation**: Preserves `#93` / `ADR-0005` boundaries so FlowDeck remains a fast daily workbench rather than a 30-day telemetry warehouse.

### Trade-offs & Mitigations
- **Free ACP Chat and Codex CLI sessions lack `agent.tool.after` test-state events**: *Mitigation*: Explicitly surfaced via `partial` (`git_only_no_test_hook`) with `tests: —`, while local Git hygiene (`reuse_pct`, `callers_open`, `shortcut:`) still updates reliably on `agent.status.changed` (`done`/`waiting`) and manual refresh.
- **Remote workspaces (`ssh`, `wsl`, `relayed-wsl`, `paired-server`) do not run local Git hygiene scans**: *Mitigation*: Intentional fail-closed guardrail protecting against WSL wakeup and cross-host latency; disclosed transparently as `unobserved` (`remote_host_skipped`).
- **Financial & token visibility requires external Ponytail installation + opt-in toggle**: *Mitigation*: **Environment & Settings** passively detects `~/.config/ponytail/band/` locally to offer 1-click enablement without imposing permissions or pricing-table debt on FlowDeck users who do not need cost ledgers.
