# HaloSight — HTTP, WebSocket & CLI Reference

`cgs-server` exposes a JSON + binary HTTP REST API and two WebSocket channels (`/ws/telemetry` and `/ws/live`), while `cgs-cli` (`cgs`) provides headless scripting and benchmarking directly against `cgs-core`. This document covers the core endpoints; see [`crates/cgs-server/src/lib.rs`](../crates/cgs-server/src/lib.rs) for the complete server route table.

Default bind address: `http://127.0.0.1:8790` (override with `CGS_BIND` or `--host` / `--port`).

Requests whose `Origin` is not loopback, Tauri (`tauri://localhost`, `http://tauri.localhost`, `https://tauri.localhost`) or listed in `CGS_CORS_ORIGINS` get `403`, and on a loopback bind so do requests whose `Host` is not a loopback IP, `localhost`, `tauri.localhost` or a `CGS_CORS_ORIGINS` host (DNS-rebinding guard). On a non-loopback bind (`--host 0.0.0.0`), `is_cors_origin_allowed_for_bind` also rejects loopback `Origin`s (`http://127.0.0.1[:port]`, `http://localhost[:port]`, `http://[::1][:port]`) on `POST`s and WebSockets with `403` unless `CGS_CORS_ALLOW_LOCALHOST=1` is set or the origin is explicitly listed in `CGS_CORS_ORIGINS`.

### When the server has no data

A route that has nothing real to answer with says so. It never answers with made-up gas, stars, spectra or rows in their place. The body is `{ "error": "<what is missing and what to do next>", "code": "<stable code>" }`:

| `code` | Status | Meaning |
| :--- | :---: | :--- |
| `no_snapshot` | `409` (`412` on `/api/ray/cast`, `/api/raycast*`, `/api/spectrum`, `/api/export/fits-*`, `/api/roi/*`, `/api/volume*` and `/api/local-viz/superres`) | The route reads the opened snapshot and none is open. Open a file, or name a demo. |
| `no_object_cells` | `404` | `object_id` names an object whose gas cells this server does not hold. Hosted galaxies: `/api/hosted/raycast`, `/api/maps/*` with `source: "hosted_cells"`. `/api/analysis/radial-profiles` answers it for a hosted object named in `halo_meta`. |
| `no_ifu_cube` | `409` or `412` | No IFU cube is open. |
| `no_history`, `no_catalog` | `409` | No merger tree is loaded, or no loaded catalogue has the columns. |
| `no_stars`, `no_black_holes` | `422` | The opened snapshot lacks the particles this route needs. |
| `no_star_ages` | `422` | The file records no ages for its stars: the spectrum of `/api/nebular/sed` and `/api/nebular-sed/analyze`, the metal budget of `/api/chem/*` on the snapshot, the star age map of `/api/maps/*`, and `/api/sps/mock-image` and `/api/sps/export` on a snapshot whose stars have no age column. |
| `no_bfield` | `422` | The opened snapshot has no magnetic field: maps, volumes, FITS exports and brick trees of `Bmag` or `PlasmaBeta`, `/api/mhd/*`, `/api/radio/synchrotron`, `/api/radio/fits`, `/api/dust-pol/*` on the snapshot, and `/api/cr/*` on the snapshot without `b0_ug`. |
| `no_sfr` | `422` | The opened snapshot has no star formation: `/api/outflows/analyze` and `/api/outflows/loading` without `sfr_override_msun_yr`, `/api/nebular*` when the file records no rates, and `/api/cr/*` on the snapshot without `sfr_msun_yr`. |
| `no_hot_gas` | `422` | The opened snapshot has fewer than 128 cells, no hot gas at its centre, or gas cooler than 0.8 keV, the lowest temperature that `/api/xrism/*` models. |
| `not_gas` | `422` | The opened file is a FITS cube. It holds brightness, so it can be drawn in 3D but not computed with. |
| `archive_unreachable` | `503` | A TAP service or spectrum archive did not answer, or the server is set to stay offline. |

`stars.levels` in the 3D manifest is empty for a file without star particles. Fields that a file does not support are `null`: `rm_abs_rad_m2` of `/api/frb/halo-profile` without a magnetic field, and `disperse` of `/api/analysis/environment` without a DisPerSE catalogue. An unknown preset name in the lensing, cosmic ray, blind finder, morphology and environment routes is a `400` that lists the valid names.

`/ws/live` answers the same words as a JSON-RPC error with the code in `error.data.code`.

A snapshot file is held to the same rule. An `.npz` without `nh_cm3`, `temp_k`, `hsml_kpc` or `mass_msun`, or an HDF5 snapshot whose gas has no density, mass, or temperature and internal energy, is refused with the name of the missing field. Velocities (0 km/s), gas metallicity (0.3 solar), star ages (5 Gyr) and star metallicity (solar) may be assumed; each assumption is listed in `streaming_stats.unit_warnings` of the reply. The nebular spectrum, the metal budget and the star age map refuse assumed ages (`no_star_ages`). `/api/sps/mock-image` and `/api/analysis/morphology` still answer and say so in `star_ages_note` (in `photometry` for the morphology): "Star ages not recorded, 5 billion years assumed". The key is absent when the file records ages. With it, the mock image and its CSV and LaTeX exports leave out the mass-weighted and light-weighted ages. Stars without a mass are left out.

A file whose gas records no star formation rates still has an `SFR` field, estimated from its dense, cool gas (Springel and Hernquist 2003). Every reply that shows it says so in `sfr_estimate`: "Star formation rate estimated from gas density" (header `x-cgs-sfr-estimate` on cubes, `SFRNOTE` card or comment in FITS files, `cgs-settings` in PNG files, first lines of CSV files, and the file name). The key is absent when the file records rates. In the 3D manifest it is in `gas.fields.SFR`.

Demo data is returned only to a request that names it: `object_id: "demo-cgm"` (`demo-icm`, `demo-ism`, `demo-igm`, or `demo-<any id>` for gas generated from that id), `demo_scale`, `demo_preset`, `demo_bundle`, `demo_id`, a `source` or `preset` that starts with `demo`, `fallback_preset`, `use_demo_if_unloaded: true`, and `prefer_offline: true` on the archive routes. Such a reply says it is a demo (`synthetic: true`, `snapshot_source`, `source_mode: "demo"` or the name), file names start with `demo-` or contain `demo`, and CSV files start with `# Demo gas, not a simulation`.

---

