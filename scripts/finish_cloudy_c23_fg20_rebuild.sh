#!/usr/bin/env bash
# Finish the #1540 rebuild from a completed Slurm array: verify shards, gather, pack into a STAGING dir
# (the repo data dir is not touched), compare with the shipped table. Needs python3 with numpy+h5py.
# usage: scripts/finish_cloudy_c23_fg20_rebuild.sh [W]   (W default /scratch/tsingh65/cgm_work/c23_fg20_1540)
set -euo pipefail
W="${1:-/scratch/tsingh65/cgm_work/c23_fg20_1540}"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
OLD="${OLD_DIR:-$HERE/../crates/cgs-core/data}"
cd "$W"
python3 - <<PY
import glob, json, sys
n = len(glob.glob("shards/shard_*.npz")); bad = {}
for f in glob.glob("shards/shard_*.failed.json"):
    v = json.load(open(f))
    if v: bad[f] = v
print(f"shards: {n}/256, shards with failed models: {len(bad)}, failed models: {sum(map(len, bad.values()))}")
if n != 256 or bad: sys.exit("incomplete: resubmit the array (resumes), see table-1540-progress.md")
PY
python3 "$HERE/cloudy_c23_fg20_grid.py" gather --out shards --h5 "$W/grid_c23_fg20.hdf5" --shielding temet-fg09
mkdir -p staging && python3 "$HERE/cloudy_c23_fg20_grid.py" pack --h5 "$W/grid_c23_fg20.hdf5" --dest staging
python3 "$HERE/compare_cloudy_c23_fg20_tables.py" "$OLD" staging --json "$W/compare.json" | tee "$W/compare.txt"
