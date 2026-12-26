"""Unit tests for the aa package pipeline (RSC parser, merge, sanity).

Run:   python3 scripts/aa/tests/test_pipeline.py [--test NAME]

Uses a minimal synthetic RSC flight payload so tests are deterministic and
offline (no network, no API key). Verifies the core guarantees we care about:
structural drift detection, 0..1->0..100 conversion, dedup, NaN/dupe-checking,
and the merge priority.
"""

import json
import os
import sys
import tempfile
import time
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent.parent.parent
if sys.path and Path(sys.path[0]).resolve() == Path(__file__).resolve().parent.parent:
    sys.path.pop(0)  # avoid aa/http.py shadowing stdlib http when run as a script
sys.path.insert(0, str(REPO / "scripts"))

from aa import rsc_source
from aa import schema
from aa import validate
from aa.http import atomic_write_json
try:
    from _runner import run_tests
except ModuleNotFoundError:  # pytest imports this module from the repository root
    from scripts.aa.tests._runner import run_tests


def build_flight(rows, extra_after=""):
    """Wrap a rows array in a minimal Next.js flight-style payload.

    The real RSC payload carries the model table as *literal* JSON on the wire
    (the `"rows":[ ... ]` marker must appear verbatim), so we do the same here.
    """
    return ('<div>...prefix ' + json.dumps({"rows": rows}, separators=(",", ":"))
            + ' suffix ' + extra_after + '</div>')


def make_row(slug="gpt-x", name="GPT-X", ii=50.0, price_in=1.0, is_reasoning=True,
             open_weights=False, context=128000, omni=90.0, host="Acme"):
    """ii/omni are ALREADY on AA's 0..100 scale (verified from live dump);
    benchmarks below are 0..1 fractions converted by the parser to 0..100."""
    return {
        "id": "uuid-" + slug,
        "label": name,
        "hostApiId": slug,
        "host": {"name": host, "slug": host.lower(), "logo": "x.svg"},
        "model": {
            "slug": slug, "name": name, "reasoningModel": is_reasoning,
            "isOpenWeights": open_weights, "intelligenceIndex": ii,
            "omniscience": omni, "omniscienceNonHallucination": 0.8,
            "gpqa": 0.9, "sizeClass": "medium",
            "creator": {"name": host},
        },
        "features": {"contextWindowTokens": context},
        "pricing": {"price1mInputTokens": price_in, "price1mOutputTokens": 4.0},
        "performance": {"medianOutputTokensPerSecond": 150.0,
                        "medianTimeToFirstTokenSeconds": 1.0},
    }


def build_models(rows):
    payload = build_flight([make_row(*r) for r in rows])
    return rows


def test_rsc_extract_normalize_roundtrip():
    # ii/omni are on AA's 0..100 scale; gpqa/omniscience_non_halluc are 0..1.
    rows = [make_row("gpt-a", "A", ii=50.0), make_row("gpt-b", "B", ii=70.0)]
    payload = build_flight(rows)
    out, _ = rsc_source._extract_rows(payload)
    assert out is not None and len(out) == 2
    rec = rsc_source.normalize_row(out[0], {"source": "rsc"})
    assert rec["slug"] == "gpt-a"
    assert rec["intelligence_index"] == 50.0          # already 0..100
    assert rec["omniscience_index"] == 90.0           # already 0..100
    assert rec["benchmarks"]["gpqa"] == 90.0          # 0..1 -> 0..100
    assert rec["benchmarks"]["omniscience_non_halluc"] == 80.0
    assert rec["context_tokens"] == 128000
    assert rec["pricing"]["input"] == 1.0
    assert validate.run_sanity([rec], "rsc", 1).passed


def test_checked_in_rsc_fixture_replays():
    payload = (Path(__file__).parent / "fixtures" / "rsc_minimal.txt").read_text()
    rows, _ = rsc_source._extract_rows(payload)
    assert rows and rows[0]["model"]["slug"] == "fixture-model"
    rec = rsc_source.normalize_row(rows[0], {
        "source": "rsc", "intelligence_index_version": schema.EXPECTED_INDEX_VERSION,
    })
    assert rec["benchmarks"]["gpqa"] == 90.0
    assert rec["intelligence_index_version"] == schema.EXPECTED_INDEX_VERSION


def test_cached_rsc_preserves_acquisition_time():
    from aa.rsc_source import RSCSource
    with tempfile.TemporaryDirectory() as tmp:
        cache = Path(tmp) / "rsc_raw_latest.bin"
        cache.write_text((Path(__file__).parent / "fixtures" / "rsc_minimal.txt").read_text())
        old = time.time() - 86400 * 10
        os.utime(cache, (old, old))
        result = RSCSource(cache_dir=Path(tmp), offline=True).fetch()
        assert result.meta["cached"] is True
        assert result.fetched_at_ts < time.time() - 86400 * 9


def test_drift_detect_missing_rows():
    payload = '<div>no rows here at all' + '</div>'
    assert rsc_source._extract_rows(payload) == (None, None)


def test_drift_detect_not_model_rows():
    # rows present but entries aren't host-model pairs -> not looks_like_row
    rows = [{"foo": 1}]
    payload = build_flight(rows)
    out, _ = rsc_source._extract_rows(payload)
    assert out is not None
    assert not any(rsc_source._looks_like_row(r) for r in out)


def test_duplicate_slug_detection():
    recs = [
        {**schema.model_record_template(), "slug": "dup", "name": "A"},
        {**schema.model_record_template(), "slug": "dup", "name": "B"},
    ]
    rep = validate.run_sanity(recs, "rsc", 1)
    assert any("duplicate" in f for f in rep.failures)


