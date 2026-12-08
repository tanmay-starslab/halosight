# `cgs-client` — Zero-Dependency Python SDK for HaloSight

A lightweight, stdlib-first Python SDK for driving a local or HPC **HaloSight (`cgs-server`)** instance from Jupyter notebooks, analysis scripts, and automated pipelines.

## Features
- **Zero hard dependencies:** REST client over `urllib.request` (with automatic `Accept-Encoding: gzip` bounded decompression) and RFC 6455 `/ws/live` JSON-RPC 2.0 over stdlib `socket`/`ssl`.
- **Optional NumPy integration:** Push arbitrary 3D NumPy arrays directly into HaloSight (`push_numpy_volume`) and retrieve live 2D projection frames as `numpy.ndarray` (`get_frame`).
- **`yt` / `Trident` LightRay import:** Send any `.h5` LightRay straight into HaloSight's 16-ion exact Voigt synthesizer (`load_trident_lightray`).
- **3D FITS IFU Moment Maps & Spaxels:** Load MUSE / KCWI / iMaNGA / ALMA / VLA FITS datacubes and query Moment-0/1/2 maps and 1D spaxel spectra (`load_ifu`, `ifu_moments`, `ifu_spaxel`).
- **46 Dual-Engine Astronomy Toolkits:** Uniform `toolkit_status(slug)`, `toolkit_run(slug, payload, prefer_upstream=True, engine_mode="upstream")`, and `toolkit_upstream(slug, payload)` access across all 46 canonical slugs in `CANONICAL_TOOLKIT_SLUGS` (35/46 real-upstream slugs listed in `REAL_UPSTREAM_TOOLKIT_SLUGS`), plus dedicated convenience wrappers for 16 toolkits (`agama`, `dsps`, `galapy`, `galax`, `grizli`, `halox`, `linetools`, `msaexp`, `pianistpy`, `powderday`, `pyigm`, `rascas`, `rbcodes`, `smart`, `thor`, `voigtfit`).
- **Wave 151–157 Science & Volume Parity:** Explicit H I neutral-fraction model selection (`hi_model="snapshot"` or `"cloudy"`), opt-in literal `biboyd/SALSA` SPICE absorber extraction (`salsa_compat=True`), and `tng50-viz/2` dynamic local-HDF5 volume inspection (`local_viz_manifest`, `local_viz_luts`, `local_viz_emissivity_meta`).
- **Hosted Option B Custom Raycasting & Probe Refresh:** Trace arbitrary 3D sightlines on Hugging Face Option B (`CGS1`) gas bundles via `hosted_raycast(object_id, p0=..., p1=..., ions=..., prefer_local=...)` with structured `HostedRayCastUnavailableError` handling (or `raise_on_unavailable=False`), and bypass cached status probes via `toolkit_status(slug, refresh=True)` and `backends_status(refresh=True)`.
- **First-class JupyterLab / IPython Ergonomics:** Embed the interactive HaloSight Workbench directly in notebook cells with `embed_workbench(...)` / `HaloSightWidget` / `client.embed(...)`, and inspect structured API responses as clean, strictly HTML-escaped `_repr_html_()` summary cards (`CgsResponse`) with zero extra dependencies.

## Quickstart

```python
from cgs_client import CANONICAL_TOOLKIT_SLUGS, REAL_UPSTREAM_TOOLKIT_SLUGS, CgsClient

with CgsClient("http://127.0.0.1:8790") as cgs:
    print(cgs.health())
    manifest = cgs.local_viz_manifest(n=64, model="c23-fg20")
    assert manifest["schema"] == "tng50-viz/2"

    ray = cgs.cast_ray(
        object_id="cgm-488530",
        scale="CGM",
        origin_kpc=[-200.0, 45.0, 0.0],
        direction=[1.0, 0.0, 0.0],
        length_kpc=400.0,
        resolving_power=20_000.0,
        snr=30.0,
        hi_model="cloudy",
        include_absorbers=True,
        salsa_compat=True,
    )
    ovi = next(s for s in ray["spectra"] if s["name"] == "OVI")
    print(f"O VI log10(N) = {ovi['log10_n_cm2']:.2f}, EW = {ovi['ew_angstrom']:.3f} A")

    # Query or run any of the 46 Dual-Engine Toolkits (35/46 real-upstream)
    assert len(CANONICAL_TOOLKIT_SLUGS) == 46
    assert len(REAL_UPSTREAM_TOOLKIT_SLUGS) == 35
    status = cgs.toolkit_status("galapy")
    sed = cgs.toolkit_run("colossus", {}, prefer_upstream=True)
    rb = cgs.rbcodes_run(preset_id="cos_ovi_cgm")
    dsps = cgs.dsps_run(preset_id="mw_starforming_z0")
```

Run the end-to-end Wave 151–157 SDK tour offline (`--dry-run`) or against a live server:

```bash
python3 python/cgs_client/examples/wave157_sdk_tour.py --dry-run
python3 python/cgs_client/examples/wave157_sdk_tour.py --url http://127.0.0.1:8790 --hi-model cloudy
```

## Science Workflow Examples

Runnable, stdlib-only scripts under `python/cgs_client/examples/`:

