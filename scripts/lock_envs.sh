#!/usr/bin/env bash
# Regenerate the bundled locks of the app-managed environments (toolkits/envs/<group>/uv.lock).
# Usage: scripts/lock_envs.sh [--upgrade] [group ...]   (default: every group)
# Run at each release (with --upgrade), then run the env self-tests; never edit uv.lock by hand.
set -euo pipefail
cd "$(dirname "$0")/../toolkits/envs"
upgrade=()
if [[ "${1:-}" == "--upgrade" ]]; then upgrade=(--upgrade); shift; fi
groups=("$@")
[[ ${#groups[@]} -eq 0 ]] && groups=(*/)
for g in "${groups[@]}"; do
  g="${g%/}"
  echo "== $g"
  (cd "$g" && UV_NO_CONFIG=1 uv lock --python 3.12 "${upgrade[@]}")
done
