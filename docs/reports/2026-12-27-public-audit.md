# Model Compass public product audit · 27 December 2026

> Historical baseline before implementation. See [current status](../STATUS.md) for shipped work and remaining checks.

**Original recommendation** — Align the weekly build with the full catalog before the next refresh. Repair price alerts, unknown labels and comparison accuracy before adding more rankings. For the next public feature, let visitors compare the monthly cost of one workload across a shortlist.

Reviewed local commit `9123f02` and the 26 December snapshot (828 entries, including variants). Findings apply to this checkout. No production deployment, external acquisition, credentials, penetration test or real-user telemetry was involved. Browser evidence comes from local headless Chromium at 1366×844 and 390×844. The Python static server does not apply Cloudflare headers. Performance numbers are lab observations. Effort estimates are relative, with S for a localized change, M for several related components and L for a new experience. Priorities reflect impact on decisions and reliability.

## 1. Fix first

### 1 · Release blocker · Weekly refresh rejects the current catalog (S)

`refresh.sh` explicitly uses `--days 0`. The weekly build in `.github/workflows/refresh.yml` and README omit it. The default in `scripts/public_contract.py` is 183 days plus featured exceptions. With identical input, the weekly selection retains 292 of 828. The 60% minimum retention guard correctly rejects that result. A failure before export also stalls downstream public data. This reproduces a failure locally, without establishing the status of any hosted run.

To reproduce from the repository root with temporary output, run the following lines individually. The first Python command should fail on this baseline. The second succeeded with 828 rows.

```bash
audit_dir=$(mktemp -d)
cp public/data/models.json "$audit_dir/models.json"
python3 scripts/build_site_from_aa.py --as-of 2026-12-27 --output "$audit_dir/models.json"
python3 scripts/build_site_from_aa.py --days 0 --as-of 2026-12-27 --output "$audit_dir/models.json"
```

Use one catalog policy across local, weekly and documented commands. Prefer all entries for durable links and apply recency as a UI filter. Preserve the guard. Test the actual workflow arguments against an existing output in a temporary directory. A fresh empty directory alone misses this failure. Also align the public contract's 8,000-row maximum with the browser's 5,000-row limit before growth reaches either.

### 2 · High · Price changes disappear between history and alerts (S)

`scripts/aa/history.py:25–43` emits `price_input` and `price_output`. `scripts/aa/alerts.py:108–130` reads `pricing.input`, `pricing.output` and `pricing.blended_3_1`. The producer never emits that third change. A synthetic $1 → $0.50 input price returned zero alerts. Replaying the 17 December delta gave zero alerts despite 94 input/output field decreases of at least 20%. These are field changes, potentially multiple per model. The latest delta had no qualifying decreases, so its zero alone does not demonstrate the defect.

Use shared field definitions and a versioned reader for existing deltas. Only advertise blended price changes if captured. Test the real producer feeding the consumer with 19%, 20%, 50%, zero and missing values. Distinguish an unavailable comparison from a confirmed zero. Show the comparison interval, affected variants and before/after prices behind each count.

### 3 · High · Unknowns become categorical claims (M)

Of the 828 rich records, **88** have unknown open-weight status and **513** have unknown reasoning status. `scripts/build_site_from_aa.py:165–166` casts both to booleans. `public/assets/models.js:954–977` then says “Proprietary” or “No”. The compact export and schema in `scripts/export_public_extras.py` reinforce this loss.

Keep true, false and unknown through the public builder, schema, summary, filter, drawer and exports. Show “Unknown” and explain when a filter requires confirmed evidence. Use “Open weights” independently of license terms. Test one record of each kind through the complete export. Audit the audience-facing meaning of the derived `safety_composite` too. A blend of intelligence and non-hallucination alone does not establish safety.

### 4 · High · Presets can mislead (S–M)

All seven presets returned results. Their names hide significant eligibility and ranking choices in `public/assets/models.js:373–381`.

