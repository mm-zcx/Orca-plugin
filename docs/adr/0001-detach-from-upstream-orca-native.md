# ADR-0001: Detach `mattpocock-deck` from Upstream Vendor Sync into an Orca-Native Architecture

- **Status**: Accepted
- **Date**: 2026-12-14
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [确定脱离上游后的自有代码结构与遗留清理边界](https://github.com/mm-zcx/Orca-plugin/issues/5)
- **Parent Map**: [Orca MattPocock Deck v0.2 体验升级规划地图](https://github.com/mm-zcx/Orca-plugin/issues/2)
- **Supporting Primary Research**:
  - [调研 FeatherHunter 原仓高效交互机制与可借鉴设计](https://github.com/mm-zcx/Orca-plugin/issues/3)
  - [实测 Orca 1.4.308 原生能力、权限矩阵与 Hooks 真实语义](https://github.com/mm-zcx/Orca-plugin/issues/4)

---

## Context

`plugins/mattpocock-deck` v0.1.0 was ported under a strict zero-patch vendor sync constraint: 696 files were mirrored verbatim from `mm-zcx/dsh-mattpocock-skills-deck` into `packages/mattpocock-deck/vendor/upstream/` and verified by `packages/mattpocock-deck/UPSTREAM.json` and `packages/mattpocock-deck/scripts/sync-upstream.mjs`.

Because the upstream codebase targets Google Antigravity Sidecar / DSH rather than Orca Host API 1.10 (`1.4.308+`), keeping `vendor/upstream/` untouched forced a fragile ring of external shims and monkey-patches:

1. **Delivery friction baked into the wrapper seam**: `packages/mattpocock-deck/src/panel/main.tsx` had to wrap all five upstream tabs in `withOrcaDelivery`, intercepting every action into a mandatory 3-step confirmation view instead of allowing direct **Quick Dispatch** + `terminal.focus` and reserving **Confirm Dispatch** for prompts needing review or slot input.
2. **Global runtime redirects & compile-time shims**: `packages/mattpocock-deck/src/shims/plan-cursor.ts` intercepted module resolution in `esbuild` via `createOrcaCoreShimsPlugin`, while `packages/mattpocock-deck/src/core-entry.ts` repurposed a test-only hook (`setSnapshotLibraryOpenerForTest`) and mutated `library.openSnapshot` at runtime to redirect SQLite files into `<dataDir>/snapshots/`, forcing `keepRedirects` teardown race handling in `plugins/mattpocock-deck/src/worker.ts`.
3. **Fake browser/sidecar facades in the panel**: `packages/mattpocock-deck/src/panel/rpc-fetch.ts` translated `orca.plugin.request` into synthetic `/api/v1/*` `FetchLike` `Response` objects; `packages/mattpocock-deck/src/panel/sidecar-api.ts` emulated `window.sidecar`; `main.tsx` wrapped `document` and `window` in `createAlwaysFocusedDocument` / `createResizeOnlyWindow`; and `packages/mattpocock-deck/src/panel/orca.css` hid dead Antigravity controls (`[data-testid="pick-dir-btn"]`) with CSS while `build-panel.mjs` maintained special-case tolerances for unreachable `loadClassicTabChunk` `/assets/chunks/` literals.
4. **Dead host code & mismatched copy**: Antigravity Sidecar HTTP/Web server (`sidecar-main.ts`, `sidecar_sdk`, `static-web.ts`, `web-routes.ts`), Antigravity Language Server Connect RPC (`shell-service.ts`), `com.google.antigravity/*` inline MCP apps, `.gemini/antigravity` data-dir fallbacks, and `'antigravity-session'` fallback literals all lived in the repository despite being unusable in Orca.
5. **Inability to build Orca-native v0.2 workflows**: First-class **Onboarding Card**, **Quick Dispatch**, **Ticket Worktree** concurrency, passive **Runtime Coordination**, live **WorkRoute**, and `suggest_next_steps` decision capsules require direct edits across the panel shell, feature tabs, and engine contracts.

## Decision

We execute a **one-way architectural detachment** from `FeatherHunter/dsh-mattpocock-skills-deck` and `mm-zcx/dsh-mattpocock-skills-deck`, converting `mattpocock-deck` into an owned, Orca-native codebase while retaining the two-package workspace/plugin split:

1. **Promote owned source under `packages/mattpocock-deck/src/` and eliminate `vendor/upstream/`**:
   - Promote all required domain engine, tracker, refresh, SQLite snapshot, thin MCP proxy, React 19 panel, shared contracts, YAML config, and build helpers into first-class owned directories:
     - `packages/mattpocock-deck/src/engine/` (backend domain core, assembly, 4-backend tracker, refresh gate, SQLite snapshot library, internal 127.0.0.1 IPC server, `deck_*` tools & WorkRoute ledger)
     - `packages/mattpocock-deck/src/mcp/` (stateless thin MCP stdio proxy)
     - `packages/mattpocock-deck/src/panel/` (owned React 19 + native CSS panel directly integrating `--orca-*` tokens, Orca RPC client, **Quick Dispatch** / **Confirm Dispatch**, **Onboarding Card**, **WorkRoute**, and narrow-pane responsive controls)
     - `packages/mattpocock-deck/src/shared/` (canonical `api-contract`, Orca-first `plugin-data-dir`, `matt-skills`, tracker guide steps, shared pure helpers)
     - `packages/mattpocock-deck/config/` (YAML copy, prompts, timeouts, TTL, intervals, languages)
   - Keep `plugins/mattpocock-deck/` as the **lean installable Orca plugin package** containing only `orca-plugin.json`, worker TypeScript sources (`src/`), compiled bundles (`bundle/{core,mcp-server}.mjs`, `panel/{index.html,app.js,app.css}`), and the 27 bilingual skills (`skills/`, `skills-zh/`), staying far below Orca's hard package limits (`MAX_PLUGIN_FILES = 2,000`, `MAX_PLUGIN_TOTAL_BYTES = 50 MiB`).
2. **Delete Antigravity/DSH dead code, compile-time shims, and monkey-patch adapters**:
   - Delete `UPSTREAM.json`, `scripts/sync-upstream.mjs`, `vendor/upstream/`, `src/shims/plan-cursor.ts`, `sidecar-main.ts`, `sidecar-sdk.d.ts`, `http/{static-web,web-routes}.ts`, `web/inline/{status-bar,suggest-bubble}`, `tab-loader.ts` (`loadClassicTabChunk` & `__MSD_CLASSIC_CHUNKS__`), `theme-probe.ts`, `sidecar-host.ts`, `sidecar-api.ts`, and the synthetic `FetchLike` HTTP wrapper.
   - Replace compile-time `plan-cursor` shim and `setSnapshotLibraryOpenerForTest` global redirect hacks with explicit constructor/options injection (`dataDir`, `snapshotRootDir`, `planCursorDir`) in `src/engine/assembly.ts`.
   - Tighten panel build gates to allow **0** `/assets/chunks/` literals (down from `1`).
3. **Keep & slim React 19 + native CSS (`--orca-*`)**:
   - Continue shipping a single self-contained classic IIFE bundle (`panel/app.js` + `panel/app.css` + `panel/index.html`) for `ui: "html"`, `whenHidden: "keep"`, editing React components directly with zero new UI frameworks.
4. **Decouple the 27 `mattpocock/skills` assets via a standalone manifest**:
   - Track `plugins/mattpocock-deck/skills/` (27 EN) and `plugins/mattpocock-deck/skills-zh/` (27 ZH) exclusively through `packages/mattpocock-deck/skills-source.json` and `packages/mattpocock-deck/scripts/skills-manifest.mjs` (`--verify`, `--import <dir>`, `--rehash`), completely independent of engine and panel code.

## Alternatives Considered

### Alternative A: Continue Zero-Patch `vendor/upstream/` Sync + External Adapters
- **Rejected because**: Every v0.2 capability (**Quick Dispatch**, **Onboarding Card**, live **WorkRoute**, `suggest_next_steps` bubbles, `files.saveAs` two-step export, native `editor.open`) would require deeper HOC wrapping, CSS hiding hacks, and fragile build-time shims while continuing to carry 696 files of Antigravity Sidecar infrastructure that conflicts with Orca's host model.

### Alternative B: Clean-Room Rewrite Using Orca Declarative `ui: "components"`
- **Rejected because**: Rewriting the proven 4-backend issue tracker (`github`/`gitlab`/`gitea`/`markdown`), SQLite snapshot library, Map V2 card wall, bilingual Markdown skill reader, and interactive hover/popover flows would throw away battle-tested domain logic. Moreover, Orca declarative component panels lack custom `@container` responsive choreography, inline hover decision cards (`suggest_next_steps`), and isolated-frame synchronous user-gesture APIs (`orca.shell.openExternal`, `orca.files.saveAs`).

## Consequences

### Positive
- Direct first-class editing of React components, CSS tokens, engine assembly, and MCP tool metadata unlocks Orca-native **Quick Dispatch**, **Confirm Dispatch**, **Ticket Worktree**, **Onboarding Card**, **Runtime Coordination**, and **WorkRoute** without wrapper seams.
- Eliminates module-global redirect races (`setSnapshotLibraryOpenerForTest` / `activeRedirectOwner`) and compile-time path-rewriting shims (`plan-cursor`).
- Removes Antigravity runtime references, dead HTTP server/chunk-loader code, and confusing Antigravity error copy shown to Orca users.
- Keeps `plugins/mattpocock-deck/` compact (~171–250 files, ≤10 MiB budget vs Orca's 2,000-file / 50 MiB hard cap) while maintaining independent verification of the 27 `mattpocock/skills` assets.

### Negative & Mitigations
- **No automated upstream code merges**: Bug fixes or new features from `FeatherHunter/dsh-mattpocock-skills-deck` can no longer be pulled by running a single mirror script.
  - *Mitigation*: Cherry-pick high-value UX patterns or tracker bug fixes selectively by reading upstream sources on demand (as done in [调研 FeatherHunter 原仓高效交互机制与可借鉴设计](https://github.com/mm-zcx/Orca-plugin/issues/3)), while keeping `mattpocock/skills` text assets cleanly updatable via `skills-manifest.mjs --import <dir>`.
- **One-time migration churn**: Moving files out of `vendor/upstream/` into `src/{engine,mcp,panel,shared}/` updates import paths and tests once.
  - *Mitigation*: Execute the detachment as an atomic, behavior-preserving refactor slice gated by `gen:contract --check`, `build --all`, `skills:verify`, `orca plugin validate`, `orca plugin inspect`, `orca plugin test`, and panel tests before layering v0.2 UX feature slices on top.
- **License attribution preservation**: Deleting `vendor/upstream/LICENSE` must not drop MIT attribution for originally derived code.
  - *Mitigation*: Preserve upstream MIT copyright and license notices in `plugins/mattpocock-deck/LICENSE` (and keep `plugins/mattpocock-deck/skills/LICENSE` for `mattpocock/skills`).

## Migration Boundaries & Non-Goals

- **In scope for v0.2**: Directory promotion, dead-code & shim deletion, direct Orca RPC/host bridge in `src/panel/`, explicit `dataDir`/`snapshotRootDir`/`planCursorDir` injection in `src/engine/`, decoupled `skills-manifest.mjs` + `skills-source.json`.
- **Explicit non-goals (aligned with [Orca MattPocock Deck v0.2 体验升级规划地图](https://github.com/mm-zcx/Orca-plugin/issues/2) Out of Scope)**:
  - Do not port DSH's full Git Source Control tab (Orca provides native Source Control & Worktree UI).
  - Do not add Linear / Jira tracker backends in v0.2 (keep existing GitHub / GitLab / Gitea / local Markdown 4 backends).
  - Do not modify `plugins/team-agent-router/` or introduce tight coupling to it.
  - Do not move build sources or `node_modules` into `plugins/mattpocock-deck/`.
