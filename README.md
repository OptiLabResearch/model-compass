# Model Compass

[Open the comparison site](https://models.optiqo.dev) · [Current status](docs/STATUS.md) · [Developer guide](docs/DEVELOPMENT.md) · [Report a security issue](SECURITY.md)

Compare AI models by task, benchmark scores, price, speed and latency.
The site reads static snapshots from [Artificial Analysis](https://artificialanalysis.ai/models).
A model can have several configurations. Check the variant and index version
before drawing conclusions from a score.

## Choose a model

1. **Narrow the catalog.** Search by name, filter by creator or index version,
   or start with a preset. Missing values mean unknown. Sorting and filters
   apply across pages of 50 results.
2. **Estimate your costs.** Open **Help me choose**, pick a task and enter a
   workload. The guide ranks eligible results. API estimates use a 30-day
   month, regular rates where cache prices are missing and no additional fees.
3. **Compare two to four configurations** side by side. Check model details
   and history, save a watchlist or download a report. On small screens,
   expand the table for additional metrics.

**Check assumptions.** Enter provider quotes or plan fees manually and verify
caps and availability with the provider. Local mode requires confirmed open
weights. The 4-bit memory estimate covers weights only. Runtime, quantization
metadata and context storage require additional memory.

**Share carefully.** Links can include filters and up to 15 selections.
Larger selections are omitted. An open guide or active comparison also
shares workload, budget and baseline. Review the URL before sharing.
Manual quotes stay in the tab. Watchlists are local to the browser.

## Run locally

Serve the checked-in site over HTTP. No build, package installation or API key
is needed. Opening the HTML directly prevents normal JSON fetching.

```bash
git clone https://github.com/OptiLabResearch/model-compass.git
cd model-compass
python3 -m http.server 8000 --bind 127.0.0.1 --directory public
```

Open [127.0.0.1:8000](http://127.0.0.1:8000/). Use Python 3.12+ and Node.js
20+ for development. Run `python3 scripts/check.py --scope auto` before submitting changes.

## Find the right entry point

| Goal | Start here |
|---|---|
| Understand the project | [Scope](docs/PROJECT.md) · [Roadmap](docs/ROADMAP.md) |
| Resume work as an agent | [Repository instructions](AGENTS.md) · [Status and next steps](docs/STATUS.md) |
| Make a change | [Contributing](CONTRIBUTING.md) · [Task and test matrix](docs/DEVELOPMENT.md) |
| Interpret data or rankings | [Source authority and decision profiles](docs/ARCHITECTURE.md) |
| Query models, providers or agents | [Local CLI examples](scripts/aa/README.md#local-queries) |
| Maintain the data | [Refresh runbook](scripts/aa/README.md#weekly-refresh) · [Workflow](.github/workflows/refresh.yml) |
| Review earlier work | [Completed plans](docs/plans/completed/) · [Reports](docs/reports/) |

## Data and deployment

The [weekly refresh](.github/workflows/refresh.yml) builds the full catalog,
history, release notes, alerts and trend files. Check the
[summary metadata](public/data/latest-summary.json) for the snapshot time
and catalog size. Its model list is a subset of [the catalog](public/data/models.json).

Cloudflare Pages publishes **only `public/`** under [wrangler.toml](wrangler.toml).
Keep the repository root, local access settings, caches and source observations
outside the deployment. Never commit credentials.

The [MIT license](LICENSE) covers project source. Artificial Analysis owns its
benchmark data. Review its terms before redistributing data.
