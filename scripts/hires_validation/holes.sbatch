#!/bin/bash
#SBATCH -p public
#SBATCH -c 8
#SBATCH --mem=24G
#SBATCH -t 60
#SBATCH -J hv-holes
#SBATCH --array=0-39%8
#SBATCH -o /scratch/tsingh65/cgm_work/hires_validation/logs/holes_%A_%a.log
# Empty pixels of Fast vs Exact nH maps on every sampled bundle (Exact is the reference: its holes are real voids).
set -u; source /scratch/tsingh65/cgm_work/hires_validation/scripts/common.sh
OUT=$V/out/${HV_TAG:-B}; BIN=$V/bin/cgs-server-${HV_BIN:-B}
OID=$($PY -c "import json; print(json.load(open('$V/sample40.json'))[${SLURM_ARRAY_TASK_ID}]['oid'])")
start_server holes $BIN ${SLURM_CPUS_PER_TASK} $((8820 + SLURM_ARRAY_TASK_ID)) || exit 1
$PY $REPO/scripts/validate_hires_maps.py holes --server $SRV_URL --cache $CACHE --object $OID --out $OUT
stop_server $SRV_PID; rm -rf $CACHE; echo end