| Preset | Results | Actual behavior and recommended edit |
|---|---:|---|
| Best Overall | 48 | Intelligence ≥50 and speed ≥50 tokens/s, ordered by intelligence. Show the thresholds. The CLI's same-named profile uses weighted quality, speed and price over 667 candidates. Give distinct methods distinct names or align them. |
| Best Value | 15 | Highest intelligence under $1 per benchmark task, score ≥35. Only 110 entries have task cost. Say “Highest score under $1/task”. |
| Coding | 47 | Terminal-Bench 4.1 ≥50%. Explain the terminal emphasis and offer a code-specific metric alongside it. |
| Coding Value | 16 | Cheapest task cost among TB ≥45%, cost ≤$1.25. Only 98 have both fields. Explain that cost is for the intelligence benchmark, separate from coding performance. |
| Reasoning | 46 | HLE-Diamond ≥40%. Reveal the sorted metric, currently hidden in Overview. |
| Cheapest | 24 | $0.01–$0.50 blended per million tokens, intelligence ≥30, sorted by intelligence. First three were $0.45 while $0.10 qualified. Sort by price or call this “Best under $0.50/M”. Explain the treatment of zero prices. |
| Agentic | 33 | TB ≥55% and FrontierCode ≥30%. Label as a coding-agent proxy. Keep model-only metrics separate from observed model-plus-harness runs. |

Show a short rule and “eligible / measured / catalog” beside each result. A strong score on a single benchmark should have a visible scope. Let people change thresholds without leaving a misleading preset highlighted.

### 5 · High · Selection, URLs and refresh disagree (M)

Reproduced in Chromium against `public/assets/models.js:308–356, 475–484, 576–658, 1031–1051, 1120–1189`.

- Search OpenAI. The table shows 132 matches. Select all and the export selection becomes **828**. Apply the header checkbox to filtered results and show any retained selections outside the filter.
- Select two rows, compare and reload the copied URL. Two remain checked but **828** appear. Save comparison mode explicitly. Above 15 slugs, the URL silently omits selection. Indicate the limit and offer a portable export.
- With two models compared and input price sorted ascending, invoke the changed-data render path on the same records. The table shows **zero** rows with “2 selected” and the old sort label. Rebuilding the table drops checks and restores intelligence order. Restore sort, selected slugs, comparison mode and counts from one state object. Warn if a slug disappears.
- Unchecking within comparison can leave the row visible and exportable because visibility also counts as selection. Recompute the visible set after every change. Disable Compare until a meaningful selection exists.

Acceptance test the sequence filter → select → compare → share → reload → refresh → export. The same models, order and count should survive every step.

### 6 · High · CSV loses numeric meaning (S)

`public/assets/models.js:495–539, 697–719` exports rendered text. The downloaded file contained `6v5` in Intelligence and `$0.0000` in Cost/Task. Context abbreviations and rounded figures also leak into exports. Fifteen positive cache prices below $0.005/M display as 0.00. Use typed source values with separate version and unit columns, blank unknowns, precise decimals and stable slugs. Keep formula protection for text. For Markdown, escape pipes and line breaks and report clipboard failures. Test a round trip through a CSV reader.

## 2. Public usability and accessibility

