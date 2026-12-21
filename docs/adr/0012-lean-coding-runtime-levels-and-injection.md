# ADR-0012: Lean Coding Runtime Levels, Zero-Hook Cross-Agent Injection, Differential Role Persona Composition, and Explicit Rule Opt-in Isolation

- **Status**: Accepted
- **Date**: 2026-12-21
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [裁决 L3 运行态激活、档位持久化与 Role Persona / Explicit Rule Opt-in 联动机制](https://github.com/mm-zcx/Orca-plugin/issues/125)
- **Parent Map**: [Orca FlowDeck 下一版本升级：Ponytail（L1–L4）集成规划地图](https://github.com/mm-zcx/Orca-plugin/issues/121)
- **Prerequisite Research & Preceding ADRs**:
  - [调研 Ponytail v5.4 完整架构、7 项技能与 FlowDeck 27 技能冲突面](https://github.com/mm-zcx/Orca-plugin/issues/122)（`research/ponytail-v5-skills-and-hooks:docs/research/ponytail-v5-skills-and-hooks.md` §3–§4）
  - [调研 Ponytail Band & Board 遥测实现与 Orca FlowDeck 宿主观测面](https://github.com/mm-zcx/Orca-plugin/issues/123)（`research/ponytail-band-board-and-orca-observability:docs/research/ponytail-band-board-and-orca-observability.md` §2）
  - [ADR-0008](./0008-unified-plugin-identity-config-and-migration.md)（8 权限 / 禁 `agent.prompt.before` / 统一配置单头真源）
  - [ADR-0009](./0009-unified-orca-orchestration-compat-and-auto-dispatch.md)（Worker 确定性预计算、`--spec-file` 与 `FLOWDECK-META v3`）
  - [ADR-0010](./0010-mcp-surface-convergence-and-token-budget.md)（6 项 CI 硬门禁、`AGENTS.md` `600c/400c` 与 `--spec-file <= 12,288 B`）
  - [ADR-0011](./0011-lean-coding-module-and-optional-skill-packs.md)（`Lean Coding Module` / `modules.leanCoding` 默认 `false`、`Optional Skill Pack` 与 `+0 tok` 门禁）
- **Maintainer Sign-off**: `Q1=A / Q2=A / Q3=A / Q4=A / Q5=A / Q6=A / Q7=A`（2026-12-21）
- **Downstream Consumers**: `#126`（L4 Band & Board 观测归属）、`#127`（Orca FlowDeck 下一版本最终实施 Spec 与验证口径）

---

## Context

Upstream `DietrichGebert/ponytail@v5.4.0` implements L3 runtime activation (`lite | full | ultra | off`) using agent-specific shell hooks (`SessionStart`, `UserPromptSubmit`, `SubagentStart`) backed by mutable flag files (`.ponytail-active`). Primary-source verification (`#122`, `#123`) established four structural reasons not to port Ponytail's L3 hook stack into `Orca FlowDeck`:

1. **Multi-Agent Hook Fragmentation**: Antigravity, Gemini CLI, and DeepSeek Harness (`dsh`) have **0** lifecycle hook support; Codex, Cursor, Copilot, and CodeBuddy all lack Subagent propagation; and Claude Code's project-scoped flag suffers concurrent multi-session overwrites and resets on resume.
2. **Orca Host & `ADR-0008` Red Lines**: Orca `1.4.315`'s `agent.prompt.before` never intercepts human keyboard input or native **Chat Session** prompts, and `ADR-0008` §1.3 locks FlowDeck to exact `8` capabilities and `1` observe-only hook (`agent.tool.after`), forbidding silent edits to external host configs (`~/.claude/settings.json`) or repository files.
3. **`AGENTS.md` & `Role Brief` Budget Constraints**: Existing `<!-- flowdeck:rules:start v1 -->` has `54 chars` remaining (`546 / 600 c` in `ADR-0010`), while upstream Ponytail rules run `2,623–2,721 c` (`~681 tok`). Meanwhile, FlowDeck's 7 built-in **Role Personas** (`817–888 B`) include both write roles (`implementer`, `tester`, `writer`) and read-only roles (`reviewer`, `debugger`, `architect`, `researcher`) with distinct methodological priorities (e.g., `implementer` TDD red-green vs `architect` deep modules).
4. **Honest Coexistence & Single-Head Configuration**: Users may already have standalone Ponytail installed via Claude `/plugin` or `npx skills add`, and changing panel settings must never silently dirty a workspace's `git status`.

---

## Decision Summary (Maintainer Sign-off)

| ID | Topic | Ruling | Binding Contract |
| --- | --- | :---: | --- |
| **Q1** | Level persistence & `/ponytail <level>` interaction | **A** | Persist **Lean Coding Level** (`"off" \| "lite" \| "full" \| "ultra"`) strictly in two layers inside existing single-head config (`config.json` `leanCoding.defaultLevel`, default `"full"`; `ui-prefs.json` `leanCodingLevel`), overridable per **One-off / Confirm Dispatch**, and forced `"off"` whenever effective `leanCoding === false`. Ad-hoc chat `/ponytail lite\|full\|ultra\|off` is **ephemeral to that chat context** (zero disk writes, zero multi-session flag races, zero split-brain config). |
| **Q2** | Cross-Agent injection channels & `ADR-0008` stance | **A** | Strictly uphold **`ADR-0008`** (`0` new capabilities, no `agent.prompt.before`, no ported external hook scripts, never mutate `~/.claude/settings.json`). Deliver L3 across 100% of Orca Agents via **2 deterministic channels**: ① **Dispatch Chain Injection** (Worker pre-computes compact discipline directly into Path B prompts and Path A offline `--spec-file`, propagating cleanly to every **Worker** with `0 B` in `coordinator-pack.md`); ② **Independent `AGENTS.md` Opt-in Block** for manual free chats; plus **read-only coexistence detection** for external standalone Ponytail installs. |
| **Q3** | Independent `AGENTS.md` rule block & ceiling | **A** | Add an independent bounded marker pair **`<!-- flowdeck:lean-coding:start v1 -->` / `<!-- flowdeck:lean-coding:end -->`** (default off, separate opt-in/remove action, zero impact on `<!-- flowdeck:rules:start v1 -->` `600c/400c` gates), using a high-density distilled discipline snippet with CI hard ceiling **`<= 900 chars`** (`~230 tok`, ~1/3 of upstream `2,721 c`), protected by malformed-marker hard refusal and atomic file locks. |
| **Q4** | Differential Role Persona composition & zero-overflow budget | **A** | Inject Lean Coding discipline **differentially by role responsibility** within **existing `ADR-0010` ceilings** (`--spec-file <= 12,288 B`, Path B `<= 8,192 B`, `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B`, Coordinator `0 B`): code-writing roles (`implementer`, `tester`, custom `writeTools: true` excluding `writer`) get `<= 600 B` full level discipline with explicit **TDD red-green precedence**; `reviewer`/`debugger` get `<= 250 B` over-engineering & `shortcut:` trigger checks; `architect`/`researcher`/`writer` get **`0 B`** in `lite`/`full` (and only a 2-line scope-challenge hint for `architect` in `ultra`). |
| **Q5** | `shortcut:` annotation contract & `FLOWDECK-META v3` provenance | **A** | Adopt upstream's exact `shortcut: <compromise> — revisit when <trigger>` single-line comment convention verbatim (100% compatible with `/ponytail-debt` & `no-trigger` detection) and add an optional backward-compatible **`leanLevel?: "lite" \| "full" \| "ultra"`** field to `FLOWDECK-META v3` (omitted when `off`, strictly within `FLOWDECK_META_MAX_BYTES = 1,024 B`). |
| **Q6** | Multi-Agent degradation disclosure & non-silent `AGENTS.md` drift sync | **A** | Surface honest dual-channel coverage in **Environment & Settings** (Dispatch 100% cross-Agent vs Free-Chat `AGENTS.md` opt-in/level state vs external Ponytail coexistence). When panel level/toggle drifts from an opted-in `AGENTS.md` block, **never silently edit repo files**; surface an explicit 1-click **"同步精简编码规则块"** / **"清理精简编码规则块"** action. |
| **Q7** | UI home & prototype deferral | **A** | House all L3 controls strictly inside **existing secondary surfaces** (**Environment & Settings**, **Workspace Dispatch Preset** popover, **Confirm Dispatch** form) with **zero new top-bar chrome**; defer any narrow-pane `wayfinder:prototype` decision until `#126` settles L4 metrics visibility. |

---

## 1. Level Persistence, Precedence & `Unified Config` v1 Extension (`Q1=A`)

Building on `ADR-0011`'s backward-compatible `config.json` `version: 1`:

```ts
export type LeanCodingLevel = 'off' | 'lite' | 'full' | 'ultra';

export interface FlowDeckConfigV1 {
  version: 1;
  modules: {
    smartRouting: boolean;             // Default: true (ADR-0008)
    leanCoding?: boolean;              // Default: false (ADR-0011)
  };
  leanCoding?: {
    defaultLevel?: LeanCodingLevel;    // Default: "full" when modules.leanCoding is enabled
  };
  // ...dispatch, routing, prompts unchanged
}

export interface WorkspaceDispatchPresetV1 {
  workspacePath: string;
  smartRouting?: boolean;
  leanCoding?: boolean;                // Optional workspace toggle override (ADR-0011)
  leanCodingLevel?: LeanCodingLevel;   // Optional workspace level override (ADR-0012)
  // ...existing dispatch fields unchanged
}
```

**Deterministic Resolution Precedence (highest → lowest)**:
1. **Effective Module Gate**: If `effectiveLeanCoding(W) === false`, effective level is unconditionally **`"off"`** (zero injection).
2. **One-off / Confirm Dispatch Override**: Explicit `leanCodingLevel` picked in Confirm Dispatch applies to that single dispatch only (never persisted).
3. **Workspace Dispatch Preset**: `workspacePreset(W)?.leanCodingLevel` (in `ui-prefs.json`).
4. **Global Default**: `config.leanCoding?.defaultLevel ?? "full"`.

**Ephemeral Chat Commands**: Typing `/ponytail lite`, `/ponytail full`, `/ponytail ultra`, or `/ponytail off` inside an active Chat/Terminal session adjusts that conversation's in-context discipline only and **never mutates** `config.json`, `ui-prefs.json`, or `AGENTS.md`.

---

## 2. Dual Cross-Agent Injection Channels & External Coexistence (`Q2=A`, `Q3=A`, `Q6=A`)

### 2.1 Channel 1 — Deterministic Dispatch Injection (All Orca Agents + Workers)

- Applies to **Quick Dispatch**, **Confirm Dispatch**, **Demand Auto-Dispatch**, and **Orchestration Run** Workers across 100% of Orca Agents (`claude`, `codex`, `antigravity`, `gemini`, `dsh`, `opencode`, `hermes`).
- **Coordinator Isolation**: `coordinator-pack.md` receives **`0 bytes`** of Lean Coding discipline prose; discipline is materialized offline inside each Worker's `specs/<ticketKey>.md` (Path A) or direct prompt (Path B).

### 2.2 Channel 2 — Independent `AGENTS.md` Opt-in Block (Manual Free Chats)

- Managed by `plugins/flowdeck/src/migration/rules-opt-in.ts` as a **second, fully independent marker family** alongside `flowdeck:rules`:
  ```html
  <!-- flowdeck:lean-coding:start v1 level=full -->
  ...
  <!-- flowdeck:lean-coding:end -->
  ```
- **Hard CI Ceiling**: **`AGENTS_LEAN_CODING_MAX_CHARS = 900`** (compared to `2,721 c` upstream), leaving existing `AGENTS_RULES_MAX_CHARS_ON = 600` and `AGENTS_RULES_MAX_CHARS_OFF = 400` 100% untouched.
- **Required Distilled Contents**: Active level (`lite` / `full` / `ultra`) behavior summary, core minimal-necessary-code ladder, inviolable safety/validation/test-preservation rule, `shortcut: <what> — revisit when <trigger>` format, and explicit `/tdd` + `/codebase-design` precedence.
- **Non-Silent Drift Sync**: When `effectiveLevel(W)` changes (or `effectiveLeanCoding(W)` becomes `false`) while `AGENTS.md` still holds an older `flowdeck:lean-coding` block, FlowDeck never rewrites the repo file silently; **Environment & Settings** surfaces a 1-click **"同步精简编码规则块"** (update level) or **"清理精简编码规则块"** (remove block) action protected by malformed-marker refusal.

### 2.3 Read-Only External Standalone Ponytail Detection

- During environment checks, FlowDeck checks read-only for unmanaged `~/.agents/skills/ponytail*` directories or external Ponytail hooks in `~/.claude/settings.json` (never modifying external files). If present alongside an enabled FlowDeck `Lean Coding Module`, **Environment & Settings** displays a non-blocking notice warning of potential double-injected instructions.

---

## 3. Differential Role Persona Composition & Zero-Overflow Budget (`Q4=A`, `Q5=A`)

All Lean Coding discipline text injected into Path A (`specs/<key>.md`) or Path B (`Role Brief`) is **reserved inside existing Guardrails/Context budgets** with zero relaxation of `ADR-0010` totals (`SPEC_FILE_MAX_BYTES = 12,288 B`, `PATH_B_ROLE_BRIEF_MAX_BYTES = 8,192 B`, `ROLE_BRIEF_MAX_PERSONA_BYTES = 3,072 B`, `FLOWDECK_META_MAX_BYTES = 1,024 B`):

| Role Category | Built-in / Custom Roles | `lite` / `full` Injection | `ultra` Injection | Budget Cap | Precedence & Guardrails |
| --- | --- | --- | --- | :---: | --- |
| **Code & Test Writers** | `builtin/implementer`, `builtin/tester`, custom `writeTools: true` (excluding pure docs) | Compact level discipline (minimal necessary code, keep validations/tests, `shortcut:` format, name skipped scope & risks) | Same + question requirement/abstraction necessity before coding | **`<= 600 B`** | **Explicit TDD precedence**: when `implementer` or ticket requires TDD, red→green test-first takes priority over write-then-add-one-test; minimal-code discipline governs the green implementation. |
| **Review & Diagnosis** | `builtin/reviewer`, `builtin/debugger` | Lightweight check: flag unnecessary abstractions/bloat & `shortcut:` annotations missing revisit triggers | Same + challenge scope/dependency additions | **`<= 250 B`** | Never suppresses `reviewer`'s Standards + Spec dual-axis checks or `debugger`'s root-cause verification. |
| **Architecture** | `builtin/architect` | **`0 B`** (no injection — preserves deep-module / seam design freedom) | 2-line scope-challenge & anti-premature-abstraction hint | **`0 B` / `<= 200 B`** | Explicit `/codebase-design` & deep-module seams take precedence over micro-minimalism. |
| **Research & Docs** | `builtin/researcher`, `builtin/writer` | **`0 B`** | **`0 B`** | **`0 B`** | Zero interference with primary-source research or documentation clarity. |

**`shortcut:` & `FLOWDECK-META v3` Provenance**:
- Standardized comment format: `shortcut: <what was simplified> — revisit when <concrete trigger>` (verbatim match for `/ponytail-debt`).
- Optional additive `FLOWDECK-META v3` field: `leanLevel?: "lite" | "full" | "ultra"` (omitted when `off`, `~20 B`, strictly inside `FLOWDECK_META_MAX_BYTES = 1,024 B`, accepted cleanly by existing `v: 3` parsers).

---

## 4. UI Integration & Additive CI Gates (`Q7=A`)

- **Zero New Top-Bar Chrome**: All L3 controls live inside existing surfaces:
  - **Environment & Settings**: Global `modules.leanCoding` toggle, global `leanCoding.defaultLevel` selector, independent `AGENTS.md` `flowdeck:lean-coding` Opt-in / Sync / Remove control, dual-channel delivery coverage & read-only external Ponytail coexistence status.
  - **Workspace Dispatch Preset** popover: Workspace-level `leanCoding` toggle (`跟随全局 / 开启 / 关闭`) & `leanCodingLevel` override (`跟随全局 / off / lite / full / ultra`).
  - **Confirm Dispatch** form: Optional per-dispatch `leanCodingLevel` one-off override when module is enabled.
- **Additive CI Gates (for `#127` Spec)**:
  1. **`lean-coding-rules-opt-in.test.ts`**: Asserts `<!-- flowdeck:lean-coding:start v1 -->` length `<= 900 chars` for `lite` / `full` / `ultra`, verifies zero interference with `<!-- flowdeck:rules:start v1 -->` (`ON <= 600 c`, `OFF <= 400 c`, `OFF` zero routing words), verifies malformed-marker hard refusal, and verifies drift detection without silent writes.
  2. **`lean-coding-brief-budget.test.ts`**: Asserts differential Role Persona injection sizes (`<= 600 B` / `<= 250 B` / `0 B`), TDD precedence clause on `implementer`, `FLOWDECK-META v3` `leanLevel` presence/omission, and strict compliance with all `ADR-0010` totals (`--spec-file <= 12,288 B`, Path B `<= 8,192 B`, `coordinator-pack.md` `0 B` Lean Coding body).

---

## Consequences

### Positive
- **100% cross-Agent L3 reliability with zero `ADR-0008` breaches**: Works identically across Antigravity, Gemini, DSH, Claude Code, Codex, OpenCode, and Hermes for every dispatched ticket and Orchestration Worker without external hook scripts or extra host permissions.
- **Role-aware precision**: Avoids crippling `architect` deep-module design, `researcher` evidence gathering, or `implementer` red-green TDD while keeping `reviewer` and `implementer` aligned on minimal code and `shortcut:` hygiene.
- **Zero accidental repo mutations**: Preserves FlowDeck's strict **Explicit Rule Opt-in** contract even when users change discipline levels in the panel.

### Trade-offs & Mitigations
- **Ad-hoc `/ponytail <level>` in free chat does not persist across new sessions**: *Mitigation*: Intentional — eliminates Claude Code concurrent flag clobbering and split-brain state; persistent workspace/global changes are one click away in FlowDeck's existing **Workspace Dispatch Preset** or **Environment & Settings**.
- **Manual free chats without `AGENTS.md` opt-in do not receive automatic L3 rules**: *Mitigation*: Clearly disclosed via **Environment & Settings** dual-channel coverage status, with 1-click Opt-in (`<= 900 c`) or explicit `/ponytail` slash command available at any time.
