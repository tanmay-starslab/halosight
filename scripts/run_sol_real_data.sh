#!/usr/bin/env bash
#SBATCH --job-name=hs-sol-real-data
#SBATCH --partition=public
#SBATCH --cpus-per-task=4
#SBATCH --mem=16G
#SBATCH --time=01:00:00
# Run the #[ignore]d real-data suites (sol_real_datasets, sol_cohesion_audit) against the ASU Sol
# data root and append one dated PASS/FAIL line with the git SHA to docs/VALIDATION_SOL_REAL_DATA.md.
#   bash scripts/run_sol_real_data.sh      # on a node that can see the clone (e.g. node-local /tmp)
#   sbatch scripts/run_sol_real_data.sh    # only from a clone on a shared filesystem
# Needs cargo on PATH and python3 with h5py for the HDF5 bridge.
set -uo pipefail
cd "${SLURM_SUBMIT_DIR:-$(dirname "$0")/..}" || exit 2
export CGS_SOL_DATA_DIR="${CGS_SOL_DATA_DIR:-/scratch/tsingh65}"
# Build on node-local disk, never on /scratch or /home (Slurm sets TMPDIR to the job's local dir).
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-${TMPDIR:-/tmp}/hs-sol-real-data-target}"
jobs="${CARGO_BUILD_JOBS:-${SLURM_CPUS_PER_TASK:-2}}"
out=$(mktemp)
cargo test --release -j "$jobs" -p cgs-core --test sol_real_datasets --test sol_cohesion_audit \
    -- --ignored --test-threads 1 2>&1 | tee "$out"
status=${PIPESTATUS[0]}
sha=$(git rev-parse --short HEAD)$(git diff --quiet HEAD -- crates scripts || echo "+dirty")
counts=$(grep -E '^test result:' "$out" | sed -E 's/.*: (ok|FAILED)\. ([0-9]+) passed; ([0-9]+) failed.*/\2 passed, \3 failed/' | paste -sd ';' -)
[ "$status" = 0 ] && verdict=PASS || verdict=FAIL
echo "- $(date -u +%Y-%m-%dT%H:%MZ) ${sha} $(hostname -s) ${verdict} (${counts:-no test result}) CGS_SOL_DATA_DIR=${CGS_SOL_DATA_DIR}" \
    >> docs/VALIDATION_SOL_REAL_DATA.md
rm -f "$out"
exit "$status"
