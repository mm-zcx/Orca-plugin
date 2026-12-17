# Orca MattPocock Deck

The Orca-native task deck, skill workflow, and agent coordination experience for working with issue trackers and Matt Pocock's engineering skills inside Orca.

## Language

**Quick Dispatch**:
A single-click action from a ticket, map, skill, or check that sends a prepared prompt directly to the preferred target and focuses it, without interrupting the user with a multi-step confirmation modal.
_Avoid_: Prompt injection, one-click inject, fast send

**Confirm Dispatch**:
An explicit review-before-send flow used when the user chooses to edit the prompt, pick a non-default target, or perform a guarded high-impact action.
_Avoid_: T4 modal, delivery wizard

**Ticket Worktree**:
An isolated Git worktree and agent session created for a single ticket so multiple tickets can be worked concurrently in separate Orca workspaces.
_Avoid_: Worker branch, task sandbox

**WorkRoute**:
The live view of which agent sessions and terminals are currently working on, waiting for input on, blocked on, or finished with specific tickets in the workspace.
_Avoid_: Running markers, session list, status bar

**Onboarding Card**:
A progressive, self-dismissing first-run guide shown inside the deck until local skills, a tracker backend, and workspace initialization are all ready.
_Avoid_: Setup banner, init wizard

**Runtime Coordination**:
Passive, zero-file-edit awareness of active agent sessions, tool activity, and ticket progress derived from Orca host events and hooks.
_Avoid_: Auto-hook, background tracking

**Explicit Rule Opt-in**:
User-initiated writing of concise deck workflow rules into project or user instructions so manually typed agent conversations also follow deck conventions.
_Status_: Not implemented in v0.2 (范围决定 2026-12-15); v0.3 candidate — see `docs/specs/orca-mattpocock-deck-v0.2.md` 附录 C.2.
_Avoid_: Auto-AGENTS injection, silent rules
