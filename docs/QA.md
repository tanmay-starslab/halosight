# HaloSight — 68-Step Playwright QA & Regression Suite

HaloSight ships a timeout-guarded, zero-leak **68-step** end-to-end Playwright visual regression, accessibility, and SSD cache benchmark harness in [`scripts/qa_visual_suite.py`](../scripts/qa_visual_suite.py).

---

## 1. Running the Suite

```bash
# Recommended via Makefile (builds ui/dist + release cgs-server first)
make qa

# Or invoke directly with custom flags
python3 scripts/qa_visual_suite.py \
  --port 8799 \
  --out-dir qa-gallery \
  --ssd-limit-ms 10.0 \
  --viewport 1440x900 \
  --timeout 60 \
  --suite-timeout 420
```

Optional `--hdf5 /path/to/cutout_slim_R400_sub488530.hdf5` tests the real 2.03M-cell TNG50-1 cutout (auto-discovered if present; gracefully skipped if absent).

Outputs:
- `<out-dir>/index.html` — browseable visual screenshot gallery
- `<out-dir>/report.json` — structured per-step timing, pass/fail, overlap, and error audit

---

## 2. Global Assertions Enforced Across All 68 Steps

1. **Process Hygiene:** Boots `cgs-server` in an isolated process group with `try/finally` and signal teardown (`0` leaked background processes).
2. **Zero Runtime Errors:** Asserts `0` browser console errors, `0` uncaught page errors, and `0` HTTP `>= 400` responses.
3. **Zero Layout Collisions:** Asserts `0` bounding-box overlaps across header, colorbar, floating pills, HUD, and stage overlays, plus `0` horizontal overflow at **`1440 × 900`**, **`1280 × 800`** (MacBook 13"), and **`1024 × 700`** (compact desktop).
4. **Design Hygiene Gates:**
   - `zero_middle_dots`: `0` middle dots (`·`, `U+00B7`) across Spectra, Detectability, Analysis, and the 3D iframe.
   - `readable_typography_scale`: `>= 13px` computed font size on `body`, `.pane-tab`, and `.galaxy-item` with native OS font stacks (no `Inter` or `JetBrains Mono`).
   - `compact_toolbar_budget`: 2-row Spectra header/toolbar `<= 128px` with `>= 420px` retained for the spectra canvas at `1024 × 700`.
   - `accessibility_keyboard_audit`: non-empty `aria-label`/`title` on every visible icon-only `<button>`, `role="dialog"` + `aria-modal="true"` on modals, and keyboard `Tab` traversal.

---

## 3. Coverage Matrix & Verified DOM Contracts

| Group | Steps &amp; Verified Contracts |
| :--- | :--- |
| **SSD Cache &amp; 4 Cosmic Scales** | `ssd_cache_repeat_hit` (`X-CGS-Cache: HIT < 10 ms`), CGM / ISM / ICM / IGM loading, Calm Graphite dark &amp; Warm-Neutral light theme switching, URL hash deep-link restore (`#scale=ICM&layout=split`), Favorites bookmark, Sightline Scrubber, Local HDF5 file browser &amp; cutout load. |
| **3D Stage &amp; Jakob's Law Controls** | `left_3d_controls_jakobs_law` (`#v3d-left-rail`, `#v3d-controls-drawer` docked left with zero bottom bar), `camera_presets_3d` (`[data-camera-preset='edge-on'|'face-on'|'reset']`), 12-line CLOUDY c17.03 Emission SB, Linked 3D parcel highlight, `canvas_focus_shortcut_forward` (`cgs:keydown` pass-through for `v`, `?`, `Esc`). |
| **Spectra, Velocity Stack, Caliper &amp; CoG** | `spectra_velocity_stack_caliper` (`[data-spectra-view='grid'|'stack']`, `[data-caliper-readout]`), `velocity_caliper_latex_ratios` (`[data-caliper-ratios]`, `[data-caliper-latex]`), `ion_zoom_kinematics` (`[data-zoom-kinematics]`, `[data-zoom-xaxis='wave']`, `[data-zoom-copy-latex]`), `ion_zoom_caliper_blink` (`[data-zoom-prev-ion]`, `[data-zoom-next-ion]`, `[data-zoom-measure]`, `[data-zoom-caliper-readout]`), `ion_zoom_curve_of_growth` &amp; `ion_zoom_cog_light` (`[data-zoom-view='cog']`, `GET /api/kinematics/cog`), `observatory_redshift_sim` (`[data-obs-preset]`, `[data-obs-redshift]`, `[data-obs-redshift-val]`), `light_theme_ion_zoom`, `light_theme_detectability`. |
| **Quantitative Analysis &amp; CLOUDY** | `analysis_phase_radial` &amp; `radial_click_jump`, `cloudy_phase_contour` (`[data-cloudy-contour-toggle]`, `GET /api/cloudy/ion-locus`), `analysis_fc_ion_ion`, `ion_ion_cloudy_ratio_band` (`[data-cloudy-ratio-toggle]`, `GET /api/cloudy/ion-ratio`), `analysis_los_profile` &amp; `analysis_los_light_hover` (`[data-analysis-mode='los']`), `analysis_light_theme`, `compare_overlay` (`[data-compare-pin]`, `[data-compare-clear]`). |
| **Export, Sessions, Telemetry &amp; History** | `export_session_modal` (`[data-open-export]`, `[data-export-preview]`, `[data-export-theme='light']`, `[data-session-save]`, `[data-session-load-input]`), `catalog_cache_stats` (`[data-cache-stats]`, `[data-cache-clear]`, `[data-export-catalog-csv]`), `perf_hud_toggle` (`[data-toggle-perf-hud]`, `#perf-hud`), `telemetry_latency_sub5ms` (`GET /api/telemetry` × 10 `< 5 ms`), `keyboard_shortcuts_overlay` (`[data-shortcuts-modal]`), `history_nav_restore` (`Alt+ArrowLeft`), `milestone_50_full_regression_audit` (6 core Rust APIs). |
| **THOR Live Display Trilogy** | `thor_depth_ortho_autorange` (`[data-v3d-proj='ortho']`, `[data-v3d-depth-near]`, `[data-v3d-depth-far]`, `[data-v3d-fov]`, `[data-v3d-range-sigmaclip]`), `thor_roi_16ion_bundle` (`[data-v3d-roi-mode]`, `[data-roi-panel]`, `#roi-bundle-panel`, `POST /api/roi/histogram`, `POST /api/ray/bundle`), `live_rpc_ws_bridge` (`/ws/live` via `scripts/cgs_live_client.py` with `-32001 Superseded` test). |
| **Generalized Open Simulation** | `open_simulation_inspect_real` (`POST /api/simulation/inspect` on multi-file FIRE-2 `snapdir_600`, shard-0 auto-stitch, TNG50-1 cutout, FITS 3D cube `< 500 ms`), `open_simulation_modal_fits_load` (`[data-sim-inspect-card]` + real FITS 3D cube load). |
| **Native Voronoi Super-Res &amp; Clipmap** | `voronoi_superres_api_benchmark` (`POST /api/local-viz/superres`, `33.5 ms` preview), `local_viz_clipmap_api` (`POST /api/local-viz/clipmap` at two zooms: non-empty brick, voxel size scales with half-width), `voronoi_superres_3d_overlay` (`Nested LOD | Native Voronoi | Voronoi Slice` switcher, `#v3d-voronoi-overlay`, `[data-v3d-superres-badge]`). |
| **Ask Chat &amp; 5-Case Explainer** | `ask_chat_drawer` (`#ask-chat-drawer`, `[data-action='toggle-ask']`, `[data-ask-input]`, `[data-ask-send]`), `spectrum_explainer_5cases` (`#spectrum-explainer-modal`, `[data-action='open-explainer']`, `[data-explainer-canvas]`, all 5 cases `ism`/`cgm`/`icm`/`igm`/`voronoi` in Dark &amp; Light themes). |
| **Shell Modals** | `⌘K` Command Palette, `HelpModal` + Data Credits (BibTeX copy), and Update Checker modal. |
