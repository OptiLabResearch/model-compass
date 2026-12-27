# Private Artificial Analysis pipeline (scripts/aa/)

Adapters that collect Artificial Analysis model data into a single private
normalized dataset for model-selection decisions. The rich pipeline is active;
the older Free-API/page-scrape script remains only for compatibility and tests.

Run commands from the repository root. Start with [local queries](#local-queries)
for read-only inspection or the [development guide](../../docs/DEVELOPMENT.md)
for offline tests. Only [refresh operations](#weekly-refresh) need live sources.

## Sources

| Source | File | Role | Key? | Notes |
|---|---|---|---|---|
| RSC leaderboard | `rsc_source.py` | **primary** | No | Rich leaderboard table, full metric set |
| Official Free API | `official_api_source.py` | baseline / IDs / validation | `AA_API_KEY` | Optional documented subset |
| Oolong snapshot | `snapshot_source.py` | fallback / cross-check | No | MIT daily snapshot |

Shared contract: `source_base.py` (`SourceResult`), `schema.py` (normalized
fields + bounds), `http.py` (retries/backoff/rate-limit/atomic/cache),
`validate.py` (fail-visible sanity + drift detection).

## Outputs

- `data/aa_models_v2.json` — merged normalized dataset; each record includes
  source provenance (`merged.primary`,
  `merged.also_from`), original ids/slugs, normalized values, and preserved
  unknown raw fields.
- `data/aa_pipeline_report.json` — per-source health + field/benchmark coverage.
- `data/history/rich/*.delta.json` — bounded rich-dataset change deltas (104 files retained).
- `data/openrouter_observations.json` — bounded provider endpoint observations from the public OpenRouter API.
- `data/openrouter_sampling_state.json` — small rotating-cohort cursor; committed so weekly coverage advances.
- `data/coding_agent_observations.json` — separate public Artificial Analysis coding-agent/harness observations.
- `data/endpoint_accuracy_observations.json` — separate point-in-time provider endpoint accuracy observations.
- `data/identity_mappings.json` — explicit cross-source mapping health; unresolved joins remain unresolved.
- `data/identity_aliases.json` — small versioned set of audited exact manual mappings.
- `data/aa_cache/` — raw payloads (git-ignored), for reproducibility/debugging.

## Local queries

Use bounded results by default. Add `--full` only for a specific record-level
investigation. Run `python3 scripts/model_compass.py --help` for all commands.

```bash
python3 scripts/model_compass.py recommend coding --limit 10 --compact
python3 scripts/model_compass.py recommend best-overall --limit 10
python3 scripts/model_compass.py recommend available-to-me --limit 10
python3 scripts/model_compass.py recommend marginal-cost-aware --limit 10
python3 scripts/model_compass.py agents
python3 scripts/model_compass.py recommend-agent cost
python3 scripts/model_compass.py endpoint-accuracy gpt-oss-120b
python3 scripts/model_compass.py identity-health
python3 scripts/model_compass.py unresolved-identities --limit 10
```

For `available-to-me`, the ignored `.model-compass-access.json` contains
entries like `{"models":{"model-slug":{"available":true}}}`. Replace the
placeholder with a real slug. Only boolean true qualifies. See the
[profile definitions](../../docs/ARCHITECTURE.md#decision-profiles).

## Weekly refresh

The [workflow](../../.github/workflows/refresh.yml) runs Sundays at 19:00 UTC.
The [daily canary](../../.github/workflows/canary.yml) checks upstream RSC
contracts at 08:15 UTC. The weekly refresh job can write repository contents.
A separate failure job can open or update a tracking issue.

**Maintainers only.** These steps contact upstream services and overwrite
generated files. Use a clean branch for an authorized refresh. Supply optional
`AA_API_KEY` through approved secret injection. Keep local secrets out of Git.
Run in order and stop on failure.

```bash
set -e
python3 -m scripts.aa.orchestrate
refresh_date=$(date -u +%F)
python3 scripts/build_site_from_aa.py --days 0 --as-of "$refresh_date"
python3 scripts/release_articles.py --refresh
python3 scripts/export_history_csv.py --date "$refresh_date"
python3 scripts/export_benchmarks_json.py
python3 scripts/export_public_extras.py
python3 scripts/aa/openrouter_source.py --max-endpoints 25 --always-include openai/gpt-oss-120b
python3 -m scripts.aa.endpoint_accuracy gpt-oss-120b
python3 -m scripts.aa.coding_agent_source
python3 -m scripts.aa.phase3_artifacts
python3 scripts/check.py --scope all
git status --short
```

Review counts, freshness, source errors and coverage in
`data/aa_pipeline_report.json` before committing. Compare generated paths
against the workflow allowlist. Keep raw caches out of commits. The local
`refresh.sh` has different fallback and observation behavior.

For parser work prefer offline tests. The orchestrator's `--offline` flag
uses cached sources but can still write artifacts. The public builder accepts
`--rich`, `--output` and `--as-of` for isolated replay. Keep `--days 0` for
catalog parity. Use a temporary output path outside the deployment tree.

## Fail-visible behaviour if AA changes its site

- Extraction fails loudly (no silent empty JSON) when the RSC `rows[]` table
  disappears or entries stop looking like host-model pairs.
- `validate.run_sanity` guards: model count below bounds, required fields
  missing everywhere, duplicate slugs, and non-finite numbers.
- The orchestrator refuses to overwrite a good dataset when no source is
  healthy, and reports per-source errors in `data/aa_pipeline_report.json`.
- Drift of unexpected normalized fields is logged as a warning.
- Raw payloads are preserved under `data/aa_cache/` so a structure change can be inspected directly.

Phase 3 public adapters use bounded JSON-LD payloads from ordinary visitor pages.
Endpoint Accuracy preserves the source mid/lower/upper interval, classification,
measurement date, and point-in-time provenance. Coding-agent metric views are
merged by the source-declared variant label and keep harness/model/configuration
text separate from canonical model IDs. The weekly refresh acquires only the
audited Gate-D Endpoint Accuracy cohort and fails closed if its current evidence
cannot be fetched. See the [Phase 4 report](../../docs/reports/phase-4-source-contracts.md) for coverage limits.
To adapt to an AA change: fetch the current leaderboard RSC, inspect the raw
payload in `data/aa_cache/`, then update `_extract_rows` / `normalize_row` in
`rsc_source.py` and bump `RSC_PARSER_VERSION` in `source_base.py`.

## Licensing note

The RSC extraction approach is informed by the GPL-3.0 reference
(MaurerAnton/artificialanalysis-ai-parser). Our `rsc_source.py` is an
independent implementation sharing no code, and the adapter interface means it
can be swapped if licensing constraints change. AA benchmark data is AA's; API
use requires attribution to artificialanalysis.ai.
