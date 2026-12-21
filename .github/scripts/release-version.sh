#!/usr/bin/env bash
set -euo pipefail

version="$(jq -er .version package.json)"
if [[ ! "$version" =~ ^(0|[1-9][0-9]*)(\.(0|[1-9][0-9]*)){2}$ || "${1:-}" != "v$version" ]]; then
  echo "Expected a stable version tag matching package.json (v$version)." >&2
  exit 1
fi
