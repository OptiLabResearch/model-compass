"""Unit tests for alerts, Pareto frontier, CLI calc/routing-table, and extras."""

from __future__ import annotations

import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent.parent.parent
sys.path.insert(0, str(REPO / "scripts"))

from aa.alerts import build_alerts, compute_pareto_frontier, format_markdown  # noqa: E402
from aa.openrouter_source import select_cohort  # noqa: E402
from export_public_extras import build_history_trends, build_summary  # noqa: E402
from model_compass import _build_routing_table, _calc_workload_rows  # noqa: E402


SAMPLE_MODELS = [
    {
        "slug": "cheap-worker",
        "name": "Cheap Worker",
        "creator": "Meta",
        "released": "2026-12-20",
        "is_open_weights": True,
        "deprecated": False,
        "intelligence_index": 38.0,
        "cost_per_intelligence_task_usd": 0.10,
        "benchmarks": {"terminalbench_4_1": 54.0, "frontiercode_2_0": 30.0},
        "pricing": {"input": 0.07, "output": 0.35, "cache_hit": 0.002, "blended_3_1": 0.14},
        "performance": {"median_output_speed_tps": 280},
    },
    {
        "slug": "mid-workhorse",
        "name": "Mid Workhorse",
        "creator": "OpenAI",
        "released": "2026-12-18",
        "is_open_weights": False,
        "deprecated": False,
        "intelligence_index": 51.0,
        "cost_per_intelligence_task_usd": 0.65,
        "benchmarks": {"terminalbench_4_1": 58.1, "frontiercode_2_0": 40.2},
        "pricing": {"input": 2.0, "output": 10.0, "cache_hit": 0.1, "blended_3_1": 4.0},
        "performance": {"median_output_speed_tps": 70},
    },
    {
        "slug": "dominated-expensive",
        "name": "Dominated Expensive",
        "creator": "Other",
        "released": "2026-09-01",
        "is_open_weights": False,
        "deprecated": False,
        "intelligence_index": 45.0,
        "cost_per_intelligence_task_usd": 2.50,
        "benchmarks": {"terminalbench_4_1": 50.0, "frontiercode_2_0": 25.0},
        "pricing": {"input": 5.0, "output": 20.0, "cache_hit": 0.5, "blended_3_1": 8.75},
        "performance": {"median_output_speed_tps": 50},
    },
    {
        "slug": "top-planner",
        "name": "Top Planner",
        "creator": "Google",
        "released": "2026-12-22",
        "is_open_weights": False,
        "deprecated": False,
        "intelligence_index": 55.3,
        "cost_per_intelligence_task_usd": 3.80,
        "benchmarks": {"terminalbench_4_1": 62.1, "frontiercode_2_0": 40.2},
        "pricing": {"input": 1.5, "output": 7.5, "cache_hit": 0.075, "blended_3_1": 3.0},
        "performance": {"median_output_speed_tps": 223},
    },
]


def test_pareto_and_alerts():
    frontier = compute_pareto_frontier(SAMPLE_MODELS, x_key="cost_per_task", y_key="intelligence_index")
    assert [f["slug"] for f in frontier] == ["cheap-worker", "mid-workhorse", "top-planner"]
    delta = {
        "changed": [{
            "slug": "mid-workhorse",
            "changes": {"pricing.input": {"before": 4.0, "after": 2.0}},
        }]
    }
    alerts = build_alerts(
        {"generated_at": "2026-12-26T00:00:00Z", "models": SAMPLE_MODELS},
        delta_data=delta,
        now=datetime(2026, 12, 26, tzinfo=timezone.utc),
    )
    assert alerts["summary"]["price_drop_count"] == 1
    assert alerts["summary"]["recent_release_count"] == 3
    assert "Price Drops" in format_markdown(alerts)


def test_calc_and_routing_table():
    rows = _calc_workload_rows(
        SAMPLE_MODELS,
        input_tokens=50000,
        output_tokens=4000,
        cache_hit_rate=0.8,
        requests_per_month=1000,
        min_tb41=55.0,
    )
    assert rows[0]["slug"] == "top-planner"  # lower input + cache_hit beats mid-workhorse!
    table = _build_routing_table(SAMPLE_MODELS, min_planner_tb41=55.0, min_worker_tb41=45.0)
    assert table["planner"]["slug"] == "top-planner"
    assert table["workhorse"]["slug"] == "mid-workhorse"
    assert table["worker"]["slug"] == "cheap-worker"


def test_openrouter_priority_cohort():
    catalog = [{"id": f"m/{i}"} for i in range(10)] + [{"id": "openai/gpt-oss-120b"}]
    cohort = select_cohort(catalog, limit=3, cursor=5, priority_ids=["openai/gpt-oss-120b"])
    assert cohort[0] == "openai/gpt-oss-120b" and len(cohort) == 3


def test_summary_and_trends():
    summary = build_summary({
        "scraped_at": "2026-12-26T00:00:00Z",
        "intelligence_index_version": "5",
        "models": [{
            "slug": "test-model",
            "name": "Test Model",
            "creator": "Test",
            "composite": {"intelligence_index_v4_1": 50.0, "intelligence_index_version": "5"},
            "cost_per_intelligence_task_usd": {"total": 0.6483},
        }],
    }, limit=10)
    assert summary["count"] == 1 and summary["schema_version"] == "1.0"
    assert summary["models"][0]["cost_per_task"] == 0.6483
    with tempfile.TemporaryDirectory() as tmp:
        d = Path(tmp)
        (d / "2026-12-25.csv").write_text("slug,intelligence,blend_3to1_$/M\nalpha,40.0,1.0\n", encoding="utf-8")
        (d / "2026-12-26.csv").write_text("slug,intelligence,blend_3to1_$/M\nalpha,41.5,0.8\n", encoding="utf-8")
        trends = build_history_trends(d)
        assert trends["dates"] == ["2026-12-25", "2026-12-26"]
        assert trends["series"]["alpha"]["i"] == [40.0, 41.5]


if __name__ == "__main__":
    test_pareto_and_alerts()
    test_calc_and_routing_table()
    test_openrouter_priority_cohort()
    test_summary_and_trends()
    print("All extras tests passed.")
