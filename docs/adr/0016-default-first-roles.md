# ADR-0016: Default-First Roles — Department Roles and Member Skills Replace a Specialist Persona per Ticket

- **Status**: Accepted (signed by the maintainer on 2026-12-23; supersedes ADR-0009 §2.2's `Q1=B`)
- **Date**: 2026-12-23
- **Context**: `mm-zcx/Orca-plugin` (single-context domain layout per `docs/agents/domain.md`; canonical terms per `GLOSSARY.md`)
- **Deciding Ticket**: [定稿 角色类别模型与匹配规则](https://github.com/mm-zcx/Orca-plugin/issues/153)（2026-12-23 与维护者讨论后按维护者的模型重写）
- **Parent Map**: [Orca FlowDeck 编排可靠性规划地图](https://github.com/mm-zcx/Orca-plugin/issues/150)
- **Prerequisite Decisions & Primary Research**:
  - [调研 角色按类别匹配（借鉴 agency-agents-zh，用 #145–#149 验证）](https://github.com/mm-zcx/Orca-plugin/issues/160)（`docs/research/flowdeck-role-category-matching.md`）
  - ADR-0009 §2.2 "Unconditional Highest-Score Role Persona Matching"（每张自动派发的票都必须配一个专门角色；本 ADR 取代）
  - 参考：`jnMetaCode/agency-agents-zh`（按目录分部；没有部门负责人这一类角色）
- **Maintainer Sign-off**: 2026-12-23，「剩下的全部同意」

---

## Context

ADR-0009 §2.2 rules that every auto-dispatched ticket gets a Role Persona, chosen by scoring the whole Role Roster without a confidence gate. On 2026-12-22 that produced three wrong assignments in one plan: an implementation ticket went to a read-only reviewer, and two tickets went to a Feishu-integration role because the bigram 「卡片」 occurs only in that role's description. Two causes sit underneath: the planner received only the title, and a ticket inherited its role's `writeTools`.

The maintainer's direction, in their words: 「我们插件刚开启是不提供任何角色的，都是使用默认角色，也就是没有角色，给任务，干就完了」; 「为什么我给角色，就是我想弥补默认角色干的不是很好的问题」; 「其实，你不能单独把它理解为角色，可以理解为skill」; 「给设计一个新的角色就是设计部，就管UI设计相关，这个角色用来统筹下面的角色」.

## Decision Summary

1. **Default first.** Every task goes to the Track Default Role of its Routing Track unless the ticket falls within a department's scope. The plugin ships only the three Track Default Roles; the four other built-in roles are no longer offered.
2. **Three layers.** Track Default Roles; one Department Role per grown department, holding only its scope, its member list and the rule to load fitting members and name them in the report; and Member Skills, the original role files with their body unchanged, removed from the Role Roster.
3. **Classification runs off the planning path.** A Role Classification task runs only when new roles arrive: three or more roles of the same type with different functions form a department, the rest stay in 其他. It is automatic and notifies once.
4. **Selection is a skill.** A Role Selection skill is the entry point that department roles and the default agent call to decide which Member Skills to load.
5. **The ticket decides.** Department or default, Routing Track and workspace permission come from the ticket; permission is no longer inherited from the role.
6. **Department matching is lexical and deterministic.** A ticket belongs to a department when its title, body or labels hit a word of that department's scope; body and labels are fed into planning.

## Terminology Alignment & Glossary Check

`Department Role (部门角色)`, `Member Skill (成员 skill)`, `Role Classification (角色分类)` and `Role Selection (角色选择)` are defined in `GLOSSARY.md`; the definitions of `Track Default Role (轨道默认角色)` and `Re-dispatch (重派)` were updated to match. The earlier terms `Role Category` and `Role Kind` were removed.

## Alternatives Considered & Consequences

### Alternatives Considered

- Narrow by a fixed category and kind before scoring (the first verdict of the deciding ticket). Rejected: it still forces every ticket onto a specialist and needs a taxonomy fixed in advance.
- Keep the four built-ins as ordinary skills in the classification pool. Rejected: they would grow an engineering department, the opposite of engineering tickets going to default.
- Ask a model at plan time. Rejected: planning stays free of model calls.
- Let a Department Role spawn sub-agents. Deferred.

### Consequences & Downstream Handoff

- ADR-0009 §2.2's Steps 2 and 3 no longer apply to plan-time routing; its revision note says so.
- The research note's measurements of the scoring stay valid as the record of why the old model failed.
- Places that still reference the four removed built-ins are inventoried during implementation.
- Role files are never rewritten; departments live in the plugin's own index.
