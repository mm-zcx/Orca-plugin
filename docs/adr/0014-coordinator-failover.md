# ADR-0014: FlowDeck Coordinator Failover — A Successor Chat Rebinds the Same Run

- **Status**: Accepted on Recommendation (decided under `/goal 慢慢推进到地图结束`; the maintainer may overturn any part by editing the deciding ticket)
- **Date**: 2026-12-23
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [定稿 协调者故障转移规则](https://github.com/mm-zcx/Orca-plugin/issues/151)
- **Parent Map**: [Orca FlowDeck 编排可靠性规划地图：角色按类别匹配、依赖票走集成分支、协调者额度耗尽自动接替](https://github.com/mm-zcx/Orca-plugin/issues/150)
- **Prerequisite Decisions & Primary Research**:
  - [调研 协调者额度耗尽的识别与运行交接可行性](https://github.com/mm-zcx/Orca-plugin/issues/158)（`docs/research/flowdeck-coordinator-quota-handover.md`）
  - [调研 依赖票走集成分支时 Orca 编排命令的能力边界](https://github.com/mm-zcx/Orca-plugin/issues/157)（`docs/research/flowdeck-integration-branch-frontier.md`：决定门只能开在未开始的任务上）
  - ADR-0007（冷却阶梯、Worker 被动探针）与 ADR-0009 的 "Pre-Flight & Pre-Launch Failover"（协调者只在启动前故障转移）
  - 2026-12-15 的成员侧跨引擎切换设计（仅在 Orca 检查点 `f9edf48:.scratch/engine-failover/`，未实现）
- **Maintainer Sign-off**: pending review（按推荐方案定稿，2026-12-23）

---

## Context

ADR-0009 lets a Coordinator Chat fail over only before it is launched: a deterministic pre-launch refusal records a cooldown and the next hop is tried; once the chat runs, its Fallback Chain is never looked at again. On this machine the coordinator runs on Claude Code with a Zhipu plan that has a rolling five-hour cap. When the cap is hit the chat's turn ends with `API Error: Request rejected (429) · [1308][已达到 5 小时的使用上限。…]`, the plugin's passive probe does not read that entry (it only reads `role: 'system'` entries, and the real entry has `kind: 'error'`), and nothing wakes a successor. Workers may still be running; their results queue in the Run mailbox and the Run waits for the maintainer to notice.

Research for #158 established four facts. A Run's state is durable and readable without binding (`task-list`, `worker-list`, `gate-list` with `--run`); the plan, coordinator pack and specs are on disk. `orca orchestration run-use --id <run_id>` rebinds a Run to the session that runs it, fences that Run's mail and unbinds that caller from every other Run; it cannot be run by the plugin, which has no orchestration identity. Decisions the maintainer gave in chat exist only in that chat. Mail delivery is per structured session rather than per engine, but no Antigravity or DeepSeek Harness coordinator has been woken by mail on this machine.

## Decision Summary

1. **Trigger.** Only a registered Coordinator Chat of a Run with open work, whose last turn is settled with `outcome: failure` and whose trailing error carries a quota or account signal: Zhipu 1308, 1310, 1316, 1317 (quota), 1309, 1113 (account), an unavailable engine, or another engine's spent-account signal. 1302 and 1305 are short cooldowns only. Anything uncertain is never retried: notify once and offer 「立即接替」.
2. **Order of actions.** Write the cooldown first, then choose the next hop of the coordinator's own Fallback Chain, so the same engine cannot be chosen again.
3. **Successor.** The plugin launches a new chat through the existing coordinator launch loop with a hand-off prompt. Its first command is `run-use`; it then reads the plan folder and the Run's task, worker and gate lists.
4. **Run record.** New `run.json` (`runId`, plan, chat, hop) and `handoff.json` in the plan folder. Rule 「决定必须落盘」: after asking the maintainer, the coordinator records the question and answer as a Decision Gate on a not-started task or as a ticket comment.
5. **Old coordinator.** Never stopped automatically; it holds no Run after `run-use`; the handbook tells it to do nothing when `run-current` is empty. No automatic switch-back.
6. **Chain exhausted.** Stop, keep the Run, notify once. Never an unconfigured agent and never a replacement task.
7. **Cooldowns.** 1308 and 1310 cool to the reset time parsed from the message (plus 30 s, at most 24 h), recorded at Agent level because the cap is account-wide. Other codes keep today's policy.
8. **Default on**, with 「钉住当前引擎」 and 「立即接替」.
9. **Release gate.** A real-launch spike on a throwaway workspace comes first and needs the maintainer's consent, because it spends Antigravity and DeepSeek Harness quota. If a non-Claude chat cannot be woken by mail, or `run-use` cannot be run inside it, the design falls back to a plugin-driven Run where the successor only answers gates.

## Terminology Alignment & Glossary Check

`Coordinator Failover (协调者故障转移)` is defined in `GLOSSARY.md`. 「接管 (Takeover)」 keeps its meaning of bringing the person to a ticket's session.

## Alternatives Considered & Consequences

### Alternatives Considered

- Wait for the maintainer, as today. Rejected: the maintainer asked for the switch to be automatic.
- Retry the same coordinator after a fixed cooldown. Rejected: the five-hour cap does not clear within minutes.
- Reuse the same chat with another provider. Rejected: the host offers no supported way to change a running chat's engine.
- Migrate the chat's transcript into the successor. Rejected: the Run record carries everything the successor needs once decisions are written down; a transcript import would depend on the engine.

### Consequences & Downstream Handoff

- Availability no longer depends on one engine's quota, at the cost of relying on two facts that are still unverified; they gate the release, not the decision.
- At most one coordinator holds a Run at a time: `run-use` fences mail, and the old chat is told to stop by the handbook rather than by force.
- The host's `agent.status.changed` event carries no failure facts, so detection keeps a second `orca agent read` call until the host changes; four host-side requirements are listed in the deciding ticket.
- Member-side cross-engine groups (the 2026-12-15 design) stay out of scope and reuse this detection work later.
