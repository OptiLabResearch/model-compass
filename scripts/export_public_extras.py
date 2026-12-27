#!/usr/bin/env python3
"""Export compact public API summary, JSON Schema, alerts, and history trends.

Keeps `public/` fast, machine-readable, and strictly static:
- `public/data/latest-summary.json`   — compact top-120 frontier models (~45 KB)
- `public/data/schema/models.schema.json` — formal JSON Schema for consumers
- `public/data/alerts.json`           — Pareto leaders, recent releases, drops
- `public/data/history-trends.json`   — per-slug dated price/score sparklines
"""

from __future__ import annotations

import argparse
from datetime import datetime
import csv
import json
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from aa.http import atomic_write_json, read_json  # noqa: E402
from aa.alerts import build_alerts, _latest_delta  # noqa: E402

PUBLIC_DATA = REPO_ROOT / "public" / "data"
HISTORY_DIR = REPO_ROOT / "data" / "history"


MODELS_SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$id": "https://models.optiqo.dev/data/schema/models.schema.json",
    "title": "Model Compass Public Dataset",
    "type": "object",
    "required": ["version", "scraped_at", "models"],
    "properties": {
        "version": {"type": "string"},
        "intelligence_index_version": {"type": "string"},
        "scraped_at": {"type": "string"},
        "as_of": {"type": "string"},
        "source_url": {"type": "string"},
        "models": {
            "type": "array",
            "items": {
                "type": "object",
                "required": ["slug", "name", "aa_url"],
                "properties": {
                    "slug": {"type": "string", "pattern": "^[a-z0-9][a-z0-9._-]{0,199}$"},
                    "name": {"type": "string"},
                    "creator": {"type": ["string", "null"]},
                    "released": {"type": ["string", "null"]},
                    "aa_url": {"type": "string"},
                    "is_open_weights": {"type": ["boolean", "null"]},
                    "is_reasoning": {"type": ["boolean", "null"]},
                    "context_tokens": {"type": ["number", "null"]},
                    "pricing_per_m_tokens": {
                        "type": "object",
                        "properties": {
                            "input": {"type": ["number", "null"]},
                            "output": {"type": ["number", "null"]},
                            "blended_3_1": {"type": ["number", "null"]},
                            "cache_hit": {"type": ["number", "null"]},
                            "cache_write": {"type": ["number", "null"]},
                        },
                    },
                    "cost_per_intelligence_task_usd": {
                        "type": "object",
                        "properties": {"total": {"type": ["number", "null"]}},
                    },
                    "composite": {"type": "object"},
                    "benchmarks": {"type": "object"},
                    "performance": {"type": "object"},
                },
            },
        },
    },
}


def build_summary(models_payload: dict, limit: int = 120) -> dict:
    raw = models_payload.get("models") or []
    ranked = sorted(
        [m for m in raw if ((m.get("composite") or {}).get("intelligence_index_v4_1") is not None)],
        key=lambda m: (
            (m.get("composite") or {}).get("intelligence_index_v4_1") or -1,
            (m.get("benchmarks") or {}).get("terminalbench_4_1") or -1,
        ),
        reverse=True,
    )[:limit]
    items = []
    for m in ranked:
        c = m.get("composite") or {}
        b = m.get("benchmarks") or {}
        p = m.get("pricing_per_m_tokens") or {}
        perf = m.get("performance") or {}
        cpt = (m.get("cost_per_intelligence_task_usd") or {}).get("total")
        im = m.get("input_modalities") or {}
        items.append({
            "slug": m.get("slug"),
            "name": m.get("name"),
            "creator": m.get("creator"),
            "released": m.get("released"),
            "open_weights": m.get("is_open_weights"),
            "reasoning": m.get("is_reasoning"),
            "context_tokens": m.get("context_tokens"),
            "modalities": [k for k in ("text", "image", "audio", "video") if im.get(k)],
            "intel": c.get("intelligence_index_v4_1"),
            "intel_version": c.get("intelligence_index_version"),
            "tb41": b.get("terminalbench_4_1"),
            "fc20": b.get("frontiercode_2_0"),
            "hle_d": b.get("hle_diamond"),
            "scicode": b.get("scicode"),
            "in_price": p.get("input"),
            "out_price": p.get("output"),
            "blended": p.get("blended_3_1"),
            "cache_hit": p.get("cache_hit"),
            "cost_per_task": cpt,
            "speed_tps": perf.get("output_speed_tps"),
            "ttft_s": perf.get("ttft_seconds_total"),
            "aa_url": m.get("aa_url"),
        })
    return {
        "schema_version": "1.0",
        "generated_at": models_payload.get("scraped_at"),
        "intelligence_index_version": models_payload.get("intelligence_index_version"),
        "total_catalog_models": len(raw),
        "count": len(items),
        "models": items,
    }


