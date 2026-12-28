# HaloSight — Pro-Studio UX & Remote/SSH Anti-Lag Architecture

An authoritative user and contributor guide to HaloSight's **4-Workspace Pro-Studio UX** (Waves 161–169) and **Remote / SSH Port-Forwarding Anti-Lag Architecture**, backed by live measurements from `cgs-server` on `sc021` (`127.0.0.1:8790`).

> **Related Guides:** [GUIDE.md](GUIDE.md) (full user guide) | [UPSTREAM_BENCHMARK_MATRIX.md](UPSTREAM_BENCHMARK_MATRIX.md) (raw `sc021` benchmark tables) | [CLI_COOKBOOK.md](CLI_COOKBOOK.md) (CLI recipes) | [API.md](API.md) (REST & SDK reference) | [DEPLOYMENT.md](DEPLOYMENT.md) (HPC & SSH tunneling)

---

## 1. 4-Workspace Pro-Studio UX

Every primary visualization pane in HaloSight now follows a unified studio interaction model: bounded 50-step Undo/Redo history, 60 fps client-side visual controls, semantic `data-cursor` affordances, and zero-flicker non-blocking updates.

### 1.1 2D Maps Workspace (`#2174`, `#2176`, `#2182`, `#2187`)

- **Full-Width Adaptive Canvas (`#2174`, `#2187`):** Collapsible desktop right-hand inspector rail expands the 1:1 map viewport area by **`+93.1%`** at `1440×900` without hiding the live colorbar or readout strip.
- **14-Colormap Studio & Dynamic Scaling (`#2182`):** Live client-side switching across 14 perceptually uniform and astrophysics colormaps, one-click `_r` colormap inversion, interactive `vmin`/`vmax` bounds (plus `Auto` 1st–99th percentile scaling), and `symlog` stretch for signed velocity or residual maps.
- **50-Step Aperture Undo/Redo/Clear (`#2176`):** Bounded 50-snapshot history stack for DS9-compatible circular/elliptical/box/slit apertures with 60 fps `requestAnimationFrame` drag and resize:
  - `Ctrl/Cmd+Z` — Undo last aperture edit
  - `Ctrl/Cmd+Shift+Z` / `Ctrl/Cmd+Y` — Redo aperture edit
  - `Delete` / `Backspace` — Clear / delete active aperture

### 1.2 3D Viewport (`#2194`)

- **50-Step Camera Undo/Redo (`CameraHistory`):** Every orbit, pan, zoom, and preset transition pushes a bounded camera snapshot (up to 50 steps) with `Ctrl/Cmd+Z` and `Ctrl/Cmd+Shift+Z` / `Ctrl/Cmd+Y` while the 3D view has focus, plus WCAG-compliant (`>= 24×24 px`) vertically stacked history controls.
- **280 ms Spherical-Slerp Canonical Presets:** Smooth spherical direction and radial interpolation (`280 ms` duration) across canonical orientations:
  - `1` — **Face-on**
  - `2` — **Edge-on**
  - `3` — **Isometric**
  - `0` — **Reset**
- **Interactive Adaptive DPR:** Automatically steps down WebGL2 device pixel ratio during active pointer drag or wheel zoom to hold interactive frame rates over high-DPI displays and remote desktop links, then restores full native sharpness on pointer settle.

### 1.3 Spectra Pane (`#2195`, `#2172`)

- **50-Step Zoom/Pan Undo/Redo (`SpectraHistory`):** Bounded 50-step viewport history for velocity zoom and pan states while the Spectra pane has focus:
  - `Ctrl/Cmd+Z` — Undo zoom/pan
  - `Ctrl/Cmd+Shift+Z` / `Ctrl/Cmd+Y` — Redo zoom/pan
  - `Ctrl/Cmd+0` — Reset spectrum zoom to full velocity window
- **Direct Manipulation:**
  - **Scroll wheel** — Zoom-to-cursor anchored at the hovered velocity
  - **Drag** — Pan across a zoomed spectrum
  - **`Shift+Drag`** — Velocity brushing / equivalent-width (EW) caliper mapped accurately to the active zoomed viewport
- **Hosted Option B Custom Raycasting (`#2172`, `#2195`):** Cast arbitrary 3D sightlines through hosted Hugging Face Option B `.cgs1` gas snapshots directly from the Spectra pane, surfaced with an explicit **`HOSTED-OPTION-B`** provenance badge (or a structured fallback notice when a hosted object does not yet publish a `.cgs1` gas bundle).