- **[`examples/hosted_option_b_sightline_workflow.py`](examples/hosted_option_b_sightline_workflow.py):** Traces multi-impact-parameter CGM sightlines via `hosted_raycast(...)` with automatic gzip compression, falls back honestly to catalog spectra on `HostedRayCastUnavailableError`, and exports a CSV summary with provenance metadata.
- **[`examples/upstream_toolkit_provenance_workflow.py`](examples/upstream_toolkit_provenance_workflow.py):** Queries `backends_status(refresh=True)` and `toolkit_status(..., refresh=True)`, classifies `real_upstream` vs `analytical_preview` provenance across toolkits, executes a toolkit run with `prefer_upstream=True`, and exports a reproducible JSON provenance report.
- **[`examples/wave157_sdk_tour.py`](examples/wave157_sdk_tour.py):** Walkthrough of `tng50-viz/2` manifests, `hi_model`, `salsa_compat`, and real-upstream toolkit dispatch (`--dry-run` supported).

```bash
python3 python/cgs_client/examples/hosted_option_b_sightline_workflow.py \
  --url http://127.0.0.1:8790 \
  --object-id cgm-tng50_halo_342447 \
  --impact-b-kpc 25 50 100 150 \
  --output-csv sightlines.csv

python3 python/cgs_client/examples/upstream_toolkit_provenance_workflow.py \
  --url http://127.0.0.1:8790 \
  --toolkits colossus pyigm cloudy \
  --run-toolkit colossus \
  --refresh \
  --output-json provenance_report.json
```

## Dual-Engine Toolkit Helpers

- **Generic API (all 46 slugs):** `cgs.toolkit_status(slug)` and `cgs.toolkit_run(slug, payload)` work for every slug in `CANONICAL_TOOLKIT_SLUGS`.
- **Dedicated Convenience Pairs (16 toolkits):** `agama_status`/`agama_run`, `dsps_status`/`dsps_run`, `galapy_status`/`run_galapy`, `galax_status`/`galax_run`, `grizli_status`/`grizli_run`, `halox_status`/`halox_run`, `linetools_status`/`run_linetools`, `msaexp_status`/`run_msaexp`, `pianistpy_status`/`pianistpy_run`, `powderday_status`/`powderday_run`, `pyigm_status`/`run_pyigm`, `rascas_status`/`run_rascas`, `rbcodes_status`/`rbcodes_run`, `smart_status`/`run_smart`, `thor_status`/`run_thor`, and `voigtfit_status`/`voigtfit_run`.

## JupyterLab & IPython Notebook Ergonomics

`cgs_client` implements IPython's `_repr_html_()` protocol using only the Python standard library (zero `ipywidgets` or external frontend dependencies):

```python
from cgs_client import CgsClient, embed_workbench

# 1. Embed the HaloSight Workbench iframe directly in a notebook cell
embed_workbench(
    "http://127.0.0.1:8790",
    workspace="spectra",
    object_id="cgm-488530",
    height=680,
)

# 2. Or embed directly from an existing client and inspect rich response cards
client = CgsClient("http://127.0.0.1:8790")
client          # renders a connection summary card (never exposes bearer tokens)
client.health() # returns a dict-compatible CgsResponse with a status badge card
client.embed(workspace="3d", object_id="cgm-488530", height=720)
```

- **Strict XSS safety & secure auth handoff:** All URLs are validated to `http://` or `https://` without embedded credentials, `iframe` elements include `sandbox`, `allow="clipboard-write; fullscreen"`, `allowfullscreen`, and `referrerpolicy="no-referrer"`, and every user- or server-supplied string is escaped via `html.escape(..., quote=True)`. When `CgsClient` holds a `CGS_AUTH_TOKEN`, `client.embed()` mints a short-lived single-use `/api/auth/embed-ticket` handoff ticket (redeemed via `/auth/embed` into an `HttpOnly` `cgs_token` cookie) instead of exposing the bearer token in HTML or notebook outputs.
- **100% `dict` compatibility:** `CgsResponse` subclasses `dict`, so `isinstance(resp, dict)`, `resp == {...}`, indexing, and `json.dumps(resp)` continue to work identically.

## Error Handling

- **REST methods** raise `CgsError(status_code, message, payload)` for HTTP 4xx/5xx responses, network/transport errors (`status_code == 0`), or invalid/non-finite JSON responses. `hosted_raycast(...)` raises the `CgsError` subclass `HostedRayCastUnavailableError` (exposing `object_id`, `fallback_reason`, `checked_urls`, and `oracle_note`) when no Option B gas bundle is available, unless `raise_on_unavailable=False` is passed.
- **`/ws/live` JSON-RPC methods** (`ping_live`, `get_live_state`, `set_field`, `sync_ui_state`, `set_sightline`, `set_camera`, `set_projection_bounds`, `get_frame`) raise:
  - `LiveRpcError(code, message, data)` for JSON-RPC error replies from the server,
  - `PermissionError` when WebSocket authentication fails (HTTP 401/403),
  - `ConnectionError` / `TimeoutError` / `OSError` for WebSocket transport errors,
  - `ValueError` / `json.JSONDecodeError` for malformed or non-finite JSON frames.
- **Input validation** (invalid `base_url`, CR/LF in tokens, unknown `toolkit_id` / `task_id`, non-finite `NaN`/`Infinity` values) raises `ValueError`.
