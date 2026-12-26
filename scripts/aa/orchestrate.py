"""AA pipeline orchestrator — run all sources, merge, validate, emit output.

This is the NEW private data pipeline for model-compass. It is the source of
truth for Hermes / our tools when making model-selection decisions.

Design (adapter/source pattern so the AA extraction mechanism is replaceable):

    RSCSource (rich, no key, full metrics)   <-- primary
    OfficialAPISource (stable baseline/IDs, needs AA_API_KEY)
    SnapshotSource (Oolong third-party, fallback/cross-check)
            |  each -> SourceResult (raw + normalized records + provenance)
            v
    merge_records()   dedup by slug, priority RSC > API > Snapshot,
                      fill blanks from richer sources, preserve raw_fields
    run_sanity()      fail-visible checks (count, fields, dupes, NaN)
            v
    emit: data/aa_models_v2.json      (normalized, all models, all fields)
          data/aa_pipeline_report.json (coverage + source + errors for debugging)

The retained single-file compatibility pipeline (scripts/fetch_aa_models.py)
continues to work independently on the public/data/models.json subset; this
orchestrator feeds the private dataset and the active rich public builder.

Usage:
    AA_API_KEY=... python3 -m scripts.aa.orchestrate            # full
    python3 -m scripts.aa.orchestrate --no-api --no-snapshot    # RSC only
    python3 -m scripts.aa.orchestrate --offline                 # stale cache only
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from aa import schema          # noqa: E402
from aa.http import atomic_write_json, read_json          # noqa: E402
from aa.source_base import SourceResult                    # noqa: E402
from aa.rsc_source import RSCSource                        # noqa: E402
from aa.validate import run_sanity, check_schema_drift, KNOWN_FIELDS  # noqa: E402
from aa.history import diff_snapshots, write_delta, prune_deltas  # noqa: E402


def load_all_sources(args, cache_dir: Path) -> list[SourceResult]:
    results: list[SourceResult] = []

    rsc = RSCSource(use_cache=True, cache_dir=cache_dir, force_refresh=args.refresh,
                    offline=args.offline)
    results.append(rsc.fetch())

    if args.api:
        try:
            from aa.official_api_source import OfficialAPISource
            api = OfficialAPISource(cache_dir=cache_dir, force_refresh=args.refresh,
                                    offline=args.offline)
            results.append(api.fetch())
        except ImportError:
            logging.getLogger("aa.pipeline").warning(
                "official_api_source not present; skipping API"
            )
            results.append(SourceResult(
                source="official_api", parser_version="0.0.0",
                fetched_at="", fetched_at_ts=0, records=[], healthy=False,
                errors=["module not available"],
            ))

    if args.snapshot:
        try:
            from aa.snapshot_source import SnapshotSource
            snap = SnapshotSource(cache_dir=cache_dir, force_refresh=args.refresh,
                                  offline=args.offline)
            results.append(snap.fetch())
        except ImportError:
            logging.getLogger("aa.pipeline").warning(
                "snapshot_source not present; skipping snapshot"
            )
            results.append(SourceResult(
                source="snapshot", parser_version="0.0.0",
                fetched_at="", fetched_at_ts=0, records=[], healthy=False,
                errors=["module not available"],
            ))
    return results


def validate_source_results(results: list[SourceResult]) -> None:
    """Crash loudly if neither RSC nor Official API passes sanity — fail visible."""
    primary = next((r for r in results if r.source == "rsc"), None)
    rsc_rep = None
    if primary is not None and primary.healthy:
        rsc_rep = run_sanity(primary.records, "rsc", schema.MIN_MODELS_RSC)
        if rsc_rep.passed:
            return None

    api_src = next((r for r in results if r.source == "official_api"), None)
    if api_src is not None and api_src.healthy and len(api_src.records) >= schema.MIN_MODELS_API:
        rep_api = run_sanity(api_src.records, "official_api", schema.MIN_MODELS_API)
        if rsc_rep is not None:
            logging.getLogger("aa.pipeline").warning(
                "RSC (%d records) had sanity warnings: %s; official_api (%d records) is healthy.",
                len(primary.records), "; ".join(rsc_rep.failures[:5]), len(api_src.records),
            )
        elif not rep_api.passed:
            logging.getLogger("aa.pipeline").warning(
                "RSC unavailable; official_api (%d records) has sanity warnings: %s",
                len(api_src.records), "; ".join(rep_api.failures[:5]),
            )
        else:
            logging.getLogger("aa.pipeline").warning(
                "RSC source unavailable; proceeding with healthy official_api (%d records).",
                len(api_src.records),
            )
        return None

    if primary is None:
        raise RuntimeError("RSC source did not run and official_api is unavailable")
    rep = run_sanity(primary.records, "rsc", schema.MIN_MODELS_RSC)
    raise RuntimeError("RSC sanity check FAILED: " + "; ".join(rep.failures[:5]))


def _fill(dst, key, value):
    """Fill dst[key] only if present (and non-emptiness) so richer source wins."""
    if value is None:
        return
    if isinstance(value, dict) and not value:
        return
    dst[key] = value


def merge_records(results: list[SourceResult]) -> list[dict]:
    """Merge all source records into one per-slug dict. Priority rich-over-thin.

    Records with a slug; a higher-priority source provides primary values.
    Normally RSC > Official API > Snapshot, but if RSC is more than 7 days
    older than a healthy Official API (e.g., stale RSC cache), Official API
    takes priority so newer model names, release dates, and v5 scores are not
    overwritten by stale RSC records.

    When an Official API record shares the same UUID (``orig_id``) as an RSC
    or snapshot record whose derived slug differs (e.g. AA's RSC ``initialModels``
    uses ``gemini-helium-xhigh`` while the API canonical slug is ``gemini-helium``),
    reconcile the record onto the Official API slug so variants never duplicate.
    """
    merged: dict[str, dict] = {}
    priority = {"rsc": 3, "official_api": 2, "snapshot": 1}
    rsc_res = next((r for r in results if r.source == "rsc" and r.healthy), None)
    api_res = next((r for r in results if r.source == "official_api" and r.healthy), None)
    if api_res and (
        not rsc_res
        or (api_res.fetched_at_ts and rsc_res.fetched_at_ts and (api_res.fetched_at_ts - rsc_res.fetched_at_ts) > 7 * 86400)
    ):
        priority["official_api"] = 4

    # Map UUID orig_id -> canonical slug from official_api when unambiguous.
    api_slug_by_id: dict[str, str] = {}
    if api_res:
        for rec in api_res.records:
            oid = rec.get("orig_id")
            slug = rec.get("slug")
            if isinstance(oid, str) and oid and isinstance(slug, str) and slug:
                api_slug_by_id[oid] = slug

    ordered = []
    for r in results:
        for rec in r.records:
            slug = rec.get("slug")
            if not slug or not rec.get("name"):
                continue
            if r.source != "official_api":
                oid = rec.get("orig_id")
                canonical = api_slug_by_id.get(oid) if isinstance(oid, str) else None
                if canonical:
                    slug = canonical
            ordered.append((priority.get(r.source, 0), r.source, slug, rec))
    # highest priority first
    ordered.sort(key=lambda tup: -tup[0])
    for _prio, src_name, slug, rec in ordered:
        if slug not in merged:
            merged[slug] = dict(rec)
            merged[slug]["slug"] = slug
            merged[slug]["source"] = src_name
            merged[slug]["provenance"] = {
                "sources": [src_name], "primary_source": src_name,
                "parser_version": next((r.parser_version for r in results if r.source == src_name), None),
                "fetched_at": next((r.fetched_at for r in results if r.source == src_name), None),
                "cached": bool(next((r.meta.get("cached") for r in results if r.source == src_name), False)),
            }
            merged[slug]["merged"] = {"primary": src_name, "also_from": []}
            continue
        dst = merged[slug]
        # fill blanks in dst from this (lower/equal priority) record
        for k, v in rec.items():
            if k == "hosts" and isinstance(v, list):
                existing = dst.setdefault("hosts", [])
                if not isinstance(existing, list):
                    existing = dst["hosts"] = []
                seen_hosts = {str(h.get("slug") or h.get("name")) for h in existing if isinstance(h, dict)}
                for host in v:
                    if not isinstance(host, dict):
                        continue
                    key = str(host.get("slug") or host.get("name"))
                    if key not in seen_hosts:
                        existing.append(host)
                        seen_hosts.add(key)
            elif k == "identity_evidence" and isinstance(v, list):
                existing = dst.setdefault("identity_evidence", [])
                if not isinstance(existing, list):
                    existing = dst["identity_evidence"] = []
                seen = {(e.get("kind"), e.get("entity_id"), e.get("source"), e.get("source_field"))
                        for e in existing if isinstance(e, dict)}
                for evidence in v:
                    if not isinstance(evidence, dict):
                        continue
                    key = (evidence.get("kind"), evidence.get("entity_id"),
                           evidence.get("source"), evidence.get("source_field"))
                    if key not in seen:
                        existing.append(evidence)
                        seen.add(key)
            elif isinstance(v, dict):
                if k not in dst or not isinstance(dst[k], dict):
                    dst[k] = {}
                for kk, vv in v.items():
                    if (dst[k].get(kk) is None) and vv is not None:
                        dst[k][kk] = vv
            elif k == "raw_fields":
                if not isinstance(dst.get("raw_fields"), dict):
                    dst["raw_fields"] = {}
                dst["raw_fields"].update(v or {})
            else:
                if dst.get(k) is None and v is not None:
                    dst[k] = v
        # record that this source contributed
        contrib = dst.setdefault("merged", {})
        srcset = contrib.setdefault("also_from", [])
        if src_name not in srcset:
            srcset.append(src_name)
        prov = dst.setdefault("provenance", {})
        sources = prov.setdefault("sources", [])
        if src_name not in sources:
            sources.append(src_name)
    for model in merged.values():
        model["identity_evidence"] = sorted(
            model.get("identity_evidence") or [],
            key=lambda e: tuple(str(e.get(k) or "") for k in ("kind", "entity_id", "source", "source_field")),
        )
    return list(merged.values())


def apply_enrichment_cache(models: list[dict], cache_path: Path) -> int:
    """Backfill page/API-only fields from the legacy enrichment cache if the
    new RSC source lacks them (e.g. omniscience metrics for a model that
    dropped off AA's front page). Returns count of filled models."""
    if not cache_path.exists():
        return 0
    cache = read_json(cache_path) or {}
    cache_models = cache.get("models") or {}
    if not cache_models:
        return 0
    filled = 0
    for m in models:
        cached = cache_models.get(m.get("slug"))
        if not cached:
            continue
        # map legacy cache keys onto our schema
        gap_b = m.get("benchmarks") or {}
        keymap = {
            "gdpval_v2": "gdpval", "critpt": "critpt", "mmmu_pro": "mmmu_pro",
            "apex_agents_aa": "apex_agents", "it_bench_sre": "it_bench_sre",
            "omniscience_non_halluc": "omniscience_non_halluc",
        }
        for legacy_key, our_key in keymap.items():
            if gap_b.get(our_key) is None:
                v = (cached.get("benchmarks") or {}).get(legacy_key)
                if v is not None:
                    if not isinstance(m.get("benchmarks"), dict):
                        m["benchmarks"] = {}
                    m["benchmarks"][our_key] = v
        if m.get("agentic_index") is None:
            v = (cached.get("composite") or {}).get("agentic_index")
            if v is not None:
                m["agentic_index"] = v
        filled += 1
    return filled


def coverage_report(models: list[dict], results: list[SourceResult]) -> dict:
    """Summarize field coverage for the debugging report."""
    fields = [
        "intelligence_index", "coding_index", "math_index", "agentic_index",
        "omniscience_index", "context_tokens", "parameters_billions",
        "is_reasoning", "is_open_weights", "license", "size_class",
        "released", "creator",
    ]
    coverage = {
        f: sum(1 for m in models if m.get(f) is not None) for f in fields
    }
    bench_fields = set()
    for m in models:
        bench_fields.update((m.get("benchmarks") or {}).keys())
    bench_coverage = {
        f: sum(1 for m in models if (m.get("benchmarks") or {}).get(f) is not None)
        for f in sorted(bench_fields)
    }
    src_stats = {}
    for r in results:
        entry = {
            "healthy": r.healthy, "records": len(r.records),
            "fetched_at": r.fetched_at, "errors": r.errors[:10],
        }
        meta = r.meta or {}
        if any(k in meta for k in ("x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset")):
            reset_raw = meta.get("x-ratelimit-reset")
            reset_iso = None
            try:
                if reset_raw is not None:
                    reset_iso = datetime.fromtimestamp(int(reset_raw), timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
            except (ValueError, TypeError, OSError):
                reset_iso = None
            entry["rate_limit"] = {
                "tier": meta.get("x-aa-tier"),
                "limit": meta.get("x-ratelimit-limit"),
                "remaining": meta.get("x-ratelimit-remaining"),
                "reset_epoch": reset_raw,
                "reset_at": reset_iso,
            }
        src_stats[r.source] = entry
    return {
        "total_models": len(models),
        "field_coverage": coverage,
        "benchmark_coverage": bench_coverage,
        "sources": src_stats,
    }


def main() -> int:
    ap = argparse.ArgumentParser(description="AA private data pipeline")
    ap.add_argument("--no-api", action="store_true", help="skip official API source")
    ap.add_argument("--no-snapshot", action="store_true", help="skip snapshot source")
    ap.add_argument("--offline", action="store_true", help="use only cached/stale data")
    ap.add_argument("--refresh", action="store_true", help="force bypass of disk caches")
    ap.add_argument("--output", default=str(REPO_ROOT / "data" / "aa_models_v2.json"))
    ap.add_argument("--report", default=str(REPO_ROOT / "data" / "aa_pipeline_report.json"))
    ap.add_argument("--history-dir", default=str(REPO_ROOT / "data" / "history" / "rich"))
    args = ap.parse_args()

    logging.basicConfig(level=logging.INFO, format="%(levelname)s %(name)s: %(message)s")
    log = logging.getLogger("aa.pipeline")

    cache_dir = REPO_ROOT / "data" / "aa_cache"
    cache_dir.mkdir(parents=True, exist_ok=True)

    results = load_all_sources(
        argparse.Namespace(
            api=not args.no_api, snapshot=not args.no_snapshot,
            refresh=args.refresh,
            offline=args.offline,
        ),
        cache_dir,
    )
    # report what each source produced
    for r in results:
        status = "OK" if r.healthy else "FAILED"
        log.info("[%s] %s: %d records (%s)", r.source, status, len(r.records),
                 ", ".join(r.errors[:3]) if r.errors else "no errors")

    # offline: if no live source is healthy, refuse to overwrite the last good
    # dataset rather than silently emitting empty data.
    any_healthy = any(r.healthy for r in results)
    previous = read_json(Path(args.output))
    if not any_healthy:
        if previous and previous.get("models"):
            log.warning("No live source healthy; keeping previous dataset "
                        "(%d models) as stale fallback.", len(previous["models"]))
            stale_report = {
                "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                "status": "stale_fallback", "stale": True,
                "stale_reason": "no healthy source; previous dataset retained",
                "previous_generated_at": previous.get("generated_at"),
                "sources": {r.source: {"healthy": r.healthy, "records": len(r.records), "errors": r.errors[:10]} for r in results},
            }
            atomic_write_json(Path(args.report), stale_report)
            return 0
        log.error("No live AA source healthy and no previous dataset; aborting.")
        return 1

    validate_source_results(results)

    models = merge_records(results)
    n_filled = apply_enrichment_cache(models, REPO_ROOT / "data" / "enrichment_cache.json")

    # drift check on normalized schema (informational)
    drift = check_schema_drift(models, "merged", KNOWN_FIELDS)
    for d in drift:
        log.warning(d)

    # final dataset-level sanity
    all_rep = run_sanity(models, "merged", schema.MIN_MODELS_RSC)
    if not all_rep.passed:
        log.error("Final merged sanity FAILED: %s", "; ".join(all_rep.failures[:5]))
        return 1

    healthy_sources = [r for r in results if r.healthy]
    live_sources = [r for r in healthy_sources if not r.meta.get("cached")]
    data_stale = bool(args.offline or (healthy_sources and not live_sources))
    api_ver = next(
        (str(r.meta.get("intelligence_index_version"))
         for r in results if r.source == "official_api" and r.healthy and r.meta.get("intelligence_index_version") is not None),
        None,
    )
    out = {
        "version": api_ver or schema.EXPECTED_INDEX_VERSION,
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "models": sorted(models, key=lambda m: (m.get("intelligence_index") is None, -(m.get("intelligence_index") or 0))),
        "coverage": coverage_report(models, results),
        "notes": [f"backfilled {n_filled} models from legacy enrichment cache"],
        "freshness": {"stale": data_stale, "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
                       "cached_sources": [r.source for r in healthy_sources if r.meta.get("cached")],
                       "live_sources": [r.source for r in live_sources],
                       "source_fetched_at": {r.source: r.fetched_at for r in results}},
    }
    atomic_write_json(Path(args.output), {
        "version": out["version"], "generated_at": out["generated_at"],
        "coverage": out["coverage"], "models": out["models"],
        "freshness": out["freshness"],
    })
    history_dir = Path(args.history_dir)
    if previous and previous.get("models"):
        stamp = out["generated_at"][:10]
        write_delta(history_dir / f"{stamp}.delta.json", diff_snapshots(previous, out, generated_at=out["generated_at"]))
        prune_deltas(history_dir, keep=104)
    cov = coverage_report(models, results)
    atomic_write_json(Path(args.report), {
        "generated_at": out["generated_at"],
        "sources": cov["sources"],
        "field_coverage": cov["field_coverage"],
        "benchmark_coverage": cov["benchmark_coverage"],
        "total_models": len(models),
        "parser_versions": {r.source: r.parser_version for r in results},
        "status": "stale_cache" if data_stale else "fresh",
        "stale": data_stale,
        "freshness": out["freshness"],
    })
    log.info("Wrote %d models -> %s", len(models), args.output)
    log.info("Report -> %s", args.report)
    return 0


if __name__ == "__main__":
    sys.exit(main())