def test_nonfinite_detection():
    rec = schema.model_record_template()
    rec.update({"slug": "x", "name": "X", "intelligence_index": float("nan")})
    rep = validate.run_sanity([rec], "rsc", 0)
    assert any("non-finite" in f for f in rep.failures)


def test_merge_priority_rich_over_thin():
    from aa.orchestrate import merge_records
    from aa.source_base import SourceResult
    rich = SourceResult(source="rsc", parser_version="0", fetched_at="t",
                        fetched_at_ts=0, records=[{
                            **schema.model_record_template(),
                            "slug": "m", "name": "M", "intelligence_index": 60.0,
                            "pricing": {"input": 1.0, "output": 2.0,
                                        "blended_3_1": None, "blended_7_2_1": None,
                                        "blended_1_1": None, "cache_hit": None,
                                        "cache_write": None},
                            "benchmarks": {**schema.model_record_template()["benchmarks"]},
                        }], healthy=True)
    thin = SourceResult(source="official_api", parser_version="0", fetched_at="t",
                        fetched_at_ts=0, records=[{
                            **schema.model_record_template(),
                            "slug": "m", "name": "M", "intelligence_index": None,
                            "pricing": {"input": None, "output": None,
                                        "blended_3_1": 3.5, "blended_7_2_1": None,
                                        "blended_1_1": None, "cache_hit": None,
                                        "cache_write": None},
                            "benchmarks": {**schema.model_record_template()["benchmarks"]},
                        }], healthy=True)
    merged = merge_records([rich, thin])
    assert len(merged) == 1
    m = merged[0]
    assert m["intelligence_index"] == 60.0       # rich wins
    assert m["pricing"]["blended_3_1"] == 3.5    # thin fills rich's gap
    assert m["source"] == "rsc"                  # primary provenance
    assert "official_api" in m["merged"].get("also_from", [])


def test_merge_preserves_provider_variants_for_same_model():
    from aa.orchestrate import merge_records
    from aa.source_base import SourceResult
    a = {**schema.model_record_template(), "slug": "same", "name": "Same",
         "hosts": [{"slug": "provider-a", "name": "A"}]}
    b = {**schema.model_record_template(), "slug": "same", "name": "Same",
         "hosts": [{"slug": "provider-b", "name": "B"}]}
    results = [SourceResult("rsc", "1", "t", 0, [a], healthy=True),
               SourceResult("official_api", "1", "t", 0, [b], healthy=True)]
    merged = merge_records(results)
    assert {h["slug"] for h in merged[0]["hosts"]} == {"provider-a", "provider-b"}


def test_rsc_initial_models_extract_normalize_and_reconcile():
    from aa.orchestrate import merge_records
    from aa.source_base import SourceResult
    payload = '<div>' + json.dumps({
        "initialModels": [{
            "id": "uuid-helium-xhigh",
            "release": {"slug": "gemini-helium", "name": "Gemini Helium"},
            "name": "Gemini Helium (Xhigh)",
            "shortName": "Gemini Helium (xhigh)",
            "suffix": "Xhigh",
            "isReasoning": True,
            "isOpenWeights": False,
            "deprecated": False,
            "priceClass": "high",
            "modelCreatorName": "Google",
            "contextWindowTokens": 1000000,
            "intelligenceIndex": 55.31,
            "omniscience": 46.5,
            "scores": {
                "terminalbench-4-1": 0.6212,
                "frontiercode-2-0": 0.4016,
                "hle-diamond": 0.647,
                "aa-briefcase": 1652.92,
            },
            "intelligenceIndexCostPerTask": 3.7984,
            "intelligenceIndexTimePerTask": 726.1,
            "price1mInputTokens": 1.5,
            "price1mOutputTokens": 7.5,
            "outputSpeed": 223.0,
            "timeToFirstToken": 28.9,
        }],
    }, separators=(",", ":")) + '</div>'
    models, _ = rsc_source._extract_initial_models(payload)
    assert models and len(models) == 1
    rec = rsc_source.normalize_initial_model(models[0], {
        "source": "rsc", "intelligence_index_version": schema.EXPECTED_INDEX_VERSION,
    })
    assert rec["slug"] == "gemini-helium-xhigh"
    assert rec["intelligence_index"] == 55.31
    assert rec["benchmarks"]["terminalbench_4_1"] == 62.12
    assert rec["benchmarks"]["frontiercode_2_0"] == 40.16
    assert rec["benchmarks"]["hle_diamond"] == 64.7
    # Non-fraction Elo score goes to raw_fields, not 0..100 benchmarks
    assert rec["raw_fields"]["score:aa-briefcase"] == 1652.92
    assert rec["cost_per_intelligence_task_usd"] == 3.7984

    # UUID reconciliation onto official_api canonical slug prevents duplicates
    api_rec = {
        **schema.model_record_template(),
        "slug": "gemini-helium", "orig_id": "uuid-helium-xhigh",
        "name": "Gemini Helium (Xhigh)", "released": "2026-12-18",
        "intelligence_index": 55,
    }
    merged = merge_records([
        SourceResult("rsc", "0.3.0", "t", 100, [rec], healthy=True),
        SourceResult("official_api", "0.1.0", "t", 100, [api_rec], healthy=True),
    ])
    assert len(merged) == 1
    assert merged[0]["slug"] == "gemini-helium"
    assert merged[0]["intelligence_index"] == 55.31
    assert merged[0]["released"] == "2026-12-18"
    assert merged[0]["benchmarks"]["terminalbench_4_1"] == 62.12


if __name__ == "__main__":
    run_tests(globals(), "All pipeline tests passed.")
