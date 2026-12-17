#!/bin/bash
#SBATCH -p public
#SBATCH -c 16
#SBATCH --mem=48G
#SBATCH -t 90
#SBATCH -J hv-conc
#SBATCH -o /scratch/tsingh65/cgm_work/hires_validation/logs/conc_%j.log
# 8 parallel clients on 8 different cached bundles at 2048 px, then a cold stampede of 8 clients on one object.
set -u; source /scratch/tsingh65/cgm_work/hires_validation/scripts/common.sh
OUT=$V/out/${HV_TAG:-B}; BIN=$V/bin/cgs-server-${HV_BIN:-B}
start_server conc $BIN ${SLURM_CPUS_PER_TASK} 8875 || exit 1
$PY $REPO/scripts/validate_hires_maps.py conc --server $SRV_URL --pid $SRV_PID --out $OUT --clients 8 --n 2048 \
  --objects 488530,546114,539667,465255,m11i,Au9,agora_arepo_mw,m11e --cold 342447
stop_server $SRV_PID; rm -rf $CACHE; echo end