## 1. Health, Telemetry & Cache Management

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/api/health` | `GET` | Engine health status and version (`cgs-core-rust`). |
| `/api/check-update` | `GET` | Checks GitHub Releases for newer desktop/server versions. |
| `/api/telemetry` | `GET` | 10 s TTL-cached diagnostics (`rss_mb`, `ram_used_mb`, `cache_files`, `cache_mb`, `uptime_sec`, `core_version`, CPU cores, active snapshot &amp; perf counters; `0.19 ms` p50 cached). |
| `/api/stats` | `GET` | Live SSD cache diagnostics (`cache_files`, `cache_mb`, per-scale breakdown `scales`, `core_version`, `process_rss_mb`). |
| `/api/cache/clear` | `POST` | Purges cached files strictly inside the configured `cache_dir` and invalidates telemetry TTL (`{ cleared_files, freed_mb }`). |
| `/ws/telemetry` | `WS` | 1 Hz server-pushed telemetry stream consumed by the opt-in GPU/FPS Perf HUD. |

---

## 2. Physics, CLOUDY (c17.03 / c23.01) & Kinematics Endpoints

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/api/ions` | `GET` | Atomic constants ($\lambda_0$, $f_{\mathrm{osc}}$, $\Gamma$, mass, solar abundance) for all 16 UV/EUV/X-ray ions. |
| `/api/lines` | `GET` | The cited `halosight-v1` absorption line list (`?list=halosight-v1`, the only list): per line `id`, `ion`, `element`, `stage`, `lambda_a`, `f_osc`, `gamma_s`, `gamma_kind`, `e_lower_cm1`, `multiplet`, `band`, `source`, `source_ref`, `citation`, `notes` (the caveats that hold on every ray) and `availability` per ionization model (`{"available": true, "via": "engine_ion"\|"stage_table"}` or `{"available": false, "reason": "..."}`). Also `count`, `models`, `default_model` and `max_lines_per_request` (64). |
| `/api/emission-lines` | `GET` | CLOUDY c17.03 metadata and default SB ranges for all 12 emission lines (`Ha_6563` .. `FeXXV_1.85`). |
| `/api/cloudy/models` | `GET` | Lists available ionization grids (`c23-fg20`: CLOUDY c23.01 / FG20, the default; `c17-fg11`: CLOUDY c17.03 / FG11, same deck and axes, 16 ions only) with provenance metadata. |
| `/api/cloudy/ion-locus` | `GET` | Exact CLOUDY 2D `(log T, log nH)` ionization fraction slice (`?ion=OVI&z=0.0&model=c17-fg11\|c23-fg20`) returning `model`, `model_label`, `log_nh_axis`, `log_t_axis`, `grid`, `f_max`, `cie_peak_log_t`, and `pie_peak_log_nh`. |
| `/api/cloudy/ion-ratio` | `GET` | Exact CLOUDY CIE &amp; PIE ion-to-ion ratio bands (`?ion_num=OVI&ion_den=HI&z=0.0&log_z=-0.5&model=c17-fg11\|c23-fg20`) with Asplund (2009) solar abundances, returning `[min, max, peak]` bands and peak loci. |
| `/api/cloudy/ion-fractions` | `GET` | Exact CLOUDY 16-ion ionization fraction vector (`?log_nh=-3.8&log_t=5.45&log_z=0.0&z=0.0&model=c17-fg11\|c23-fg20`, `c23-fg20` default, aliases `log_z_sun`, `redshift`) interpolated as in [`IONS_AND_LINES.md`](IONS_AND_LINES.md) section 4 with bounds clamping and finite-parameter validation, returning `{ model, model_label, log_nh, log_t, log_z, z, fractions: [{ ion, f_ion, log_f_ion }] }`. |
| `/api/cloudy/emissivities` | `GET` | Exact CLOUDY 12-line volume emissivities &amp; projected surface brightnesses (`?log_nh=-2.5&log_t=4.5&log_z=-0.5&path_kpc=15.0&z=0.0&model=c17-fg11\|c23-fg20`, `c17-fg11` default: emission lines keep the embedded c17.03 emissivity table, aliases `log_z_sun`, `redshift`) with reference facility `5σ` detectability limits (`MUSE`, `KCWI`, `Aspera`, `Athena X-IFU`). |
| `/api/science/ppv/fits` | `POST` | Mock emission PPV cube of the active snapshot for one single-transition CLOUDY line (`{ line, instrument?, view?, width_rvir?, n_pix?, n_chan?, dv_kms? }`) as FITS with `RA---TAN`/`DEC--TAN`/vacuum `WAVE` WCS, in `10**(-20) erg / (Angstrom arcsec2 cm2 s)`. Summed over wavelength it equals the `SB_<line>` column map with the default `fast` deposition; summed doublets are refused. The same body under `ppv` in `POST /api/ifu/load` opens the cube in the IFU viewer. |
| `/api/kinematics/cog` | `GET` | Exact adaptive-quadrature Voigt Curve of Growth (`?ion=OVI&b=10,25,50`) across $\log_{10} N \in [11.5, 21.5]$ (`61` points) returning `{ ion, lambda0_a, f_osc, gamma_s, log_n_grid, curves }`. |
| `/api/kinematics/xcorr` | `POST` | Zero-mean normalized multi-ion velocity cross-correlation $\xi(\Delta v)$ on absorption decrements $d(v) = \max(0, 1 - F(v))$ with parabolic sub-pixel peak interpolation (`{ vel_kms, flux_a, flux_b, max_lag_kms }`) returning `{ dv_peak_kms, r_max, fwhm_kms, lags_kms, xi, aligned }`. |
| `/api/kinematics/azimuthal` | `POST` | Folded azimuthal CGM bimodality profile $\Phi \in [0^\circ, 90^\circ]$ (`{ az_deg, log_n, threshold, n_bins }`) returning per-bin median/IQR $\log_{10} N(\Phi)$, covering fraction $f_c(\Phi)$ with 68% Wilson CI, and Major (`0°–30°`) vs. Minor (`60°–90°`) Mann-Whitney U $z$-score &amp; two-sided $p$-value. |
| `/api/kinematics/thermal-decomp` | `POST` | Exact multi-element thermal vs. non-thermal line-width decomposition ($b^2 = 2 k_B T / m + b_{\mathrm{nt}}^2$) for a single light/heavy ion pair or batch `{ pairs: [...] }`, returning `temperature_k`, `log_t_k`, `err_log_t`, `b_th_light_kms`, `b_th_heavy_kms`, `b_nt_kms`, `err_b_nt_kms`, `f_thermal`, `regime`, and `is_upper_limit_t`. |
| `/api/ray/cast` | `POST` | 3D sightline ray-cast with the [sightline estimator](SIGHTLINE_ESTIMATORS.md) of the data (`?model=c17-fg11\|c23-fg20`) + 16-ion FP64 Weideman Voigt synthesis + kinematics (`ew_ma`, `dv90_kms`, `log_n_aod`) + 1D `los_profile` (`<= 256` extrema-preserving `LosSample` points). Optional `lines` (at most 64 ids of `/api/lines`) and `line_list` add `line_spectra`: see "Lines beyond the 16 ions". |
| `/api/spectrum` | `GET` / `POST` | Synthesize or query 16-ion absorption spectra and `los_profile` for the active local snapshot. |
| `/api/spectrum/export` | `POST` | Observer-ready 1D absorption spectrum exporter (`format: "fits" \| "ascii"`). Returns a 2880-byte-padded standard FITS file (`application/fits`, `BITPIX=-32`, `NAXIS=2`, rows `[WAVE_OBS_A, FLUX, ERROR, TAU]` + full WCS/astrophysical header cards) or VPFIT/`linetools`-ready TSV/ASCII `.dat` (`text/plain`). |
| `/api/roi/histogram` | `POST` | Pure-Rust 3D ROI gas-cell histograms (`log_nh`, `log_t`, `log_z`), quantiles (`p16`/`p50`/`p84`/IQR), and iterative `3σ` sigma-clipped statistics (`cgs-core::roi`). |
| `/api/ray/bundle` | `POST` | `rayon`-parallel `n×n` (`3×3`, `5×5`, `8×8`) ROI sightline bundle across all 16 ions returning median + IQR flux/optical depth $\tau(v)$, covering fraction $f_c$, and per-ray $\log_{10} N$. Takes `model` (`c23-fg20` default, `c17-fg11`) and returns it. |

