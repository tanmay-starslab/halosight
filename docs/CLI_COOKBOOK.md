# HaloSight CLI Cookbook (`cgs`)

A practical, copy-pasteable recipe book for `cgs` (`crates/cgs-cli`), the standalone Rust CLI for HaloSight. Every command in this cookbook has been verified directly against the `cgs` binary.

> **Conventions**
> - Examples assume `cgs` is on your `PATH` (or replace `cgs` with `./target/release/cgs` / `./target/debug/cgs`).
> - Synthetic presets (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`) are made-up demo gas and work offline. No command falls back to them: without `--snapshot` it stops with exit code 2. Pass `--snapshot /path/to/snap.hdf5` (or `.cgs-snap`, `.npz`, `snapdir_*`) for real simulation data.
> - Set `CGS_CACHE_DIR=/path/to/cache` to isolate cache and backend mode overrides from `$HOME`.

---

## 1. Setup, Version & Shell Completions

```bash
# Verify installed binary version
cgs --version

# Enable dynamic tab completions (bash / zsh / fish)
eval "$(cgs completions bash)"
# eval "$(cgs completions zsh)"
# cgs completions fish | source
```

---

## 2. Health, Preflight & Benchmarks

### Local Engine Health
Check in-process engine readiness, bundled CLOUDY models, ion count, and active cache directory:

```bash
cgs health
cgs health --json
```

### Live `cgs serve` Health Probe
Probe a running HaloSight server (including optional Bearer authentication via `--token` or `CGS_AUTH_TOKEN`):

```bash
cgs health --url http://127.0.0.1:8790 --json
cgs health --url http://127.0.0.1:8790 --token "$CGS_AUTH_TOKEN" --timeout-ms 2000 --json
```

### Host / Slurm Cluster Status & Micro-Benchmarks

```bash
# Inspect local CPU/RAM and Slurm availability
cgs cluster --json

# Benchmark KD-tree build, 16-ion Voigt raycast, N^3 voxelization, and derived cache
cgs bench --cells 10000 --resolution 32 --json
```

---

## 3. Snapshot Inspection & Spatial Indexing

Inspect snapshot metadata (`.hdf5`, `.h5`, `snapdir_*`, `.fits`, `.npz`, `.cgs-snap`) without loading full particle arrays:

```bash
cgs inspect /path/to/halo.cgs-snap
cgs inspect /path/to/halo.cgs-snap --json
```

Build a `.cgs-idx` Morton spatial brick sidecar alongside a snapshot for fast repeated queries:

```bash
cgs build-index --snapshot /path/to/halo.cgs-snap --brick-cells 65536 --json
```

---

## 4. 3D Sightline Raycasting, Voigt Fitting & SPICE Absorbers

### Standard Origin + Direction Sightline

```bash
cgs raycast \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --origin 25,0,-200 \
  --direction 0,0,1 \
  --length 400
```

### Two-Point Sightline (`--p0` / `--p1`) with 1D FITS Spectrum Export

```bash
cgs raycast \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --p0 -25,0,-100 \
  --p1 25,0,100 \
  --export-ion OVI \
  --out /tmp/ovi_sightline.fits \
  --json
```

### H I Neutral-Fraction Model (`--hi-model`) & CLOUDY Grid (`--model`)
Control whether H I uses the snapshot's native `NeutralHydrogenAbundance` (`snapshot`, default with CLOUDY fallback) or forces the CLOUDY LUT (`cloudy`), and switch between `c23-fg20` (default) and `c17-fg11`:

```bash
# Force CLOUDY c23.01 / FG20 ionization table for all ions including H I
cgs raycast \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --model c23-fg20 \
  --hi-model cloudy \
  --json
```

`--hi-model eeos` is an opt-in for TNG-like snapshots with per-cell `n_e`: in eEOS star-forming cells, atomic H I is the Springel & Hernquist (2003) cold fraction times `1 - f_H2` (Blitz & Rosolowsky 2006), computed at load time (`hi_source` is `eeos_sh03_br06`). Other cells follow `snapshot`; the default is unchanged. Constants and what is unverified are listed in the `sh03` module of `crates/cgs-core/src/snapshot.rs` (#1517).

### SPICE Absorber Extraction & Literal SALSA Compatibility (`--salsa-compat`)
Extract absorption components along the sightline; `--salsa-compat` enables literal SALSA-compatible SPICE interval extraction (and automatically enables absorber extraction):

```bash
# Default SPICE absorber extraction
cgs raycast --snapshot demo-cgm --demo-cells 2000 --absorbers --json

# Literal SALSA-compatible SPICE extraction
cgs raycast --snapshot demo-cgm --demo-cells 2000 --salsa-compat --json
```

### Hubble Flow, Multi-Component Voigt Fitting, CSV & ApJ LaTeX

```bash
# Add cosmological Hubble flow + multi-component Voigt fit
cgs raycast --snapshot demo-cgm --demo-cells 2000 --hubble-flow --fit --resolving-power 45000 --snr 30 --json

# RFC-4180 CSV table of 16-ion column densities & kinematics
cgs raycast --snapshot demo-cgm --demo-cells 2000 --csv

# Publication-ready LaTeX tabular
cgs raycast --snapshot demo-cgm --demo-cells 2000 --latex
```

`--estimator auto|kernel|nearest_cell` chooses how the ray is integrated (`cgs raycast`, `cgs raycast hosted`, `cgs survey`). `auto` integrates the smoothing kernel of SPH and meshless particles, crosses the boxes of grid cells, and uses the nearest cell for moving-mesh data. The JSON, CSV and FITS outputs name the one used. See [SIGHTLINE_ESTIMATORS.md](SIGHTLINE_ESTIMATORS.md).
```bash
cgs raycast -s snapshot_600.hdf5 --origin="-300,0,0" --direction="1,0,0" --length 600 --estimator nearest_cell --json | jq .estimator
```

### Hosted Option B Raycasting (`cgs raycast hosted`)
Cast a live Rust `cgs-core` sightline against a hosted Hugging Face Option B (`.cgs1`) gas bundle (in-process via local confined SSD cache, or against a running `cgs serve` with `--url`). If no `.cgs1` bundle is published or cached for that galaxy, `cgs raycast hosted` prints honest `HostedRayCastUnavailable` diagnostics (including `fallback_reason` and `checked_urls`):

```bash
# Impact parameter b in kpc with ion filter and local-cache-only mode (no network)
cgs raycast hosted \
  --galaxy cgm-488530 \
  --b-kpc 45 \
  --ions HI,MgII,CIV,OVI \
  --prefer-local \
  --json

# Custom 2-point sightline against a running cgs serve instance
cgs raycast hosted \
  --url http://127.0.0.1:8790 \
  --object-id cgm-488530 \
  --p0 -25,0,-150 \
  --p1 25,0,150 \
  --instrument COS-G130M \
  --snr 30
```

---

## 5. Monte Carlo Sightline Surveys & Radial Statistics

### Monte Carlo Survey

```bash
cgs survey \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --n-rays 16 \
  --b-min 10 \
  --b-max 150 \
  --seed 42 \
  --model c23-fg20 \
  --out /tmp/survey.csv \
  --json
```

### SPICE Absorber Catalog (`--absorbers` & `--salsa-compat`)

```bash
# Standard SPICE absorber catalog as JSON
cgs survey \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --n-rays 12 \
  --seed 42 \
  --absorbers \
  --ions HI,OVI \
  --radial-bins 4 \
  --json

# Literal SALSA-compatible SPICE absorber catalog as CSV
cgs survey \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --n-rays 12 \
  --seed 42 \
  --salsa-compat \
  --ions HI,OVI \
  --csv
```

### Batch Survey From A Spec File

```bash
# One spec file: objects, sightline rules, ions, instrument. Real-cell rays, Voigt fits, tables, provenance.
cgs survey run examples/survey_cgm_hosted.toml --out cgm_hosted_survey

# Resume after an interruption (finished rays are skipped), or build tables from rays already on disk
cgs survey run examples/survey_cgm_hosted.toml --out cgm_hosted_survey
cgs survey run examples/survey_cgm_hosted.toml --out cgm_hosted_survey --collect-only

# Emit an sbatch array script (not submitted)
cgs survey run examples/survey_cgm_hosted.toml --out cgm_hosted_survey --slurm run.sbatch
```

Spec grammar, the real-cells versus stand-in gate, outputs and provenance: [BATCH_SURVEY.md](BATCH_SURVEY.md).

### Binned Radial Ensemble Statistics

```bash
# Plain text, CSV, JSON, or ApJ AASTeX deluxetable LaTeX
cgs radial-stats \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --ion OVI \
  --threshold 13.5 \
  --bins 0,50,100,150,200 \
  --rays-per-bin 8 \
  --model c23-fg20 \
  --latex
```

---

## 6. 2D Projected Field Maps (`cgs map` / `cgs maps`)

`cgs map` is a first-class alias for `cgs maps`.

```bash
# Mass-conservative cubic-spline SPH deposition to FITS
cgs map \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --field nH \
  --n-pix 64 \
  --deposition exact_cubic \
  --out /tmp/nh_map.fits \
  --json

# Ion column map with CLOUDY c23-fg20 and FITS 4.0 TAN WCS celestial coordinates
cgs map \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --field OVI \
  --model c23-fg20 \
  --n-pix 64 \
  --fits-2d \
  --ra-deg 180.0 \
  --dec-deg 25.0 \
  --out /tmp/ovi_wcs.fits \
  --json
```

---

## 7. 3D Volume Voxelization (`cgs volume` / `cgs voxelize`)

`cgs volume` is a first-class alias for `cgs voxelize`.

```bash
# 3D O VI density cube exported as FITS 4.0 WCS (3D)
cgs volume \
  --snapshot demo-cgm \
  --demo-cells 2000 \
  --field OVI \
  --model c23-fg20 \
  --resolution 16 \
  --center 0,0,0 \
  --out /tmp/ovi_cube.fits \
  --json

# Derived hydrodynamic field (Mach number)
cgs volume --snapshot demo-cgm --demo-cells 2000 --field Mach --resolution 16 --json
```

---

## 8. Scientific Backends, Managed Environments & Real-Tool Labs

```bash
# Probe local Python/native scientific backends (--refresh bypasses cached probes via ?refresh=true)
cgs backends --json
cgs backends --refresh --json

# Persist a per-toolkit execution mode override (auto | upstream | preview)
cgs backends --set pyneb=preview --json

# Reset all persisted mode overrides back to defaults
cgs backends --reset --json

# Inspect app-managed uv Python environment groups
cgs envs status --json

# List and inspect manifest-backed real-tool labs
cgs labs list --json
cgs labs inspect pyneb --json
```

---

## 9. Dual-Engine Toolkits (`cgs toolkit` & Dedicated Subcommands)

### Generic 46-Toolkit Dispatcher

```bash
# List all 46 mounted Dual-Engine toolkits and upstream-capable slugs
cgs toolkit list --json

# Check availability/bridge status for a toolkit (--refresh appends ?refresh=true)
cgs toolkit pyigm --status --json
cgs toolkit pyigm --status --refresh --json

# Run any toolkit with an inline JSON payload (or --payload @request.json)
cgs toolkit grizli --payload '{"preset_id":"niriss_glass_z185"}' --json
```

### Dedicated Toolkit Subcommands

```bash
# GalaPy panchromatic UV-to-radio SED
cgs galapy --preset highz_dsfg --json

# VoigtFit multi-component QSO/DLA fit as LaTeX table
cgs voigtfit --preset dla_z25 --latex

# THOR Voronoi Monte Carlo resonant-line RT
cgs thor --preset mgii_galactic_wind --photons 200 --json

# rbcodes CGM absorption spectroscopy
cgs rbcodes --preset cos_ovi_cgm --json

# CAMELS cosmological suite analysis
cgs camels --set-kind 1P --json

# Curated multi-step Agent Orchestrator workflow DAG templates
cgs orchestrator --json
```

---

## 10. Server Launch, JSON Error Envelope & Exit Codes

### Starting the Workstation Server

```bash
CGS_AUTH_TOKEN="replace-with-strong-token" \
  cgs serve --host 127.0.0.1 --port 8790 --snapshot demo-cgm --demo-cells 20000
```

### Exit-Code & `--json` Error Contract
Every `--json` command adheres to a deterministic exit-code and error envelope contract for CI and shell pipelines:

| Exit Code | Meaning | `--json` `stderr` Envelope |
| :---: | :--- | :--- |
| `0` | Success (`stdout` is valid JSON) | *(empty)* |
| `1` | Runtime, I/O, or network failure (e.g., missing file, unreachable `--url`) | `{"ok":false,"exit_code":1,"error":"..."}` |
| `2` | Usage or parameter validation error (e.g., unknown flag, invalid `--hi-model`, out-of-range `--snr`) | `{"ok":false,"exit_code":2,"error":"..."}` |

```bash
# Example: pipe JSON output straight into jq
cgs raycast --snapshot demo-cgm --demo-cells 2000 --hi-model cloudy --salsa-compat --json \
  | jq '{hi_model, hi_source, salsa_compat, absorbers: (.absorbers | length)}'
```
