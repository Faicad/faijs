#!/usr/bin/env bash
# Thin wrapper around scripts/ci.mjs (SSOT: scripts/quality-manifest.mjs).
# Usage:
#   scripts/ci.sh                      # merge-queue profile
#   scripts/ci.sh pr-fast              # PR fast profile
#   scripts/ci.sh --profile=static     # ci.mjs flags pass through
set -uo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

case "$ROOT" in
  /mnt/*)
    echo "NOTE: running scripts/ci.mjs from WSL path $ROOT; for native Windows CI use pwsh -NoProfile scripts/ci.ps1" >&2
    ;;
esac

cd "$ROOT"
if [ "$#" -eq 0 ]; then
  set -- --profile=merge-queue
elif [ "${1#-}" = "$1" ]; then
  first="$1"
  shift
  set -- "--profile=$first" "$@"
fi

exec node "$ROOT/scripts/ci.mjs" "$@"