### 1.4 Analysis Workspace (`#2197`)

- **60 fps Client-Side Phase-Diagram Studio:** Re-renders $T$–$\rho$ phase diagrams entirely client-side at 60 fps when changing colormaps, toggling `_r` inversion, adjusting `vmin`/`vmax` bounds, or triggering `Auto` dynamic range scaling (including small ionization-fraction `f_ion` ranges) with zero server round-trips.
- **50-Step Undo/Redo (`AnalysisHistory`):** Bounded 50-snapshot history for phase-diagram view settings, ion/filter selections, and colormap bounds (`Ctrl/Cmd+Z` / `Ctrl/Cmd+Shift+Z` / `Ctrl/Cmd+Y` while the Analysis pane has focus).
- **Non-Blocking Loading:** Keeps existing charts interactive behind a subtle top loading hairline while fresh radial/phase data streams in.

### 1.5 Unified Discovery: Semantic Cursors, Command Palette & Shortcuts (`#2178`, `#2206`)

- **Semantic `data-cursor` Across All Panes (`#2178`):** Declarative `[data-cursor="..."]` tokens (`default`, `pointer`, `grab`, `grabbing`, `crosshair`, `not-allowed`, and directional resize states) defined in `ui/src/styles/contextual-cursors.css` and `portals/unified3d/index.html` ensure every interactive canvas, brush, aperture handle, and disabled control communicates its exact action before click.
- **Unified Shortcut Discovery (`#2206`):** All 4 workspaces are indexed in both:
  - **Command Palette (`Mod+K`):** Fuzzy-search and invoke 3D camera presets, 2D Maps aperture/colormap actions, Spectra zoom/brush/reset commands, and Analysis phase-diagram controls from anywhere.
  - **Keyboard Shortcuts Modal (`?`):** Dedicated workspace sections (`3D Viewport & Camera`, `2D Maps & Apertures`, `Spectra Pane`, `Analysis Workspace`, plus `Navigation` and `Studio & Export`) with explicit focus-scope labels (`While the 3D view has focus`, `2D Maps workspace`, `While Spectra pane has focus`, `While Analysis pane has focus`).

#### Quick Reference — Cross-Workspace Shortcuts

| Action | 3D Viewport | 2D Maps | Spectra Pane | Analysis Workspace |
| :--- | :--- | :--- | :--- | :--- |
| **Undo (50-step)** | `Ctrl/Cmd+Z` | `Ctrl/Cmd+Z` | `Ctrl/Cmd+Z` | `Ctrl/Cmd+Z` |
| **Redo (50-step)** | `Ctrl/Cmd+Shift+Z` / `Mod+Y` | `Ctrl/Cmd+Shift+Z` / `Mod+Y` | `Ctrl/Cmd+Shift+Z` / `Mod+Y` | `Ctrl/Cmd+Shift+Z` / `Mod+Y` |
| **Reset / Clear** | `0` (Reset view), `R` (Re-center) | `Delete` / `Backspace` (Clear aperture) | `Ctrl/Cmd+0` (Reset zoom) | Toolbar `Auto` (Reset `vmin`/`vmax`) |
| **Primary Direct Action** | `1` / `2` / `3` (Face / Edge / Iso) | Drag/resize aperture, `_r` invert, `symlog` | Scroll zoom, Drag pan, `Shift+Drag` brush | Colormap, `_r` invert, `vmin`/`vmax` |
| **Global Discovery** | `Mod+K` (Command Palette), `?` (Shortcuts Modal), `Alt+Shift+1..4` (Switch Workspace) | | | |

---

## 2. Remote / SSH Port-Forwarding Anti-Lag Architecture

Astronomers routinely run `cgs-server` on remote HPC nodes (e.g., ASU Sol, Perlmutter, Frontera) and connect over `ssh -L 8790:127.0.0.1:8790`. Over high-RTT SSH tunnels, uncached subprocess probes and uncompressed JSON payloads dominate perceived latency. Waves 161–169 eliminate those bottlenecks across three coordinated layers: **wire compression**, **server-side TTL caching**, and **client-side coalescing + idle warm-up + non-blocking UI**.

All numbers below were strictly measured against live `cgs-server` (`v0.8.2`) on `sc021` (`http://127.0.0.1:8790`). Full per-toolkit breakdowns are recorded in [docs/UPSTREAM_BENCHMARK_MATRIX.md](UPSTREAM_BENCHMARK_MATRIX.md).

### 2.1 Wire Compression (`CompressionLayer`)

