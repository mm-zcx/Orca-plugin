# ADR-0010: MCP Tool Surface Convergence, Zero-Routing-Token Context Gating, Skill Retirement, and Hard Token Budgets

- **Status**: Accepted
- **Date**: 2026-12-20
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md` + Appendix A delta for Wave 4 `#106` merge)
- **Deciding Ticket**: [MCP 工具面收敛与最小上下文 Token 预算裁决](https://github.com/mm-zcx/Orca-plugin/issues/109)
- **Parent Map**: [Orca 统一插件合并与编排并发降本规划地图](https://github.com/mm-zcx/Orca-plugin/issues/105)
- **Prerequisite Research & Preceding ADRs**:
  - [实测 Orca 1.4.315 原生编排兼容面、双 CLI 重叠清单与合并 Token 基线](https://github.com/mm-zcx/Orca-plugin/issues/110)（`research/orca-1.4.315-compat-and-token-baseline:docs/research/orca-1.4.315-compat-and-token-baseline.md` §3）
  - [ADR-0008](./0008-unified-plugin-identity-config-and-migration.md)（`#107`：`Orca FlowDeck` 身份、`modules.smartRouting` 单开关、`flowdeck` 单一 MCP Server、双旧插件共存过渡与技能清单合并）
  - [ADR-0009](./0009-unified-orca-orchestration-compat-and-auto-dispatch.md)（`#111`：Worker 确定性预计算、`Q1=B` 必选 Role Persona 匹配、紧凑 `coordinator-pack.md` + 离线 `--spec-file`、`FLOWDECK-META v3` 与 `ROLE_BRIEF_MAX_PERSONA_BYTES` 预算挂点）
- **Maintainer Sign-off**: `Q1=A / Q2=A / Q3=A / Q4=A / Q5=A`（2026-12-20）
- **Downstream Consumer**: `#106`（统一插件实施规格、双构建体系融合与零冲突实施切片总定稿，同时负责将本 ADR 附录 A 术语合入根目录 `GLOSSARY.md`）

---

## Context

Primary-source measurements against legacy `mattpocock-deck` (`v0.3.0`) and `team-agent-router` (`v0.5.0`) on Orca `1.4.315` (`#110` §3) established the exact per-session and per-orchestration context tax of keeping both plugins' MCP surfaces, skills, and brief formats un-converged:

1. **Persistent 16-Tool MCP Schema Overhead**:
   - Legacy `mattpocock-deck` registers **11 tools** totaling **`15,973 chars` (`26,271 B`) = `4,568 tok (c/3.5)` / `6,158 tok (分段)`**. Nearly half (`49.8%`) comes from 3 oversized schemas (`deck_issue_patch`, `deck_issue_create`, `deck_map_plan_create`), the identical Chinese preamble sentence is duplicated **9 times** (~`550–650 tok`), and `suggest_next_steps` (`1,240 chars / 569 tok`) is an upstream DSH inline-bubble artifact with **no bubble UI in Orca** (`packages/mattpocock-deck/src/mcp/server.ts:356` pure plain-text fallback) that actively instructs models to emit an extra tool call on every turn.
   - Legacy `team-agent-router` registers **5 tools** totaling **`6,327 chars` (`7,689 B`) = `1,810 tok (c/3.5)` / `1,870 tok (分段)`**, of which `tar_plan_team` (`2,776 chars / 807 tok`) and `tar_config` (`1,982 chars / 617 tok`) account for **76.1%**.
   - **Combined Legacy Baseline (16 tools)**: **`22,300 chars` (`33,960 B`) = `6,378 tok (c/3.5)` / `8,028 tok (分段)`** loaded into every agent session (amplified to `~64k–80k` raw input tokens across a 10-turn session before prompt caching).
2. **Obsolescence of Planning & Catalog MCP Tools Under ADR-0009**:
   - Under ADR-0009's **Demand Auto-Dispatch + Worker Deterministic Pre-Computation**, all DAG wave planning, 3-track routing, concurrency deduction/spillover, cooldown avoidance, write-conflict resolution, readonly manifests, `Q1=B` unconditional Top-1 Role Persona matching, and offline `--spec-file` generation run inside the Node Worker at **`0` LLM tokens** and **`0` routing MCP round-trips** (cutting a 5-ticket Map Coordinator startup payload from `34,879 chars` → `4,992 chars`, `-85.7%`).
   - Keeping `tar_plan_team`, `tar_catalog_search`, and `tar_prompt_manage` exposed in MCP both wastes persistent schema tokens and encourages models to fall back into multi-turn LLM↔MCP planning loops.
3. **Orca `1.4.315` MCP Client Registration & Dynamic Reload Boundary**:
   - Primary-source inspection of Orca `1.4.315` (`app.asar` `syncPluginMcpServers` and live `<appDataDir>/mcp/<server>/*.json` tool snapshots) confirmed that Orca writes static plugin MCP server entries into each Agent's config (`mcp_config.json`, `.mcp.json`, `.codex/config.toml`, `opencode.json`), and Agents fetch `tools/list` at **session startup** without guaranteeing mid-session hot-reload of `notifications/tools/list_changed`.
   - Zero-routing-token isolation when `modules.smartRouting === false` must therefore be designed around **startup-time dynamic `tools/list` filtering** paired with mid-session guards rather than relying solely on client hot-reload.
4. **Bundled Skill Surface Asymmetry (`27 + 2 = 29` Skills)**:
   - Among the 27 bundled `mattpocock/skills` (`v1.3.2`), **16 skills already carry `disable-model-invocation: true`** (user slash-commands only, injecting `0 tok` into model `<skills>` on Antigravity and spec-compliant hosts). Only **11 skills** are model-visible (`2,317 chars / 580 tok (分段)` EN; `945 chars / 519 tok (分段)` ZH).
   - By contrast, legacy TAR's 2 skills (`team-router`, `team-role`) lack `disable-model-invocation: true`, occupy `536 chars / 206 tok` always-on in `<skills>`, carry `9,176 chars / 3,358 tok` of on-demand Markdown bodies tightly coupled to retired `tar_catalog_search` / `tar_plan_team` calls, and are superseded by `coordinator-pack.md`'s embedded 5-step failover rules (`ADR-0009` §3.3).

> **Token Estimation Formulas (`#110` §3.1, Used Consistently Throughout This ADR)**:
> - **`tok(c/3.5)`**: `Math.ceil(chars / 3.5)`
> - **`tok(分段)`**: `Math.ceil(cjkChars * 0.67 + nonCjkChars / 4)` where `cjkChars` counts `[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]`.

---

## Decision Summary (Maintainer Sign-off)

| ID | Topic | Ruling | Binding Contract |
| --- | --- | :---: | --- |
| **Q1** | MCP tool surface convergence (`16 → 11` / `10`) | **A** | Retire **4** legacy tools outright (`suggest_next_steps`, `tar_plan_team`, `tar_catalog_search`, `tar_prompt_manage`); merge the runtime failover subset of `tar_config` + `tar_status` into **1** unified runtime tool **`flowdeck_routing`** (`action: health \| cooldown_set \| cooldown_clear`, `891 c / 259 tok`); deduplicate & tighten all **10** issue/map/workroute tool schemas (`7,720 c / 2,324 tok`). Total persistent MCP schema drops from **`22,300 c / 8,028 tok`** to **`8,611 c / 2,583 tok`** (`smartRouting=true`, **`-61.4%` chars / `-67.8%` seg tok**) and **`7,720 c / 2,324 tok`** (`smartRouting=false`, **`-65.4%` chars / `-71.1%` seg tok**). |
| **Q2** | Unified MCP tool namespace | **A** | Rename all converged tools to the canonical **`flowdeck_*`** prefix (`flowdeck_context`, `flowdeck_issue_*`, `flowdeck_map_*`, `flowdeck_work_route`, `flowdeck_routing`) under MCP server `flowdeck` (`serverInfo.name: "orca-flowdeck"`). Eliminates dual-server tool-name collisions during legacy `mattpocock-deck` coexistence; `agent.tool.after` hook normalizes both `flowdeck_*` and legacy `deck_*` prefixes. |
| **Q3** | Zero-routing-token context control when `modules.smartRouting === false` | **A** | Enforce a **3-layer MCP contract** (`mcp-server.mjs` synchronously reads `<dataDir>/config.json` on `tools/list` in `<1 ms` with zero IPC and omits `flowdeck_routing` when `smartRouting === false` → `0` routing tokens for every new session; declares `capabilities.tools.listChanged: true` and emits `notifications/tools/list_changed` for capable clients; returns structured `{ ok: false, disabled: true, module: "smartRouting" }` refusal on stale open sessions with Panel hint), plus **0 routing tokens / 0 routing terms** in `AGENTS.md`, briefs, and skill projections. |
| **Q4** | Bundled skill audit & `/team-router`, `/team-role` disposition (`29 → 27`) | **A** | Keep all **27** upstream workflow skills intact (only 11 model-visible ≈ `519–580 tok`; preserves upstream bilingual sync). **Retire both `/team-router` and `/team-role`** via hash-safe `RETIRED_SKILL_NAMES` (registering exact v0.5.0 LF/CRLF `treeSha256` hashes), saving `206 tok` always-on + `3,358 tok` on-demand bodies; explicit overrides live in FlowDeck Panel's Demand Auto-Dispatch & Confirm Dispatch UI. |
| **Q5** | CI-assertable hard context volume & token budgets | **A** | Lock **6 CI-enforced ceilings** and deterministic structured-boundary truncation rules: MCP Schema (`ON <= 10,500 c / 3,200 t`, `OFF <= 9,500 c / 2,900 t`), Coordinator Prompt (`<= 512 c / 768 B`), `coordinator-pack.md` (`<= min(16,000, 4,200 + 850 * N) c`, revised `2026-12-23` from `1,500` base per Spec §6.3 / `#168`), Offline `--spec-file` (`<= 12,288 B`, including `FLOWDECK-META v3 <= 1,024 B`, `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B`, Readonly Workspace Map `<= 80 files / 2,048 B`, Ticket Context & Guardrails `<= 6,144 B`), Path B Role Brief (`<= 8,192 B`), and `AGENTS.md` rule block (`ON <= 600 c`, `OFF <= 400 c` with static zero-routing-word assertion). |

> **2026-12-23 修订注（依据规格 `docs/specs/flowdeck-orchestration-reliability.md` §6.3，见 `#168` 评论）**：`coordinator-pack.md` 的基础预算常量 `COORDINATOR_PACK_BASE_CHARS` 由 `1,500` 调整为 `4,200`（以容纳固定第 4 节 15 条协调者手册 `COORDINATOR_HANDBOOK_MAX_CHARS = 2,400`），其余两个常量 `COORDINATOR_PACK_PER_TICKET_CHARS = 850` 与 `COORDINATOR_PACK_ABS_MAX_CHARS = 16,000` 保持不变。`packages/flowdeck/src/shared/token-budgets.ts` 与 `plugins/flowdeck/src/routing/budgets.ts` 已同步保持一致。

---

## 1. MCP Tool Surface Convergence & Namespace (`16 → 11 / 10`, `Q1=A`, `Q2=A`)

### 1.1 Complete 16 → 11 Tool-by-Tool Audit & Disposition Matrix

Every single tool from legacy `mattpocock-deck` (11) and `team-agent-router` (5) is accounted for below with primary-source baseline measurements (`#110` §3.2) and benchmarked converged schema sizes:

| # | Legacy Plugin & Tool | Baseline Size (`chars` / `c/3.5` / `分段`) | Disposition | Converged FlowDeck Tool (`Q2=A`) | Converged Size (`chars` / `c/3.5` / `分段`) | Net Delta (`分段 tok`) | Rationale / Replacement Path |
| :---: | --- | ---: | :---: | --- | ---: | ---: | --- |
| 1 | `deck_context` | `481 c` / `138` / `186` | **Keep & Slim** | `flowdeck_context` | `215 c` / `62` / `77` | **`-109`** | Required workspace/backend discovery entry; remove verbose repetition. |
| 2 | `deck_issue_get` | `1,219 c` / `349` / `472` | **Keep & Slim** | `flowdeck_issue_get` | `698 c` / `200` / `218` | **`-254`** | Core single-ticket reader (`excerpt`/`full`/`section`/`blocking`); strip duplicate preamble & long local-backend boilerplate. |
| 3 | `deck_issue_list` | `1,160 c` / `332` / `407` | **Keep & Slim** | `flowdeck_issue_list` | `748 c` / `214` / `228` | **`-179`** | Thin ticket listing with `hasOriginalWords` signal; strip duplicate preamble. |
| 4 | `deck_issue_create` | `2,627 c` / `751` / `989` | **Keep & Slim** | `flowdeck_issue_create` | `1,270 c` / `363` / `375` | **`-614`** | Core ticket/map/spec creator; preserve `kind`/`label`/`parentKey`/`originalWords` invariants in terse phrasing. |
| 5 | `deck_issue_patch` | `2,957 c` / `845` / `1,198` | **Keep & Slim** | `flowdeck_issue_patch` | `1,438 c` / `411` / `426` | **`-772`** | Core mutation/close/progress/originalWords tool; preserve `bodyDigest` optimistic lock & `closeReason` rules concisely. |
| 6 | `deck_issue_report` | `1,075 c` / `308` / `438` | **Keep & Slim** | `flowdeck_issue_report` | `493 c` / `141` / `163` | **`-275`** | WorkRoute start/finish ownership ledger (mandatory Worker guardrail). |
| 7 | `deck_map_snapshot` | `981 c` / `281` / `373` | **Keep & Slim** | `flowdeck_map_snapshot` | `523 c` / `150` / `168` | **`-205`** | Full/thin Map child & frontier snapshot reader. |
| 8 | `deck_map_plan_create` | `2,489 c` / `712` / `880` | **Keep & Slim** | `flowdeck_map_plan_create` | `1,322 c` / `378` / `366` | **`-514`** | Atomic Map + children + edges creator with idempotent `planId`; compress repetitive edge prose while keeping `@map` rule clear. |
| 9 | `deck_map_link` | `1,102 c` / `315` / `369` | **Keep & Slim** | `flowdeck_map_link` | `672 c` / `192` / `195` | **`-174`** | Single/batch `parentKey` & `blockedBy` edge linker. |
| 10 | `deck_work_route` | `642 c` / `184` / `279` | **Keep & Slim** | `flowdeck_work_route` | `341 c` / `98` / `108` | **`-171`** | Active session-to-ticket collision view (`running: true`). |
| 11 | `suggest_next_steps` | `1,240 c` / `355` / `569` | **Retire (Remove)** | *(removed)* | `0` | **`-569`** | Upstream DSH inline-bubble legacy; Orca has zero bubble UI (`server.ts:356` plain-text fallback) yet schema forces extra end-of-turn tool calls. |
| 12 | `tar_plan_team` | `2,776 c` / `794` / `807` | **Retire (Remove)** | *(Worker pre-compute)* | `0` | **`-807`** | Fully eliminated by ADR-0009 Worker deterministic pre-computation (`coordinator-pack.md` + `plan.json` + offline `--spec-file`). |
| 13 | `tar_catalog_search` | `435 c` / `125` / `122` | **Retire (Remove)** | *(Worker `Q1=B` match)* | `0` | **`-122`** | Eliminated by ADR-0009 `Q1=B` unconditional 0-token BM25F Top-1 Role Persona matching & Panel Roster picker. |
| 14 | `tar_prompt_manage` | `653 c` / `187` / `170` | **Retire (Remove)** | *(Panel Role Roster UI)* | `0` | **`-170`** | Human pack import/toggle/override management belongs exclusively in FlowDeck Panel UI (`#108`). |
| 15 | `tar_config` | `1,982 c` / `567` / `617` | **Split & Merge** | `flowdeck_routing` *(runtime subset)* | *(merged below)* | — | `get`/`set`/`discover`/`auto_recommend` move strictly to Panel UI; only server-classified `cooldown_set` + `cooldown_clear` stay in MCP. |
| 16 | `tar_status` | `481 c` / `138` / `154` | **Slim & Merge** | **`flowdeck_routing`** *(unified runtime tool)* | `891 c` / `255` / `259` | **`-512`** *(vs #15+#16)* | `view="full"` moves to Panel WorkRoute/Orchestration UI; lightweight `routing_health` merges with `cooldown_set`/`cooldown_clear` into one single conditional tool. |

### 1.2 Canonical `flowdeck_*` Namespace, Schema Compression Rules & `flowdeck_routing` Contract (`Q2=A`)

1. **Server Identity & Naming**:
   - Manifest `contributes.mcpServers[].name`: **`flowdeck`** (`ADR-0008` §1.1).
   - Handshake `serverInfo.name`: **`orca-flowdeck`**.
   - Tool prefix: **`flowdeck_*`** across all 11 tools (10 unconditional issue/map/workroute tools + 1 conditional `flowdeck_routing` tool).
   - **Coexistence & Hook Compatibility**:
     - Repo audit confirmed **0** hardcoded `deck_*` tool names inside the 27 bundled `mattpocock/skills` (`skills/` and `skills-zh/`).
     - During temporary coexistence with legacy `mattpocock-deck` (`ADR-0008` §4.5), distinct `flowdeck_*` vs `deck_*` names prevent LLMs from routing calls to the wrong MCP server.
     - FlowDeck's observe-only `agent.tool.after` hook (`WORK_ROUTE_WRITE_HOOK_TOOLS`) normalizes `mcp__<server>__` prefixes in `O(1)` and recognizes both canonical `flowdeck_{issue_report,issue_create,map_plan_create,map_link,issue_patch}` and legacy `deck_{issue_report,issue_create,map_plan_create,map_link,issue_patch}` during the migration window.
2. **Schema Compression Disciplines (Zero Semantic Loss)**:
   - **Eliminate Repeated Preamble**: State the workspace/context prerequisite once on `flowdeck_context` and in terse 4–6 word reminders where critical, removing the 9× copied 75-char Chinese boilerplate sentence (`~550–650 tok` saved alone).
   - **Shared Parameter Shorthands**: Standardize terse single-line descriptions for repeated parameters across tools:
     - `cwd`: `"工作区绝对路径（省略自动解析）"` (`14 c`, down from `31 c` × 10 tools)
     - `effort`: `"本地后端地图目录名（远端忽略）"` (`15 c`, down from `53 c` × 8 tools)
     - `feature`: `"本地后端规格/票目录名（远端忽略）"` (`17 c`, down from `53 c` × 8 tools)
   - **Preserve Safety Invariants Verbatim in Schema**: Keep all irreversible/safety semantics explicit in parameter descriptions (`bodyDigest` optimistic lock, `originalWords` verbatim ≤ 60 KB, `closeReason` requires `close: true`, `release: true` only for untouched reports, `detail: "thin"` anti-truncation hint, `@map` parent edge).
   - **Move Long Tutorials Out of Tool Descriptions**: Verbose workflow prose (e.g., multi-sentence `originalWords` philosophy, multi-line `edges` examples) belongs in server refusal guidance or skills—not in every turn's permanent `tools/list` payload.
3. **Unified Runtime Failover Tool (`flowdeck_routing`, `891 chars / 259 tok`)**:
   - Registered **ONLY** when `modules.smartRouting === true`.
   - Strictly limited to **3 Coordinator runtime actions** (all configuration editing, discovery, and role pack management are strictly Panel UI RPCs):
     - `action: "health"` — returns the minimal wave-to-wave health snapshot (`{ probedAt, hostKind, concurrency, cooldowns, availableAgents }`, `~580 chars` payload, zero `run-list` / `roster` bloat).
     - `action: "cooldown_set"` — passes `{ agent, model?, failureKind, detailText?, httpStatus?, resetsAt?, dispatchId?, planId? }` through the single shared `classifyFailureForCooldown()` server validator (`ADR-0009` §4.1), rejecting `uncertain` / business failures (`applied: false`) and deduplicating idempotently by `dispatchId` so Coordinator + passive probe never double-bump backoff.
     - `action: "cooldown_clear"` — clears an active cooldown by `{ key?, agent?, all? }` when a provider recovers early.
   - `isWriteCall('flowdeck_routing', args)` returns `false` for `action === 'health'` and `true` for `cooldown_set` / `cooldown_clear` (preserving `WRITE_DISCONNECTED_AFTER_SEND` anti-duplication semantics on IPC disconnect).

### 1.3 Quantitative Token Ledger (Before vs After Convergence)

#### (A) Persistent Per-Session Context Overhead (`tools/list` + Model-Visible `<skills>`)

| Surface | Legacy Dual-Plugin Baseline (`#110`) | FlowDeck `smartRouting=true` | FlowDeck `smartRouting=false` | Compression (`smartRouting=true` / `false`) |
| --- | ---: | ---: | ---: | :---: |
| **MCP Tools Count** | 16 (Deck 11 + TAR 5) | **11** (10 core + 1 `flowdeck_routing`) | **10** (10 core + **0** routing) | `-31.3%` / `-37.5%` |
| **MCP Schemas (`chars` / `bytes`)** | `22,300 c` / `33,960 B` | **`8,611 c`** / **`10,631 B`** | **`7,720 c`** / **`9,572 B`** | **`-61.4%`** / **`-65.4%`** |
| **MCP Schemas (`tok c/3.5`)** | `6,378 tok` | **`2,464 tok`** | **`2,209 tok`** | **`-61.4%`** / **`-65.4%`** |
| **MCP Schemas (`tok 分段`)** | `8,028 tok` | **`2,583 tok`** | **`2,324 tok`** | **`-67.8%`** / **`-71.1%`** |
| **Model-Visible `<skills>` List (EN / ZH)** | 13 visible (`11` Deck + `2` TAR) ≈ `786 t` EN / `725 t` ZH *(all 29 raw list: `1,485 t`)* | **11 visible** (`27` bundled, `16` user-only) ≈ **`580 t` EN / `519 t` ZH** *(0 TAR skills)* | **11 visible** ≈ **`580 t` EN / `519 t` ZH** *(0 routing skills)* | **`-26.2%`** visible (`-206 t` TAR) |
| **Combined Persistent Session Overhead (`tok 分段`, EN)** | **`8,814 tok/turn`** *(10-turn raw: `88.1k`)* | **`3,163 tok/turn`** *(10-turn raw: `31.6k`)* | **`2,904 tok/turn`** *(10-turn raw: `29.0k`)* | **`-64.1%`** / **`-67.1%`** |

#### (B) End-to-End 5-Ticket 3-Wave Map Orchestration (ADR-0009 + ADR-0010 Combined)

| Cost Component (5-Ticket 3-Wave Map) | Legacy Dual-Plugin Path | Unified FlowDeck Path | Net Savings |
| --- | ---: | ---: | :---: |
| **Persistent MCP + Model-Visible `<skills>` (per turn)** | `8,814 tok (分段)` | **`3,163 tok (分段)`** | **`-5,651 tok/turn (-64.1%)`** |
| **Coordinator Startup Payload (to Wave 1 start)** | `34,879 c` / `9,885 tok` (`+2` MCP round-trips) | **`4,992 c`** / **`1,377 tok`** (`0` routing MCP round-trips) | **`-8,508 tok (-86.1%)`**, **`-2..3` turns** |
| **On-Demand `team-router/SKILL.md` Read** | `5,601 c` / `2,057 tok` | **`0 tok`** (5-step rules embedded in `coordinator-pack.md`) | **`-2,057 tok (-100%)`** |
| **Wave 1 Launch First-Turn Input Total** | **`20,756 tok`** *(across 3 LLM turns)* | **`4,540 tok`** *(single LLM turn)* | **`-16,216 tok (-78.1%)`** |
| **Full 10-Turn Orchestration Run Cumulative Input (un-cached)** | `~185k – 205k tok` | **`~45k – 50k tok`** | **`~140k – 155k tok saved (~75%)`** |

---

## 2. Zero-Routing-Token Context Gating (`modules.smartRouting === false`, `Q3=A`)

### 2.1 Primary-Source MCP Client Compatibility Boundary (Orca `1.4.315`)

Inspection of Orca `1.4.315` (`app.asar`) and live agent sessions established two binding protocol facts:
1. **Session-Start Snapshot Reality**: Orca registers `contributes.mcpServers` statically into each Agent's MCP config file. When an Agent opens a session, it spawns `mcp-server.mjs`, runs `initialize` + `tools/list`, and snapshots the returned tool definitions for that session. Orca `1.4.315` and major CLI clients (Antigravity session snapshots, Claude Code CLI, Codex) do **not** guarantee hot-reloading a mid-session `notifications/tools/list_changed` event.
2. **Protocol Scope of `tools/list`**: MCP `tools/list` carries **no `cwd` argument**. Therefore, `tools/list` filtering operates at the **global `modules.smartRouting`** level (from `<dataDir>/config.json`), whereas optional **per-workspace** `ui-prefs.json` `smartRouting: false` overrides (`ADR-0008` §2.3) are enforced at `tools/call` time.

### 2.2 Three-Layer MCP Gating Contract

```mermaid
flowchart TD
    Cfg["<dataDir>/config.json\nmodules.smartRouting"] --> Startup["Layer 1: Startup tools/list Filter\n(sync fs read <1ms, 0 IPC)"]
    Startup -- "true (or file absent)" --> Tools11["Return 11 tools\n(10 core + flowdeck_routing)"]
    Startup -- "false" --> Tools10["Return 10 core tools ONLY\n(0 routing MCP tokens in new sessions)"]
    Toggle["User toggles modules.smartRouting\nin FlowDeck Panel"] --> Notify["Layer 2: Optional Hot-Reload\ncapabilities.tools.listChanged = true\nemit notifications/tools/list_changed"]
    Toggle --> Hint["Panel subtle notice:\n新开启的会话将不再加载路由工具"]
    StaleCall["Layer 3: Already-open session\ncalls cached flowdeck_routing\n(or workspace smartRouting=false)"] --> Refuse["Structured Refusal (0 state mutation):\n{ ok:false, disabled:true, module:'smartRouting', scope }"]
```

1. **Layer 1 — Synchronous Startup Filtering (`0` IPC, `<1 ms`)**:
   - Inside `mcp-server.mjs`'s `ListToolsRequestSchema` handler, synchronously read `<dataDir>/config.json` (resolved identically to `ORCA_FLOWDECK_DATA_DIR` → `data-dir.json` → `~/.orca/flowdeck`).
   - Parse `modules.smartRouting` (`default: true` only when `config.json` does not exist yet or `modules.smartRouting` is undefined; strictly `false` whenever `modules.smartRouting === false`).
   - When `false`, omit `flowdeck_routing` completely from the returned `tools[]` array. Every newly opened session in every Orca Agent receives **exact 10 tools and 0 routing MCP tokens**.
2. **Layer 2 — Spec-Compliant `listChanged` Notification (Progressive Enhancement)**:
   - Declare `capabilities: { tools: { listChanged: true } }` in MCP `initialize`.
   - Maintain an optional lightweight `fs.watch` (or mtime check debounced at `500 ms`, gracefully no-op on watch failure) on `<dataDir>/config.json`; whenever effective `modules.smartRouting` flips, emit `notifications/tools/list_changed` on stdout so MCP clients that support dynamic tool refresh prune/add `flowdeck_routing` without restart.
3. **Layer 3 — Mid-Session & Workspace-Override Graceful Refusal**:
   - If a pre-toggle open session invokes a cached `flowdeck_routing` tool while global `modules.smartRouting === false`, **or** any session invokes `flowdeck_routing` for a workspace whose `ui-prefs.json` sets `smartRouting: false`, return a non-mutating structured payload:
     ```json
     {
       "ok": false,
       "disabled": true,
       "module": "smartRouting",
       "scope": "global | workspace",
       "message": "Smart Routing 模块当前已关闭；请按纯工单模式继续，或先在 FlowDeck 设置中重新开启 Smart Routing。"
     }
     ```
   - When the user toggles `modules.smartRouting` off in the Panel, display a concise non-blocking notice: `已关闭智能路由；新开启的会话将不再加载路由工具`.

### 2.3 Four-Surface Zero-Routing-Token Isolation Matrix (`modules.smartRouting === false`)

| Context Surface | Behavior When `modules.smartRouting === false` | Routing Token Injection |
| --- | --- | :---: |
| **1. MCP `tools/list`** | `flowdeck_routing` omitted dynamically at `tools/list`; only 10 pure ticket/map/workroute tools exposed. | **`0 tok`** *(all new sessions)* |
| **2. `AGENTS.md` (`<!-- flowdeck:rules:start v1 -->`)** | Explicit Rule Opt-in renders the pure-ticket snippet (`279 chars`, zero mention of routing, tracks, cooldown, roles, or `flowdeck_routing`). If `AGENTS.md` was previously opted in with the `smartRouting=true` snippet (`546 chars`), Panel surfaces a 1-click **"同步精简规则块"** prompt (never mutates repo files silently). | **`0 tok`** |
| **3. Dispatch Prompts & Coordinator Briefs** | Path B dispatches pure ticket prompt using `dispatch` defaults (no Role Persona, no fallback disclosure). Path A generates a pure-ticket Coordinator brief (DAG waves + single default Agent + `flowdeck_issue_report` guardrail, no `FLOWDECK-META` routing fields, no `retry-1` chain, no `flowdeck_routing` references). | **`0 tok`** |
| **4. Bundled Skills (`~/.agents/skills/`)** | `/team-router` and `/team-role` are permanently retired (`Q4=A`); remaining 27 skills are 100% routing-agnostic engineering/productivity skills. | **`0 tok`** |

---

## 3. Bundled Skill Audit & `/team-router`, `/team-role` Retirement (`29 → 27`, `Q4=A`)

### 3.1 Audit of the 27 Upstream Workflow Skills

Primary-source inspection of `plugins/mattpocock-deck/skills/*/SKILL.md` (`en`) and `plugins/mattpocock-deck/skills-zh/*/SKILL.md` (`zh`) revealed that upstream `mattpocock/skills v1.3.2` already partitions its 27 skills cleanly via `disable-model-invocation: true`:

| Skill Partition | Count | Exact Skill Names | EN `<skills>` List (`chars` / `分段 tok`) | ZH `<skills>` List (`chars` / `分段 tok`) | FlowDeck Decision |
| --- | :---: | --- | ---: | ---: | --- |
| **Model-Visible Auto-Invocable** | **11** | `code-review`, `codebase-design`, `diagnosing-bugs`, `domain-modeling`, `grilling`, `pr`, `prototype`, `research`, `tdd`, `wizard`, `writing-for-agents` | `2,317 c` / **`580 t`** | `945 c` / **`519 t`** | **Keep verbatim** — core methodology skills auto-invoked by workers and demand workflows; low footprint (`<600 tok`). |
| **User-Only Slash Commands** (`disable-model-invocation: true`) | **16** | `ask-matt`, `grill-me`, `grill-with-docs`, `handoff`, `implement`, `implement-spec`, `improve-codebase-architecture`, `retro`, `setup-matt-pocock-skills`, `teach`, `to-questionnaire`, `to-spec`, `to-tickets`, `triage`, `wait-what`, `wayfinder` | `1,981 c` / `496 t` *(0 t in Antigravity model context)* | `907 c` / `483 t` *(0 t in Antigravity model context)* | **Keep verbatim** — zero model-context bloat on compliant clients; preserves lossless upstream `mattpocock/skills` sync & bilingual parity. |
| **Total Retained Workflow Skills** | **27** | All 27 `mattpocock/skills` | **`580 t` model-visible** | **`519 t` model-visible** | **Zero fork drift** against upstream skill repo. |

### 3.2 Formal Retirement of `/team-router` & `/team-role`

Under Demand Auto-Dispatch (`ADR-0009`), keeping `/team-router` (`282 c` frontmatter, `5,601 c` body) and `/team-role` (`246 c` frontmatter, `3,575 c` body) is actively harmful:
1. Both files instruct agents to call retired tools (`tar_catalog_search`, `tar_plan_team`, `tar_prompt_manage`, `tar_config`, `tar_status`).
2. Both lack `disable-model-invocation: true`, adding `536 c / 206 tok` to every session's `<skills>` list and `2,057 tok` on-demand whenever a Coordinator opens `team-router/SKILL.md`.
3. Every valid invariant they carried is already homed in a better layer:
   - The **5-Step Failover Iron Rules** are embedded concisely (`~650 chars`) directly inside `coordinator-pack.md` (`ADR-0009` §3.3).
   - **Manual multi-role orchestration / single-role specialist override** is handled directly by FlowDeck Panel's **Demand Auto-Dispatch** & **Confirm Dispatch** UI (`#108`, zero LLM planning tokens).

#### Hash-Safe Retirement Contract (`KNOWN_RETIRED_SKILL_HASHES`)

Consistent with `team-agent-router` v0.5's `RETIRED_SKILL_NAMES` precedent (`skillopt-review`, `team-on`, `team-off`), FlowDeck extends `RETIRED_SKILL_NAMES` with `'team-router'` and `'team-role'` and registers their exact v0.5.0 `hashTree` (`relPath + "\0" + bytes + "\0"`) SHA-256 hashes (computed directly from `plugins/team-agent-router/skills/{team-router,team-role}/SKILL.md`):

```ts
export const RETIRED_SKILL_NAMES = Object.freeze([
  'skillopt-review',
  'team-off',
  'team-on',
  'team-role',
  'team-router',
]);

export const KNOWN_RETIRED_SKILL_HASHES: Readonly<Record<string, ReadonlySet<string>>> = Object.freeze({
  // Inherited v0.3 / v0.4 retired hashes retained verbatim...
  'team-router': Object.freeze(new Set([
    '7f559a409c8f2cfb5826931f9e524c69e64eb3e9a59d72e4b6fe33b8dfb89d73', // v0.5.0 LF
    '7d6d41253156c8a8a290f690de6be9092596ae4e835a31343c1ab523a7a8ba5b', // v0.5.0 CRLF
  ])),
  'team-role': Object.freeze(new Set([
    '9df6edb5c81fa68ee40d49ed284aa145509e1f09077ac7502742eb014a8734a1', // v0.5.0 LF
    '3174c11a4f20dc17627c51dea1fa1d1a5ce2fa8d70bc80e0f0c9dc3fedc61618', // v0.5.0 CRLF
  ])),
});
```

- **Coexistence Safety Rule (`ADR-0008` §4.5)**: FlowDeck runs retired-skill hash cleanup for `team-router` / `team-role` **only after** legacy `team-agent-router` is no longer detected in Orca's installed plugin registry (preventing a write war while both coexist).
- **User-Edit Preservation**: If `~/.agents/skills/{team-router,team-role}` matches a known unmodified hash (or recorded `.tar-skills.json` `treeSha256` baseline), FlowDeck removes the directory and its managed symlinks cleanly; if the user customized the file (hash mismatch), FlowDeck preserves it untouched and records a non-blocking migration note.

---

## 4. Hard Context Volume Budgets, Truncation Contracts & CI Gates (`Q5=A`)

### 4.1 Six CI-Assertable Hard Context Budget Thresholds

All 6 ceilings below MUST be exported as named constants in `packages/flowdeck/src/shared/token-budgets.ts` (consumed identically by runtime builders and automated CI tests):

| # | Context Artifact | Constant Name(s) | Hard Ceiling | Measured Baseline / Reference | Overflow Handling & Read-Only Pointer |
| :---: | --- | --- | :---: | :---: | --- |
| **1a** | **MCP Persistent Schemas (`smartRouting=true`, 11 tools)** | `MCP_SCHEMA_MAX_CHARS_ON`<br>`MCP_SCHEMA_MAX_SEG_TOKENS_ON` | **`<= 10,500 chars`**<br>**`<= 3,200 tok (分段)`** | Benchmarked: `8,611 c` / `2,583 tok`<br>*(Legacy: `22,300 c` / `8,028 tok`)* | **Hard CI build failure** (never truncated at runtime; guarantees `>= 60%` permanent token reduction). |
| **1b** | **MCP Persistent Schemas (`smartRouting=false`, 10 tools)** | `MCP_SCHEMA_MAX_CHARS_OFF`<br>`MCP_SCHEMA_MAX_SEG_TOKENS_OFF` | **`<= 9,500 chars`**<br>**`<= 2,900 tok (分段)`**<br>**`0` routing tools** | Benchmarked: `7,720 c` / `2,324 tok` | **Hard CI build failure** + static assertion that no tool name or description matches `flowdeck_routing` / `cooldown` / `fallback`. |
| **2** | **Coordinator Startup Prompt** (sent to Coordinator Chat on launch) | `COORDINATOR_PROMPT_MAX_CHARS`<br>`COORDINATOR_PROMPT_MAX_BYTES` | **`<= 512 chars`**<br>**`<= 768 B`** | `#110`: `291 c` / `439 B` | Truncate objective title to `<= 120 chars` with `…`; absolute path to `coordinator-pack.md` is never truncated. |
| **3** | **Coordinator Execution Pack (`coordinator-pack.md`)** | `COORDINATOR_PACK_BASE_CHARS = 4200` *(2026-12-23 revised from `1500` per Spec §6.3 / `#168`)*<br>`COORDINATOR_PACK_PER_TICKET_CHARS = 850`<br>`COORDINATOR_PACK_ABS_MAX_CHARS = 16000` | **`<= min(16,000, 4,200 + 850 * N) chars`**<br>*(5 tickets: `<= 8,450 c`; 20 tickets: `<= 16,000 c`)* | `#110` 5-ticket pre-handbook: `4,701 c` / `1,377 tok`<br>*(Legacy: `34,879 c` / `9,885 tok`)* | Deterministic trimming priority (revised `2026-12-23`, Spec §6.3 / `#168`): ① trim per-ticket fallback details first (`0` persona body allowed; move overflow retry lines to `plan.json` with pointer); ② trim Section 4 Coordinator Handbook (`COORDINATOR_HANDBOOK_MAX_CHARS = 2,400`) last with pointer to full 15 items — **never** truncates `run-create`, `task-create`, `worker-start`, or Section 3's 5-Step Failover Iron Rules. |
| **4** | **Per-Ticket Offline `--spec-file` (`specs/<key>.md`)**<br>*(0 bytes in Coordinator context)* | `SPEC_FILE_MAX_BYTES`<br>`FLOWDECK_META_MAX_BYTES`<br>`ROLE_BRIEF_MAX_PERSONA_BYTES`<br>`READONLY_MANIFEST_MAX_BYTES`<br>`SPEC_TICKET_CONTEXT_MAX_BYTES` | **Total `<= 12,288 B` (`12 KiB`)**<br>• `FLOWDECK-META v3`: **`<= 1,024 B`**<br>• Role Persona: **`<= 3,072 B`** *(locks ADR-0009 hook)*<br>• Readonly Workspace Map: **`<= 80 files` / `<= 2,048 B`**<br>• Ticket Context + Guardrails: **`<= 6,144 B`** | Built-in personas: `817–888 B`; `#110` 5 specs avg: `~900 B/spec` | Each sub-section is independently clamped **before** assembly (see §4.2 exact truncation algorithms) so no single noisy ticket body or huge third-party persona can ever starve guardrails or metadata. |
| **5** | **Path B Standalone Role Brief** (direct local single-ticket prompt) | `PATH_B_ROLE_BRIEF_MAX_BYTES` | **`<= 8,192 B` (`8 KiB`)**<br>*(Role Persona strictly `<= 3,072 B`)* | Built-in persona + ticket prompt: `~2.2–4.5 KiB` | Uses the exact same `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B` truncator + Ticket Context clamp (`<= 4,096 B`); if total dispatch prompt ever approaches platform argv limit (`POSIX 64 KiB` / `Win 16 KiB`), `orca-compat` falls back to `0600` temp file pointer (`ADR-0009` §1.2). |
| **6** | **`AGENTS.md` Explicit Rule Block** (`<!-- flowdeck:rules:start v1 -->`) | `AGENTS_RULES_MAX_CHARS_ON`<br>`AGENTS_RULES_MAX_CHARS_OFF` | **`smartRouting=true <= 600 chars`**<br>**`smartRouting=false <= 400 chars`** | Measured: `ON = 580 c` *(2026-12-23 revised from `546 c`, `#171`)*, `OFF = 279 c` | **Hard CI build failure** + static regex assertion that `OFF` snippet contains `0` routing/cooldown/fallback/role keywords. |

### 4.2 Deterministic Structured-Boundary Truncation Algorithms

To guarantee that enforced ceilings never corrupt UTF-8 surrogate pairs, break Markdown syntax, or silently discard critical instructions:

1. **Role Persona Markdown Heading-Boundary Truncation (`ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B`)**:
   - Compute `Buffer.byteLength(personaMarkdown, 'utf8')`. If `<= 3,072 B`, emit verbatim (all 7 built-in personas are `817–888 B`, so built-in personas are **never** truncated).
   - If oversized (e.g., `6–12 KiB` imported third-party prompt packs), reserve bytes for the trailing read-only pointer line:
     `\n\n> _(Role persona truncated to 3 KiB budget; full persona: \`<personaPath>\`)_`
   - Split the persona into top-level / second-level Markdown sections (`/^#{1,3}\s+/m`). Accumulate complete sections in order while `bytes <= budget`. If even the first section exceeds the remaining budget, backtrack to the last newline or sentence boundary (`\n`, `。`, `. `) before the byte limit using UTF-8-safe code-point slicing (never splitting a multi-byte character).
   - Append the read-only pointer so a Worker needing deep edge-case persona detail can read `<personaPath>` on demand without penalizing every dispatch.
2. **Ticket Context Middle-Truncation (`SPEC_TICKET_CONTEXT_MAX_BYTES = 6,144 B`)**:
   - Guardrails (`flowdeck_context`, `flowdeck_issue_report`, `worker_done` block) and Acceptance Criteria are **reserved first** (never truncated).
   - Remaining bytes go to ticket description/body. If the ticket body exceeds remaining bytes, preserve the **first 65%** (goal & constraints) and **last 25%** (latest decisions / acceptance notes), replacing the middle with:
     `\n\n… _(正文超出体积预算已省略，完整内容请调用 \`flowdeck_issue_get(key="<key>", body="full")\` 读取)_ …\n\n`
3. **`FLOWDECK-META v3` Hard Byte Clamp (`<= 1,024 B`)**:
   - Identical to `brief-builder.js` defensive clamp: single-line HTML comment on line 2 (`<!-- FLOWDECK-META: {...} -->`). If UTF-8 bytes exceed `1,024 B`, shorten non-essential string fields (`selectedModel`, `roleKey`, `planId`) deterministically while preserving JSON validity and all required keys (`v: 3`, `ticketKey`, `track`, `isolation`, `selectedAgent`, `routingDecision`, `hopIndex`).

### 4.3 Canonical `AGENTS.md` Rule Block Templates (`Q3=A`, `Q5=A`)

Exact templates audited against `AGENTS_RULES_MAX_CHARS_ON <= 600` and `AGENTS_RULES_MAX_CHARS_OFF <= 400`:

- **`modules.smartRouting === true` (`580 chars <= 600 c`, revised `2026-12-23` per `#171` to reflect Section 4 handbook, merge-and-close frontier unblocking, and coordinator failover)**:
  ```markdown
  <!-- flowdeck:rules:start v1 -->
  ## Orca FlowDeck
  - Manage issues and maps via `flowdeck_*` MCP tools: call `flowdeck_context` first, report work start/finish via `flowdeck_issue_report`, and check `flowdeck_work_route` before touching shared tickets.
  - Parallel work uses `coordinator-pack.md` (handbook in Section 4) and `orca orchestration`: merge and close each checked ticket to unblock the next batch; report verified faults via `flowdeck_routing(action="cooldown_set")` / `health`, and let coordinator failover rebind the run on quota/auth loss.
  <!-- flowdeck:rules:end -->
  ```
- **`modules.smartRouting === false` (`279 chars <= 400 c`, `0` routing tokens)**:
  ```markdown
  <!-- flowdeck:rules:start v1 -->
  ## Orca FlowDeck
  - Manage issues and maps via `flowdeck_*` MCP tools: call `flowdeck_context` first, report work start/finish via `flowdeck_issue_report`, and check `flowdeck_work_route` before touching shared tickets.
  <!-- flowdeck:rules:end -->
  ```

### 4.4 Mandatory CI Verification Gates (For Wave 4 `#106` Implementation)

Implementation slices in `#106` MUST include four automated unit/contract tests that fail CI on any budget regression:

1. **`mcp-budget.test.ts`**:
   - Calls `tools/list` with `modules.smartRouting: true` → asserts exact 11 `flowdeck_*` tool names, total chars `<= 10,500`, total `tok(分段) <= 3,200`, and zero legacy `deck_*` / `tar_*` / `suggest_next_steps` names.
   - Calls `tools/list` with `modules.smartRouting: false` → asserts exact 10 `flowdeck_*` tool names, total chars `<= 9,500`, total `tok(分段) <= 2,900`, `flowdeck_routing` absent, and `0` matches for `/routing|cooldown|fallback|tar_/i` across the entire `tools/list` JSON string.
2. **`smart-routing-zero-token.test.ts`**:
   - Verifies `<1 ms` sync `tools/list` filtering without a running Worker IPC endpoint.
   - Verifies calling `flowdeck_routing` on a stale session when global or workspace `smartRouting === false` returns `{ ok: false, disabled: true, module: "smartRouting" }` with zero writes to `cooldowns.json`.
   - Verifies `AGENTS.md` rule generator (`ON <= 600 c`, `OFF <= 400 c`, `OFF` zero routing keywords) and pure-ticket Coordinator/Path B brief outputs contain zero Role Persona or `FLOWDECK-META` routing fields when `smartRouting === false`.
3. **`brief-budget.test.ts`**:
   - Stress-tests 1-, 5-, 10-, and 20-ticket DAGs with oversized `15 KiB` third-party Role Personas and `20 KiB` ticket bodies → asserts `coordinatorPrompt <= 512 c / 768 B`, `coordinator-pack.md <= min(16000, 1500 + 850*N) c` (`0` persona body bytes), every `specs/<key>.md <= 12,288 B` with `FLOWDECK-META v3 <= 1,024 B`, truncated persona `<= 3,072 B` ending cleanly with read-only path pointer and intact UTF-8, and Path B Role Brief `<= 8,192 B`.
4. **`retired-skills.test.ts`**:
   - Verifies bundled skill count is exact `27` (11 model-visible + 16 `disable-model-invocation: true`), verifies `team-router` & `team-role` v0.5.0 LF/CRLF hashes match `KNOWN_RETIRED_SKILL_HASHES`, confirms clean removal after legacy `team-agent-router` uninstall, and confirms user-modified files and coexisting legacy installs are preserved untouched.

---

## Considered Options

### Q1: Retiring `tar_plan_team` & `suggest_next_steps` vs Keeping Slimmed Manual Fallbacks
- Keeping a slimmed `flowdeck_plan` MCP tool (`~1,000 chars / ~300 tok`) would permanently tax every session and tempt agents to bypass Worker deterministic pre-computation back into multi-turn LLM↔MCP planning loops.
- Retaining `suggest_next_steps` (`1,240 chars / 569 tok`) without an Orca bubble UI wastes both schema tokens and an extra model tool call on every assistant turn.
- Retiring both alongside `tar_catalog_search` and `tar_prompt_manage` yields a **-67.8% (`-71.1%` OFF)** persistent MCP token drop without sacrificing any capability used in Orca.

### Q2: Unified `flowdeck_*` Namespace vs Keeping Legacy `deck_*` Tool Names
- Keeping `deck_*` avoided retraining manual chat habits, but created tool-name collisions whenever `Orca FlowDeck` and legacy `mattpocock-deck` coexist during migration (`ADR-0008` §4.5), and left an inconsistent hybrid (`deck_*` + `flowdeck_routing`).
- Because `0` of the 27 bundled skills hardcode `deck_*` names, unifying on `flowdeck_*` gives clean coexistence isolation and single-brand clarity while `agent.tool.after` remains backward-compatible with legacy `deck_*` hook events.

### Q3: Startup Dynamic Filtering + Optional `listChanged` vs Static 11-Tool Registration
- Static 11-tool registration with call-time refusal was simpler to implement, but violated `#105` / `#109`'s zero-routing-token goal when `modules.smartRouting === false` by leaking `891 c / 259 tok` on every turn.
- Startup-time synchronous filtering guarantees `0` routing MCP tokens across 100% of Orca `1.4.315` clients for every newly opened session, while optional `notifications/tools/list_changed` + call-time refusal cover both hot-reload-capable and already-open sessions honestly.

### Q4: Retiring Both `/team-router` & `/team-role` vs Keeping a User-Only `/flowdeck-role`
- Keeping `/flowdeck-role` required adding a `role_read` action back into MCP (`+~180 c` schema) to serve a narrow manual override case already covered more ergonomically by FlowDeck Panel's Demand Auto-Dispatch & Confirm Dispatch UI.
- Retiring both legacy TAR skills cleanly eliminates `206 tok` always-on + `3,358 tok` on-demand stale instructions while preserving all 27 upstream workflow skills intact.

### Q5: `3,072 B` vs `4,096 B` Role Persona Budget
- All 7 built-in Role Personas are `817–888 B` (well below `3,072 B`). Raising the cap to `4,096 B` only benefits unusually verbose third-party packs at the cost of `~300` extra input tokens per Worker dispatch under `Q1=B` unconditional injection.
- Locking `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B` with Markdown section-boundary truncation and a `Full persona: <path>` pointer gives Workers full access on demand while bounding worst-case token cost tightly.

---

## Consequences & Handoff to Wave 4 (`#106`)

### Positive
- **Permanent Per-Session Token Reduction**: Cuts persistent MCP schema overhead by **67.8%** (`8,028 → 2,583 tok [分段]`, `smartRouting=true`) and **71.1%** (`8,028 → 2,324 tok [分段]`, `smartRouting=false`), and reduces combined first-turn 5-ticket orchestration input by **78.1%** (`20,756 → 4,540 tok`).
- **True Zero-Routing-Token Pure Mode**: Turning `modules.smartRouting` off removes routing overhead across MCP `tools/list`, `AGENTS.md`, dispatch briefs, and skills—matching the maintainer's original modularity mandate.
- **CI-Enforced Anti-Bloat Guardrails**: Future PRs cannot silently re-inflate MCP tool descriptions, Coordinator execution packs, Role Personas, or `AGENTS.md` rule blocks without tripping deterministic budget tests.

### Trade-offs & Mitigations
- **Mid-Session Toggle Takes Full MCP Effect on New Sessions**: Existing open chats whose client ignores `notifications/tools/list_changed` retain the prior `tools/list` snapshot until a new session starts. *Mitigation*: Layer 3 structured refusal prevents accidental state mutation, and the Panel explicitly discloses that new sessions reflect the pruned tool list.
- **Third-Party Verbose Role Personas Truncate at 3 KiB**: Very long custom personas lose lower sections inline. *Mitigation*: Section-boundary truncation keeps core identity and checklist sections intact and appends the exact read-only file path pointer.

---

## Appendix A: Incremental `GLOSSARY.md` Entries (Deferred to Wave 4 `#106` Merge)

> Per Wave 3 concurrent write-isolation rules (`#108` / `#109`), `GLOSSARY.md` is **not** edited in this branch. Wave 4 `#106` MUST merge the following 4 canonical domain entries into root `GLOSSARY.md` (under a new `### Context & Token Governance` subheading or alongside Unified Architecture):

```markdown
### Context and token governance

**MCP Tool Surface Budget (MCP 工具面预算)**:
The CI-enforced character and segmented-token ceiling governing the permanent `tools/list` schema footprint exposed by Orca FlowDeck in both Smart Routing enabled and disabled modes.
_Avoid_: Schema 大小限制, MCP 字符数上限

**Startup-Filtered Tool Registration (启动态工具裁剪)**:
Synchronous config-driven filtering during MCP `tools/list` at session start so disabled modules inject zero tool-schema tokens into new sessions, paired with call-time refusal guards for already-open sessions.
_Avoid_: 热删工具, 动态卸载 MCP

**Context Volume Gate (上下文体积门禁)**:
The deterministic byte/character ceiling and structured-boundary truncation contract bounding Coordinator execution packs, offline `--spec-file` payloads, Role Persona bodies, `FLOWDECK-META`, and `AGENTS.md` rule blocks.
_Avoid_: 截断配置, 简报长度限制

**Retired Skill Hash Guard (退役技能哈希清理)**:
The SHA-256 tree-hash verification rule that safely removes unmodified retired bundled skills (such as legacy `/team-router` and `/team-role`) after legacy plugin uninstall while preserving any user-edited copies untouched.
_Avoid_: 强制删技能, 旧技能清空
```
