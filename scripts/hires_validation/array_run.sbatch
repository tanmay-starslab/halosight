#!/bin/bash
#SBATCH -p public
#SBATCH -c 8
#SBATCH --mem=28G
#SBATCH -t 150
#SBATCH -J hv-run
#SBATCH --array=0-39%10
#SBATCH -o /scratch/tsingh65/cgm_work/hires_validation/logs/run_%A_%a.log
# One task per sampled bundle: own server, own cold cache, full matrix + extra checks. HV_TAG names the output set.
# Any checkout: HV_DIR=<work dir> HV_REPO=<checkout> HV_SERVER=<cgs-server binary> HV_SAMPLE=<checkout>/scripts/hires_validation/sample12.json \
#   sbatch --array=0-11 -o <work dir>/logs/%A_%a.log scripts/hires_validation/array_run.sbatch
set -u; source "${HV_REPO:-/scratch/tsingh65/cgm_work/hires_validation/repo}/scripts/hires_validation/common.sh"
TAG=${HV_TAG:-B}; BIN=${HV_SERVER:-$V/bin/cgs-server-${HV_BIN:-B}}; OUT=$V/out/$TAG; mkdir -p $OUT
read OID BYTES SHA < <($PY - <<P
import json; s=json.load(open("${HV_SAMPLE:-$V/sample40.json}"))[${SLURM_ARRAY_TASK_ID}]; print(s["oid"], s["bytes"], s["sha"])
P
)
echo "host $(hostname) cpus ${SLURM_CPUS_PER_TASK} object $OID bytes $BYTES start $(date)"
start_server run $BIN ${SLURM_CPUS_PER_TASK} $((8810 + SLURM_ARRAY_TASK_ID)) || exit 1
CUBE=""; [ "$OID" = 488530 ] && CUBE="--cube /scratch/tsingh65/.agy/hm-build/data/nH_L1.npy --cube-half 100"
$PY $REPO/scripts/validate_hires_maps.py run   --server $SRV_URL --cache $CACHE --object $OID --out $OUT --pid $SRV_PID --sha $SHA --expected-bytes $BYTES
$PY $REPO/scripts/validate_hires_maps.py extra --server $SRV_URL --cache $CACHE --object $OID --out $OUT $CUBE
grep -E "VmHWM|VmRSS" /proc/$SRV_PID/status
stop_server $SRV_PID; rm -rf "$CACHE"; echo "end $(date)"