`cgs-server` wraps its Axum router in `tower_http::compression::CompressionLayer` (`crates/cgs-server/src/lib.rs`, `CgsCompressionPredicate`), transparently gzip-compressing JSON and text payloads while skipping already-compressed binary assets.

| Endpoint | Decoded Size | Compressed Wire Size | Measured Gzip Wire Reduction |
| :--- | ---: | ---: | ---: |
| `GET /api/hosted/catalog` | ~1.07 MB | ~168.6 KB | **`84.21%`** (`84.23%` on `97e06427` run) |
| `GET /api/hosted/spectrum` | ~422.2 KB | ~51.3 KB | **`87.61%`** (`87.85%` on `97e06427` run) |
| `GET /api/backends/status` | 31,879 B | 3,504 B | **`89.01%`** |

For large numerical arrays (`/api/ray/cast`, `/api/spectrum`, `/api/maps/render`, `/api/maps/panel-grid`, `/api/raycast/compound`), HaloSight additionally negotiates lossless `Accept: application/x-cgs-bin` (`CGSBIN01`) zero-copy typed arrays on top of HTTP transport.

### 2.2 Server-Side `StatusProbeCache` (`#2201`, Verified in `#2221`)

Probing 46 Dual-Engine toolkits and Python/binary environments spawns subprocess checks that previously took **9.16 seconds** across a full sweep. PR `#2201` introduced `StatusProbeCache` (`crates/cgs-server/src/cache.rs`):

- **Bounded 60-second TTL cache** for `/api/backends/status` and all 46 `/api/toolkits/<id>/status` routes.
- **Direct observability header:** every response emits `x-cgs-cache: MISS` or `x-cgs-cache: HIT`.
- **Explicit bypass & atomic epoch invalidation:** pass `?refresh=true` to force a fresh probe (`HIT -> MISS`), and environment install/remove mutations bump an atomic invalidation epoch so stale probes cannot repopulate the cache.

#### Strictly Measured `sc021:8790` Speedup (`38ce582e` Uncached vs `97e06427` Warm Cache)

| Metric | Baseline (Uncached / Cold) | Warm `StatusProbeCache` (`HIT`) | Measured Speedup |
| :--- | ---: | ---: | ---: |
| **46-toolkit `/status` total sweep** | `9,161.45 ms` | `44.06 ms` | **`207.93x`** |
| **46-toolkit `/status` median** | `97.90 ms` | `0.94 ms` | **`104.15x`** |
| **46-toolkit `/status` max** | `1,152.44 ms` | `1.21 ms` | **`952.43x`** |
| **`GET /api/backends/status`** | `127.13 ms` (cold `MISS`) | `1.65 ms` (warm `HIT`) | **`77.05x`** |

### 2.3 Client-Side Coalescing, Idle Warm-Up & Non-Blocking Loading (`#2180`, `#2209`, `#2217`)

- **In-Flight `RequestCoalescer` (`#2209`, `ui/src/lib/requestCoalescer.ts`):**
  - Deduplicates concurrent GET requests for identical status/env keys into a single in-flight HTTP call over the SSH tunnel.
  - Maintains a bounded short-TTL JSON cache (default `15 s`, max `128` entries); rejected requests are never cached.
  - Per-caller `AbortSignal` cancels only that caller's awaited promise without aborting a shared in-flight request needed by sibling components.
  - `refresh: true` bumps the key generation (preventing older in-flight responses from clobbering fresh data) and forwards `?refresh=true` to bypass the server-side `StatusProbeCache`.
- **Post-Paint `scheduleIdleWarmup()` (`#2217`, `ui/src/lib/idleWarmup.ts`):**
  - Schedules a single low-priority background warm-up after initial paint via `requestIdleCallback` (timeout `3,000 ms`, `setTimeout(..., 1500)` fallback) to pre-warm `/api/backends/status`, `/api/envs`, and `/api/envs?sizes=1`.
  - Respects `navigator.connection?.saveData` and `document.hidden` (skipping if Data Saver is active or the tab is backgrounded), supports cancellation via `AbortSignal` / `handle.cancel()`, and fails silently when offline.
- **Non-Blocking Stale-While-Revalidate UX (`#2180`, `#2217`):**
  - Interactive panes render a thin non-blocking loading hairline over the current view while aborting superseded requests with `AbortController`, avoiding modal spinners or blank flashes.
  - Initial panel mounts (e.g., Managed Environments and status tables) render shimmer loading skeletons with zero layout shift until warm cache data resolves.

---

## 3. 4-Way Hosted Option B Parity Reference

