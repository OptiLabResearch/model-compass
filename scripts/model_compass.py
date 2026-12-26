#!/usr/bin/env python3
"""Stable, deterministic CLI for Model Compass intelligence queries."""
from __future__ import annotations
import argparse
import json
from pathlib import Path
import sys

REPO = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(REPO / "scripts"))
from aa.decision import DecisionEngine, PROFILES  # noqa: E402
from aa.history import diff_snapshots  # noqa: E402
from aa.provider_query import ProviderDB, CodingAgentDB  # noqa: E402
from aa.identity import load_aliases, resolve  # noqa: E402


def load_json(path: Path) -> dict:
    return json.loads(path.read_text(encoding="utf-8"))


def engine(args) -> DecisionEngine:
    data = load_json(Path(args.data))
    access = {}
    if args.access and Path(args.access).exists():
        access = load_json(Path(args.access)).get("models", {})
    return DecisionEngine(data.get("models", []), access=access)


def _nonnegative_limit(value):
    value = int(value)
    if value < 0:
        raise argparse.ArgumentTypeError("limit must be non-negative")
    return value


def _add_output_options(parser, *, limit=None):
    parser.add_argument("--full", action="store_true",
                        help="include complete records; default output is bounded")
    parser.add_argument("--compact", action="store_true",
                        help="emit one-line JSON")
    if limit is not None:
        parser.add_argument("--limit", type=_nonnegative_limit, default=limit)
    return parser


def _emit(payload, args) -> None:
    if args.compact:
        print(json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True,
                         allow_nan=False))
    else:
        print(json.dumps(payload, ensure_ascii=False, indent=2, sort_keys=True,
                         allow_nan=False))


def _model_summary(model):
    """Return decision-relevant fields without raw acquisition payloads."""
    summary = {}
    for key in ("slug", "name", "creator", "source", "intelligence_index",
                "coding_index", "agentic_index", "context_tokens",
                "is_reasoning", "is_open_weights"):
        if key in model:
            summary[key] = model[key]
    for parent, keys in {
        "pricing": ("input", "output", "blended_3_1"),
        "performance": ("median_output_speed_tps", "median_ttft_seconds",
                        "median_ttfa_seconds"),
    }.items():
        values = model.get(parent)
        if isinstance(values, dict):
            summary[parent] = {key: values[key] for key in keys if key in values}
    hosts = model.get("hosts")
    if isinstance(hosts, list):
        summary["host_count"] = len(hosts)
        summary["hosts"] = [
            {key: host[key] for key in ("slug", "name") if key in host}
            for host in hosts[:20] if isinstance(host, dict)
        ]
        if len(hosts) > 20:
            summary["hosts_truncated"] = True
    provenance = model.get("provenance")
    if isinstance(provenance, dict):
        summary["provenance"] = {
            key: provenance[key]
            for key in ("sources", "primary_source", "source_agreement", "fetched_at",
                        "cached", "fresh")
            if key in provenance
        }
    merged = model.get("merged")
    if isinstance(merged, dict):
        summary["merged"] = {
            key: merged[key] for key in ("also_from", "primary_source") if key in merged
        }
    return summary


def _recommendation_view(result, full):
    if full:
        return result
    recommendations = []
    for model in result.get("recommendations", []):
        row = _model_summary(model)
        for key in ("recommendation_score", "explanation"):
            if key in model:
                row[key] = model[key]
        recommendations.append(row)
    return {
        key: result[key]
        for key in ("profile", "profile_version", "strategy", "metric", "candidate_count")
        if key in result
    } | {"recommendations": recommendations}


def _model_list_view(rows, full):
    return rows if full else [_model_summary(row) for row in rows]


def _identity_view(data, *, full, limit):
    groups = {
        "unresolved": data.get("unresolved", []),
        "ambiguous": data.get("ambiguous", []),
        "conflicts": data.get("conflicts", []),
    }
    if full:
        return {"health": data.get("health", {}), **groups}
    return {
        "health": data.get("health", {}),
        "counts": {key: len(rows) for key, rows in groups.items()},
        "limit": limit,
        "samples": {key: rows[:limit] for key, rows in groups.items()},
    }


