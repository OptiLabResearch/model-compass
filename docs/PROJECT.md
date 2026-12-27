# Project

Model Compass helps people choose an AI model for a task and budget.
The [public site](../README.md#choose-a-model) compares configurations and
estimates costs. The [local CLI](../scripts/aa/README.md#local-queries)
also evaluates providers and coding agents using separate evidence.

See [architecture](ARCHITECTURE.md) for data boundaries and [status](STATUS.md)
for current work.

## Scope

- Maintain the dependency-free static comparison site and JSON deployment boundary.
- Build deterministic, auditable acquisition and normalization pipelines.
- Provide trustworthy model/provider recommendations, decision profiles, history, and change intelligence.
- Keep repository documentation, tests, reports, and generated artifacts sufficient for a new Codex session to resume from Git alone.

## Non-goals

- Operating an inference gateway or automatic production router.
- Treating absent evidence as zero or inferred identity as fact.
- Adding databases, services, frameworks, or paid data access without demonstrated need and approval.
- Scraping fragile upstream presentation layers when a reasonable documented contract exists.
