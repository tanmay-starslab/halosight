#!/bin/bash
#SBATCH -p public
#SBATCH -c 4
#SBATCH --mem=16G
#SBATCH -t 60
#SBATCH -J hv-cubes
#SBATCH -o /scratch/tsingh65/cgm_work/hires_validation/logs/cubes_%j.log
# Hosted cell maps vs the hosted 256 cube of the same object (the UI preview): one batch-built object per suite family.
set -u; source /scratch/tsingh65/cgm_work/hires_validation/scripts/common.sh
OUT=$V/out/${HV_TAG:-B}; BIN=$V/bin/cgs-server-${HV_BIN:-B}
start_server cubes $BIN ${SLURM_CPUS_PER_TASK} 8898 || exit 1
for OID in 342447 546114 Au9 m11i simba25_g13 tng100_sub442637 agora_arepo_mw; do
  $PY $REPO/scripts/validate_hires_maps.py cubes --server $SRV_URL --cache $CACHE --object $OID --out $OUT --catalog $V/catalog_cgm.json
done
stop_server $SRV_PID; rm -rf $CACHE; echo end