def _calc_workload_rows(
    models: list[dict],
    *,
    input_tokens: float,
    output_tokens: float,
    cache_hit_rate: float,
    requests_per_month: int,
    min_intel: float | None = None,
    min_tb41: float | None = None,
    open_weights: bool = False,
    limit: int = 10,
) -> list[dict]:
    """Rank models by effective monthly cost using real cache-hit pricing."""
    rate = max(0.0, min(1.0, cache_hit_rate))
    uncached_in = input_tokens * (1.0 - rate)
    cached_in = input_tokens * rate
    rows = []
    for m in models:
        if m.get("deprecated"):
            continue
        if open_weights and not m.get("is_open_weights"):
            continue
        intel = m.get("intelligence_index")
        tb41 = (m.get("benchmarks") or {}).get("terminalbench_4_1")
        if min_intel is not None and (intel is None or intel < min_intel):
            continue
        if min_tb41 is not None and (tb41 is None or tb41 < min_tb41):
            continue
        p = m.get("pricing") or {}
        pin, pout = p.get("input"), p.get("output")
        if not isinstance(pin, (int, float)) or not isinstance(pout, (int, float)):
            continue
        pcache = p.get("cache_hit") if isinstance(p.get("cache_hit"), (int, float)) else pin
        per_req = (uncached_in * pin + cached_in * pcache + output_tokens * pout) / 1_000_000.0
        monthly = per_req * requests_per_month
        rows.append({
            "slug": m.get("slug"),
            "name": m.get("name"),
            "creator": m.get("creator"),
            "intelligence_index": intel,
            "terminalbench_4_1": tb41,
            "open_weights": bool(m.get("is_open_weights")),
            "cost_per_request_usd": round(per_req, 6),
            "monthly_cost_usd": round(monthly, 2),
            "pricing": {"input": pin, "output": pout, "cache_hit": pcache},
            "speed_tps": (m.get("performance") or {}).get("median_output_speed_tps"),
        })
    rows.sort(key=lambda r: (r["monthly_cost_usd"], -(r["intelligence_index"] or 0)))
    return rows[:limit]


def _build_routing_table(
    models: list[dict],
    *,
    min_planner_tb41: float = 55.0,
    min_worker_tb41: float = 45.0,
) -> dict:
    """Build Planner + Workhorse + Worker coding-agent pairings."""
    active = [m for m in models if not m.get("deprecated")]

    def _entry(m: dict) -> dict:
        p = m.get("pricing") or {}
        b = m.get("benchmarks") or {}
        perf = m.get("performance") or {}
        return {
            "slug": m.get("slug"),
            "name": m.get("name"),
            "creator": m.get("creator"),
            "intelligence_index": m.get("intelligence_index"),
            "terminalbench_4_1": b.get("terminalbench_4_1"),
            "frontiercode_2_0": b.get("frontiercode_2_0"),
            "cost_per_task_usd": m.get("cost_per_intelligence_task_usd"),
            "input_price": p.get("input"),
            "output_price": p.get("output"),
            "cache_hit_price": p.get("cache_hit"),
            "speed_tps": perf.get("median_output_speed_tps"),
            "open_weights": bool(m.get("is_open_weights")),
        }

    planners = sorted(
        [
            m for m in active
            if (m.get("benchmarks") or {}).get("terminalbench_4_1") is not None
            and (m.get("benchmarks") or {}).get("terminalbench_4_1") >= min_planner_tb41
            and m.get("intelligence_index") is not None
        ],
        key=lambda m: (
            (m.get("benchmarks") or {}).get("terminalbench_4_1") or 0,
            (m.get("benchmarks") or {}).get("frontiercode_2_0") or 0,
            m.get("intelligence_index") or 0,
        ),
        reverse=True,
    )
    workhorses = sorted(
        [
            m for m in active
            if (m.get("benchmarks") or {}).get("terminalbench_4_1") is not None
            and (m.get("benchmarks") or {}).get("terminalbench_4_1") >= min_planner_tb41
            and isinstance(m.get("cost_per_intelligence_task_usd"), (int, float))
            and m.get("cost_per_intelligence_task_usd") > 0
        ],
        key=lambda m: (m["cost_per_intelligence_task_usd"], -((m.get("benchmarks") or {}).get("terminalbench_4_1") or 0)),
    )
    workers = sorted(
        [
            m for m in active
            if (m.get("benchmarks") or {}).get("terminalbench_4_1") is not None
            and (m.get("benchmarks") or {}).get("terminalbench_4_1") >= min_worker_tb41
            and isinstance(m.get("cost_per_intelligence_task_usd"), (int, float))
            and m.get("cost_per_intelligence_task_usd") > 0
        ],
        key=lambda m: (m["cost_per_intelligence_task_usd"], -((m.get("performance") or {}).get("median_output_speed_tps") or 0)),
    )
    return {
        "thresholds": {"min_planner_tb41": min_planner_tb41, "min_worker_tb41": min_worker_tb41},
        "planner": _entry(planners[0]) if planners else None,
        "workhorse": _entry(workhorses[0]) if workhorses else None,
        "worker": _entry(workers[0]) if workers else None,
        "alternatives": {
            "planners": [_entry(m) for m in planners[:5]],
            "workhorses": [_entry(m) for m in workhorses[:5]],
            "workers": [_entry(m) for m in workers[:5]],
        },
    }


