# ADR-0015: An Integration Branch and a Re-evaluated Frontier Replace Wave-by-Wave Execution

- **Status**: Accepted (signed by the maintainer on 2026-12-23; any part may still be changed by editing the deciding ticket and this ADR)
- **Date**: 2026-12-23
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [定稿 计划原则清单与派错后的处理](https://github.com/mm-zcx/Orca-plugin/issues/154)
- **Parent Map**: [Orca FlowDeck 编排可靠性规划地图：角色按类别匹配、依赖票走集成分支、协调者额度耗尽自动接替](https://github.com/mm-zcx/Orca-plugin/issues/150)
- **Prerequisite Decisions & Primary Research**:
  - [调研 依赖票走集成分支时 Orca 编排命令的能力边界](https://github.com/mm-zcx/Orca-plugin/issues/157)（`docs/research/flowdeck-integration-branch-frontier.md`，含抛弃式仓库上的原型）
  - [定稿 角色类别模型与匹配规则](https://github.com/mm-zcx/Orca-plugin/issues/153)（P1 和 P4 依据它；它于 2026-12-23 改为默认优先，见 ADR-0016）
  - [调研 只读工作区清单的截断根因与设计](https://github.com/mm-zcx/Orca-plugin/issues/155)（P5）
  - ADR-0009 §3.3 "Compact `coordinator-pack.md`"（按波次执行的约定，本 ADR 部分取代）
  - 参考实现：`FeatherHunter/dsh-mattpocock-skills-deck` 的 `implement-spec` 技能（集成分支、合回后重估前沿）
- **Maintainer Sign-off**: 2026-12-23，「剩下的全部同意」；走向一条由维护者改写为「只要没有阻塞，那任务就行执行，而且还能并行」，每张票的任务结束后关闭地图上对应的票

---

## Context

ADR-0009 §3.3 has the Coordinator Execution Pack carry a wave-by-wave task table, and has the coordinator prompt tell the Coordinator Chat to execute the waves and stop after launching the ready wave. Waves are compiled once. Nothing says how a ticket's worktree relates to earlier tickets' work, so each new worktree forked from the repository's default base: on 2026-12-22 the second ticket forked one commit behind the base the integration branch had started from. Merge-back, re-running a ticket's checks, and what to do after a wrong role were not specified anywhere; the coordinator of that run integrated the five tickets by hand.

The maintainer's direction, in their words: 「这就是我为什么安排了一个主Agent 的原因，由主Agent来控制票的走向与并发」, 「检查通过就自动合」, and 「对，在编排阶段拦住」.

## Decision Summary

1. **One Integration Branch per run.** It is created from a recorded base commit before the first implementation ticket. Every implementation ticket starts with `--worktree new-child --base-branch <Integration Branch>`.
2. **Declared Checks are mandatory.** An implementation ticket whose spec has no Declared Checks cannot be merged back, so the plan cannot start.
3. **Six fixed steps per `worker_done`.** Re-run the ticket's Declared Checks in its worktree; merge into the Integration Branch with `--no-ff` when they pass and re-run checks in the integration worktree; close the ticket on the map, which unblocks what it blocks; read the next tickets from the map's frontier (`frontierOnly`) and `task-list --run <runId> --ready`; start every unblocked task up to the concurrency ceiling; stop and wait for the next wake-up.
4. **Frontier, not waves.** Each task corresponds to one ticket and the plan's dependencies are written as blocking edges. Anything unblocked runs, and unblocked tickets run in parallel. A downstream ticket starts when its upstream tickets are merged and closed, not when their workers report done. The plan's waves are only the first start order.
5. **Plan Principle Checklist.** A plan is checked inside `flowdeck.orchestration.launch` before the Coordinator Execution Pack is written; a blocking violation means no pack and no start.
6. **Wrong department or Member Skill.** The Coordinator Chat stops that ticket and reports; it never changes the assignment on its own. A wrong department is corrected by a Re-dispatch ordered by the maintainer, which keeps one active task per ticket; a wrong or missing Member Skill is corrected by one message to the same worker.
7. **Concurrency ceiling** comes from the plan. The Coordinator Chat may lower it temporarily; raising it needs the maintainer.

## Terminology Alignment & Glossary Check

`Integration Branch (集成分支)`, `Declared Checks (声明的检查)`, `Plan Principle Checklist (计划原则清单)` and `Re-dispatch (重派)` are defined in `GLOSSARY.md`; the definition of `Coordinator Execution Pack (编排执行包)` was updated to match.

## Alternatives Considered & Consequences

### Alternatives Considered

- Keep fixed waves and change only the worktree base. Rejected: tickets of one wave fork before any earlier work is merged, so later waves still start from stale code and merge conflicts move to the final merge.
- Share one workspace for all tickets. Rejected: parallel workers would overwrite each other, and on this machine the installed plugin reads the main worktree.
- Merge only in a final integrate-and-verify ticket, as the reference implementation does for wide refactors. Rejected: downstream tickets need their upstream results in their own worktree before they start.

### Consequences & Downstream Handoff

- Each wake-up costs a few more coordinator decisions (checks, merge, close, ready list). The six fixed steps keep that bounded.
- Merge-back conflicts become the Coordinator Chat's job; the first move is always a follow-up to the same worker.
- ADR-0009 §3.3's wave-by-wave wording is superseded; the pack now has four fixed sections: (1) Plan Principle Checklist result, (2) Integration Branch, initial start order, and per-ticket `--base-branch` start commands, (3) 5-Step Failover Iron Rules, and (4) the Coordinator Handbook (`#167`/`#168`).
- The Orca host needs no change for merging: it is plain Git run by the coordinator.
- The host refuses a Decision Gate on a task with an active worker and cannot change a task's spec on retry; both are recorded as host-side requirements in the deciding tickets.
