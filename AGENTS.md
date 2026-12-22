## Agent skills

### Issue tracker

Issues and specs are tracked in GitHub Issues (`mm-zcx/Orca-plugin`) via the `gh` CLI. See `docs/agents/issue-tracker.md`.

### Triage labels

Uses the five default canonical triage roles (`needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`). See `docs/agents/triage-labels.md`.

### Domain docs

This repo uses a single-context layout (root `GLOSSARY.md` and `docs/adr/`, created lazily). See `docs/agents/domain.md`.

<!-- flowdeck:rules:start v1 -->
## Orca FlowDeck
- Manage issues and maps via `flowdeck_*` MCP tools: call `flowdeck_context` first, report work start/finish via `flowdeck_issue_report`, and check `flowdeck_work_route` before touching shared tickets.
- Parallel work runs via Worker-precomputed `coordinator-pack.md` and Orca native `orca orchestration`; during failover, report verified rate/quota/auth faults via `flowdeck_routing(action="cooldown_set")` and check `flowdeck_routing(action="health")` between waves.
<!-- flowdeck:rules:end -->
