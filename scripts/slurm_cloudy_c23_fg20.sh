#!/usr/bin/env bash
# Ready-to-run 256-task Slurm array script for regenerating the CLOUDY c23.01 / FG20
# 102,480-model ionization grid with `set trim -20` (Issue #1540).
#
# Usage (after owner selects SHIELDING=fg20-derived or SHIELDING=temet-fg09):
#   sbatch --export=ALL,SHIELDING=fg20-derived,OUT_DIR=/scratch/$USER/c23_fg20_rebuild \
#       scripts/slurm_cloudy_c23_fg20.sh
#
# After all 256 shards finish cleanly:
#   python3 scripts/cloudy_c23_fg20_grid.py gather \
#       --out "$OUT_DIR" --h5 "$OUT_DIR/grid_c23_fg20.hdf5" --shielding "$SHIELDING"
#   python3 scripts/cloudy_c23_fg20_grid.py pack \
#       --h5 "$OUT_DIR/grid_c23_fg20.hdf5" --dest crates/cgs-core/data
#
# ELEMENTS=30 keeps every element CLOUDY solves (H to Zn) instead of the ten `pack` needs; the
# shipped all-stage table is made this way: pass --elements 30 to gather too, then pack-stages.
# Resubmit only the unfinished tasks with sbatch --array=<indices>; a task resumes its shard.
#
#SBATCH --job-name=c23-fg20-grid
#SBATCH --array=0-255
#SBATCH --cpus-per-task=1
#SBATCH --mem=4G
#SBATCH --time=04:00:00
#SBATCH --output=c23_fg20_%A_%a.out
#SBATCH --error=c23_fg20_%A_%a.err

set -euo pipefail

SHIELDING="${SHIELDING:-temet-fg09}"
NSHARDS="${NSHARDS:-256}"
ELEMENTS="${ELEMENTS:-10}"
OUT_DIR="${OUT_DIR:-${SCRATCH:-/tmp}/c23_fg20_shards_${SHIELDING}}"
REPO_ROOT="${REPO_ROOT:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"

if [[ "$SHIELDING" != "temet-fg09" && "$SHIELDING" != "fg20-derived" ]]; then
  echo "ERROR: SHIELDING must be 'temet-fg09' or 'fg20-derived' (got '$SHIELDING')" >&2
  exit 2
fi

mkdir -p "$OUT_DIR"
export TMPDIR="${TMPDIR:-/tmp}"

python3 "$REPO_ROOT/scripts/cloudy_c23_fg20_grid.py" run \
  --shard "${SLURM_ARRAY_TASK_ID:?SLURM_ARRAY_TASK_ID must be set}" \
  --nshards "$NSHARDS" \
  --out "$OUT_DIR" \
  --shielding "$SHIELDING" \
  --elements "$ELEMENTS"
