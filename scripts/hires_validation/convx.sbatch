#!/bin/bash
#SBATCH -p public
#SBATCH -c 8
#SBATCH --mem=24G
#SBATCH -t 90
#SBATCH -J hv-convx
#SBATCH -o /scratch/tsingh65/cgm_work/hires_validation/logs/convx_%j.log
# Is the missing resolution convergence of Fast caused by the 24-pixel support cap? Compare with Exact (no cap) on real bundles.
set -u; source /scratch/tsingh65/cgm_work/hires_validation/scripts/common.sh
OUT=$V/out/${HV_TAG:-B}; BIN=$V/bin/cgs-server-${HV_BIN:-B}
start_server convx $BIN ${SLURM_CPUS_PER_TASK} 8896 || exit 1
for OID in 488530 465255 Au9 m11i tng100_sub442637 simba25_g13; do
  $PY $REPO/scripts/validate_hires_maps.py convx --server $SRV_URL --cache $CACHE --object $OID --out $OUT
done
stop_server $SRV_PID; rm -rf $CACHE; echo end
