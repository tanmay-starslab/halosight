#!/bin/bash
#SBATCH -p public
#SBATCH -c 8
#SBATCH --mem=40G
#SBATCH -t 120
#SBATCH -J hv-cap
#SBATCH -o /scratch/tsingh65/cgm_work/hires_validation/logs/cap_%j.log
# Fast vs Exact vs temet at pixel sizes far below the cell size (the 24-pixel support cap regime), on real bundles.
set -u; source /scratch/tsingh65/cgm_work/hires_validation/scripts/common.sh
OUT=$V/out/${HV_TAG:-B}; BIN=$V/bin/cgs-server-${HV_BIN:-B}
start_server cap $BIN ${SLURM_CPUS_PER_TASK} 8895 || exit 1
for OID in 488530 465255 Au9 m11i simba25_g13 tng100_sub442637; do
  $PY $REPO/scripts/validate_hires_maps.py cap --server $SRV_URL --cache $CACHE --object $OID --out $OUT
done
stop_server $SRV_PID; rm -rf $CACHE; echo end
