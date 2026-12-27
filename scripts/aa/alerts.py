#!/usr/bin/env python3
"""Generate structured alerts for new Pareto leaders, price drops, and releases.

Reads `data/aa_models_v2.json` and the latest rich delta snapshot under
`data/history/rich/`, producing `data/alerts.json` (and optional Markdown
digest for GitHub Releases, issues, or webhooks).
"""

from __future__ import annotations

import argparse
import json
from datetime import datetime, timedelta, timezone
from pathlib import Path
import sys

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from aa.http import atomic_write_json, read_json  # noqa: E402


def _finite_pos(val) -> float | None:
    if isinstance(val, (int, float)) and not isinstance(val, bool) and val > 0:
        return float(val)
    return None


def _blended(m: dict) -> float | None:
    p = m.get("pricing") or {}
    b = _finite_pos(p.get("blended_3_1"))
    if b is not None:
        return b
    inp, out = p.get("input"), p.get("output")
    if isinstance(inp, (int, float)) and isinstance(out, (int, float)) and inp >= 0 and out >= 0:
        val = (3.0 * inp + out) / 4.0
        return round(val, 4) if val > 0 else None
    return None


def compute_pareto_frontier(models: list[dict], *, x_key: str, y_key: str) -> list[dict]:
    """Return non-dominated models minimizing x_key and maximizing y_key."""
    pts = []
    for m in models:
        if x_key == "cost_per_task":
            x = _finite_pos(m.get("cost_per_intelligence_task_usd"))
        else:
            x = _blended(m)
        if y_key == "terminalbench_4_1":
            y = (m.get("benchmarks") or {}).get("terminalbench_4_1")
        else:
            y = m.get("intelligence_index")
        if x is None or not isinstance(y, (int, float)) or isinstance(y, bool):
            continue
        pts.append((x, float(y), m))
    pts.sort(key=lambda t: (t[0], -t[1]))
    frontier = []
    best_y = -1e18
    for x, y, m in pts:
        if y > best_y:
            best_y = y
            frontier.append({
                "slug": m.get("slug"),
                "name": m.get("name"),
                "creator": m.get("creator"),
                x_key: round(x, 4),
                y_key: round(y, 2),
                "released": m.get("released"),
            })
    return frontier


def build_alerts(
    models_data: dict,
    *,
    delta_data: dict | None = None,
    now: datetime | None = None,
    price_drop_pct: float = 20.0,
    release_days: int = 10,
) -> dict:
    ref = now or datetime.now(timezone.utc)
    if ref.tzinfo is None:
        ref = ref.replace(tzinfo=timezone.utc)
    cutoff = (ref - timedelta(days=release_days)).date().isoformat()
    models = models_data.get("models") or []

    pareto_intel_cpt = compute_pareto_frontier(models, x_key="cost_per_task", y_key="intelligence_index")
    pareto_tb41_cpt = compute_pareto_frontier(models, x_key="cost_per_task", y_key="terminalbench_4_1")

    recent_releases = []
    for m in models:
        rel = m.get("released")
        if isinstance(rel, str) and rel >= cutoff and not m.get("deprecated"):
            recent_releases.append({
                "slug": m.get("slug"),
                "name": m.get("name"),
                "creator": m.get("creator"),
                "released": rel,
                "intelligence_index": m.get("intelligence_index"),
                "terminalbench_4_1": (m.get("benchmarks") or {}).get("terminalbench_4_1"),
                "cost_per_task_usd": m.get("cost_per_intelligence_task_usd"),
            })
    recent_releases.sort(
        key=lambda r: (r["released"], r["intelligence_index"] if r["intelligence_index"] is not None else -1),
        reverse=True,
    )

    price_drops = []
    deprecations = []
    if isinstance(delta_data, dict):
        for ch in delta_data.get("changed") or []:
            slug = ch.get("slug")
            changes = ch.get("changes") or {}
            for field, key in (("pricing.input", "price_input"), ("pricing.output", "price_output"), ("pricing.blended_3_1", "price_blended_3_1")):
                info = changes.get(key, changes.get(field))
                if not isinstance(info, dict):
                    continue
                old, new = info.get("before"), info.get("after")
                if (
                    isinstance(old, (int, float)) and isinstance(new, (int, float))
                    and old > 0 and 0 <= new < old
                ):
                    pct = round((old - new) / old * 100.0, 1)
                    if pct >= price_drop_pct:
                        price_drops.append({
                            "slug": slug,
                            "field": field,
                            "before": old,
                            "after": new,
                            "drop_pct": pct,
                        })
            dep = changes.get("deprecated")
            if isinstance(dep, dict) and dep.get("after") is True and dep.get("before") is not True:
                deprecations.append({"slug": slug})

    return {
        "version": 1,
        "generated_at": ref.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "source_generated_at": models_data.get("generated_at"),
        "previous_generated_at": (delta_data or {}).get("previous_generated_at"),
        "delta_available": delta_data is not None,
        "summary": {
            "pareto_intel_cpt_count": len(pareto_intel_cpt),
            "pareto_tb41_cpt_count": len(pareto_tb41_cpt),
            "recent_release_count": len(recent_releases),
            "price_drop_count": len(price_drops),
            "deprecation_count": len(deprecations),
        },
        "pareto_frontier": {
            "intelligence_vs_cost_per_task": pareto_intel_cpt,
            "terminalbench_4_1_vs_cost_per_task": pareto_tb41_cpt,
        },
        "recent_releases": recent_releases[:20],
        "price_drops": price_drops[:25],
        "deprecations": deprecations[:25],
    }


