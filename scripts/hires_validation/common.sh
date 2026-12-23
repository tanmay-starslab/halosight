# shellcheck shell=bash
# shellcheck disable=SC2034  # variables are read by the sourcing sbatch scripts
# Shared helpers for the hires-maps validation jobs. Source this; no output of tokens, no kill by name.
V=${HV_DIR:-/scratch/tsingh65/cgm_work/hires_validation}   # logs, caches and results go here
REPO=${HV_REPO:-$V/repo}     # holds scripts/validate_hires_maps.py
PY=${HV_PY:-$V/venv/bin/python}
free_port() { python3 - "$1" <<'P'
import socket,sys
p=int(sys.argv[1])
while True:
    if p in (8790,8890): p+=1  # in use by long-running servers
    s=socket.socket()
    try: s.bind(("127.0.0.1",p)); s.close(); print(p); break
    except OSError: p+=1
P
}
# start_server TAG BIN THREADS PORT_HINT -> sets SRV_PID SRV_URL CACHE ; saves the pid, never kills by name
start_server() {
  local tag=$1 bin=$2 thr=$3 hint=$4
  local port; port=$(free_port "$hint")
  CACHE=$V/cache/${tag}_${SLURM_JOB_ID:-0}_${SLURM_ARRAY_TASK_ID:-0}; mkdir -p "$CACHE"
  CGS_BIND=127.0.0.1:$port CGS_UI_DIR=/nonexistent CGS_PORTALS_DIR=$V/portals CGS_CACHE_DIR=$CACHE RAYON_NUM_THREADS=$thr \
    $bin > $V/logs/server_${tag}_${SLURM_JOB_ID:-0}_${SLURM_ARRAY_TASK_ID:-0}.log 2>&1 &
  SRV_PID=$!; SRV_URL=http://127.0.0.1:$port
  for _ in $(seq 1 60); do curl -sf $SRV_URL/api/maps/limits >/dev/null && return 0; sleep 1; done
  echo "server did not start"; return 1
}
stop_server() { [ -n "${1:-}" ] && kill "$1" 2>/dev/null; sleep 1; }
