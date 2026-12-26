"""RSC source adapter — extract full AA model dataset from the site's public
Next.js React Server Components payload, with NO API key required.

Why RSC? AA's public leaderboard page ships the complete dataset (host-model
pairs) in a single `text/x-component` ~2.5 MB response. It carries the richest
metric set: all composite indices, per-benchmark scores (omniscience, GDPval,
CritPt, MMMU-Pro, terminalbench...), median AND percentile performance,
cost-per-task, full pricing blends, context window, modalities flag, and
provider/host metadata. This is strictly more than the Free API exposes (which
drops blending, percentiles, many benchmarks, and metadata).

Structure (verified 2026-08-21): the payload is a Next.js flight stream whose
model table appears as ``{rows:[ {id, label, hostApiId, footnotes, host:{...},
model:{...}, features:{contextWindowTokens,...}, pricing:{...},
performance:{...}}, ...]}``. The wrapper key that carried this historically
(``hostsModels``) is GONE, and keys are camelCase (not the reference parser's
snake_case). Rather than hardcode a single key, we search for the ``rows``
array and validate that entries look like host-model pairs; MALFORMED PARSING IS
A HARD FAILURE (see the `search` strategy), not a silent empty dataset.

Responsible crawling: the endpoint is a public cache (x-vercel-cache: HIT). We
fetch at most once per run, cache the raw bytes to disk, and never hammer it.
"""

from __future__ import annotations

import json
import logging
import re
import time
from datetime import datetime, timezone
from pathlib import Path

from . import schema
from .http import atomic_write_json, fetch_bytes, read_json, FetchResult
from .source_base import RSC_PARSER_VERSION, SourceResult

log = logging.getLogger("aa.pipeline")

# Modern AA RSC endpoints (verified 2026-12): plain `rsc: 1` header returns
# the full `text/x-component` flight stream without a brittle `_rsc` token.
MODELS_RSC_URL = "https://artificialanalysis.ai/leaderboards/models"
PROVIDERS_RSC_URL = "https://artificialanalysis.ai/leaderboards/providers"

MODERN_RSC_HEADERS = {
    "rsc": "1",
    "accept": "*/*",
}

# Legacy _rsc query-token URLs kept as fallback if AA reverts the contract.
RSC_URLS = [
    "https://artificialanalysis.ai/leaderboards/providers?_rsc=hgvan",
    "https://artificialanalysis.ai/leaderboards/providers?_rsc=xv7gf",
    "https://artificialanalysis.ai/leaderboards/providers?_rsc=abc12",
]

RSC_HEADERS = {
    "rsc": "1",
    "next-router-prefetch": "1",
    "next-router-state-tree": (
        '[["","pages",["leaderboards",["models",["__PAGE__",{},'
        '"/leaderboards/models","refresh"]]]],null,null,true]'
    ),
    "next-url": "/leaderboards/models",
    "accept": "*/*",
}

# The leaderboard page URL used only to discover the current _rsc token.
PROVIDERS_PAGE = "https://artificialanalysis.ai/leaderboards/providers"
MAX_ROWS = 4000

# Mapping from AA v5 RSC `scores` kebab-case keys (0..1 fractions) to schema
# benchmark keys (0..100). Non-fraction scores (Elo/raw) are preserved in
# `raw_fields["score:<key>"]` instead so benchmark 0..100 invariants hold.
SCORE_FRACTION_MAP = {
    "gpqa-diamond": ("gpqa", "gpqa_diamond"),
    "humanitys-last-exam": ("hle",),
    "hle-diamond": ("hle_diamond",),
    "scicode": ("scicode",),
    "ifbench": ("ifbench",),
    "artificial-analysis-long-context-reasoning": ("lcr",),
    "tau2-bench": ("tau2",),
    "tau3-banking": ("tau_banking",),
    "terminalbench-hard": ("terminalbench_hard",),
    "terminalbench-2-1": ("terminalbench_v21",),
    "terminalbench-4-0": ("terminalbench_4_0",),
    "terminalbench-4-1": ("terminalbench_4_1",),
    "terminal-bench-science": ("terminal_bench_science",),
    "frontiercode": ("frontiercode",),
    "frontiercode-2-0": ("frontiercode_2_0",),
    "livecodebench": ("livecodebench",),
    "aime-2025": ("aime25",),
    "critpt": ("critpt",),
    "critpt-v2-hard": ("critpt_v2_hard",),
    "frontierphysics": ("frontierphysics",),
    "mmmu-pro": ("mmmu_pro",),
    "apex-agents-aa": ("apex_agents",),
    "itbench-aa": ("it_bench_sre",),
    "gdp-pdf": ("gdp_pdf",),
    "automationbench-aa": ("automationbench_aa",),
    "aa-inboxbench": ("aa_inboxbench",),
    "aa-calendarbench": ("aa_calendarbench",),
    "aa-analyst-agent": ("aa_analyst_agent",),
    "atlas-finance-aa": ("atlas_finance_aa",),
    "harvey-lab-aa": ("harvey_lab_aa",),
    "healthbench": ("healthbench",),
    "healthbench-professional": ("healthbench_professional",),
    "enterprise-ops-gym-aa": ("enterprise_ops_gym_aa",),
    "vials-aa": ("vials_aa",),
    "mlcr-aa": ("mlcr_aa",),
    "mka": ("mka",),
    "omniscience-accuracy": ("omniscience_accuracy",),
    "omniscience-non-hallucination": ("omniscience_non_halluc",),
}

