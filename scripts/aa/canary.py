#!/usr/bin/env python3
"""Upstream Artificial Analysis RSC contract canary (no API key required).

Checks that AA's public RSC endpoints still expose the array keys and core
fields our adapters depend on, failing fast with clear diagnostics before a
weekly refresh silently degrades.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from urllib.request import Request, urlopen

REPO_ROOT = Path(__file__).resolve().parent.parent.parent
sys.path.insert(0, str(REPO_ROOT / "scripts"))

from aa.rsc_source import _extract_array  # noqa: E402

MAX_BYTES = 8 * 1024 * 1024
ENDPOINTS = [
    {
        "name": "models_leaderboard",
        "url": "https://artificialanalysis.ai/leaderboards/models",
        "array_key": "initialModels",
        "min_count": 200,
        "required_keys": ("id", "name", "release", "scores"),
    },
    {
        "name": "coding_agents",
        "url": "https://artificialanalysis.ai/agents/coding-agents",
        "array_key": "rows",
        "min_count": 5,
        "required_keys": ("displayLabel", "indexScore", "mean"),
    },
    {
        "name": "endpoint_accuracy_gate_d",
        "url": "https://artificialanalysis.ai/models/gpt-oss-120b/providers",
        "array_key": "hostModels",
        "min_count": 5,
        "required_keys": ("host", "slug", "endpointAccuracy"),
    },
]


def check_endpoint(spec: dict, *, timeout: int = 20) -> dict:
    req = Request(
        spec["url"],
        headers={"User-Agent": "ModelCompass-Canary/1.0", "rsc": "1", "accept": "*/*"},
    )
    try:
        with urlopen(req, timeout=timeout) as resp:
            raw = resp.read(MAX_BYTES + 1)
        if len(raw) > MAX_BYTES:
            return {"name": spec["name"], "ok": False, "error": "payload exceeded max bytes"}
        arr, _ = _extract_array(raw.decode("utf-8", "replace"), spec["array_key"])
        if not arr:
            return {"name": spec["name"], "ok": False, "error": f"missing array '{spec['array_key']}'"}
        if len(arr) < spec["min_count"]:
            return {"name": spec["name"], "ok": False, "error": f"count {len(arr)} < {spec['min_count']}"}
        sample = next((x for x in arr if isinstance(x, dict) and all(k in x for k in spec["required_keys"])), None)
        if sample is None:
            return {"name": spec["name"], "ok": False, "error": f"no row contained required keys {spec['required_keys']}"}
        return {"name": spec["name"], "ok": True, "count": len(arr), "array_key": spec["array_key"]}
    except Exception as exc:  # noqa: BLE001
        return {"name": spec["name"], "ok": False, "error": str(exc)}


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Check AA public RSC endpoint contracts")
    ap.add_argument("--timeout", type=int, default=20)
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args(argv)

    results = [check_endpoint(spec, timeout=args.timeout) for spec in ENDPOINTS]
    ok = all(r["ok"] for r in results)
    if args.json:
        print(json.dumps({"ok": ok, "checks": results}, indent=2))
    else:
        for r in results:
            status = "PASS" if r["ok"] else "FAIL"
            detail = f"{r['array_key']}={r['count']}" if r["ok"] else r["error"]
            print(f"[canary] {status} {r['name']}: {detail}")
    return 0 if ok else 1


if __name__ == "__main__":
    raise SystemExit(main())