def build_history_trends(history_dir: Path, *, max_dates: int = 30) -> dict:
    """Build compact per-slug time series from dated CSV history snapshots."""
    if not history_dir.is_dir():
        return {"dates": [], "series": {}}
    csv_files = sorted(history_dir.glob("????-??-??.csv"))[-max_dates:]
    dates = [p.stem for p in csv_files]
    series: dict[str, dict[str, list]] = {}
    for idx, path in enumerate(csv_files):
        try:
            with path.open(newline="", encoding="utf-8") as fh:
                reader = csv.DictReader(fh)
                for row in reader:
                    slug = (row.get("slug") or "").strip()
                    if not slug:
                        continue
                    intel_s = row.get("intelligence") or ""
                    blend_s = row.get("blend_3to1_$/M") or ""
                    try:
                        intel = round(float(intel_s), 2) if intel_s and intel_s not in {"—", "-"} else None
                        blend = round(float(blend_s), 3) if blend_s and blend_s not in {"—", "-"} else None
                    except ValueError:
                        print(f"Skipping invalid numeric row in {path.name} at line {reader.line_num}", file=sys.stderr)
                        continue
                    if intel is None and blend is None:
                        continue
                    entry = series.setdefault(slug, {"i": [None] * len(dates), "b": [None] * len(dates)})
                    if row.get("index_version"):
                        entry.setdefault("versions", [None] * len(dates))[idx] = row["index_version"]
                    entry["i"][idx] = intel
                    entry["b"][idx] = blend
        except OSError as exc:
            raise RuntimeError(f"Unable to read history {path.name}") from exc
    # Only keep models with >= 2 non-null points to stay compact
    compact = {
        slug: val for slug, val in series.items()
        if sum(1 for x in val["i"] if x is not None) >= 2
        or sum(1 for x in val["b"] if x is not None) >= 2
    }
    return {"dates": dates, "series": compact}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Export compact public extras (summary, schema, alerts, trends)")
    ap.add_argument("--models-json", type=Path, default=PUBLIC_DATA / "models.json")
    ap.add_argument("--rich-json", type=Path, default=REPO_ROOT / "data" / "aa_models_v2.json")
    ap.add_argument("--history-dir", type=Path, default=HISTORY_DIR)
    ap.add_argument("--out-dir", type=Path, default=PUBLIC_DATA)
    ap.add_argument("--summary-limit", type=int, default=120)
    args = ap.parse_args(argv)

    models_payload = read_json(args.models_json)
    if not isinstance(models_payload, dict) or not isinstance(models_payload.get("models"), list):
        print(f"ERROR: invalid models.json at {args.models_json}", file=sys.stderr)
        return 1

    rich_payload = read_json(args.rich_json)
    if not isinstance(rich_payload, dict) or rich_payload.get("generated_at") != models_payload["scraped_at"]:
        raise ValueError("Missing or inconsistent rich snapshot")
    summary = build_summary(models_payload, limit=max(1, args.summary_limit))
    atomic_write_json(args.out_dir / "latest-summary.json", summary)
    atomic_write_json(args.out_dir / "schema" / "models.schema.json", MODELS_SCHEMA)

    trends = build_history_trends(args.history_dir)
    atomic_write_json(args.out_dir / "history-trends.json", trends)

    delta = _latest_delta(args.history_dir / "rich")
    if delta and delta.get("generated_at") != rich_payload["generated_at"]:
        delta = None
    alerts = build_alerts(rich_payload, delta_data=delta, now=datetime.fromisoformat(models_payload["scraped_at"]))
    if args.out_dir.resolve() == PUBLIC_DATA.resolve():
        atomic_write_json(REPO_ROOT / "data" / "alerts.json", alerts)
    atomic_write_json(args.out_dir / "alerts.json", alerts)

    print(
        f"Exported extras: summary={summary['count']} models, "
        f"trends={len(trends['series'])} slugs x {len(trends['dates'])} dates, "
        f"schema + alerts"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
