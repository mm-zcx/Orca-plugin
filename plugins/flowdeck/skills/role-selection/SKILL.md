---
name: role-selection
description: Decide which Member Skills (0 to several) to load for the current task from FlowDeck's department index. Department roles pick from their own department's members; default agents pick from other only when explicitly relevant to the task.
disable-model-invocation: true
---

Choose 0 to several Member Skills to load before starting work on the current task.

This procedure is pure Markdown plus reading `<dataDir>/prompts/departments.json` (or the member list in the task specification). It works identically on engines without a native skill mechanism — no extra tools are required.

## Candidate Pool by Caller

1. **Department Role (`dept/<id>`)**: inspect **only** the `members` array of your own department (`departments[id].members`, also listed in the task specification).
2. **Track Default Agent (`builtin/architect`, `builtin/researcher`, `builtin/implementer`)**: inspect **only** the `other` array in `<dataDir>/prompts/departments.json`. Pick a skill from `other` **only** when the task explicitly names or clearly requires that specialist domain (for example, a task about Feishu bots or Feishu tables).
3. If `departments.json` does not exist or the candidate pool is empty, return an empty selection (`[]`) and proceed directly with the task.

## Steps

1. Read the current task's title, body, acceptance criteria, and scope.
2. Compare the task against each candidate member's `scope` and `name`.
3. Select **0 to several** member skills that genuinely help with this task:
   - For each selected skill, record its `key`, `path`, and **one sentence** explaining why it fits.
   - If none fit, return an empty list (`[]`) and proceed normally without forcing any skill.
4. Read (load) the selected member skill markdown file(s) from `path` and follow their guidance while executing the task.
5. **Single Worker rule**: execute the task yourself; do **not** spawn sub-agents for member skills.
6. **Mandatory reporting**: in your final report (`worker_done` / summary), explicitly name which member skill(s) you loaded (or state that none were loaded).