| Priority / effort | Evidence | Proposed outcome |
|---|---|---|
| High / S | Blocking models.json left an empty table with no recovery message. Errors go to the console. Initial URL restoration waits for sequential extras. | Distinct loading, no matches, failed and stale states. Offer Retry or Clear filters as appropriate. Display last successful update beside the count. Apply URL state before optional requests. |
| High / S | Creator options are hard-coded in index.html. Only 10 of 12 match the 63 observed creators. “Z AI” and “xAI” match zero. Data includes Z.ai (26) and SpaceXAI (29). | Build searchable choices from actual creator values with counts. Verify any aliases independently. Avoid inferring corporate or model identity from name similarity. |
| High / S | Eight of ten release Article anchors resolve to an inert hash. Generated destinations include vendor and Hugging Face pages. nav.js permits AA and GitHub, and safeHref replaces an empty fallback with a hash. | Share reviewed host rules across builder and client. Omit rejected links. Distinguish official posts, verified model cards and benchmark pages. Test every emitted destination offline. |
| High / M | At 390 px the first data row begins at y=645. Only selection, truncated name and creator are initially visible. No cost or score is visible. Desktop starts at y=273. | Start mobile with model, variant, score and cost on two lines. Collapse advanced controls into a sheet. Keep a sticky comparison action with the selected count. On desktop keep the dense table and offer a compact default view. |
| High / M | Sort headers use click listeners on th elements. No header is tab-focusable. The modal opens with focus still on the background name button. Chart dots rely on a pointer. | Put buttons inside sortable headers with aria-sort on the active header. Focus the dialog, contain Tab, support Escape and return focus. Expose frontier models in a keyboard-accessible list. Announce results and copy status. |
| Medium / S | “v5 Only” includes every entry, including 161 without a score. Badges reflect 315 v5 and 513 v5.1 records while the tooltip mentions v4.1. | Offer “Has a score” and an explicit version selector. Explain differences in source metadata before pooling versions. Use the neutral intelligence_index key and keep the older alias for compatibility. |
| Medium / M | The history export stores score and price arrays without version metadata. The SVG spaces observations by index and connects gaps. Sep 20 → Dec 17 looks like a daily step. | Use real dates, break gaps and flag methodology changes. Expose dates, values, units and a text summary. Handle bad CSV rows individually and surface omissions. |
| Medium / S | Default calculator assumes 50k input, 4k output, 80% cache hit and 1,000 requests. 213 priced entries lack cache-hit pricing. It silently uses the regular rate. | Start with zero cache or a clearly labeled scenario. Show assumptions, missing rate fallback, context limits and excluded fees. Distinguish API usage, benchmark task cost and consumer subscriptions. |
| Medium / S | The chart rejects zero cost on linear and logarithmic scales. 23 entries have zero blended price and two have zero task cost. | Verify what zeros mean. Include confirmed zero on linear axes, explain logarithmic exclusions and show missing-data counts. Rename the entry point “Cost vs quality” with an optional definition of Pareto efficiency. |

Add one descriptive H1 and a sentence explaining the task. Expand TTFT, TTFA and blended pricing on focus or tap. Replace the missing search glyph observed in Chromium with a self-hosted SVG. Write a short methodology section with source, snapshot, metric direction, version, missing-value policy and correction link. Render useful initial content for users without JavaScript and for link previews.

## 3. Speed and delivery

Measured three fresh local desktop pages using the same snapshot. Timings below include synchronous handler work through a forced layout read. They exclude presentation and are not field INP or Core Web Vitals.

| Action | Range | Median |
|---|---:|---:|
| Activate Cheapest | 192–199 ms | 193 ms |
| Reset to 828 entries | 393–433 ms | 422 ms |
| Filter to OpenAI | 53–57 ms | 55 ms |
| Sort input price | 177–203 ms | 197 ms |

The page creates **25,115 elements**, including 19,872 body cells. Initial long tasks of 202–239 ms appeared in the three repeat runs. The main JSON is 2,991,638 bytes raw and 139,468 bytes in a local gzip calculation. Actual CDN transfer is unmeasured.

1. **M** — Filter and sort normalized records in memory. Render the first 50 results and paginate with an accessible count. Keep export, selection and chart operations over the full matching dataset. Delegate row events to the table. Target fewer than 4,000 initial elements and sub-100 ms median for the same four actions on this host.
2. **S** — Fetch optional alerts and releases independently. Revalidate a small snapshot identifier before downloading and parsing the entire dataset every five minutes or on tab return. Preserve the current view until replacement succeeds.
3. **M** — If profiling still warrants it, export a lean list for all slugs with detail fields on demand. The existing compact summary covers only 120. Keep the full public JSON contract. Fetch trends lazily as today, share an in-flight request and guard against a previous drawer's response appearing under another model.
4. **S** — Confirm compression and effective cache headers after deployment. Use content-versioned asset URLs consistently. Measure mobile cold load and interaction delays under CPU/network throttling before setting a public performance target.

