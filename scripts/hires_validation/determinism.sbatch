#!/bin/bash
#SBATCH -p public
#SBATCH -c 16
#SBATCH --mem=32G
#SBATCH -t 60
#SBATCH -J hv-det
#SBATCH -o /scratch/tsingh65/cgm_work/hires_validation/logs/det_%j.log
# Same requests on a 1-thread server and a 16-thread server (and a 5-thread one): bit equality of the maps.
# shellcheck disable=SC2034
set -u; source /scratch/tsingh65/cgm_work/hires_validation/scripts/common.sh
OUT=$V/out/${HV_TAG:-B}; BIN=$V/bin/cgs-server-${HV_BIN:-B}
start_server det1 $BIN 1 8860 || exit 1; P1=$SRV_PID; U1=$SRV_URL; C1=$CACHE
start_server det16 $BIN 16 8865 || exit 1; P16=$SRV_PID; U16=$SRV_URL
start_server det5 $BIN 5 8870 || exit 1; P5=$SRV_PID; U5=$SRV_URL
for OID in 488530 m11i Au9 simba25_g13 camels_gz28_23; do
  $PY $REPO/scripts/validate_hires_maps.py cmp --server $U1 --server2 $U16 --object $OID --out $OUT/threads_1v16
  $PY $REPO/scripts/validate_hires_maps.py cmp --server $U5 --server2 $U16 --object $OID --out $OUT/threads_5v16
done
for p in $P1 $P16 $P5; do stop_server $p; done; rm -rf $V/cache/det*_${SLURM_JOB_ID}_*; echo end