def format_markdown(alerts: dict) -> str:
    s = alerts["summary"]
    lines = [
        f"## Model Compass Alerts ({alerts['generated_at'][:10]})",
        "",
        f"- Pareto frontier (Intel vs Cost/Task): **{s['pareto_intel_cpt_count']}** models",
        f"- Pareto frontier (TB 4.1 vs Cost/Task): **{s['pareto_tb41_cpt_count']}** models",
        f"- Recent releases: **{s['recent_release_count']}** | Price drops (>=20%): **{s['price_drop_count']}** | Deprecations: **{s['deprecation_count']}**",
    ]
    if alerts["price_drops"]:
        lines += ["", "### Price Drops"]
        for d in alerts["price_drops"][:10]:
            lines.append(f"- `{d['slug']}` `{d['field']}`: ${d['before']} -> ${d['after']} (-{d['drop_pct']}%)")
    if alerts["recent_releases"]:
        lines += ["", "### Recent Releases"]
        for r in alerts["recent_releases"][:10]:
            ii = f"Intel {r['intelligence_index']}" if r["intelligence_index"] is not None else "unscored"
            tb = f", TB4.1 {r['terminalbench_4_1']}%" if r["terminalbench_4_1"] is not None else ""
            lines.append(f"- `{r['released']}` **{r['name']}** ({r['creator']}) — {ii}{tb}")
    return "\n".join(lines) + "\n"


def _latest_delta(history_dir: Path) -> dict | None:
    if not history_dir.is_dir():
        return None
    files = sorted(history_dir.glob("*.delta.json"))
    return read_json(files[-1]) if files else None


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Build structured Model Compass alerts")
    ap.add_argument("--data", type=Path, default=REPO_ROOT / "data" / "aa_models_v2.json")
    ap.add_argument("--history-dir", type=Path, default=REPO_ROOT / "data" / "history" / "rich")
    ap.add_argument("--output", type=Path, default=REPO_ROOT / "data" / "alerts.json")
    ap.add_argument("--format", choices=["json", "markdown"], default="json")
    ap.add_argument("--price-drop-pct", type=float, default=20.0)
    ap.add_argument("--release-days", type=int, default=10)
    args = ap.parse_args(argv)

    models_data = read_json(args.data)
    if not isinstance(models_data, dict):
        print(f"ERROR: invalid dataset {args.data}", file=sys.stderr)
        return 1
    alerts = build_alerts(
        models_data,
        delta_data=_latest_delta(args.history_dir),
        price_drop_pct=args.price_drop_pct,
        release_days=args.release_days,
    )
    atomic_write_json(args.output, alerts)
    if args.format == "markdown":
        print(format_markdown(alerts), end="")
    else:
        print(f"Wrote {args.output} ({alerts['summary']})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