## 4. Security, operations and quality controls

Preserve the static public-only deployment, self-hosted fonts, restrictive CSP configuration, escaped rendering, CSV formula guards, pinned workflow actions, read-only PR permissions, upstream canary and model-count guard. All 20 offline checks passed. These checks cover important contracts but missed the interactions and workflow mismatch above.

- **M** — Validate the four extras and schema together with models.json. Check snapshot alignment, shape, allowed URLs, known slugs and bounded sizes. Make alert generation reproducible with a supplied snapshot date. The current generator defaults to wall time. Ensure temporary replay redirects every output, including the private alerts copy currently written to a fixed repository path.
- **S** — Keep rejection of unknown outbound destinations. Make safeUrl return a normalized absolute same-origin URL or a verified local path. For article candidates, require publisher or organization evidence before labeling anything “official”. Cap response bytes and bound total lookup time in release_articles.py.
- **M** — Limit write permissions in the scheduled workflow to publication and failure reporting where practical. Validate generated files before a separate write step. Check deployed CSP, framing, MIME, caching and CORS on HTML, error pages, assets and JSON in an authorized deployment check. Verify public data reuse permissions before expanding redistribution.
- **S** — Update README refresh steps and docs/STATUS.md. The status currently proposes evaluating Pareto and schema work already present. Document the two refresh paths, alert semantics and recovery on partial failure.
- **M** — Add a browser smoke suite for the high-priority cases above, both themes, keyboard-only use, 320/390 px layouts, slow optional data, offline failure and stale data. Keep deterministic producer-to-consumer tests in the existing offline runner. Test the weekly command with an existing previous artifact.

## 5. Highest-value public additions

**First build a guided shortlist.** Keep “Explore all models” available. Ask what the visitor wants to do, whether they use a chat app, API or local model, and their budget or speed preference. For unsupported chat plans or hardware requirements, say what evidence is missing. Return up to three distinct choices with a one-line reason, monthly estimate where meaningful, biggest trade-off and a link to the underlying data. Offer “Show variants” so one family cannot silently dominate every slot.

**Next make cost tangible.** Let visitors enter requests per day, average input and output and optional caching once. Offer editable examples such as summarizing 20 documents a day. Show monthly cost and savings versus a chosen baseline, time to first answer, context capacity and missing evidence together. Never silently treat unknown costs as free. A shareable comparison should reproduce the same assumptions without storing prompt content.

**Then turn history into explanations.** Link alert counts to dated lists with price before/after, score changes within the same methodology and new releases. Add a browser-local watchlist and downloadable changes feed. Defer email infrastructure until demand is clear. Use existing modality fields for “Accepts images” and similar filters after checking coverage. Keep provider and coding-agent observations separate and expose only explicitly verified or audited mappings.

**Test usefulness with people.** Ask five first-time users to select an affordable model for a stated workload, explain a trade-off and share a two-model comparison. Suggested launch threshold is four of five completing each task unaided within two minutes, with no confusion between API prices and subscriptions. Track successful task completion and accurate interpretation alongside speed.

## Verification boundary

Ran `python3 scripts/check.py --scope all`, bounded CLI recommendation and identity summaries, offline weekly/full-catalog replay, aggregate data checks, history/alert replay and Chromium interaction tests. Inspected actual CSV output, local desktop and mobile screenshots, and failed-load behavior. No dependencies installed. No live refresh, production headers, provider availability, real device, screen reader, Safari, Firefox, legal review or field analytics verified. This is a recommendations report. All findings remain open.