### Sightline estimator

Every route that casts rays takes `estimator` (`auto`, `kernel` or `nearest_cell`, default `auto`) and returns `estimator: { id, reason, gas_kernel }`. `provenance.column_estimator` repeats the id.
`auto` integrates the smoothing kernel of each particle when the data records one, crosses each cell's own box when it records cubic grid cells, and uses the nearest cell otherwise. `kernel` on data without a usable record is a 422 that says what is missing.
Definitions, kernels per code, measurements and limits: [SIGHTLINE_ESTIMATORS.md](SIGHTLINE_ESTIMATORS.md).
Survey CSV exports end with an `estimator` and a `cold_phase` column, spectrum FITS files carry `ESTIMATR` and `SFGAS`.

### Star-forming gas

Every reply that computes ions from cells names the rule its star-forming gas follows in `cold_phase` (header `x-cgs-cold-phase` on cubes, `SFGAS`, `SFGAS2`, ... cards in FITS files, which split the text after 64 characters). It starts with the model (`sh03_eeos`, `eagle_polytrope`, `simba_pressurized_ism`) and says how the cells were recognised, or with `none:` for gas that is not on an effective equation of state, or with `not applied:` and the reason when the data do not say which cells are on it. The rule and the choice per suite are in [IONS_AND_LINES.md](IONS_AND_LINES.md), section 3.

Every spectrum also carries the turbulent broadening it was made with as `b_turb_kms` ([LINE_WIDTHS.md](LINE_WIDTHS.md)); exports of spectra name both. For rows a client sends to `/api/vo/votable`, `b_turb_kms` and `estimator` in the request say what made them.

### Lines beyond the 16 ions

`POST /api/ray/cast`, `POST /api/raycast` and `POST /api/hosted/raycast` accept two optional fields:

```json
{ "lines": ["OVI_1037", "HI_1025", "SII_1259", "MgX_609"], "line_list": "halosight-v1", "model": "c23-fg20" }
```

- `lines`: at most 64 line ids from `GET /api/lines`. `line_list`: `halosight-v1` (the default and the only list).
- The instrument settings are the request's own `synthesis` block (velocity window, pixels, `resolving_power` per band or a tabulated COS `lsf`, `snr` per resolution element, `noise_seed`, `b_turb_kms`, 0 when left out: [LINE_WIDTHS.md](LINE_WIDTHS.md)); the hosted route also takes its `instrument`, `snr` and `b_turb_kms` shorthands. Every spectrum in a response carries the `b_turb_kms` it was made with. Each line draws its noise from `noise_seed` plus a hash of its id, so a line's noise does not change when other lines are added.
- The response gains `line_spectra`, one entry per id in request order, with the arrays of a 16-ion spectrum (`velocity_kms`, `tau`, `flux_true`, `flux_lsf`, `flux_observed`, `flux_err`, `log10_n_cm2`, `ew_angstrom`, `v_centroid_kms`, `dv90_kms`) and its provenance:

