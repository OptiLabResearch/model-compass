# Project status

Reviewed 2026-12-27 UTC · [Roadmap](ROADMAP.md) · [Checks](DEVELOPMENT.md) · [Pipeline](../scripts/aa/README.md)

**Phase 6 is in progress.** There is no separate active plan. Start with the
next steps below. Phases 2–5 are complete.

## Available now

- The public catalog includes older models and variants. Search, filters,
  sorting and selection work across pages. The guide, comparison matrix,
  workload estimates, manual quotes, reports and watchlists run in the browser.
- The weekly build selects the full catalog. New history exports record index
  versions. Price alerts handle current and legacy pricing fields.
- The local CLI keeps provider, endpoint accuracy and coding-agent evidence
  separate. See [identity rules](ARCHITECTURE.md#identity-and-recommendation-boundary).

Use [summary metadata](../public/data/latest-summary.json) for the latest
committed snapshot. The [December audit](reports/2026-12-27-public-audit.md)
records the earlier baseline and proposed work. Its measurements predate the changes.

## Next steps

1. Verify hosted headers and performance, then check the next Sunday refresh
   for catalog continuity, version capture and alert accuracy.
2. Test keyboard and screen-reader navigation across browsers and real mobile
   devices. Check whether first-time visitors understand ranking and cost limits.
3. Review trend gaps across index changes. Older CSVs lack per-row versions.
   Keep comparisons with uncertain provenance visibly qualified.

External notifications, live plan terms, verified hardware compatibility and
dedicated search-indexable pages remain proposals. Local checks do not verify
the hosted site or upstream acquisition.
