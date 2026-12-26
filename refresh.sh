#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

if [[ -f .env ]]; then
  set -a
  # shellcheck disable=SC1091
  source .env
  set +a
fi

if [[ -z "${AA_API_KEY:-}" ]]; then
  if [[ ! -t 0 ]]; then
    echo "Error: AA_API_KEY is not set and stdin is non-interactive." >&2
    exit 1
  fi
  read -rsp "Paste your AA_API_KEY (from Bitwarden / Artificial Analysis): " AA_API_KEY
  echo
  if [[ -z "${AA_API_KEY}" ]]; then
    echo "Error: AA_API_KEY cannot be empty." >&2
    exit 1
  fi
  printf 'AA_API_KEY=%s\n' "${AA_API_KEY}" > .env
  chmod 600 .env
  export AA_API_KEY
  echo "Saved AA_API_KEY to .env (chmod 600)."
fi

exec 9>"data/.refresh.lock"
flock -n 9 || { echo "Another refresh is already running; exiting." >&2; exit 0; }

python3 -m scripts.aa.orchestrate --refresh
python3 -m scripts.aa.coding_agent_source || echo "WARN: coding_agent_source refresh failed; keeping previous snapshot" >&2
python3 -m scripts.aa.endpoint_accuracy gpt-oss-120b || echo "WARN: endpoint_accuracy refresh failed; keeping previous snapshot" >&2
python3 -m scripts.aa.phase3_artifacts
python3 scripts/build_site_from_aa.py --days 0
python3 scripts/release_articles.py --refresh
python3 scripts/export_history_csv.py
python3 scripts/export_benchmarks_json.py
python3 scripts/export_public_extras.py
python3 scripts/prune_aa_cache.py --max-age-days 7 --apply --quiet
python3 scripts/check.py --scope site

echo "Done! Refresh https://dev.marlin-diphda.ts.net/model-compass"