| Field | Meaning |
| :--- | :--- |
| `line_id`, `line_list`, `ion`, `element`, `stage`, `band`, `lambda_a`, `f_osc`, `gamma_s` | The line and the atomic data used. |
| `atomic_source` | Citation of the table the atomic data were copied from (Morton 2003, Verner et al. 1996 or NIST ASD). |
| `ion_model` | Ionization model the densities come from (`c17-fg11` or `c23-fg20`): always the requested one. |
| `density_source` | `engine_ion`: the line belongs to one of the 16 ions and uses the ray's own density of that ion, so O VI 1037 has the O VI 1032 column and the Lyman series follows `hi_model`. `stage_table`: `n_H (n_X / n_H) f_stage` from the all-stage CLOUDY c23.01 / FG20 table. |
| `abundance_source` | `tracked` (the cell's own C, N, O, Ne, Mg, Si or Fe mass fraction), `solar_scaled` (GASS10 photospheric ratio times the cell metallicity: S, Na, Al, P, Ar, Ca, Ti, Cr, Mn and Zn, and every metal when the snapshot tracks no elements) or `hydrogen`. |
| `notes` | Caveats on this line and ray: `density_follows_hi_source` (hydrogen lines: H I is the snapshot's own neutral fraction unless `hi_model` says otherwise, whatever the ion model; see the response's `hi_source`), `no_dust_depletion` (Mg, Si, Na, P, Ar, Zn and the next group: every atom is counted in the gas phase), `strongly_depleted` (Al, Ca, Ti, Cr, Mn, Fe: mostly in dust in cool gas, so real columns can be much lower), `below_chianti_warm_gas` (Ti II, Cr II and Zn II: near 10^4.5 K in dense gas the fraction is 0.7 to 2.2 dex below CHIANTI, cause not traced, so columns there may be too low; see [IONS_AND_LINES.md](IONS_AND_LINES.md)), `below_grid_T` (absorbing gas colder than the 10^3 K grid edge), `gamma_lower_limit` (the source gives only this line's transition probability), `multiplet_mean` (an unresolved multiplet mean). |

Rules:

- Without `lines` the response is what it was before the field existed: no `line_spectra` key. `spectra` (16 ions) and `column_densities_cm2` are never changed by `lines`.
- A line the requested model cannot provide is `400` with the reason in `error`; the server never switches model. Stages outside the 16 ions exist only under `c23-fg20`.
- Lines that absorb from an excited level (`e_lower_cm1 > 0`, 40 of the list) are refused: an ion-fraction table gives no level populations.
- Ni II lines are refused: the ion fraction rests on one estimated charge-exchange rate, and CLOUDY c23.01 has no reverse rate ([IONS_AND_LINES.md](IONS_AND_LINES.md), section 5). Lines of Na, Al, P, Ar, Ca, Ti, Cr, Mn and Zn assume solar element ratios.
- An unknown id is `400` and names the ion's real ids; a repeated id, an unknown `line_list` or more than 64 ids is `400`.
- One velocity panel per line: a blend with a different line is not modeled, and no Voigt fit is run on `line_spectra`.
- CLI: `cgs raycast --lines OVI_1037,SII_1259 --model c23-fg20` (local snapshot) and `cgs raycast hosted <id> --lines ...`. Python: `CgsClient.lines()` and `cast_ray(lines=[...])`, `raycast_two_point(lines=[...])`, `hosted_raycast(lines=[...])`.

---

## 3. Simulation Discovery, Volume Voxelization & Local 3D Streaming

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/api/fs/list` | `GET` | Server-side directory browser backing the Open Simulation modal. |
| `/api/simulation/inspect` | `POST` | Sub-150 ms metadata inspector for single HDF5 files, multi-file `snapdir_*` directories, shard-0 auto-stitching, FITS 2D/3D/4D cubes, and NPZ volumes (`code`, `shard_count`, size, `redshift`, box/cube shape, PartType counts, fields). |
| `/api/simulation/open` | `POST` | Generalized loader for HDF5 (single/multi-file), FITS 3D cubes, NPZ, and `.cgs-snap` into the unified 3D + Spectra engine. Accepts optional bounded-RAM subvolume crop fields `center_kpc: [x, y, z]`, `radius_kpc: f64`, `max_cells: usize` (plus legacy `bbox`) and returns `streaming_stats` telemetry (`shards_total`, `shards_read`, `shards_skipped`, `raw_cells_scanned`, `cells_loaded`, `cropped_by_radius`, `strided_by_budget`, `stride_factor`, `sampling`, `extensive_rescaled`, `star_stride_factor`, `star_sampling`, `elapsed_ms`; a `max_cells` stride multiplies mass, SFR and dust of each kept cell by `stride_factor` so totals are conserved, a `blocks` sample is not rescaled, and maps and `/api/raycast` of that snapshot carry `load_sampling`). Alias: `/api/hdf5/open`. |
| `/api/simulation/cast-survey` | `POST` | `rayon`-parallel stratified quasi-random sightline survey generator (`{ n_rays?: 8..=256, b_min_kpc?, b_max_kpc?, seed?, model?: "c17-fg11" \| "c23-fg20", estimator? }`) casting rays with the [sightline estimator](SIGHTLINE_ESTIMATORS.md) of the data in the loaded local snapshot's disk frame `(xhat, yhat, Lhat)` and returning `{ entries, n_rays, elapsed_ms, b_min_kpc, b_max_kpc, model }` with 16-ion `logN`, exact `[p0, p1]` endpoints, and peak `(n_H, T)` directly compatible with Analysis View, Smart Sightline Finder (`⌘J`), Halo Ensemble export, and 3D viewport selection. |
| `/api/snapshot/open` | `POST` | Load a built-in synthetic benchmark preset (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`) or local snapshot path, accepting the same optional `center_kpc`, `radius_kpc`, `max_cells` subvolume crop parameters and returning `streaming_stats`. |
| `/api/volume` | `GET` / `POST` | Return active volume cube metadata or raw binary payload. |
| `/api/volume/voxelize` | `POST` | On-demand $N^3$ (`128^3` / `256^3`) binary `f32`/`u8` cube for base fields, TEMET thermodynamics (`Pth`, `K`, `EM`, `tcool`, `Mach`), all 16 ion densities (`HI`..`FeXVII`), or 12 CLOUDY `SB_<line_id>` fields. Ion fields take `model` (`c23-fg20` default, `c17-fg11`); every reply voxelized here carries `x-cgs-ionization-model` and `x-cgs-hi-source`. A pre-computed hosted ion cube (`remote_hf: true` with no `model`) carries `x-cgs-ionization-model: trident-hm2012`, which is not a `model` a request can name (for H I, mostly the simulation's own, there is no such header); a request that names one is always voxelized from cells. `deposition`: `fast` (default), `exact_cubic` or `exact_wendland` (mass-conservative, see [SPH_DEPOSITION.md](SPH_DEPOSITION.md)); cubes report it in `x-cgs-deposition`. |
| `/api/volume/multilevel` | `GET` / `POST` | Multi-level nested volume generator (`L0–L4`). Accepts `model` like `/api/volume/voxelize`. |
| `/api/maps/render`, `/api/maps/panel-grid` | `POST` | temet-style field maps. Ion fields take `model` (`c23-fg20` default, `c17-fg11`); each map returns `model`, `model_label` and `hi_source`. `/api/maps/render`, `/api/maps/fits`, `/api/maps/panel-grid`, `/api/projections/map` and `/api/projections/fits` all take `deposition` (`fast`, `exact_cubic`, `exact_wendland`, subject to the exact evaluation budget); exact FITS exports record `DEPOSIT` in the primary header. |
| `/api/local-viz/manifest_v2.json` | `GET` | Live `tng50-viz/2` manifest exposing local snapshots to `/portals/unified3d/`. |
| `/api/local-viz/gas/{level}/{file}` | `GET` | Gzipped `L0–L4` gas scalar cubes (`n^3` `u8`, x-fastest). |
| `/api/local-viz/stars/{level}/{file}` | `GET` | Gzipped `S0–S4` RGBA8 star+dust cubes (`R=q_i, G=q_r, B=q_g, A=q_dust`). |
| `/api/local-viz/luts/luts.json` | `GET` | Local transfer-function LUT metadata. |
| `/api/local-viz/cloudy_emissivity_z0.bin` | `GET` | Embedded CLOUDY c17.03 12-line binary LUT stream (with `/api/local-viz/cloudy_emissivity_meta.json`). |
| `/api/local-viz/superres` | `POST` | Pure-Rust native Voronoi super-resolution projection or focal-plane slice (`voronoi_render.rs`), returning base64 `f32` plane + display headers with monotonic `superres_seq` (`409` on supersede). |
| `/api/local-viz/clipmap` | `POST` | One camera-locked $N^3$ brick around `center_kpc` with half-width `half_size_kpc` (`clipmap.rs`), so voxel size shrinks with zoom at constant VRAM. JSON or `Accept: application/octet-stream` (`u8` voxels, metadata in `x-cgs-*` headers). Reports `source`; `demo-voronoi-cgm` means no snapshot was loaded. Not yet called by the 3D View, whose "Nested LOD" mode raymarches the fixed-origin `manifest_v2` cubes. Densities are kernel-normalised (exact for uniform gas, not mass-conserving); periodic boxes wrap to the nearest image. |
| `/api/volume/svo-zoom-plan` | `POST` | IGM-to-galaxy zoom ladder on the cached adaptive SVO: per-step LOD depth, VRAM, loaded cells in the view sphere, `.cgs-idx` shard selection for multi-file sources, and a ready `/api/simulation/open` crop request when the loaded sample is too sparse. Caps: 16 steps, zoom scale 0.25 kpc to 100 Mpc. |
| `/api/svo/benchmark` | `POST` | Deterministic Adaptive Spatial SVO micro-benchmark (octree build, Rayon-parallel brick voxelization, sparse VRAM compression, and multi-ray empty-space-skipping traversal vs. dense equivalence). |
| `/api/tng/simulations` | `GET` | IllustrisTNG Web API simulation catalog &amp; 39-field search schema. |
| `/api/tng/verify-key` | `POST` | Verify an IllustrisTNG API key with transient retry/backoff resilience. |
| `/api/tng/search` | `POST` | Multi-category 39-field IllustrisTNG subhalo search builder (`M_200c`, `M_*`, `SFR`, `M_BH`, morphology, gas, environment). |
| `/api/tng/fetch-tree` | `POST` | Retrieve SubLink main-progenitor branch &amp; merger tree for any TNG subhalo. |

---

## 3B. Flagship Astrophysics Labs, Linked Brushing, Remote HPC & Virtual Observatory

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/api/voigt/fit` | `POST` | Damped Levenberg-Marquardt multi-component &amp; joint-multiplet Voigt fitter (`cgs-core::voigt_fit`) with covariance $1\sigma$ errors, AIC/BIC, residuals, and ApJ LaTeX/CSV export. |
| `/api/voigt/sensitivity` | `POST` | Analytic Jacobian $\partial M/\partial(v,\log N,b)$, Gauss-Newton and full Hessians of the Voigt fit at its optimum (`fit.refit=false` evaluates at the given components). |
| `/api/voigt/influence` | `POST` | For ray-cell edits (remove, `t_factor`, `z_factor`, `nh_factor`) predicts the change of every fitted component's $(v,\log N,b)$ by implicit differentiation with the component count fixed, with `unstable` flags; `verify=true` adds the brute-force refit. |
| `/api/voigt/aod` | `POST` | Apparent Optical Depth (AOD) column-density profiles &amp; saturation diagnostics. |
| `/api/voigt/parse-spectrum` | `POST` | Parse uploaded observed ASCII/TSV or FITS 1D spectra + continuum node normalization. |
| `/api/voigt/line-catalog` | `GET` | Built-in UV/optical/X-ray atomic line identification catalog. |
| `/api/nebular/bpt` | `POST` | Resolved JWST/ALMA BPT &amp; WHAN spaxel diagnostics, Kewley+01 / Kauffmann+03 / Schawinski+07 curves, and PP04/Marino+13/R23 metallicity gradients (`cgs-core::nebular_sed`). |
| `/api/nebular/sed` | `POST` | Energy-balanced UV–mm stellar + nebular + Draine &amp; Li+07 PAH / MBB dust SED &amp; JWST/ALMA filter photometry. |
| `/api/nebular/fits` | `POST` | Export 2D nebular surface-brightness &amp; metallicity maps as WCS-tagged FITS images. |
| `/api/lensing/analyze` | `POST` | 2D FFT weak/strong gravitational lensing ($\Sigma \to \kappa, \gamma, \Delta\Sigma(R)$) &amp; Einstein-radius solver (`cgs-core::lensing`). |
| `/api/lensing/raytrace` | `POST` | Inverse ray-traced mock lensed background galaxy arcs. |
| `/api/lensing/fits` | `POST` | Export lensing $\kappa$/$\gamma$/$\Sigma$ FITS maps. |
| `/api/phase-space/analyze` | `POST` | Projected phase-space infall ($R/R_{200c}$ vs. $|v_{\mathrm{LOS}}|/\sigma_v$) with NFW escape caustics &amp; Rhee+17 infall zones (`cgs-core::phase_space`). |
| `/api/compare/multisim` | `POST` | Virial- or physical-kpc matched Multi-Sim Comparison Studio (`cgs-core::multisim_compare`) of two hosted galaxies (their real gas cells) or the opened snapshot (`id: "active"`), returning maps, residual diffs, phase-space JSD, radial profiles &amp; ion covering fractions. |
| `/api/regions/stats`, `/api/regions/pv-slice`, `/api/regions/ds9-io` | `POST` | CARTA/DS9 2D region statistics, Position-Velocity (PV) slit extraction, and DS9 `.reg` import/export (`cgs-core::regions`). `stats` takes the map as JSON (`data`, `width`, `height`) or, for maps up to 4096 px, as a `CGSBIN01` frame with content type `application/x-cgs-bin` (layout in `crates/cgs-server/src/binary_payload.rs`). To send only a window around the region, add `origin` (`[x, y]` of its first pixel) and `map_size` (`[width, height]` of the whole map); `region` and the reply stay in map pixels. JSON over 32 MiB or a frame over 129 MiB gets `413`. |
| `/api/selection/evaluate`, `/api/selection/mask-volume`, `/api/selection/export` | `POST` | GlueViz-style composable cross-view linked brushing &amp; lasso subsets, 3D mask voxelization, and CSV/JSON export (`cgs-core::selection`). |
| `/api/remote/probe`, `/api/remote/connect`, `/api/remote/status` | `POST` / `GET` | Remote SSH &amp; HPC Cluster compute connector (Slurm / PBS / LSF / Direct SSH tunnel discovery, connect, live telemetry, and teardown). |
| `/api/vo/votable`, `/api/vo/votable/parse` | `POST` | IVOA VOTable 1.4 XML export &amp; round-trip parser with UCD1+ metadata (`cgs-core::vo_interop`). |
| `/api/vo/samp/status`, `/api/vo/samp/broadcast` | `GET` / `POST` | IVOA SAMP 1.3 XML-RPC loopback hub discovery &amp; table/spectrum broadcast to TOPCAT, Aladin, and SAOImageDS9. |
| `/api/vo/session/export`, `/api/vo/session/validate` | `POST` | Reproducible SHA-256 fingerprinted `.cgs.json` session bundles. |
| `/api/vo/citations` | `POST` | Context-aware Auto-BibTeX generator emitting HaloSight (`\textsc{HaloSight}`) software citations alongside active simulations, CLOUDY, and astrophysics methods. |

---

## 3C. Dual-Engine Astronomy Toolkits (`/api/toolkits/*`)

`cgs-server` exposes **118 HTTP routes** covering all **46 Dual-Engine Astronomy Toolkits** (92 standard `/status` and `/run` routes plus 26 additional alias, `/upstream`, and `/upload` routes; the UI toolkit registry displays 47 entries by also counting the Native `yt` Workbench on `/api/yt-workbench/*`). Every canonical slug runs a deterministic pure-Rust engine in `cgs-core` (`Analytical Preview` fallback when optional Python packages are absent) and returns a reproducible upstream script; **35/46 toolkits** (`agama`, `arepo-sublink`, `bagpipes`, `camb-class`, `cigale`, `colossus`, `dsps`, `eazy-sextractor`, `emcee-dynesty`, `galapy`, `galax`, `galfit` via `statmorph`, `galpy-gala`, `gizmo-fire`, `grizli`, `halotools`, `halox`, `lenstronomy`, `linetools`, `msaexp`, `phoebe`, `pianistpy`, `ppxf`, `prospector`, `pyigm`, `pynbody-tangos`, `pyneb`, `radex`, `ramses`, `rbcodes`, `rebound`, `rockstar`, `swift` via `swiftsimio`, `trident-yt`, and `voigtfit`, plus `powderday` and `rascas` when an external `RASCAS` / `COLT` binary is configured) can also hand a run to the upstream package directly on `POST /api/toolkits/<slug>/run` (or `/upstream`) using either the server Python environment or one of the 7 managed `uv` environment groups (`toolkits/envs/`: `cgm`, `sed`, `dyn`, `jax`, `ppxf`, `radex`, `cigale`). The upstream workbenches (`/api/upstream-spec|sed|rt|dynamics/*`) call an installed package where they have a run path for it and report which engine ran in `engine_mode`. A code path is not a measurement: in the 2026-12-24 measurement 24 of 46 toolkits ran upstream code (23 by default, 1 only when `prefer_upstream` was sent) and 22 stayed on the built-in engine. [TOOLKIT_ENGINE_STATUS.md](TOOLKIT_ENGINE_STATUS.md) is generated from `GET /api/toolkit-engines` and measured runs by `scripts/gen_toolkit_matrix.py`, with default and requested engines side by side; every `GET /api/toolkits/<slug>/status` carries the same `engine` block. [TOOLKIT_UPSTREAM_MATRIX.md](TOOLKIT_UPSTREAM_MATRIX.md) lists, per toolkit, which engine was observed to run:

- **`GET /api/toolkits/<slug>/status`**: Returns native engine readiness, whether the upstream package or external binary (probed via env vars and `PATH`) is installed (cached 60 s, bounded probe timeout, zero host-path leakage), and supported presets.
- **`engine_provenance` on every `POST /api/toolkits/<slug>/run`**: `{kind: upstream|preview, toolkit, package, version, call, run_ms, reason, install_group, note}`; `note` names what an upstream answer still takes from the built-in model. Nine labs (`bagpipes`, `eazy-sextractor`, `galax`, `galpy-gala`, `halox`, `pynbody-tangos`, `rockstar`, `trident-yt`, `voigtfit`) give the package the built-in model's own problem and answer with the package's values in the usual fields; `builtin_quantities` (field: name) lists the fields that stay built-in and `conventions` (field: definition) those the package defines differently. The earlier side fields (`upstream_orbits`, `upstream_actions`, `upstream_hmf`, `upstream_bagpipes`, `upstream_sep_sources` and `upstream_result` of `pynbody-tangos`, `rockstar` and `trident-yt`) are gone: they answered a different problem. The "Run Upstream" routes carry it too. A run that requires upstream (`engine_mode: "upstream"`, or that backend mode saved) and cannot use it answers 503 with the reason. Measured 2026-12-24: 24 of 46 toolkits ran real upstream code (the "35 of 46" below counts wired upstream paths, not verified runs). Seventeen labs try the real package by default (`radex`, `lenstronomy`, `phoebe`, `trident-yt`, `galfit`, `voigtfit`, `eazy-sextractor`, `camb-class`, `bagpipes`, `rockstar`, `pynbody-tangos`, `galpy-gala`, `galax`, `halox`, `dsps`, `linetools`, `rebound`; `ppxf` already did, and `colossus`, `emcee-dynesty`, `halotools`, `pyigm`, `pyneb`, `rbcodes` since 2026-12-23); an absent env or a failed call answers as a preview with `reason`, and `install_group` names the env group to install. `prefer_upstream` is still accepted; `false` asks for the preview. See [TOOLKIT_UPSTREAM_MATRIX.md](TOOLKIT_UPSTREAM_MATRIX.md).
- **`POST /api/toolkits/<slug>/run`**: Validates JSON request parameters and presets, executes the native Rust solver (or the installed `uv`-managed upstream package for any of the 35 direct-upstream toolkits listed above, plus `powderday` / `rascas` when configured), and returns structured scientific arrays, derived metrics, and reproducible Python scripts. Every successful response carries a top-level `engine_used` string: `external_pyneb` (`pyneb`), `python_rbcodes_bridge` (`rbcodes`), `upstream` (`lenstronomy`, `rockstar`), `upstream_pythonradex` (`radex`), `upstream_phoebe` (`phoebe`), `upstream_colossus (<ver>)` (`colossus`), `upstream_pyigm (<ver>)` (`pyigm`), `upstream_<pkg> (<ver>)` (the remaining `uv`-managed upstream workers), or `upstream_rascas` / `upstream_colt` (`rascas`) indicate upstream execution (`ppxf`, `camb-class`, and `grizli` report `engine_mode = "upstream"`; `rebound` reports `execution_mode = "upstream"` and `external_bridge.engine_mode = "Upstream (rebound v<ver>)"`; `powderday` reports `bridge.bridge_mode = "upstream_powderday"`); built-in Rust responses report `builtin_rust`, `native_rust` (`pyneb`, `pyigm`), `native_rust_rbcodes` (`rbcodes`), `native_rust_preview` (`phoebe`), `analytical_preview`, `rust_native_rascas_colt_mcrt` (`rascas`), `rust-msaexp-native` (`msaexp`), `halosight-rust-thor-mcrt` (`thor`), or `cgs-core native Rust analytical panchromatic SED preview` (`galapy`) (with `analytical_preview` / `synthetic_forward_model` in `engine_mode` / `execution_mode` where present).

**Additional Legacy / Engine Alias, Upstream & Upload Routes (22):**

- `GET /api/toolkits/eazy-sextractor/engines`
- `GET /api/toolkits/prospector/bridge`
- `GET /api/toolkits/skirt/engines`
- `GET /api/toolkits/vpfit/bridge`
- `POST /api/toolkits/arepo-sublink/upstream`
- `POST /api/toolkits/athena/upstream`
- `POST /api/toolkits/bagpipes/upstream`
- `POST /api/toolkits/camb-class/upstream`
- `POST /api/toolkits/cigale/upstream`
- `POST /api/toolkits/colossus/upstream`
- `POST /api/toolkits/enzo-grackle/upstream`
- `POST /api/toolkits/galfit/upstream`
- `POST /api/toolkits/gizmo-fire/upstream`
- `POST /api/toolkits/halotools/upstream`
- `POST /api/toolkits/prospector/upstream`
- `POST /api/toolkits/pyigm/upstream`
- `POST /api/toolkits/pynbody-tangos/upstream`
- `POST /api/toolkits/ramses/upstream`
- `POST /api/toolkits/rockstar/upstream`
- `POST /api/toolkits/swift/upstream`
- `POST /api/toolkits/trident-yt/upstream`
- `POST /api/toolkits/voigtfit/upstream`
- `POST /api/toolkits/lenstronomy/upload`
- `POST /api/toolkits/mesa/upload`
- `POST /api/toolkits/phoebe/upload`
- `POST /api/toolkits/radex/upload`

**All 46 Canonical Toolkit Slugs (`GET /status` &amp; `POST /run`):**

| Domain | Canonical Slugs |
| :--- | :--- |
| **CGM &amp; Spectroscopy (12)** | `cloudy`, `grizli`, `linetools`, `msaexp`, `ppxf`, `pyigm`, `rascas`, `rbcodes`, `thor`, `trident-yt`, `voigtfit`, `vpfit` |
| **Galaxy, ISM, Dynamics &amp; Stars (23)** | `agama`, `arepo-sublink`, `athena`, `bagpipes`, `cigale`, `dsps`, `eazy-sextractor`, `galapy`, `galax`, `galfit`, `galpy-gala`, `gizmo-fire`, `mesa`, `phoebe`, `pianistpy`, `powderday`, `prospector`, `pynbody-tangos`, `pyneb`, `radex`, `ramses`, `skirt`, `smart` |
| **High-Energy &amp; Clusters (1)** | `xspec` |
| **Cosmology, Halos &amp; Exoplanets (9)** | `camb-class`, `colossus`, `enzo-grackle`, `halotools`, `halox`, `lenstronomy`, `rebound`, `rockstar`, `swift` |
| **Inference &amp; Compute (1)** | `emcee-dynesty` |

> Note: In the frontend registry (`ui/src/lib/toolkitRegistry.ts`), the UI ID for `trident-yt` is `trident`; all other 45 IDs match their HTTP/SDK slugs identically.

---

## 4. Hosted 945-Object Catalog & SSD Cache Proxy

| Endpoint | Method | Description |
| :--- | :---: | :--- |
| `/api/catalogs` | `GET` | 4-scale Atlas registry (`ISM`, `CGM`, `ICM`, `IGM`) and synthetic preset metadata. |
| `/api/hf-cache?url=...` | `GET` | Path-traversal-safe write-through local SSD cache proxy (`X-CGS-Cache: HIT`, `< 1 ms` repeat hits) restricted to `https://huggingface.co/datasets/tanmay-starslab/`. |
| `/api/hf/{*path}` | `GET` | Disk-cached Hugging Face streaming proxy for `ism/`, `cgm/`, `icm/`, and `igm/` assets. It names no ion model: read the object's own `viz/manifest_v2.json` ([IONS_AND_LINES.md](IONS_AND_LINES.md), section 2). |
| `/api/hosted/catalog` | `GET` | Cached hosted sightline catalog (`catalog.json`) resolver for the hosted objects that have a precomputed sightline library (CGM, ICM, IGM; the 38 ISM objects have none and use `/api/hosted/raycast`). |
| `/api/hosted/spectrum` | `GET` | Real hosted `TNGS` v1/v2 sightline binary (`s/<sid>.bin`) decoder and Voigt component limit annotator (`SAT`, `BOUND`, `MAXCOMP`, `POORFIT`, `EDGE`, `NOERR`, `DAMPED`, `BUDGET`). |
| `/api/hosted/raycast` | `POST` | Live Rust `cgs-core` (`cast_ray` + CLOUDY + SPICE) sightline synthesis on real Hugging Face Option B (`CGS1`) gas bundles cached via `DiskCache` (with optional `CGS_ORACLE_RAYCAST_URL` upstream proxy and structured `hosted_option_b_unavailable` fallback reason when no Option B bundle is published yet). If Hugging Face limits requests (429) or fails for a moment, the server tries up to three times within about 20 s. After that, or at once when Hugging Face asks for a longer wait, it answers 503 with the seconds to wait in `retry_after_s` and `Retry-After`; `CgsClient.hosted_raycast` waits and asks again. Takes the same optional `lines` and `line_list` as `/api/ray/cast` and returns the same `line_spectra`. |
| `/portals/{*path}` | `GET` | Serves synced web-portal assets and `/portals/unified3d/index.html`. |

---

## 5. Live JSON-RPC 2.0 WebSocket Bridge (`/ws/live`)

Drive an open HaloSight session from Python, Jupyter, or MCP agents using `scripts/cgs_live_client.py` (`HaloSightLiveClient` / `CgsClient`, also aliased as `CosmicGasLiveClient` for backward compatibility) or the zero-dependency `cgs_client` Python SDK (see [`python/cgs_client/README.md`](../python/cgs_client/README.md)).

- **Authentication:** Loopback open by default when neither `CGS_LIVE_TOKEN` nor `CGS_AUTH_TOKEN` is set. Set `CGS_LIVE_TOKEN=<secret>` for a dedicated `/ws/live` secret; when `CGS_LIVE_TOKEN` is unset, `CGS_AUTH_TOKEN` also gates `/ws/live`. Accepts `Authorization: Bearer <secret>`, `?token=<secret>`, or an `HttpOnly` `cgs_token` cookie (including scoped `/auth/embed` session cookies when `CGS_LIVE_TOKEN` is unset or matches `CGS_AUTH_TOKEN`).
- **Concurrency:** Up to 16 simultaneous clients with `tokio::sync::broadcast` state fan-out.
- **Methods:**
  - `get_state` — returns active camera, depth-slab bounds, capabilities, and engine version.
  - `set_projection_bounds` — updates `[start_dist, dist_max]` slab bounds (`[0.0, 1.0]`).
  - `set_camera` — updates projection (`perspective` / `ortho`), `fov`, `azimuth`, `elevation`, `distance`, or preset.
  - `get_frame` — returns base64 little-endian `float32` `(value, weight)` 2D projection planes (`nx`, `ny`, optional `field`, `components`, `sequence`).
- **Monotonic Ordering:** Passing `sequence` rejects stale out-of-order updates with JSON-RPC error `-32001` (`Superseded`).
- **Own changes:** `sync_ui_state` and `set_field` take an optional `origin` (any short client id). The `state_updated` they cause carries it back in `params.origin`, so a client can tell its own change from someone else's.

```python
from scripts.cgs_live_client import HaloSightLiveClient

with HaloSightLiveClient("ws://127.0.0.1:8790/ws/live") as client:
    state = client.get_state()
    client.set_projection_bounds(0.25, 0.75, sequence=1)
    frame = client.get_frame(nx=128, ny=128, sequence=2)
```

---

## 5B. Python SDK (`cgs_client`) &amp; Model Context Protocol (MCP) Server

### Zero-Dependency Python SDK (`python/cgs_client/`)

`CgsClient` exposes **114 public methods**, including `CANONICAL_TOOLKIT_SLUGS` (all 46 slugs), `REAL_UPSTREAM_TOOLKIT_SLUGS` (35/46 real-upstream slugs), generic `toolkit_status(slug, refresh=...)`, `toolkit_run(slug, payload, prefer_upstream=..., engine_mode=...)`, and `toolkit_upstream(slug, payload)` helpers, `hosted_raycast` (`POST /api/hosted/raycast` with structured `HostedRayCastUnavailableError`), automatic `Accept-Encoding: gzip` bounded decompression, `local_viz_manifest` / `local_viz_luts` / `local_viz_emissivity_meta` (`tng50-viz/2`), `hi_model` / `salsa_compat` on raycast & survey helpers, 16 dedicated toolkit convenience pairs (`agama`, `dsps`, `galapy`, `galax`, `grizli`, `halox`, `linetools`, `msaexp`, `pianistpy`, `powderday`, `pyigm`, `rascas`, `rbcodes`, `smart`, `thor`, `voigtfit`), managed-env & real-tool lab helpers (`envs_status`, `envs_action`, `cancel_envs_op`, `labs_list`, `lab_run`, `lab_jobs`, `cancel_lab_job`), FITS/spectrum export & two-point raycast helpers (`export_fits_2d`, `export_fits_cube`, `export_spectrum`, `raycast_two_point`), and Phase A/B/C status & orchestration helpers (`backends_status`, `cluster_status`, `orchestrator_templates`, `yt_workbench_status`, `upstream_spec_status`, `upstream_rt_status`, `upstream_dynamics_status`, `upstream_sed_status`). See [`python/cgs_client/README.md`](../python/cgs_client/README.md) for quickstart examples.

### MCP Server (`scripts/cgs_mcp_server.py`, 56 Tools)

`scripts/cgs_mcp_server.py` exposes **56 MCP tools** for AI agents and automated scientific workflows over `cgs-server`:

| Category | MCP Tools |
| :--- | :--- |
| **Agent &amp; Task Orchestration (8)** | `halosight_agent_plan_and_run`, `halosight_ai_tasks`, `halosight_ai_task_cancel`, `halosight_orchestrator_dags`, `halosight_orchestrator_dag_create`, `halosight_orchestrator_dag_run`, `halosight_orchestrator_dag_approve`, `halosight_orchestrator_dag_cancel` |
| **Phase A/B/C Backends, Health, HPC, Orchestrator &amp; Upstream Status (9)** | `halosight_health`, `halosight_backends_status`, `halosight_cluster_status`, `halosight_orchestrator_templates`, `halosight_yt_workbench_status`, `halosight_upstream_spec_status`, `halosight_upstream_rt_status`, `halosight_upstream_dynamics_status`, `halosight_upstream_sed_status` |
| **Managed Envs &amp; Real-Tool Labs (7)** | `halosight_envs_status`, `halosight_envs_action`, `halosight_envs_op_cancel`, `halosight_labs_list`, `halosight_lab_run`, `halosight_lab_job_status`, `halosight_lab_job_cancel` |
| **Observational Surveys, Archives &amp; JWST Nebular (5)** | `halosight_obs_surveys`, `halosight_obs_archive_catalog`, `halosight_obs_archive_fetch`, `halosight_jwst_nebular_presets`, `halosight_jwst_nebular_analyze` |
| **CAMELS, 2D/3D Maps, Sightlines &amp; FITS Exports (9)** | `halosight_camels_analyze`, `halosight_camels_export`, `halosight_maps_render`, `halosight_maps_fits`, `halosight_maps_panel_grid`, `halosight_export_fits_2d`, `halosight_export_fits_cube`, `halosight_spectrum_export`, `halosight_raycast_two_point` |
| **Generic Dual-Engine Toolkits (2)** | `halosight_toolkit_status`, `halosight_toolkit_run` |
| **Dedicated Toolkit Runners (16)** | `halosight_agama_run`, `halosight_dsps_run`, `halosight_galapy_run`, `halosight_galax_run`, `halosight_grizli_run`, `halosight_halox_run`, `halosight_linetools_run`, `halosight_msaexp_run`, `halosight_pianistpy_run`, `halosight_powderday_run`, `halosight_pyigm_run`, `halosight_rascas_run`, `halosight_rbcodes_run`, `halosight_smart_run`, `halosight_thor_run`, `halosight_voigtfit_run` |

---

## 6. Headless CLI (`cgs`) — 34 Subcommands

> For copy-pasteable, binary-verified workflows (`health`, `inspect`, `raycast`, `survey`, `map`, `volume`, `backends`, `toolkit`, `--json`, `--hi-model`, `--salsa-compat`), see **[docs/CLI_COOKBOOK.md](CLI_COOKBOOK.md)**.

`crates/cgs-cli` (`cgs`) provides **18 core/workflow commands** (`serve`, `health`, `build-index`, `raycast`, `radial-stats`, `bench`, `toolkit`, `maps` [alias `map`], `camels`, `voxelize` [alias `volume`], `survey`, `inspect`, `completions`, `backends`, `cluster`, `orchestrator`, `envs`, `labs`) and **16 dedicated Dual-Engine toolkit subcommands** with `--preset` and `--json` across all 16 subcommands (plus `--status` and `--python` / `--python-script` where supported):

### Core &amp; Workflow Commands (18)

- `cgs serve`, `cgs health`, `cgs build-index`, `cgs inspect`, `cgs raycast`, `cgs radial-stats`, `cgs bench` — workstation server, local &amp; remote `--url` health probe, `.cgs-idx` Morton brick sidecar builder, fast snapshot inspection (`--json`), Voronoi sightline ray-casting (origin+direction or two-point `--p0`/`--p1`, `--model`, `--hi-model`, `--absorbers`, `--salsa-compat`, optional `--out` FITS/ASCII spectrum export), radial statistics (`--model`), and benchmarks
- `cgs toolkit`, `cgs maps` (`cgs map`), `cgs camels`, `cgs voxelize` (`cgs volume`), `cgs survey`, `cgs completions` — generic 46-toolkit dispatcher (`--status`, `--upstream`, `--payload`), 2D projected field maps (`--deposition`, `--fits-2d`, `--out`), CAMELS suite analysis, `N^3` volume voxelization (all physical/ion/`SB_*` fields, `--model`, `--center`, `--out` FITS 4.0 cube), Monte Carlo sightline surveys &amp; SPICE absorber catalogs (`--absorbers`, `--salsa-compat`, `--csv`, `--out`), and dynamic `bash`/`zsh`/`fish` shell completions
- `cgs backends`, `cgs cluster`, `cgs orchestrator`, `cgs envs`, `cgs labs` — local Python/native scientific backend probe &amp; mode control (`--refresh`, `--set`, `--reset`, `--json`), host &amp; Slurm HPC cluster status (`--json`), Agent Orchestrator workflow DAG templates (`--json`), managed uv environment lifecycle (`status`, `install`, `update`, `repair`, `remove`, `clear-cache`), and manifest-backed real-tool labs (`list`, `inspect`, `run`, `jobs`, `job`)

```bash
# Start workstation server
./target/release/cgs serve --host 127.0.0.1 --port 8790 --snapshot demo-cgm

# Cast a 3D sightline and output publication-ready LaTeX or JSON
./target/release/cgs raycast \
  --snapshot demo-cgm \
  --origin 25,0,-200 --direction 0,0,1 --length 400 \
  --resolving-power 20000 --snr 30 --latex

# Compute binned radial ensemble column-density and covering-fraction statistics (--latex | --csv | --json)
./target/release/cgs radial-stats \
  --snapshot demo-cgm \
  --ion OVI --threshold 13.5 \
  --bins 0,50,100,150,200 --rays-per-bin 8 --length 400 --latex

# Benchmark KD-tree build, SALSA raycast + 16-ion Voigt, and N^3 TEMET voxelizer
./target/release/cgs bench --cells 200000 --resolution 128

# Generate dynamic shell completions for bash, zsh, or fish
eval "$(./target/release/cgs completions bash)"
```

### Dual-Engine Toolkit Subcommands (16)

| Subcommand | Domain &amp; Capabilities |
| :--- | :--- |
| `cgs agama` | Action-based galaxy modeling, Staeckel Fudge actions, DF sampling, and Jeans equilibria (`--status`, `--python`, `--json`) |
| `cgs dsps` | Differentiable stellar population synthesis (DSPS / Diffstar) SFHs, SEDs, and JWST/HST photometry |
| `cgs galapy` | GalaPy panchromatic UV-to-radio SED synthesis, two-component dust attenuation, PAH &amp; radio continuum |
| `cgs galax` | Differentiable 3D galactic orbit integration (Leapfrog / Yoshida4) and Chen+25 tidal streams |
| `cgs grizli` | Synthetic JWST/HST slitless grism forward model (not upstream grizli): `p(z)` template fit, line fluxes measured from the fit, and a `run_grizli.py` export |
| `cgs halox` | Forward-mode differentiable halo mass function (HMF), linear bias, concentration-mass, and cosmological gradients |
| `cgs linetools` | UV/optical atomic line lookup (Morton+03 / Cashman+17), velocity slicing, AODM, `W_r`, and `AbsSystem` synthesis |
| `cgs msaexp` | JWST NIRSpec MSA prism/grating spectroscopy, emission-line fitting, and redshift estimation |
| `cgs pianistpy` | Anisotropic spherical N-body initial conditions (Osipkov-Merritt / Cuddeford) and Jeans validation |
| `cgs powderday` | 3D dust radiative transfer, multi-band mock imaging (UV/Optical/JWST/ALMA), and Firefly full-spectrum inversion |
| `cgs pyigm` | IGM/CGM H I absorber statistics, `f(N, X)` CDDF, mean free path, and survey sightlines |
| `cgs rascas` | Cosmological resonant-line MCRT (Lyα, Mg II, C IV) and mock MUSE/KCWI IFU datacube synthesis |
| `cgs rbcodes` | CGM absorption-line spectroscopy with Legendre/Chebyshev continuum fitting, `W_r`, AODM `log N`, and `Δv_90` |
| `cgs smart` | Bayesian MCMC radiative-transfer SED fitting for JWST-era galaxies and obscured AGN |
| `cgs thor` | Voronoi Monte Carlo resonant-line radiative transfer (Lyα, Mg II, C IV) with core-skipping acceleration |
| `cgs voigtfit` | Multi-component, multi-ion tied QSO/CGM/DLA Voigt fitting with `--latex`, `--csv`, `--python`, and `--json` |

```bash
# Example toolkit invocations (pure-Rust native solver or local Python bridge)
./target/release/cgs galapy --preset highz_dsfg --json
./target/release/cgs rbcodes --preset cos_ovi_cgm --json
./target/release/cgs voigtfit --preset dla_z25 --latex
./target/release/cgs dsps --status
```