Custom sightline raycasting through hosted Hugging Face Option B `.cgs1` gas bundles is available with full feature and provenance parity across all four HaloSight interfaces:

| Interface | Entry Point | PR | Key Capabilities |
| :--- | :--- | :---: | :--- |
| **Server API** | `POST /api/hosted/raycast` | `#2172` | Accepts `object_id`, optional `base_url`/`bundle_url` (confined to `HF_ALLOWED_PREFIX` to block SSRF), explicit `p0`/`p1` endpoints (in physical kpc) or normalized `impact_b` fraction (`0.0..=1.5` of `0.85 * box_size_kpc / 2`), `ions`, `instrument`, `snr`, `prefer_local`. Returns `HOSTED-OPTION-B` provenance on hit, or structured HTTP `404` `hosted_option_b_unavailable` with checked candidate URLs when no `.cgs1` bundle is published. |
| **Desktop / Web GUI** | Spectra Pane custom raycast controls | `#2195` | Cast custom sightlines interactively on hosted objects, read the source in the status line ("Hosted simulation cells"), and zoom/pan/brush with 50-step Undo/Redo. |
| **Headless CLI** | `cgs raycast hosted` | `#2203` | Scriptable in-process or remote (`--url`) execution with `--object-id`, `--b-kpc` or `--p0`/`--p1`, `--ions`, `--instrument`, `--prefer-local`, `--json`. Also supports `cgs toolkit <slug> --status --refresh` for `#2201` cache bypass. |
| **Python SDK** | `CgsClient.hosted_raycast()` | `#2200`, `#2213` | Typed client method (`113` public methods) with automatic gzip decompression (`Accept-Encoding: gzip`), `toolkit_status(slug, refresh=True)`, and runnable science workflows in `python/cgs_client/examples/`. |

### 3.1 CLI Example (`cgs raycast hosted`)

```bash
# Cast a custom sightline at impact parameter b = 45 kpc against a running server
cgs raycast hosted \
  --url http://127.0.0.1:8790 \
  --object-id cgm-488530 \
  --b-kpc 45.0 \
  --ions HI,MgII,OVI \
  --json

# Explicit two-point sightline (p0 -> p1 in kpc) with offline SSD cache-only check
cgs raycast hosted \
  --object-id cgm-488530 \
  --p0 -25,0,-150 \
  --p1 25,0,150 \
  --prefer-local \
  --json

# Force a fresh server-side status probe (bypassing StatusProbeCache)
cgs toolkit trident-yt --status --refresh --json
```

### 3.2 Python SDK Example (`CgsClient.hosted_raycast`)

```python
from cgs_client import CgsClient

client = CgsClient("http://127.0.0.1:8790")

# Custom Hosted Option B sightline at b = 45 kpc using explicit p0/p1 (kpc)
# (gzip-compressed automatically). Note: `impact_b` is a dimensionless normalized
# fraction in [0.0, 1.5] scaled by `0.85 * (box_size_kpc / 2)` (e.g. `impact_b=0.25`),
# whereas `p0`/`p1` specify physical coordinates in kpc.
result = client.hosted_raycast(
    object_id="cgm-488530",
    p0=[45.0, 0.0, -150.0],
    p1=[45.0, 0.0, 150.0],
    ions=["HI", "MgII", "OVI"],
    prefer_local=False,
)

# Bypass StatusProbeCache when verifying newly installed upstream packages
status = client.toolkit_status("trident-yt", refresh=True)
```

For end-to-end runnable workflows demonstrating Hosted Option B raycasting and upstream toolkit provenance inspection, see:

- [`python/cgs_client/examples/hosted_option_b_sightline_workflow.py`](../python/cgs_client/examples/hosted_option_b_sightline_workflow.py) (`#2213`)
- [`python/cgs_client/examples/upstream_toolkit_provenance_workflow.py`](../python/cgs_client/examples/upstream_toolkit_provenance_workflow.py) (`#2213`)

### 3.3 Server API Verification (`curl`)

```bash
# Confirm gzip compression and x-cgs-cache: HIT on warm status probe
curl -sI -H "Accept-Encoding: gzip" http://127.0.0.1:8790/api/backends/status \
  | grep -iE 'content-encoding|x-cgs-cache'

# Force a cache-bypass probe (x-cgs-cache: MISS)
curl -sI -H "Accept-Encoding: gzip" "http://127.0.0.1:8790/api/backends/status?refresh=true" \
  | grep -iE 'content-encoding|x-cgs-cache'
```
