# ADR-0011: Lean Coding Module, Optional Skill Pack Architecture, and Zero-Token-Delta Ponytail L1/L2 Governance

- **Status**: Accepted
- **Date**: 2026-12-21
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [裁决 Ponytail 在 FlowDeck 中的模块化架构、L1/L2 技能治理与上下文预算](https://github.com/mm-zcx/Orca-plugin/issues/124)
- **Parent Map**: [Orca FlowDeck 下一版本升级：Ponytail（L1–L4）集成规划地图](https://github.com/mm-zcx/Orca-plugin/issues/121)
- **Prerequisite Research & Preceding ADRs**:
  - [调研 Ponytail v5.4 完整架构、7 项技能与 FlowDeck 27 技能冲突面](https://github.com/mm-zcx/Orca-plugin/issues/122)（`research/ponytail-v5-skills-and-hooks:docs/research/ponytail-v5-skills-and-hooks.md`）
  - [ADR-0008](./0008-unified-plugin-identity-config-and-migration.md)（`Orca FlowDeck` 身份、单开关模块化、Unified Config 与 8 权限 / 1 Hook 红线）
  - [ADR-0010](./0010-mcp-surface-convergence-and-token-budget.md)（MCP 工具面收敛、核心 27 项技能与 6 项 CI 硬门禁）
- **Maintainer Sign-off**: `Q1=A / Q2=A / Q3=A / Q4=A / Q5=A / Q6=A / Q7=A / Q8=A`（2026-12-21）
- **Downstream Consumers**: `#125`（L3 运行态激活、档位持久化与 Role Persona / Explicit Rule Opt-in 联动）、`#126`（L4 Band & Board 观测归属）、`#127`（Orca FlowDeck 下一版本最终实施 Spec 与验证口径）

---

## Context

`Orca FlowDeck` v1.0.0 established strict permanent context budgets (`ADR-0010`: `11` model-visible skills ≈ `579 tok EN / 519 tok ZH`, `16` user-only skills, `11/10` MCP tools, `AGENTS.md` rule block `<= 600c / 400c`) and a single-upstream `mattpocock/skills` synchronization pipeline (`packages/flowdeck/skills-source.json`, `packages/flowdeck/scripts/skills-manifest.mjs`, `packages/flowdeck/src/shared/matt-skills.ts`).

Primary-source investigation of `DietrichGebert/ponytail@c018488` (`v5.4.0`, MIT, `#122`) revealed four concrete integration hazards if Ponytail were naively bundled alongside FlowDeck's 27 core skills:

1. **Permanent `<skills>` Bloat & Auto-Trigger Hijacking**: 6 of Ponytail's 7 skills lack `disable-model-invocation: true`, adding **`+423 tok (+73.0%)`** to every session's model-visible `<skills>` list. Worse, `ponytail` claims *"any coding task"* (clashing with `tdd` red-green test-first and `codebase-design` deep modules), while `ponytail-review` shares near-identical trigger phrases with FlowDeck's dual-axis `code-review`.
2. **External Workflow & Toolchain Clashes**: `ponytail-task-to-pr` hard-binds GitHub `gh` CLI and bypasses FlowDeck's **Ticket Worktree**, **Orchestration Run**, and `pr` three-section template; `ponytail-gain` is a static marketing chart; `ponytail-help` points users to external `/plugin`, `$ponytail:*`, and Claude-only `band` commands.
3. **Single-Upstream Sync Destructiveness**: `skills-manifest.mjs --import` deletes files absent from `mattpocock/skills`, asserts `skills/VERSION === manifest.version`, and enforces 1:1 equality across `en`/`zh` trees and `SKILLS_DATA` (27 items). Mixing a second upstream directly into `plugins/flowdeck/skills/` would break upstream updates and couple optional capabilities to core **Onboarding Card** / **Deck Checks** readiness.
4. **Global Skill Root vs Per-Workspace Dogfooding Tension**: **Canonical Skill Root** (`~/.agents/skills/`) is machine-global, whereas users need global default-off safety with optional per-workspace opt-in (such as dogfooding inside `mm-zcx/Orca-plugin`).

---

## Decision Summary (Maintainer Sign-off)

| ID | Topic | Ruling | Binding Contract |
| --- | --- | :---: | --- |
| **Q1** | Module switch, default state & off-state overhead | **A** | Add an independent toggleable module switch in **Unified Config** (`config.json`), **disabled by default (`false`, explicit opt-in)**, overridable per workspace in **Workspace Dispatch Preset** (`ui-prefs.json`). When disabled, guarantees **0** projected Ponytail skills, **0** rule/prompt injection, and **0** new MCP tools. |
| **Q2** | 7-skill keep/drop portfolio | **A** | Keep **4** high-value skills (`ponytail`, `ponytail-review`, `ponytail-audit`, `ponytail-debt`); explicitly drop **3** conflicting or non-engineering skills (`ponytail-task-to-pr`, `ponytail-gain`, `ponytail-help`). |
| **Q3** | Model-visibility & anti-hijack contract | **A** | Enforce **`disable-model-invocation: true`** on **all 4** kept Ponytail skills (`+0 tok` model-visible `<skills>` delta on spec-compliant hosts; permanent model-visible set stays locked at existing `11` core skills). Invocation occurs strictly via explicit `/ponytail*` slash commands, **Quick Skill Float**, or FlowDeck dispatch. |
| **Q4** | Multi-upstream isolated storage & bilingual parity | **A** | Store Ponytail in a physically isolated **Optional Skill Pack** (`plugins/flowdeck/skills-packs/ponytail/{en,zh}`), separate from core 27 skills (`skills/` + `skills-zh/`); evolve `skills-source.json` / `skills-manifest.mjs` to multi-source verification; maintain full **EN + ZH** bilingual parity (`~8` files / `~35 KiB`). |
| **Q5** | Canonical domain naming & config keys | **A** | Name the capability module **`Lean Coding Module`（精简编码模块）** with config key **`modules.leanCoding`** (workspace override `leanCoding?: boolean`), while naming the skill bundle cleanly as an **`Optional Skill Pack`（可选技能包）** (`id: "ponytail"`, keeping `/ponytail*` slash command names intact for upstream traceability). |
| **Q6** | Upstream sync & deterministic overlay boundary | **A** | Keep upstream bodies trackable via multi-source sync and apply a thin, deterministic, CI-auditable **Overlay** during sync: ① frontmatter `disable-model-invocation: true` on all 4 skills; ② a 3-line FlowDeck precedence preamble on `ponytail` (explicit `/tdd` and `/codebase-design` take priority; remove broken `/ponytail-help` & `/plugin` instructions); ③ a 2-line division-of-labor preamble on `ponytail-review` (six-dimension production risk & cross-caller review vs `code-review` Standards + Spec dual-axis review). |
| **Q7** | Core 27 decoupling, global-vs-workspace projection & hash-safe cleanup | **A** | Keep **Onboarding Card** and **Deck Checks** readiness strictly bound to core 27 skills (`MATT_SKILL_PROBE_NAMES`). Project the `ponytail` pack into global `~/.agents/skills/` whenever **global `modules.leanCoding === true` OR any workspace preset sets `leanCoding: true`** (0 model-visible token impact on disabled sibling workspaces because all 4 are user-only; **Quick Skill Float** and L3/L4 features stay strictly workspace-scoped). When **both** global is `false` **and** no workspace override is `true`, remove unmodified managed `ponytail*` directories and **Managed Symlinks** via SHA-256 tree-hash verification (preserving user-edited copies untouched). |
| **Q8** | `ADR-0010` relationship, `config.json` version & additive CI gates | **A** | Hold **all 6 existing `ADR-0010` ceilings** with zero relaxation; extend **Unified Config** backward-compatibly inside **`version: 1`** (`modules.leanCoding?: boolean`, omitted defaults to `false`); add 2 CI gates verifying `+0 tok` model-visible delta (`27` core [`11` visible / `16` user-only] + `4` optional [`0` visible / `4` user-only]) and zero Ponytail projection/UI/rule leakage when fully disabled. |

---

## 1. Module Switch & Backward-Compatible `Unified Config` v1 Extension (`Q1=A`, `Q5=A`, `Q8=A`)

To keep existing `v1.0.0` user configs upgrading with zero migration friction, `Unified Config` (`<dataDir>/config.json`) stays at `version: 1` with an additive optional module key:

```ts
export interface FlowDeckConfigV1 {
  version: 1;
  modules: {
    smartRouting: boolean;      // Default: true (ADR-0008)
    leanCoding?: boolean;       // Default: false when omitted (ADR-0011, explicit opt-in)
  };
  // ...dispatch, routing, prompts unchanged; L3/L4 leanCoding sub-config decided in #125 / #126
}

export interface WorkspaceDispatchPresetV1 {
  workspacePath: string;
  smartRouting?: boolean;
  leanCoding?: boolean;         // Optional per-workspace override (e.g., repo dogfooding)
  // ...existing dispatch fields unchanged
}
```

- **Effective Resolution**: For any workspace `W`, `effectiveLeanCoding(W) = workspacePreset(W)?.leanCoding ?? config.modules.leanCoding ?? false`.
- **Zero-Overhead Off-State Invariant**: When `effectiveLeanCoding(W) === false`, workspace `W` exposes **0** Ponytail items in **Quick Skill Float**, injects **0** Lean Coding rules/briefs, runs **0** L4 code-hygiene probes, and exposes **0** new MCP tools.

---

## 2. L1/L2 Seven-Skill Disposition & Deterministic Overlay Contract (`Q2=A`, `Q3=A`, `Q6=A`)

| Upstream Skill (`ponytail@v5.4.0`) | Disposition | Model Visible (`disable-model-invocation`) | FlowDeck Deterministic Overlay & Division of Labor |
| --- | :---: | :---: | --- |
| **`ponytail`** | **Keep** | `false` (`true`) | Inject 3-line FlowDeck boundary preamble: explicit `/tdd` (red-green test-first) and explicit `/codebase-design` (intentional deep modules/seams) take precedence over default minimal-diff rules; strip/redirect references to dropped `/ponytail-help` and external `/plugin` / `band` CLI commands. |
| **`ponytail-review`** | **Keep** | `false` (`true`) | Inject 2-line division-of-labor preamble: use `ponytail-review` for single-axis 6-dimension production-risk / cross-caller regression / minimalism audits; use `code-review` for dual-axis (repo Standards + originating Spec) parallel review. |
| **`ponytail-audit`** | **Keep** | `false` (`true`) | Frontmatter-only (`disable-model-invocation: true`). Cleanly complements `improve-codebase-architecture` (deepening opportunities) by scanning production bugs, security, concurrency/scale, missing high-risk tests, hotspots, and dead code. |
| **`ponytail-debt`** | **Keep** | `false` (`true`) | Frontmatter-only (`disable-model-invocation: true`). Purely complementary zero-write ledger scanning `shortcut:` annotations and flagging missing escalation triggers (`no-trigger`). |
| **`ponytail-task-to-pr`** | **Drop** | — | Hard-bound to GitHub `gh` CLI (incompatible with GitLab/Gitea/Local backends), bypasses **Ticket Worktree** / **Orchestration Run** / `pr` three-section template, and auto-fixes `Nice to have` across up to 10 rounds. |
| **`ponytail-gain`** | **Drop** | — | Static benchmark marketing chart; explicitly forbidden from measuring the active repo. |
| **`ponytail-help`** | **Drop** | — | Hard-codes external Claude `/plugin`, Codex `$ponytail:*`, and `band` commands that mislead Orca FlowDeck users. |

---

## 3. Isolated Optional Skill Pack & Global-vs-Workspace Projection Rules (`Q4=A`, `Q7=A`)

### 3.1 Physical Directory Isolation & Multi-Source Manifest

- **Core 27 skills remain untouched** in `plugins/flowdeck/skills/` (EN) and `plugins/flowdeck/skills-zh/` (ZH). `MATT_SKILL_PROBE_NAMES` (27 items) remains the sole readiness truth for **Onboarding Card** and **Deck Checks**.
- **Optional Skill Pack storage**:
  ```text
  plugins/flowdeck/skills-packs/
  └── ponytail/
      ├── en/{ponytail,ponytail-review,ponytail-audit,ponytail-debt}/SKILL.md
      └── zh/{ponytail,ponytail-review,ponytail-audit,ponytail-debt}/SKILL.md
  ```
- **Multi-Source Manifest & Sync Safety**: Upgrade `packages/flowdeck/skills-source.json` (and `scripts/skills-manifest.mjs`) to track independent upstream entries (`mattpocock/skills` core vs `DietrichGebert/ponytail` optional pack with its own `upstreamRepo`, `version`, `commitSha`, `includedSkills`, and deterministic overlay checksum). Importing an upstream `mattpocock/skills` release can never delete `skills-packs/ponytail/`, and top-level upstream `skills/plugin.json` is excluded by design.
- **Quick Skill Float Presentation**: Only renders the `ponytail` pack entries (with bilingual descriptions from `skilldesc.yaml`) when `effectiveLeanCoding(activeWorkspace) === true`.

### 3.2 Canonical Skill Root Projection & Hash-Safe Removal

Because `~/.agents/skills/` is machine-global while `leanCoding` supports workspace overrides:

1. **Projection Trigger**: `shouldProjectPonytailPack = (config.modules.leanCoding === true) || anyWorkspacePresetHas(p => p.leanCoding === true)`.
   - Because all 4 skills enforce `disable-model-invocation: true`, projecting them into `~/.agents/skills/` for a single dogfooding workspace injects **`0 tok`** into every other workspace's model-visible `<skills>` list.
   - All writes follow `ADR-0008` serialization (`.flowdeck-skills.lock`, **Coexistence Guard**, and `ORCA_RESERVED_SKILL_NAMES` rejection), tracking pack provenance (`packId: "ponytail"`, `treeSha256`) inside `~/.agents/skills/.flowdeck-skills.json`.
2. **Hash-Safe Cleanup on Full Disable**: When `shouldProjectPonytailPack` transitions from `true` to `false` (global `false` AND no workspace override `true`), **Skill Projection** runs SHA-256 `hashTree` verification (identical to **Retired Skill Hash Guard**):
   - Unmodified FlowDeck-managed `ponytail*` directories and their **Managed Symlinks** are removed cleanly so no stale slash commands linger.
   - Any skill modified locally by the user (hash mismatch) is preserved untouched with a non-blocking Environment & Settings notice.

---

## 4. Zero-Relaxation `ADR-0010` Compliance & Additive CI Gates (`Q8=A`)

All 6 ceilings in `ADR-0010` (`MCP Schema`, `Coordinator Prompt`, `coordinator-pack.md`, `--spec-file`, `Path B Role Brief`, and `AGENTS.md` `flowdeck:rules`) remain **strictly unchanged**. Implementation slices MUST add two CI gates:

1. **Optional Skill Pack Budget & Visibility Gate (`optional-skill-packs.test.ts` / extended `retired-skills.test.ts`)**:
   - Asserts core `skills/` + `skills-zh/` holds exact `27` skills (`11` model-visible / `16` user-only).
   - Asserts `skills-packs/ponytail/{en,zh}` holds exact `4` skills (`ponytail`, `ponytail-review`, `ponytail-audit`, `ponytail-debt`), EN/ZH 1:1 parity, **all 4 carrying `disable-model-invocation: true` (`0` model-visible skills, `+0 tok` permanent `<skills>` delta)**, and zero dropped skills (`ponytail-task-to-pr`, `ponytail-gain`, `ponytail-help`).
   - Asserts `ponytail` and `ponytail-review` carry the deterministic FlowDeck boundary preambles and contain zero broken references to `/ponytail-help` or Claude `/plugin`.
2. **Off-State Zero-Leakage & Hash-Safe Cleanup Gate**:
   - Asserts that when global `modules.leanCoding === false` and no workspace enables it, Skill Projection emits `0` Ponytail targets, Quick Skill Float omits all 4 Ponytail entries, and disabling after enablement removes unmodified managed `ponytail*` skills while preserving user-modified copies.

---

## Considered Options

- **Default-on (`true`) vs Opt-in (`false`)**: Unlike `Smart Routing Module` (which operates silently when unconfigured), Ponytail's minimal-code rules actively reshape coding style and conflict with default `tdd` expectations. Opt-in (`false`) with per-workspace dogfooding avoids surprising existing `v1.0.0` users.
- **Keeping `ponytail-debt` model-visible (`+55 tok`) vs universal `disable-model-invocation: true` (`+0 tok`)**: Uniform `disable-model-invocation: true` across all 4 skills preserves a clean zero-token-delta guarantee against `ADR-0010` and eliminates model-visibility ambiguity across hosts; users still have 1-click access via `/ponytail-debt` and **Quick Skill Float**.
- **Vendor-named `modules.ponytail` vs domain-named `modules.leanCoding`**: Naming the module `Lean Coding Module` (`modules.leanCoding`) keeps FlowDeck's architecture consistent with `Smart Routing Module` and allows future L3/L4 lean-coding capabilities to evolve cleanly while still crediting `ponytail` transparently as the Optional Skill Pack.
- **Verbatim upstream body vs deterministic thin overlay**: Keeping verbatim bodies would expose broken references to dropped `/ponytail-help` and external `/plugin` commands and leave `tdd` / `code-review` boundaries ambiguous; a thin, script-replayed header overlay preserves upstream trackability without runtime confusion.

---

## Consequences

### Positive
- **Zero permanent token regression**: Model-visible `<skills>` remains locked at `11` (`+0 tok`), MCP schema remains `11 / 10` tools (`+0 tok`), and `ADR-0010` ceilings remain intact.
- **Reusable multi-upstream architecture**: Physical `skills-packs/<packId>/{en,zh}` isolation prevents `mattpocock/skills` syncs from clobbering secondary packs and unlocks future optional packs cleanly.
- **Map fog cleared**: Dropping `ponytail-task-to-pr` resolves and removes the previously open fog item regarding `ponytail-task-to-pr` integration with **Ticket Worktree** / **Orchestration Run**.

### Trade-offs & Mitigations
- **Global projection when only one workspace opts in**: Enabling `leanCoding: true` on a single workspace places the 4 `/ponytail*` slash commands in machine-global `~/.agents/skills/`. *Mitigation*: Universal `disable-model-invocation: true` ensures `0 tok` model-context overhead in all other workspaces, and **Quick Skill Float** / L3 / L4 stay strictly scoped to enabled workspaces.
- **L3 rule/brief injection & L4 metrics remain deferred to sibling tickets**: Any `AGENTS.md` or `Role Brief` budget impact of L3 (`lite|full|ultra|off`) and any L4 code-hygiene surface are resolved separately in `#125` and `#126`, bound by this module switch and zero-overhead off-state invariant.
