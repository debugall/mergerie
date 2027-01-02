#!/bin/sh
# Runs the pipeline from this folder. Usage: ./lancer.sh --aide
cd "$(dirname "$0")" || exit 1
if ! command -v node >/dev/null 2>&1; then
  echo "node is required (22.9 or later): https://nodejs.org" >&2
  exit 1
fi
exec node pipeline.js "$@"
