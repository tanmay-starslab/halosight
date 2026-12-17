#!/bin/bash
#SBATCH -p public
#SBATCH -c 4
#SBATCH --mem=12G
#SBATCH -t 90
#SBATCH -J hv-prov
#SBATCH -o /scratch/tsingh65/cgm_work/hires_validation/logs/prov_%j.log
# Re-run only the provenance comparison for every run.json (the harness rounding rule was fixed after the first tasks started).
set -u; source /scratch/tsingh65/cgm_work/hires_validation/scripts/common.sh
OUT=$V/out/${HV_TAG:-B}; BIN=$V/bin/cgs-server-${HV_BIN:-B}
start_server prov $BIN ${SLURM_CPUS_PER_TASK} 8885 || exit 1
for f in $OUT/*.run.json; do OID=$(basename $f .run.json); OID=${OID%%.*}
  $PY $REPO/scripts/validate_hires_maps.py prov --server $SRV_URL --cache $CACHE --object $OID --out $OUT; rm -rf $CACHE/hf
done
stop_server $SRV_PID; rm -rf $CACHE; echo end