def main(argv=None) -> int:
    p = argparse.ArgumentParser(description="Model Compass model-intelligence CLI")
    p.add_argument("--data", default=str(REPO / "data/aa_models_v2.json"))
    p.add_argument("--access", default=str(REPO / ".model-compass-access.json"),
                   help="optional gitignored access overlay")
    p.add_argument("--providers-data", default=str(REPO / "data/openrouter_observations.json"))
    p.add_argument("--agents-data", default=str(REPO / "data/coding_agent_observations.json"))
    p.add_argument("--accuracy-data", default=str(REPO / "data/endpoint_accuracy_observations.json"))
    p.add_argument("--identity-data", default=str(REPO / "data/identity_mappings.json"))
    sub = p.add_subparsers(dest="command", required=True)
    ls = sub.add_parser("list"); ls.add_argument("query", nargs="?"); _add_output_options(ls, limit=20)
    rec = sub.add_parser("recommend"); rec.add_argument("profile", choices=sorted(PROFILES)); rec.add_argument("--available-only", action="store_true"); _add_output_options(rec, limit=10)
    par = sub.add_parser("pareto"); par.add_argument("dimensions", nargs="+", help="e.g. intelligence_index cost"); _add_output_options(par, limit=50)
    bak = sub.add_parser("backup"); bak.add_argument("primary"); bak.add_argument("--allow-same-provider", action="store_true"); _add_output_options(bak, limit=10)
    ex = sub.add_parser("explain"); ex.add_argument("slug"); _add_output_options(ex)
    providers = sub.add_parser("providers"); providers.add_argument("model_id"); _add_output_options(providers)
    rp = sub.add_parser("recommend-provider"); rp.add_argument("model_id"); rp.add_argument("--profile", choices=["interactive", "batch", "accuracy-first"], default="interactive"); rp.add_argument("--require-accuracy-evidence", action="store_true"); rp.add_argument("--min-accuracy", type=float); rp.add_argument("--disallow-unknown", action="store_true"); _add_output_options(rp)
    ea = sub.add_parser("endpoint-accuracy"); ea.add_argument("model_id"); _add_output_options(ea, limit=20)
    agents = sub.add_parser("agents"); _add_output_options(agents, limit=10)
    ra = sub.add_parser("recommend-agent"); ra.add_argument("metric", choices=["coding_agent_index", "cost", "time"], default="coding_agent_index"); _add_output_options(ra, limit=10)
    access = sub.add_parser("access"); _add_output_options(access)
    ch = sub.add_parser("changes"); ch.add_argument("--previous", type=Path, required=True); ch.add_argument("--current", type=Path, default=Path("data/aa_models_v2.json")); _add_output_options(ch)
    health = sub.add_parser("health"); _add_output_options(health)
    identity_health = sub.add_parser("identity-health"); _add_output_options(identity_health)
    unresolved = sub.add_parser("unresolved-identities"); _add_output_options(unresolved, limit=20)
    calc = sub.add_parser("calc", help="cache-aware workload monthly cost calculator")
    calc.add_argument("--input-tokens", type=float, default=50000)
    calc.add_argument("--output-tokens", type=float, default=4000)
    calc.add_argument("--cache-hit-rate", type=float, default=0.8)
    calc.add_argument("--requests-per-month", type=int, default=1000)
    calc.add_argument("--min-intel", type=float)
    calc.add_argument("--min-tb41", type=float)
    calc.add_argument("--open-weights", action="store_true")
    _add_output_options(calc, limit=10)
    rt = sub.add_parser("routing-table", help="Planner + Workhorse + Worker coding-agent pairing")
    rt.add_argument("--min-planner-tb41", type=float, default=55.0)
    rt.add_argument("--min-worker-tb41", type=float, default=45.0)
    rt.add_argument("--format", choices=["json", "litellm"], default="json")
    _add_output_options(rt)
    args = p.parse_args(argv)
    if args.command == "changes":
        _emit(diff_snapshots(load_json(args.previous), load_json(args.current)), args); return 0
    model_commands = {"list", "recommend", "pareto", "backup", "explain", "calc", "routing-table"}
    db = engine(args) if args.command in model_commands else None
    if args.command == "list":
        rows = [m for m in db.models if not args.query or args.query.lower() in json.dumps(m).lower()]
        _emit(_model_list_view(rows[:args.limit], args.full), args); return 0
    if args.command == "recommend":
        result = db.recommend(args.profile, limit=args.limit, available_only=args.available_only)
        _emit(_recommendation_view(result, args.full), args); return 0
    if args.command == "pareto":
        _emit(_model_list_view(db.pareto(args.dimensions)[:args.limit], args.full), args); return 0
    if args.command == "backup":
        _emit(_model_list_view(db.backups(args.primary, providers=not args.allow_same_provider, limit=args.limit), args.full), args); return 0
    if args.command == "explain":
        m = db.get(args.slug)
        if not m: _emit({"error": "model not found", "slug": args.slug}, args); return 1
        _emit(db.explain(m), args); return 0
    if args.command == "calc":
        rows = _calc_workload_rows(
            db.models,
            input_tokens=args.input_tokens,
            output_tokens=args.output_tokens,
            cache_hit_rate=args.cache_hit_rate,
            requests_per_month=args.requests_per_month,
            min_intel=args.min_intel,
            min_tb41=args.min_tb41,
            open_weights=args.open_weights,
            limit=args.limit,
        )
        _emit({
            "workload": {
                "input_tokens": args.input_tokens,
                "output_tokens": args.output_tokens,
                "cache_hit_rate": args.cache_hit_rate,
                "requests_per_month": args.requests_per_month,
            },
            "filters": {
                "min_intel": args.min_intel,
                "min_tb41": args.min_tb41,
                "open_weights": args.open_weights,
            },
            "results": rows,
        }, args); return 0
    if args.command == "routing-table":
        table = _build_routing_table(
            db.models,
            min_planner_tb41=args.min_planner_tb41,
            min_worker_tb41=args.min_worker_tb41,
        )
        if args.format == "litellm":
            model_list = []
            for role in ("planner", "workhorse", "worker"):
                entry = table.get(role)
                if entry:
                    model_list.append({
                        "model_name": role,
                        "litellm_params": {"model": f"openrouter/{entry['slug']}"},
                        "model_info": {
                            "aa_slug": entry["slug"],
                            "terminalbench_4_1": entry["terminalbench_4_1"],
                            "cost_per_task_usd": entry["cost_per_task_usd"],
                        },
                    })
            print(json.dumps({"model_list": model_list}, indent=2))
            return 0
        _emit(table, args); return 0
    if args.command == "health":
        report = load_json(REPO / "data/aa_pipeline_report.json")
        identity = load_json(Path(args.identity_data)) if Path(args.identity_data).exists() else {}
        accuracy = load_json(Path(args.accuracy_data)) if Path(args.accuracy_data).exists() else {}
        _emit({"status": report.get("status", "unknown"), "stale": report.get("stale", True), "generated_at": report.get("generated_at"), "sources": report.get("sources", {}), "total_models": report.get("total_models"), "endpoint_accuracy": {"status": "fresh" if accuracy else "not_present", "coverage": accuracy.get("coverage", {})}, "identity": identity.get("health", {})}, args); return 0
    if args.command == "providers":
        _emit(ProviderDB.from_file(args.providers_data, args.accuracy_data, args.identity_data).providers(args.model_id), args); return 0
    if args.command == "recommend-provider":
        result = ProviderDB.from_file(args.providers_data, args.accuracy_data, args.identity_data).best_provider(args.model_id, args.profile, require_accuracy_evidence=args.require_accuracy_evidence, min_accuracy=args.min_accuracy, allow_unknown=not args.disallow_unknown)
        _emit(result or {"error": "model/provider not found", "model_id": args.model_id}, args); return 0 if result else 1
    if args.command == "endpoint-accuracy":
        data = load_json(Path(args.accuracy_data)) if Path(args.accuracy_data).exists() else {"observations": []}
        rows = [o for o in data.get("observations", []) if o.get("model_slug") == args.model_id]
        observations = rows if args.full else rows[:args.limit]
        _emit({"model_id": args.model_id, "coverage": data.get("coverage", {}),
               "observation_count": len(rows), "returned": len(observations),
               "limit": None if args.full else args.limit,
               "observations": observations}, args); return 0
    if args.command == "agents":
        _emit(CodingAgentDB.from_file(args.agents_data).best(limit=args.limit), args); return 0
    if args.command == "recommend-agent":
        db = CodingAgentDB.from_file(args.agents_data)
        rows = db.best(limit=args.limit) if args.metric == "coding_agent_index" else db.cheapest(limit=args.limit) if args.metric == "cost" else db.fastest(limit=args.limit)
        _emit(rows, args); return 0
    if args.command == "access":
        overlay = load_json(Path(args.access)) if args.access and Path(args.access).exists() else {"models": {}}
        _emit({"channels": overlay.get("channels", {}), "models": sorted(overlay.get("models", {})), "count": len(overlay.get("models", {}))}, args); return 0
    if args.command in {"identity-health", "unresolved-identities"}:
        data = load_json(Path(args.identity_data)) if Path(args.identity_data).exists() else {"health": {}, "unresolved": [], "ambiguous": [], "conflicts": []}
        if args.command == "identity-health":
            _emit(data.get("health", {}), args)
        else:
            _emit(_identity_view(data, full=args.full, limit=args.limit), args)
        return 0
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
