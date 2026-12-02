# HaloSight — Deployment Guide (Docker, HPC Apptainer/Slurm & Python SDK)

A concise guide to deploying **HaloSight (`cgs-server`)** in containers, on Slurm HPC clusters, and from Python/Jupyter environments.

---

## 1. Docker (Workstation or Cloud Server)

HaloSight ships a 3-stage [`Dockerfile`](../Dockerfile) (`node:20-bookworm-slim` UI build + `rust:1-bookworm` release binary + non-root `debian:bookworm-slim` runtime with `/api/health` `HEALTHCHECK`).

```bash
# Build the production image from the repository root
docker build -t halosight:latest .

# Run on http://127.0.0.1:8790 (read-only simulation volume + persistent cache)
docker run --rm -p 127.0.0.1:8790:8790 \
  -v /path/to/snapshots:/data:ro \
  -v halosight-cache:/app/.cgs-cache \
  -e CGS_SNAPSHOT=demo-cgm \
  halosight:latest
```

Verify readiness:

```bash
curl -fsS http://127.0.0.1:8790/api/health
```

> **Remote / shared hosts:** Set `-e CGS_AUTH_TOKEN="$(openssl rand -hex 24)"` whenever exposing `cgs-server` beyond `127.0.0.1`.

---

## 2. Apptainer / Singularity on Slurm HPC Clusters

Use [`packaging/halosight.def`](../packaging/halosight.def) and the executable Slurm launcher [`scripts/halosight-hpc`](../scripts/halosight-hpc) on **ASU Sol**, **NERSC Perlmutter**, **TACC Frontera**, or any Slurm cluster.

### Build the `.sif` Image

```bash
# On a build node or workstation with Apptainer >= 1.2
apptainer build halosight.sif packaging/halosight.def
```

### Launch on a Compute Node (Interactive or `sbatch`)

```bash
# 1. Request a compute node (example: ASU Sol / Perlmutter / Frontera)
srun --nodes=1 --ntasks=1 --cpus-per-task=8 --mem=32G --time=02:00:00 --pty bash

# 2. Launch HaloSight (auto-picks a free port and prints the exact SSH tunnel)
./scripts/halosight-hpc \
  --apptainer ./halosight.sif \
  --data-dir "/scratch/$USER" \
  --snapshot demo-cgm
```

Or run a locally compiled `cgs-server` binary without containers:

```bash
./scripts/halosight-hpc --binary ./target/release/cgs-server --snapshot demo-cgm
```

### Connect from Your Local Laptop

Copy the printed tunnel command (example for ASU Sol; `--login-host` auto-detects `sol.asu.edu`, `perlmutter.nersc.gov`, and `frontera.tacc.utexas.edu`):

```bash
ssh -N -L 41234:127.0.0.1:41234 -J <user>@sol.asu.edu <user>@<compute-node>
```

Then open **`http://127.0.0.1:41234`** in your browser.

---

## 3. Python SDK (`cgs-client`) via `pip install`

[`python/cgs_client`](../python/cgs_client/README.md) is a zero-dependency Python 3.9+ SDK for REST, `/ws/live` JSON-RPC 2.0, NumPy volume push, `yt`/Trident LightRays, and all 46 Dual-Engine Astronomy Toolkits.

```bash
# Core zero-dependency install (editable or wheel)
pip install ./python/cgs_client

# With optional NumPy support (3D volume push + 2D frame arrays)
pip install "./python/cgs_client[numpy]"

# With development & HDF5 test extras
pip install -e "./python/cgs_client[dev]"
```

Connect from a local script or Jupyter notebook (via localhost or an active `ssh -N -L` HPC tunnel):

```python
from cgs_client import CgsClient

with CgsClient("http://127.0.0.1:8790") as cgs:
    print(cgs.health())
    ray = cgs.cast_ray(object_id="cgm-488530", scale="CGM")
```

---

## Key Runtime Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `CGS_BIND` | `127.0.0.1:8790` | Listen address (`0.0.0.0:8790` inside Docker) |
| `CGS_UI_DIR` | `ui/dist` | Built frontend bundle directory |
| `CGS_PORTALS_DIR` | `portals` | Static educational/domain portals directory |
| `CGS_CACHE_DIR` | OS cache / `$TMPDIR` | Writable SSD cache for voxel/catalog tiles |
| `CGS_SNAPSHOT` | *(unset)* | Optional startup preset (`demo-cgm`) or HDF5/FITS path |
| `CGS_AUTH_TOKEN` | *(unset)* | Optional bearer token for remote/multi-user security |