# camelCase -> normalized schema field helpers. The RSC payload stores many
# values as 0..1 fractions; schema stores 0..100. We convert.
def _pct(v):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return round(v * 100.0, 2)
    return None


def _num(v, digits=2):
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return round(v, digits)
    return None


def _perf(v, digits=2):
    """0-means-not-measured handling (AA uses 0 for unmeasured speed/latency)."""
    if isinstance(v, (int, float)) and not isinstance(v, bool) and v > 0:
        return round(v, digits)
    return None


def _b(v):
    return bool(v) if v is not None else None


def _extract_rows(payload_text: str):
    """Locate and json-parse the ``rows:[...]`` array in the flight payload.

    Returns (rows_list, end_index) or (None, None) if absent. We walk the text
    for the LAST occurrence of ``"rows":[`` and bracket-match its array so we
    are robust to other ``rows`` keys occurring earlier in unrelated markup.
    """
    marker = '"rows":['
    last = payload_text.rfind(marker)
    if last < 0:
        return None, None
    start = payload_text.index("[", last)
    depth = 0
    in_str = False
    esc = False
    for i in range(start, len(payload_text)):
        c = payload_text[i]
        if esc:
            esc = False
        elif c == "\\":
            esc = True
        elif c == '"':
            in_str = not in_str
        elif not in_str:
            if c == "[":
                depth += 1
            elif c == "]":
                depth -= 1
                if depth == 0:
                    end = i
                    text = payload_text[start:end + 1]
                    try:
                        return json.loads(text), end
                    except json.JSONDecodeError as e:
                        log.error("RSC rows JSON parse failed at byte %s", e.pos)
                        return None, None
    return None, None


def _looks_like_row(entry) -> bool:
    """A row entry must reference a model and its host in the expected shape."""
    return (
        isinstance(entry, dict)
        and isinstance(entry.get("model"), dict)
        and isinstance(entry.get("host"), dict)
        and entry["model"].get("slug")
    )


def _extract_array(payload_text: str, key: str):
    """Locate and json-parse the array for *any* ``"<key>":[`` occurrence,
    scanning from the end and returning the first one that parses as a list
    of dicts. Returns (list, end_index) or (None, None)."""
    search_from = len(payload_text)
    while True:
        last = payload_text.rfind(f'"{key}":[', 0, search_from)
        if last < 0:
            return None, None
        start = payload_text.index("[", last)
        depth = 0
        in_str = False
        esc = False
        end = -1
        for i in range(start, len(payload_text)):
            c = payload_text[i]
            if esc:
                esc = False
            elif c == "\\":
                esc = True
            elif c == '"':
                in_str = not in_str
            elif not in_str:
                if c == "[":
                    depth += 1
                elif c == "]":
                    depth -= 1
                    if depth == 0:
                        end = i
                        break
        if end < 0:
            return None, None
        text = payload_text[start:end + 1]
        try:
            arr = json.loads(text)
        except json.JSONDecodeError:
            search_from = last  # try an earlier occurrence
            continue
        # only accept arrays that look like the RSC models metadata table
        if isinstance(arr, list) and arr and all(isinstance(x, dict) for x in arr):
            return arr, end
        search_from = last


