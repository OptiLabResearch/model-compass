#!/usr/bin/env python3
"""Resolve release article / model-card links and build public/data/changelog.json.

Keeps a local cache in data/release_articles.json so repeated builds are fast
and offline-safe. When run with --refresh (or from refresh.sh), queries public
HuggingFace model search for newly released models and falls back to official
creator news/blog URLs when no direct model-card match is found.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_MODELS = REPO_ROOT / "public" / "data" / "models.json"
DEFAULT_CACHE = REPO_ROOT / "data" / "release_articles.json"
DEFAULT_OUTPUT = REPO_ROOT / "public" / "data" / "changelog.json"

EFFORT_SUFFIX_RE = re.compile(
    r"\s*\((?:Max|Xhigh|High|Medium|Low|Minimal|Persistent|Non-reasoning|Reasoning|"
    r"Adaptive|Default Fallback|Opus [^)]+)[^)]*\)\s*$",
    re.IGNORECASE,
)

CREATOR_NEWS_URLS = {
    "Google": ("https://blog.google/technology/google-deepmind/", "Google DeepMind Blog"),
    "OpenAI": ("https://openai.com/news/", "OpenAI News"),
    "Anthropic": ("https://www.anthropic.com/news", "Anthropic News"),
    "Meta": ("https://ai.meta.com/blog/", "Meta AI Blog"),
    "Mistral": ("https://mistral.ai/news/", "Mistral AI News"),
    "DeepSeek": ("https://api-docs.deepseek.com/", "DeepSeek Updates"),
    "Thinking Machines": ("https://thinkingmachines.ai/blog/", "Thinking Machines Blog"),
    "xAI": ("https://x.ai/news", "xAI News"),
    "Alibaba": ("https://qwenlm.github.io/blog/", "Qwen Blog"),
    "Zhipu AI": ("https://z.ai/blog", "Zhipu AI Blog"),
    "MiniMax": ("https://www.minimax.io/news", "MiniMax News"),
    "Moonshot AI": ("https://www.moonshot.ai/", "Moonshot AI"),
    "Kimi": ("https://www.moonshot.ai/", "Moonshot AI"),
    "Reflection": ("https://reflection.ai/", "Reflection AI"),
}

CREATOR_HF_ORGS = {
    "Meta": ("meta-models", "meta-llama"),
    "Mistral": ("mistralai",),
    "DeepSeek": ("deepseek-ai",),
    "Alibaba": ("Qwen",),
    "Zhipu AI": ("zai-org", "THUDM"),
    "MiniMax": ("MiniMaxAI",),
    "Moonshot AI": ("moonshotai",),
    "Kimi": ("moonshotai",),
    "Nanbeige": ("Nanbeige",),
    "Shanghai Innovation Institute": ("nex-agi",),
    "Google": ("google",),
    "NVIDIA": ("nvidia",),
    "InclusionAI": ("inclusionAI",),
}


def base_model_name(name: str) -> str:
    """Strip reasoning-effort suffixes so variants collapse to one release."""
    cleaned = EFFORT_SUFFIX_RE.sub("", name or "").strip()
    return cleaned or (name or "").strip()


def select_latest_releases(models: list[dict], limit: int = 10) -> list[dict]:
    """Pick the latest `limit` distinct model releases sorted by release date."""
    dated = [m for m in models if isinstance(m.get("released"), str) and m["released"]]
    dated.sort(
        key=lambda m: (
            m["released"],
            ((m.get("composite") or {}).get("intelligence_index_v4_1") or -1),
        ),
        reverse=True,
    )
    seen: set[tuple[str, str, str]] = set()
    releases: list[dict] = []
    for m in dated:
        bname = base_model_name(m.get("name") or m.get("slug") or "")
        key = ((m.get("creator") or "").lower(), bname.lower(), m["released"])
        if key in seen:
            continue
        seen.add(key)
        releases.append(m)
        if len(releases) >= limit:
            break
    return releases


CLOSED_CREATORS = {"OpenAI", "Anthropic", "Google", "xAI", "Thinking Machines"}


def _hf_lookup(model_name: str, creator: str | None) -> tuple[str, str] | None:
    """Query HuggingFace public API for an official or exact-match model card."""
    if creator in CLOSED_CREATORS:
        return None
    query = re.sub(r"\s*\([^)]*\)", "", model_name).strip()
    if not query:
        return None
    url = "https://huggingface.co/api/models?" + urllib.parse.urlencode(
        {"search": query, "limit": 8, "sort": "downloads", "direction": -1}
    )
    req = urllib.request.Request(url, headers={"User-Agent": "ModelCompass/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=8) as resp:
            payload = resp.read(1048577)
            if len(payload) > 1048576:
                return None
            items = json.loads(payload.decode("utf-8"))
    except (urllib.error.URLError, TimeoutError, ValueError, OSError):
        return None
    if not isinstance(items, list) or not items:
        return None

    preferred_orgs = CREATOR_HF_ORGS.get(creator or "", ())
    tokens = [t for t in re.split(r"[^a-z0-9.]+", query.lower()) if t]
    best = None
    best_score = -1
    for item in items:
        mid = item.get("id")
        if not isinstance(mid, str) or "/" not in mid:
            continue
        org, repo = mid.split("/", 1)
        repo_l = repo.lower()
        if not all(tok in repo_l for tok in tokens):
            continue
        score = len(tokens) * 2
        if org in preferred_orgs:
            score += 10
        elif preferred_orgs:
            continue
        if "gguf" not in repo_l and "int4" not in repo_l and "fp8" not in repo_l:
            score += 2
        if any(bad in repo_l for bad in ("uncensored", "abliterated", "awq", "exl2", "mlx", "bnb")):
            continue
        if score > best_score:
            best_score = score
            best = mid
    if not best:
        return None
    return f"https://huggingface.co/{best}", f"HuggingFace: {best}"


def resolve_article(model: dict, cache: dict, allow_network: bool = False) -> dict:
    """Return article metadata for one model, using cache and optional lookup."""
    slug = model.get("slug") or ""
    cached = cache.get(slug) if isinstance(cache.get(slug), dict) else None
    if cached and cached.get("article_url"):
        return cached

    creator = model.get("creator")
    bname = base_model_name(model.get("name") or slug)

    if allow_network:
        hf = _hf_lookup(bname, creator)
        if hf:
            entry = {
                "article_url": hf[0],
                "article_title": hf[1],
                "source": "huggingface",
                "checked_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            }
            cache[slug] = entry
            return entry

    news = CREATOR_NEWS_URLS.get(creator or "")
    if news:
        return {
            "article_url": news[0],
            "article_title": news[1],
            "source": "creator_news",
        }

    return {
        "article_url": model.get("aa_url"),
        "article_title": "Artificial Analysis Model Page",
        "source": "aa_url",
    }


def atomic_write_json(path: Path, obj: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=path.parent,
            prefix=f".{path.name}.", suffix=".tmp", delete=False,
        ) as f:
            tmp = f.name
            json.dump(obj, f, indent=2, allow_nan=False)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    finally:
        if tmp and os.path.exists(tmp):
            os.unlink(tmp)


def build_changelog(
    models: list[dict],
    *,
    index_version: str = "5.1",
    scraped_at: str | None = None,
    output_path: Path = DEFAULT_OUTPUT,
    cache_path: Path = DEFAULT_CACHE,
    allow_network: bool = False,
    limit: int = 10,
) -> dict:
    """Build and write public/data/changelog.json for the latest `limit` releases."""
    cache: dict = {}
    if cache_path.exists():
        try:
            loaded = json.loads(cache_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                cache = loaded
        except (ValueError, OSError):
            cache = {}

    cache_before = json.dumps(cache, sort_keys=True)
    selected = select_latest_releases(models, limit=limit)
    releases = []
    for m in selected:
        art = resolve_article(m, cache, allow_network=allow_network)
        comp = m.get("composite") or {}
        price = m.get("pricing_per_m_tokens") or {}
        releases.append({
            "slug": m.get("slug"),
            "name": base_model_name(m.get("name") or m.get("slug") or ""),
            "full_name": m.get("name"),
            "creator": m.get("creator"),
            "released": m.get("released"),
            "intelligence_index": comp.get("intelligence_index_v4_1"),
            "intelligence_index_version": comp.get("intelligence_index_version") or index_version,
            "blended_3_1": price.get("blended_3_1"),
            "is_open_weights": bool(m.get("is_open_weights")),
            "aa_url": m.get("aa_url"),
            "article_url": art.get("article_url"),
            "article_title": art.get("article_title"),
            "article_source": art.get("source"),
        })

    if allow_network and json.dumps(cache, sort_keys=True) != cache_before:
        atomic_write_json(cache_path, cache)

    payload = {
        "generated_at": scraped_at or datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "intelligence_index_version": index_version,
        "count": len(releases),
        "releases": releases,
    }
    atomic_write_json(output_path, payload)
    return payload


def main() -> int:
    ap = argparse.ArgumentParser(description="Build latest 10 model releases changelog")
    ap.add_argument("--models", type=Path, default=DEFAULT_MODELS)
    ap.add_argument("--output", type=Path, default=DEFAULT_OUTPUT)
    ap.add_argument("--cache", type=Path, default=DEFAULT_CACHE)
    ap.add_argument("--refresh", action="store_true", help="resolve uncached article links online")
    ap.add_argument("--limit", type=int, default=10)
    args = ap.parse_args()

    data = json.loads(args.models.read_text(encoding="utf-8"))
    payload = build_changelog(
        data.get("models") or [],
        index_version=str(data.get("intelligence_index_version") or "5.1"),
        scraped_at=data.get("scraped_at"),
        output_path=args.output,
        cache_path=args.cache,
        allow_network=args.refresh,
        limit=args.limit,
    )
    print(f"Wrote {payload['count']} latest releases -> {args.output}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
