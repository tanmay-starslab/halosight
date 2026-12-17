#!/bin/bash
#SBATCH -p public
#SBATCH -c 4
#SBATCH --mem=24G
#SBATCH -t 90
#SBATCH -J hv-temet
#SBATCH -o /scratch/tsingh65/cgm_work/hires_validation/logs/temet_%j.log
# temet sphMap on the real cells of small and mid bundles, compared with the server maps (nH column, mass-weighted T and Z).
set -u; source /scratch/tsingh65/cgm_work/hires_validation/scripts/common.sh
OUT=$V/out/${HV_TAG:-B}; BIN=$V/bin/cgs-server-${HV_BIN:-B}
start_server temet $BIN ${SLURM_CPUS_PER_TASK} 8880 || exit 1
for OID in simba25_g13 tng100_sub442637 camels_gz28_23 465255 Au9 m11i 488530; do
  $PY $REPO/scripts/validate_hires_maps.py temet --server $SRV_URL --cache $CACHE --object $OID --out $OUT --fov 40 --n 512
done
stop_server $SRV_PID; rm -rf $CACHE; echo end
