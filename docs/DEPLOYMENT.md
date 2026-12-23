# HaloSight — Deployment Guide (Docker, HPC Apptainer/Slurm & Python SDK)

A concise guide to deploying **HaloSight (`cgs-server`)** in containers, on Slurm HPC clusters, and from Python/Jupyter environments.

---

## 1. Docker (Workstation or Cloud Server)

HaloSight ships a 3-stage [`Dockerfile`](../Dockerfile) (`node:22-bookworm-slim` UI build + `rust:1.100.1-bookworm` release binary + non-root `debian:bookworm-slim` runtime with `/api/health` `HEALTHCHECK`).

```bash
# Build the production image from the repository root
docker build -t halosight:latest .

# Run on http://127.0.0.1:8790 (read-only simulation volume + persistent cache)
export CGS_AUTH_TOKEN="$(openssl rand -hex 24)"
docker run --rm -p 127.0.0.1:8790:8790 \
  -v /path/to/snapshots:/data:ro \
  -v halosight-cache:/app/.cgs-cache \
  -e CGS_AUTH_TOKEN \
  -e CGS_CORS_ALLOW_LOCALHOST=1 \
  -e CGS_SNAPSHOT=demo-cgm \
  halosight:latest
```

Open `http://127.0.0.1:8790/?token=${CGS_AUTH_TOKEN}` in your browser (or redeem a short-lived `/api/auth/embed-ticket` via `/auth/embed`), and verify readiness from the shell:

```bash
curl -fsS -H "Authorization: Bearer ${CGS_AUTH_TOKEN}" http://127.0.0.1:8790/api/health
```

> **Non-loopback auth & origin guards:** Because the Docker image sets `CGS_BIND="0.0.0.0:8790"`, `cgs-server` **refuses to start** without `CGS_AUTH_TOKEN` unless you explicitly opt into unauthenticated remote access with `-e CGS_ALLOW_UNAUTHENTICATED_REMOTE=1` (recommended only on isolated localhost-mapped ports). In addition, non-loopback binds reject browser `POST` and WebSocket requests—even from `http://127.0.0.1:8790` or `http://localhost:8790`—with `403 Forbidden` unless `-e CGS_CORS_ALLOW_LOCALHOST=1` or `-e CGS_CORS_ORIGINS=...` is set.

### Reverse-Proxy Deployments (HTTPS)

When placing `cgs-server` behind Nginx, Caddy, or Traefik on a public domain (e.g. `https://halosight.example.org`):

1. Set `CGS_AUTH_TOKEN` and list the exact client origin(s) in `CGS_CORS_ORIGINS=https://halosight.example.org` (leave `CGS_CORS_ALLOW_LOCALHOST` unset so unrelated localhost pages cannot make credentialed requests).
2. Set `CGS_TRUSTED_PROXIES` to your reverse proxy's IP or CIDR (e.g. `127.0.0.1,10.0.0.0/8`) so `cgs-server` trusts `X-Forwarded-Proto: https` / RFC 7239 `Forwarded: proto=https` and marks `cgs_token` session cookies `; Secure` (and `; SameSite=None; Secure` for cross-site `/auth/embed` iframes). Without `CGS_TRUSTED_PROXIES`, forwarded proto headers are ignored.

Both images carry a Python venv (`/opt/halosight/venv`) with NumPy, h5py, SciPy and yt (`>=4.3,<5`, the
version range CI tests), so RAMSES, Enzo, Athena++ and other yt formats open, and stellar smoothing
lengths come from the exact 16-NN cKDTree search. Outside the images, a snapshot with more than
10,000 stars and no `StellarHsml` dataset needs SciPy (`pip install scipy`); below that the bridge
computes the same exact distances in NumPy. The offline documentation is served at `/docs`.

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

