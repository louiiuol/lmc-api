#!/usr/bin/env bash
# Exit 0 = current trunk, 3 = outdated push, 2 = invalid input/response.
set -euo pipefail
[[ $# == 2 && "$1" =~ ^[0-9a-f]{40}$ && "$2" =~ ^[0-9a-f]{40}$ ]] || exit 2
if [[ "$1" != "$2" ]]; then
  echo 'Skipping stale staging deployment; trunk has advanced.'
  exit 3
fi
