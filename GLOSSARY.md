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
The live view of which agent sessions, terminals, and Orchestration Runs are working on, waiting for input on, blocked on, or finished with specific tickets in the workspace.
_Avoid_: Running markers, session list, status bar

**Onboarding Card**:
A progressive, self-dismissing first-run guide shown inside the deck until local skills, a tracker backend, and workspace initialization are all ready.
_Avoid_: Setup banner, init wizard

**Runtime Coordination**:
Passive, zero-file-edit awareness of active agent sessions, tool activity, and ticket progress derived from Orca host events and hooks.
_Avoid_: Auto-hook, background tracking

**Explicit Rule Opt-in**:
User-initiated writing of concise deck workflow rules into project or user instructions so manually typed agent conversations also follow deck conventions.
_Status_: Not implemented in v0.2 (范围决定 2026-12-15) or in v0.3; deferred — see `docs/specs/orca-mattpocock-deck-v0.2.md` 附录 C.2.
_Avoid_: Auto-AGENTS injection, silent rules

### Sessions

**Chat Session**:
An agent session that lives in Orca's chat interface rather than in a terminal.
_Avoid_: chat mode, structured session, T3c

**Terminal Session**:
An agent session that lives in an Orca terminal.
_Avoid_: CLI session, terminal agent

**Surface**:
Which kind of session a dispatched prompt opens: a Chat Session or a Terminal Session. "Auto" follows the person's own chat-or-CLI choice for that agent in Orca.
_Avoid_: launch mode, session kind, launchSurface

**Session Resume**:
Reopening an exited Terminal Session in its own workspace with its conversation intact.
_Avoid_: restore session, reopen session, resume

### Orchestration

**Coordinator Chat**:
The Chat Session that plans and drives an Orchestration Run on the person's behalf and is the one to speak to about it.
_Avoid_: 领队 Chat, leader chat, orchestrator agent

**Orchestration Run**:
A unit of parallel agent work owned by Orca, made of a task graph, Workers, and Decision Gates.
_Avoid_: orchestration, run, DAG

**Worker**:
An agent session that a Coordinator Chat starts for one task of an Orchestration Run.
_Avoid_: child agent, sub-agent

**Decision Gate**:
A point in an Orchestration Run where Workers wait for a person's ruling before they continue.
_Avoid_: gate, approval

### Links and checks

**Reference**:
Orca's own link between a workspace and an issue, pull request, or merge request.
_Avoid_: 挂接, attach, link

**Deck Checks**:
The environment checks the Deck runs to show whether a workspace is ready to work in.
_Avoid_: checks (unqualified), 体检

**Orca Checks**:
The host's own panel showing review and CI status for a workspace's linked pull requests.
_Avoid_: PR checks, Checks panel, sidebar checks

### Notifications

**Deck Notification**:
A desktop notification the Deck raises only when orchestration needs the person's attention.
_Avoid_: toast, push, system notification

### Judging a release

**Experience Pass**:
Using a build the way its maintainer does, to judge whether it can be trusted for daily use. It is neither Acceptance nor Audit.
_Avoid_: 体验 (unqualified), dogfooding, trial run

**Acceptance**:
Checking a build criterion by criterion against its specification.
_Avoid_: 验收走查, experience pass

**Audit**:
Checking that decisions recorded across tickets agree with one another.
_Avoid_: review, 审校走查

**Release Verdict**:
The decision that ends an Experience Pass: release as is, repair a wave of findings first, or hold.
_Avoid_: go/no-go, ship decision

**Must-fix List**:
The findings a Release Verdict requires to be repaired before release.
_Avoid_: blockers, bug list

**Friction**:
The extra clicks, waiting, or attention a flow costs compared with the previous release.
_Avoid_: 费劲, UX issue, papercut