def _slugify_part(value: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")


def _extract_initial_models(payload_text: str):
    """Extract the modern AA ``initialModels`` array (verified 2026-12)."""
    arr, end = _extract_array(payload_text, "initialModels")
    if arr and any(_looks_like_initial_model(e) for e in arr[:50]):
        return arr, end
    return None, None


def _extract_initial_rows(payload_text: str):
    """Extract the modern AA ``initialRows`` host-model array (verified 2026-12)."""
    arr, end = _extract_array(payload_text, "initialRows")
    if arr and any(isinstance(e, dict) and isinstance(e.get("host"), dict) for e in arr[:50]):
        return arr, end
    return None, None


def _looks_like_initial_model(entry) -> bool:
    return (
        isinstance(entry, dict)
        and isinstance(entry.get("name"), str)
        and bool(entry.get("name").strip())
        and (isinstance(entry.get("release"), dict) and bool(entry["release"].get("slug")))
    )


def _apply_scores(rec: dict, scores: object) -> None:
    """Map AA v5 `scores` dict into `benchmarks` (0..100) and `raw_fields`."""
    if not isinstance(scores, dict):
        return
    b = rec["benchmarks"]
    rf = rec.setdefault("raw_fields", {})
    for key, val in scores.items():
        if val is None or isinstance(val, bool) or not isinstance(val, (int, float)):
            continue
        targets = SCORE_FRACTION_MAP.get(key)
        if targets and -0.01 <= val <= 1.05:
            pct = max(0.0, min(100.0, _pct(val)))
            for target in targets:
                if b.get(target) is None:
                    b[target] = pct
        else:
            rf[f"score:{key}"] = round(val, 4)


def normalize_initial_model(entry: dict, source_meta: dict,
                            provider_rows: list[dict] | None = None,
                            used_slugs: set[str] | None = None) -> dict:
    """Map one modern AA ``initialModels`` entry onto the common schema."""
    rec = schema.model_record_template()
    release = entry.get("release") or {}
    rel_slug = str(release.get("slug") or "").strip().lower()
    suffix = str(entry.get("suffix") or "").strip()
    derived_slug = rel_slug
    if rel_slug and suffix:
        sfx = _slugify_part(suffix)
        if sfx and not rel_slug.endswith(f"-{sfx}"):
            derived_slug = f"{rel_slug}-{sfx}"
    if not derived_slug:
        derived_slug = _slugify_part(str(entry.get("name") or entry.get("id") or ""))
    if used_slugs is not None and derived_slug in used_slugs:
        short_id = _slugify_part(str(entry.get("id") or ""))[:8]
        derived_slug = f"{derived_slug}-{short_id}" if short_id else derived_slug
    if used_slugs is not None and derived_slug:
        used_slugs.add(derived_slug)

    rec["slug"] = derived_slug or None
    rec["orig_id"] = entry.get("id")
    rec["orig_slug"] = rel_slug or derived_slug
    rec["source"] = source_meta.get("source")
    rec["name"] = (entry.get("name") or entry.get("shortName") or derived_slug) or None
    rec["short_name"] = entry.get("shortName") or entry.get("name")
    rec["creator"] = entry.get("modelCreatorName")
    rec["creator_slug"] = _slugify_part(entry["modelCreatorName"]) if isinstance(entry.get("modelCreatorName"), str) else None
    rec["is_reasoning"] = _b(entry.get("isReasoning"))
    rec["deprecated"] = _b(entry.get("deprecated"))
    rec["is_open_weights"] = _b(entry.get("isOpenWeights"))
    rec["size_class"] = entry.get("priceClass")
    rec["parameters_billions"] = _num(entry.get("parameters"))
    rec["context_tokens"] = entry.get("contextWindowTokens")

    rec["intelligence_index"] = _num(entry.get("intelligenceIndex"), 2)
    rec["intelligence_index_version"] = source_meta.get("intelligence_index_version")
    rec["omniscience_index"] = _num(entry.get("omniscience"), 1)
    if entry.get("omniscience") is not None:
        rec["benchmarks"]["omniscience"] = _num(entry.get("omniscience"), 2)

    _apply_scores(rec, entry.get("scores"))

    p = rec["pricing"]
    p["input"] = _num(entry.get("price1mInputTokens"), 4)
    p["output"] = _num(entry.get("price1mOutputTokens"), 4)
    p["cache_hit"] = _num(entry.get("cacheHitPrice"), 4)
    p["cache_write"] = _num(entry.get("cacheWritePrice"), 4)
    rec["cost_per_intelligence_task_usd"] = _num(entry.get("intelligenceIndexCostPerTask"), 4)
    rec["time_per_task_seconds"] = _num(entry.get("intelligenceIndexTimePerTask"), 1)

    rec["performance"]["median_output_speed_tps"] = _perf(entry.get("outputSpeed"))
    rec["performance"]["median_ttft_seconds"] = _perf(entry.get("timeToFirstToken"))
    rec["performance"]["median_ttfa_seconds"] = _perf(entry.get("timeToFirstAnswerToken"))

    if provider_rows:
        hosts = []
        seen_hosts: set[str] = set()
        for prow in provider_rows:
            host = prow.get("host") or {}
            if not isinstance(host, dict):
                continue
            hslug = str(host.get("slug") or host.get("name") or "")
            if hslug and hslug not in seen_hosts:
                hosts.append({
                    "name": host.get("name"),
                    "slug": host.get("slug"),
                    "logo": host.get("logo"),
                })
                seen_hosts.add(hslug)
            pm = prow.get("model") or {}
            if rec["size_class"] is None and isinstance(pm, dict) and pm.get("sizeClass"):
                rec["size_class"] = pm.get("sizeClass")
            pf = prow.get("features") or {}
            if rec["context_tokens"] is None and isinstance(pf, dict) and pf.get("contextWindowTokens"):
                rec["context_tokens"] = pf.get("contextWindowTokens")
            pp = prow.get("performance") or {}
            if isinstance(pp, dict) and isinstance(pp.get("endpointErrorRate"), (int, float)):
                rec.setdefault("raw_fields", {}).setdefault("host_error_rates", {})[hslug or "unknown"] = round(pp["endpointErrorRate"], 4)
        rec["hosts"] = hosts

    if suffix:
        rec.setdefault("raw_fields", {})["model:suffix"] = suffix
    if rel_slug:
        rec.setdefault("raw_fields", {})["model:release_slug"] = rel_slug
    return rec


def _extract_models_meta(payload_text: str) -> dict:
    """Return {slug: entry} for the RSC ``models`` metadata table, which carries
    releaseDate / creator / isReasoning / deprecated / effort that the ``rows``
    table omits. Best-effort: {} if not found."""
    arr, _ = _extract_array(payload_text, "models")
    if not arr:
        return {}
    out = {}
    for entry in arr:
        slug = (entry or {}).get("slug")
        if slug:
            out[slug] = entry
    return out


def normalize_row(row: dict, source_meta: dict) -> dict:
    """Map one RSC row (host+model+pricing+performance) onto the schema."""
    rec = schema.model_record_template()
    model = row.get("model") or {}
    feat = row.get("features") or {}
    perf = row.get("performance") or {}
    price = row.get("pricing") or {}
    host = row.get("host") or {}
    # malformed sub-objects (some rows carry strings/None here) -> coerce
    if not isinstance(model, dict): model = {}
    if not isinstance(feat, dict): feat = {}
    if not isinstance(perf, dict): perf = {}
    if not isinstance(price, dict): price = {}
    if not isinstance(host, dict): host = {}

    slug = str(model.get("slug") or row.get("hostApiId") or "").strip().lower()
    rec["slug"] = slug or None
    rec["orig_id"] = row.get("id")
    rec["orig_slug"] = model.get("slug") or row.get("hostApiId")
    rec["source"] = source_meta.get("source")
    rec["name"] = (model.get("name") or row.get("label") or slug) or None
    rec["short_name"] = row.get("label") or model.get("name")
    creator = model.get("creator") or {}
    rec["creator"] = creator.get("name") or host.get("name")
    rec["creator_slug"] = creator.get("slug") if isinstance(creator, dict) else None
    rec["released"] = model.get("releaseDate") or model.get("release_date")
    rec["knowledge_cutoff"] = model.get("knowledgeCutoffDate")
    rec["is_reasoning"] = _b(model.get("reasoningModel"))
    rec["deprecated"] = _b(model.get("deprecated"))
    rec["is_open_weights"] = _b(model.get("isOpenWeights"))
    rec["license"] = model.get("licenseName")
    rec["commercial_allowed"] = model.get("commercialAllowed")
    rec["size_class"] = model.get("sizeClass") or price.get("priceClass")
    rec["parameters_billions"] = _num(model.get("parameters"))
    rec["active_params_billions"] = _num(model.get("inferenceParametersActiveBillions"))
    rec["context_tokens"] = feat.get("contextWindowTokens") or model.get("contextWindowTokens")

    rec["input_modalities"] = {
        "text": _b(mk.get("text")),
        "image": _b(mk.get("image")),
        "audio": _b(mk.get("speech")),
        "video": _b(mk.get("video")),
    } if (mk := model.get("inputModality")) else None
    rec["output_modalities"] = {
        "text": _b(mk.get("text")),
        "image": _b(mk.get("image")),
        "audio": _b(mk.get("speech")),
        "video": _b(mk.get("video")),
    } if (mk := model.get("outputModality")) else None

    # composite indices
    rec["intelligence_index"] = _num(model.get("intelligenceIndex"), 2)
    rec["intelligence_index_estimated"] = _b(model.get("intelligenceIndexIsEstimated"))
    rec["intelligence_index_version"] = source_meta.get("intelligence_index_version")
    rec["coding_index"] = _num(model.get("codingIndex"), 2)
    rec["math_index"] = _num(model.get("mathIndex"), 2)
    rec["agentic_index"] = _num(model.get("agenticIndex"), 2)
    rec["omniscience_index"] = _num(model.get("omniscience"), 1)

    b = rec["benchmarks"]
    b["gpqa"] = _pct(model.get("gpqa") or model.get("gpqaDiamond"))
    b["hle"] = _pct(model.get("hle"))
    b["scicode"] = _pct(model.get("scicode"))
    b["ifbench"] = _pct(model.get("ifbench"))
    b["lcr"] = _pct(model.get("lcr"))
    b["tau2"] = _pct(model.get("tau2"))
    b["tau_banking"] = _pct(model.get("tauBanking"))
    b["terminalbench_hard"] = _pct(model.get("terminalbenchHard"))
    b["terminalbench_v21"] = _pct(model.get("terminalbenchV21"))
    b["mmlu_pro"] = _pct(model.get("mmlu_pro") if "mmlu_pro" in model else model.get("mmluPro"))
    b["livecodebench"] = _pct(model.get("livecodebench"))
    b["math_500"] = _pct(model.get("math500") if "math500" in model else model.get("math_500"))
    b["aime25"] = _pct(model.get("aime25"))
    b["gdpval"] = _pct(model.get("gdpvalNormalized"))
    b["critpt"] = _pct(model.get("critpt"))
    b["mmmu_pro"] = _pct(model.get("mmmuPro"))
    b["apex_agents"] = _pct(model.get("apexAgents"))
    b["it_bench_sre"] = _pct(model.get("itBenchSre"))
    b["omniscience"] = _num(model.get("omniscience"), 2)
    b["omniscience_accuracy"] = _pct(model.get("omniscienceAccuracy"))
    b["omniscience_hallucination_rate"] = _pct(model.get("omniscienceHallucinationRate"))
    if isinstance(model.get("omniscienceNonHallucination"), (int, float)):
        b["omniscience_non_halluc"] = _pct(model["omniscienceNonHallucination"])

    p = rec["pricing"]
    p["input"] = _num(price.get("price1mInputTokens"), 4)
    p["output"] = _num(price.get("price1mOutputTokens"), 4)
    p["blended_3_1"] = _num(price.get("price1mBlended3To1") or price.get("price1mBlended0To3To1"), 4)
    p["blended_7_2_1"] = _num(price.get("price1mBlended7To2To1"), 4)
    p["blended_1_1"] = _num(price.get("price1mBlended1To1"), 4)
    p["cache_hit"] = _num(price.get("cacheHitPrice"), 4)
    p["cache_write"] = _num(price.get("cacheWritePrice"), 4)

    rec["cost_per_intelligence_task_usd"] = _num(price.get("costPerTask"), 4)
    rec["output_tokens_per_task"] = {
        "answer": _num(model.get("intelligenceIndexAnswerOutputTokens")),
        "reasoning": _num(model.get("intelligenceIndexReasoningOutputTokens")),
        "total": _num(model.get("intelligenceIndexOutputTokensPerTask")),
    } if any(k in model for k in (
        "intelligenceIndexAnswerOutputTokens",
        "intelligenceIndexReasoningOutputTokens",
        "intelligenceIndexOutputTokensPerTask",
    )) else None
    rec["time_per_task_seconds"] = _num(model.get("intelligenceIndexTimePerTask"), 1)

    rec["performance"]["median_output_speed_tps"] = _perf(
        perf.get("medianOutputTokensPerSecond"),
    )
    rec["performance"]["median_ttft_seconds"] = _perf(
        perf.get("medianTimeToFirstTokenSeconds"),
    )
    rec["performance"]["median_ttfa_seconds"] = _perf(
        perf.get("medianTimeToFirstAnswerTokenSeconds"),
    )
    rec["performance"]["median_e2e_500tok_seconds"] = _perf(
        perf.get("medianEndToEndResponseTimeSeconds"),
    )
    # percentile performance when available
    percentiles = {}
    for base, key in (
        ("output_speed", "OutputTokensPerSecond"),
        ("ttft", "TimeToFirstTokenSeconds"),
    ):
        for q in ("percentile05", "quartile25", "quartile75", "percentile95"):
            v = _perf(perf.get(q + key))
            if v is not None:
                percentiles.setdefault(base, {})[q] = v
    if percentiles:
        rec["performance"]["percentiles"] = percentiles

    rec["hosts"] = [{
        "name": host.get("name"),
        "slug": host.get("slug"),
        "logo": host.get("logo"),
        "hostApiId": row.get("hostApiId"),
    }]
    if isinstance(row.get("hostApiId"), str) and row["hostApiId"].strip():
        rec["identity_evidence"].append({
            "kind": "provider_host_api_id", "entity_id": row["hostApiId"].strip(),
            "source": "rsc", "source_field": "rows.hostApiId",
            "authority": "candidate",
        })
    _collect_raw_fields(rec, row)
    return rec


def _collect_raw_fields(rec: dict, row: dict) -> None:
    """Preserve any unknown/extra raw fields instead of dropping them."""
    known = {
        "slug", "name", "releaseDate", "isOpenWeights", "deprecated",
        "reasoningModel", "intelligenceIndex", "intelligenceIndexIsEstimated",
        "omniscience", "omniscienceAccuracy", "omniscienceNonHallucination",
        "gdpvalNormalized", "terminalbenchHard", "terminalbenchV21",
        "tau2", "tauBanking", "lcr", "hle", "gpqa", "scicode",
        "livecodebench", "aime25", "ifbench", "critpt", "apexAgents",
        "itBenchSre", "mmmuPro", "sizeClass", "creator", "codingIndex",
        "mathIndex", "agenticIndex",
    }
    for key, val in (row.get("model") or {}).items():
        if key not in known and val is not None:
            rec.setdefault("raw_fields", {})["model:" + str(key)] = val
    # host-level extras (rare) preserved too
    for key, val in (row.get("host") or {}).items():
        if key not in ("name", "slug", "logo", "functionCallingUrl", "jsonModeUrl",
                       "color") and val is not None:
            rec.setdefault("raw_fields", {})["host:" + str(key)] = val
    for key in ("id", "label", "hostApiId", "footnotes"):
        if key not in ("id", "label") and row.get(key) is not None:
            rec.setdefault("raw_fields", {})["row:" + key] = row[key]


def _discover_token() -> str | None:
    """Find the current _rsc token from the providers page HTML if configured
    URLs fail. Returns a _rsc token or None. Best-effort."""
    try:
        from .http import build_request
        from urllib.request import urlopen
        req = build_request(PROVIDERS_PAGE)
        with urlopen(req, timeout=60) as r:
            html = r.read(600 * 1024).decode("utf-8", errors="replace")
        m = re.search(r'([?_&])(_rsc|_rsc=)([a-zA-Z0-9]+)', html)
        if m:
            return m.group(3)
        for tok in re.findall(r'_rsc=([a-zA-Z0-9]+)', html):
            return tok
    except Exception as e:  # noqa: BLE001
        log.warning("RSC token discovery failed: %s", e)
    return None


class RSCSource:
    """Fetch + normalize the AA RSC payload. ``use_cache`` lets tests reuse a
    dumped payload; ``cache_dir`` stores the raw bytes for reproducibility."""

    name = "rsc"

    def __init__(self, use_cache: bool = True, cache_dir: Path | None = None,
                 force_refresh: bool = False, offline: bool = False):
        self.use_cache = use_cache
        self.cache_dir = cache_dir or Path("data/aa_cache")
        self.force_refresh = force_refresh
        self.offline = offline

    def fetch(self) -> SourceResult:
        now = datetime.now(timezone.utc)
        result = SourceResult(
            source=self.name, parser_version=RSC_PARSER_VERSION,
            fetched_at=now.strftime("%Y-%m-%dT%H:%M:%SZ"),
            fetched_at_ts=now.timestamp(), records=[], meta={},
            healthy=False,
        )
        raw_bytes, raw_meta = self._get_raw()
        if raw_bytes is None:
            result.errors.append("RSC payload unavailable")
            return result
        if raw_meta and raw_meta.get("cached"):
            cache_path = self.cache_dir / "rsc_raw_latest.bin"
            cached_ts = cache_path.stat().st_mtime if cache_path.exists() else now.timestamp()
            result.fetched_at_ts = cached_ts
            result.fetched_at = datetime.fromtimestamp(cached_ts, timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
        # Persist timestamped raw bytes only when content changed (avoid bloat).
        self.cache_dir.mkdir(parents=True, exist_ok=True)
        latest_path = self.cache_dir / "rsc_raw_latest.bin"
        if raw_meta and not raw_meta.get("cached") and raw_meta.get("changed", True):
            raw_path = self.cache_dir / f"rsc_raw_{now.strftime('%Y%m%d_%H%M%S')}.bin"
            raw_path.write_bytes(raw_bytes)
            result.raw_path = str(raw_path)
        elif latest_path.exists():
            result.raw_path = str(latest_path)
        try:
            text = raw_bytes.decode("utf-8", errors="replace")
        except Exception:  # noqa: BLE001
            result.errors.append("RSC payload not valid UTF-8")
            return result

        # Modern AA v5 RSC contract: initialModels (from /leaderboards/models)
        # optionally enriched by initialRows (from /leaderboards/providers).
        initial_models, _ = _extract_initial_models(text)
        if initial_models is not None:
            provider_by_label: dict[str, list[dict]] = {}
            prov_bytes = self._get_providers_raw(allow_network=not (raw_meta or {}).get("cached") and not self.offline)
            if prov_bytes:
                prov_rows, _ = _extract_initial_rows(prov_bytes.decode("utf-8", errors="replace"))
                if prov_rows:
                    for prow in prov_rows:
                        lbl = str(prow.get("label") or "").strip().lower()
                        if lbl:
                            provider_by_label.setdefault(lbl, []).append(prow)
            used_slugs: set[str] = set()
            models: dict[str, dict] = {}
            for entry in initial_models:
                if not _looks_like_initial_model(entry):
                    continue
                keys = [
                    str(entry.get("shortName") or "").strip().lower(),
                    str(entry.get("name") or "").strip().lower(),
                ]
                prows = []
                for k in keys:
                    if k and k in provider_by_label:
                        prows.extend(provider_by_label[k])
                rec = normalize_initial_model(
                    entry,
                    {"source": self.name, "intelligence_index_version": schema.EXPECTED_INDEX_VERSION},
                    provider_rows=prows or None,
                    used_slugs=used_slugs,
                )
                if schema.require_identity(rec):
                    models[rec["slug"]] = rec
            result.meta = {
                "format": "initialModels",
                "raw_rows": len(initial_models),
                "unique_models": len(models),
                "payload_bytes": len(raw_bytes),
                "providers_enriched": len(provider_by_label),
                "intelligence_index_version": schema.EXPECTED_INDEX_VERSION,
                **(raw_meta or {}),
            }
            result.records = list(models.values())
            result.healthy = len(result.records) >= schema.MIN_MODELS_RSC
            if not result.healthy:
                result.errors.append(f"only {len(result.records)} models from RSC (min {schema.MIN_MODELS_RSC})")
            return result

        # Legacy RSC contract: "rows":[...]
        rows, _end = _extract_rows(text)
        if rows is None:
            result.errors.append(
                "Could not locate 'initialModels' or 'rows' array in RSC payload — "
                "AA structure has changed. Inspect raw payload and update parser."
            )
            return result
        if not any(_looks_like_row(r) for r in rows[:50]):
            result.errors.append(
                "RSC 'rows' entries do not look like host-model pairs — schema drift. "
                "Inspect raw payload."
            )
            return result
        if len(rows) > MAX_ROWS:
            result.warnings.append(f"unexpectedly large rows array: {len(rows)}")
        if len(rows) == 0:
            result.errors.append("RSC rows array is empty — likely drift or empty fetch")
            return result

        models = {}
        # The `rows` table omits releaseDate/creator/effort; the `models`
        # metadata table in the same payload carries them. Merge so records
        # keep full identity even for models AA's rows table under-specifies.
        meta = _extract_models_meta(text)
        for r in rows:
            if not _looks_like_row(r):
                continue
            rec = normalize_row(r, {"source": self.name, "intelligence_index_version": schema.EXPECTED_INDEX_VERSION})
            if not schema.require_identity(rec):
                continue
            slug = rec["slug"]
            mmeta = meta.get(slug)
            if mmeta:
                if rec.get("released") is None:
                    rec["released"] = mmeta.get("releaseDate") or mmeta.get("release_date")
                if rec.get("creator") is None:
                    cr = mmeta.get("creator")
                    if isinstance(cr, dict):
                        rec["creator"] = cr.get("name") or cr.get("slug")
                if rec.get("is_reasoning") is None and mmeta.get("isReasoning") is not None:
                    rec["is_reasoning"] = bool(mmeta["isReasoning"])
                if rec.get("deprecated") is None and mmeta.get("deprecated") is not None:
                    rec["deprecated"] = bool(mmeta["deprecated"])
            models[slug] = rec  # dedup by slug, last wins for richness
        result.meta = {
            "format": "legacy_rows",
            "raw_rows": len(rows),
            "unique_models": len(models),
            "models_meta": len(meta),
            "payload_bytes": len(raw_bytes),
            "intelligence_index_version": schema.EXPECTED_INDEX_VERSION,
            **(raw_meta or {}),
        }
        result.records = list(models.values())
        result.healthy = len(result.records) >= schema.MIN_MODELS_RSC
        if not result.healthy:
            result.errors.append(f"only {len(result.records)} models from RSC (min {schema.MIN_MODELS_RSC})")
        return result

    def _get_providers_raw(self, *, allow_network: bool = True) -> bytes | None:
        """Best-effort fetch/cache of /leaderboards/providers `initialRows`."""
        cache_path = self.cache_dir / "rsc_providers_latest.bin" if self.use_cache else None
        if not self.force_refresh and cache_path and cache_path.exists():
            return cache_path.read_bytes()
        if not allow_network:
            return cache_path.read_bytes() if (cache_path and cache_path.exists()) else None
        try:
            res = fetch_bytes(PROVIDERS_RSC_URL, headers=MODERN_RSC_HEADERS, retries=2)
            if res.status == 200 and b'"initialRows":[' in res.body:
                if cache_path:
                    self.cache_dir.mkdir(parents=True, exist_ok=True)
                    cache_path.write_bytes(res.body)
                return res.body
        except RuntimeError as e:
            log.warning("RSC providers enrichment fetch failed: %s", e)
        return cache_path.read_bytes() if (cache_path and cache_path.exists()) else None

    def _get_raw(self):
        """Return (bytes, meta) for the RSC payload, honouring disk cache."""
        cache_path = self.cache_dir / "rsc_raw_latest.bin" if self.use_cache else None
        prev_bytes = cache_path.read_bytes() if (cache_path and cache_path.exists()) else None
        if not self.force_refresh and self.use_cache and prev_bytes is not None:
            log.info("Using cached RSC bytes (%d)", len(prev_bytes))
            return prev_bytes, {"cached": True}
        if self.offline:
            return None, {"error": "offline mode has no cached RSC payload"}
        last_err = None
        # 1. Primary: modern /leaderboards/models RSC (no _rsc token needed)
        try:
            res: FetchResult = fetch_bytes(
                MODELS_RSC_URL, headers=MODERN_RSC_HEADERS, retries=2,
            )
            if res.status == 200 and b'"initialModels":[' in res.body:
                changed = prev_bytes != res.body
                if self.use_cache and cache_path and changed:
                    self.cache_dir.mkdir(parents=True, exist_ok=True)
                    cache_path.write_bytes(res.body)
                    log.info("Cached RSC bytes (%d)", len(res.body))
                return res.body, {"cached": False, "changed": changed, "url": MODELS_RSC_URL, "status": 200}
            last_err = f"{MODELS_RSC_URL} returned status {res.status} without initialModels payload"
        except RuntimeError as e:
            last_err = f"{MODELS_RSC_URL}: {e}"
            log.warning("Modern RSC fetch attempt failed: %s", last_err)

        # 2. Fallback: legacy _rsc query-token URLs
        for url in RSC_URLS:
            try:
                res = fetch_bytes(
                    url, headers=RSC_HEADERS, retries=2,
                    # these URLs may 404 if token drifts -> treat as retryable
                    error_http_codes=frozenset({400, 401, 403, 404, 410}),
                )
                if res.status == 200 and (b'"initialRows":[' in res.body or b'"rows":[' in res.body):
                    changed = prev_bytes != res.body
                    if self.use_cache and cache_path and changed:
                        self.cache_dir.mkdir(parents=True, exist_ok=True)
                        cache_path.write_bytes(res.body)
                        log.info("Cached RSC bytes (%d)", len(res.body))
                    return res.body, {"cached": False, "changed": changed, "url": url, "status": 200}
                last_err = f"{url} returned status {res.status} without rows payload"
            except RuntimeError as e:
                last_err = f"{url}: {e}"
                log.warning("RSC fetch attempt failed: %s", last_err)
        # 3. Try token discovery last
        tok = _discover_token()
        if tok:
            url = f"{PROVIDERS_PAGE}?_rsc={tok}"
            try:
                res = fetch_bytes(url, headers=RSC_HEADERS, retries=1,
                                  error_http_codes=frozenset({400, 401, 403}))
                if res.status == 200 and (b'"initialRows":[' in res.body or b'"rows":[' in res.body):
                    changed = prev_bytes != res.body
                    if self.use_cache and cache_path and changed:
                        self.cache_dir.mkdir(parents=True, exist_ok=True)
                        cache_path.write_bytes(res.body)
                    return res.body, {"cached": False, "changed": changed, "url": url, "status": 200}
            except RuntimeError as e:
                last_err = f"{url}: {e}"
        log.error("RSC extraction failed after all attempts: %s", last_err)
        return None, {"error": last_err}


# CLI smoke test
if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    src = RSCSource(use_cache=False)
    res = src.fetch()
    print("healthy:", res.healthy)
    print("records:", len(res.records))
    print("errors:", res.errors[:5])
    print("warnings:", res.warnings[:5])
    from collections import Counter
    if res.records:
        c = Counter()
        for r in res.records:
            for k in ("intelligence_index", "omniscience_index", "context_tokens"):
                if r.get(k) is not None:
                    c[k] += 1
        print("field counts:", dict(c))