`--bind` accepts IPv6 hosts (`::1` or `[::1]`), and ports outside 1 to 65535 are rejected. With a
non-loopback bind such as `0.0.0.0`, other users on the node can reach the server, so the launcher
(and the image's runscript) generates a `CGS_AUTH_TOKEN` unless one is set, defaults
`CGS_CORS_ALLOW_LOCALHOST=1` for the SSH-tunneled `http://127.0.0.1:<port>` origin, and writes the
tokenized URL `http://127.0.0.1:<port>/?token=<token>` to a mode-`0600` file (defaulting to
`~/.halosight/session-<job>.url` instead of printing the secret into Slurm logs). Opening that URL
once exchanges the token on `GET /` into an `HttpOnly; SameSite=Lax` `cgs_token` cookie (with
`; Secure` over HTTPS) and redirects (`303 See Other`) to `/` so the secret is removed from the
address bar. Note that general HTTP `/api/*` routes intentionally reject `?token=` query parameters
with `401 Unauthorized` (use `Authorization: Bearer`, the `cgs_token` cookie, or `/auth/embed`).

### Linux desktop packages on HPC hosts

The `.deb`, `.rpm` and AppImage are built on Ubuntu 22.04 and need glibc 2.35 or newer plus
WebKitGTK 4.1; the release workflow fails if a build needs a newer glibc. RHEL/Rocky 8 (glibc 2.28)
and 9 (glibc 2.34), the base of many clusters including ASU Sol, are older: use the Apptainer image
or `cargo build --release --bin cgs-server` there.

---

## 3. Python SDK (`cgs-client`) via `pip install`

[`python/cgs_client`](../python/cgs_client/README.md) is a zero-dependency Python 3.10+ SDK for REST, `/ws/live` JSON-RPC 2.0, NumPy volume push, `yt`/Trident LightRays, and all 46 Dual-Engine Astronomy Toolkits.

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
| `CGS_AUTH_TOKEN` | *(unset)* | Bearer token for remote/multi-user security; required off loopback unless `CGS_ALLOW_UNAUTHENTICATED_REMOTE=1` (auto-generated by `halosight-hpc` and the Apptainer runscript off loopback) |
| `CGS_ALLOW_UNAUTHENTICATED_REMOTE` | *(unset)* | Set to `1` to allow binding off loopback without `CGS_AUTH_TOKEN` (fails closed by default) |
| `CGS_LIVE_TOKEN` | *(unset)* | Optional dedicated bearer/`?token=` secret for `/ws/live`; when unset, `CGS_AUTH_TOKEN` gates `/ws/live` |
| `CGS_CORS_ORIGINS` | *(unset)* | Comma-separated extra allowed `Origin` URLs (e.g. `https://halosight.example.org`) for browser `POST` and WebSocket requests |
| `CGS_CORS_ALLOW_LOCALHOST` | *(unset)* | Set to `1` to permit `http://localhost[:port]` and `http://<loopback-ip>[:port]` origins when binding off loopback (`0.0.0.0`); required for Docker `-p 127.0.0.1:8790:8790` browser `POST`/WebSocket requests |
| `CGS_TRUSTED_PROXIES` | *(unset)* | Comma-separated reverse-proxy IPs or CIDRs (e.g. `127.0.0.1,10.0.0.0/8`) trusted for `X-Forwarded-Proto` / `Forwarded` HTTPS cookie attributes |
| `CGS_DATA_ROOTS` | *(unset)* | Exclusive `:`-separated (Unix) / `;`-separated (Windows) allowlist of permitted local simulation/data directories (overrides default roots when set) |
| `CGS_DATA_DIR` | *(unset)* | Additional permitted local simulation directory (alongside `HALOSIGHT_DATA_DIR`, `$SCRATCH`, `$HOME`, `/scratch/$USER`, cwd, cache/temp dirs when `CGS_DATA_ROOTS` is unset) |
| `CGS_ENABLE_LOCAL_TERMINAL` | *(unset)* | Set to `1` on loopback binds to opt into `/api/terminal/*` local shell and PTY execution (forbidden off loopback) |
| `CGS_URL_FILE` | *(auto)* | Optional mode-`0600` file path for the off-loopback access URL (defaults to `~/.halosight/session-<job>.url`) |
| `CGS_DOCS_DIR` | `docs-site` | Offline documentation served at `/docs` (`/app/docs-site` in Docker, `/opt/halosight/docs-site` in Apptainer) |
| `CGS_PYTHON` | `python3` | Interpreter for the HDF5/yt bridges (`/opt/halosight/venv/bin/python` in both images) |
| `CGS_ENVS_DIR` | OS app data dir | Root directory for app-managed toolkit environments (forced to `0700` on Unix by default) |
| `CGS_ENVS_SHARED` | *(unset)* | Set to `1` to opt into shared group-readable (`0750`, preserving `2750` setgid) permissions on `CGS_ENVS_DIR`; refuses group- or world-writable roots |

---

## 4. Desktop In-App Updates (Tauri Updater)

The desktop app checks `latest.json` on the latest GitHub release and, when a newer signed build
is listed, downloads it in the background (header pill, Downloading) and then shows **Restart to
update**. The download is verified against the public key built into the app, and nothing is
installed until you restart. Builds without a key (local builds, or releases made before the key
was set) show the pill Update available with a download link to the installer for your OS and CPU
instead. Help > Check for Updates opens the same popover. See `docs/RELEASE_SIGNING.md`.

The release workflow (`.github/workflows/release.yml`) **requires** signed updater artifacts by
default and **fails closed** when `TAURI_SIGNING_PRIVATE_KEY` or `TAURI_UPDATER_PUBKEY` is
missing, empty, or partially configured (only one set):

| Name | Kind | Value |
| :--- | :--- | :--- |
| `TAURI_SIGNING_PRIVATE_KEY` | Actions secret | Contents of the private key file |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | Actions secret | Its password (leave unset if none) |
| `TAURI_UPDATER_PUBKEY` | Actions variable | Contents of the `.pub` file |
| `TAURI_ALLOW_UNSIGNED_RELEASE` | Actions variable | Optional (`true`) to allow unsigned builds when both signing keys are intentionally unset |

To build installers without signed updater artifacts (`latest.json`/`.sig`) when both signing
keys are unset, opt out explicitly by dispatching `.github/workflows/release.yml` with
`allow_unsigned: true` or setting repository variable `TAURI_ALLOW_UNSIGNED_RELEASE=true`. Partial
signing configuration (one key set without the other) always fails even when `allow_unsigned` is
enabled.

Generate the key pair once, on your own machine, and never commit it:

```bash
npx @tauri-apps/cli@2 signer generate -w ~/.tauri/halosight-updater.key
# writes ~/.tauri/halosight-updater.key (private) and ~/.tauri/halosight-updater.key.pub (public)

gh secret set TAURI_SIGNING_PRIVATE_KEY < ~/.tauri/halosight-updater.key
gh secret set TAURI_SIGNING_PRIVATE_KEY_PASSWORD   # paste the password you chose
gh variable set TAURI_UPDATER_PUBKEY < ~/.tauri/halosight-updater.key.pub
```

Keep a backup of the private key. If it is lost, installed apps can no longer verify new builds
and users must reinstall once from the releases page. The first release after the key is set
still has to be installed by hand, because older builds have no key; every release after that
updates in place.

macOS builds are ad-hoc signed, so a manual install still needs `xattr -cr /Applications/HaloSight.app`.
Removing that step requires a paid Apple Developer ID certificate and notarization
(`APPLE_CERTIFICATE`, `APPLE_CERTIFICATE_PASSWORD`, `APPLE_SIGNING_IDENTITY`, `APPLE_ID`,
`APPLE_PASSWORD`, `APPLE_TEAM_ID` passed to `tauri-action`). Windows Authenticode signing
(`bundle.windows.certificateThumbprint` / signing secrets) is likewise not yet configured.

### Release checks

`release.yml` runs only for a `v*` tag that equals `v` plus the `src-tauri/tauri.conf.json` version,
or for a manual run from `main` (failing if an existing tag points to a different commit). It runs
the full CI suite first, refuses to rebuild a release that is already published (bump the version
instead), prunes any stale assets when re-running on an existing draft, checks the Linux binary
`glibc` floor before upload and over extracted packages, validates standalone platform installers,
updater signatures, and `python/cgs_client` distributions, keeps the release as a draft until
every platform has built, and emits `SHA256SUMS`, an SPDX SBOM, and SLSA build provenance
attestations before publishing. The guards live in `scripts/release_checks.py` and
`scripts/verify_release_readiness.py`.

### Release notes

The workflow writes and publishes the release; nobody edits its text by hand.

1. In the release pull request, rename `[Unreleased]` in `CHANGELOG.md` to the new version and check
   its `### Highlights` block against the rules in `CONTRIBUTING.md`:
   `python3 scripts/release_notes.py --version 0.9.5`.
2. Push the tag. The first job runs the same command and stops before any build if a rule is broken.
3. After every platform is built and the release checks pass, the last job sets the text and
   publishes. If a build or a check fails, the release stays a draft.

The release page shows the highlights, the number of changes, the installers and a collapsed list
with one line per change. `latest.json`, which signed apps read, carries the same text without that
list. To correct the text of a published release, fix `CHANGELOG.md` on `main` as well.
