# Changelog

All notable changes to **HaloSight** are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Added

- DREAMS Project discoverability and local Option B access: added direct `DREAMS Project` entry points in `ScaleRail`, `TopHeader` File menu, and `CommandPalette` opening `Hdf5Modal` on the `'dreams'` tab ([#2960](https://github.com/tanmay-starslab/halosight/pull/2960)).
- Public 3D ISM simulation catalog (`docs/ISM_PUBLIC_SIMULATIONS.md`) and `USEOFDATA.md` license audit covering The Well, STARFORGE, CATS, TIGRESS, and SILCC ([#2962](https://github.com/tanmay-starslab/halosight/pull/2962)).
- The Well `supernova_explosion_64` (`CC-BY-4.0`) HDF5-to-CGS1 v4 converter (`scripts/convert_the_well_ism.py`) and unit tests ([#2969](https://github.com/tanmay-starslab/halosight/pull/2969)).
- Five Tier-1 upstream lab toolkits (`rbcodes`, `arepo-sublink`, `swift`, `gizmo-fire`, and `mesa`) wired to existing managed `uv` environments (`cgm` / `dyn`), aligned `prefer_upstream` / `engine_mode` routing for `pyneb` and `rbcodes`, and upload-time HDF5/table input validation ([#2972](https://github.com/tanmay-starslab/halosight/pull/2972)).
- Live `CC-BY-4.0` 3D ISM dataset `tanmay-starslab/ism-the-well-web-0` (`supernova_explosion_64_t29`) registered in `data/dataset_registry.json`, `USEOFDATA.md`, and `docs/dataset_cards/ism-the-well-web-0.md` ([#2973](https://github.com/tanmay-starslab/halosight/pull/2973)).
- 4-portal Playwright smoke check (`ui/scripts/qa_portal_pages.mjs`) across `/portals/{cgm,icm,ism,igm}/index.html`, 7 migrated HappyDOM computed-style CSS audit groups, and `24 px` / WCAG AA target checks ([#2975](https://github.com/tanmay-starslab/halosight/pull/2975)).
- 362 live `tanmay-starslab/icm-cells-0` 400 kpc `cgs-bricked/1` ICM packs (352 TNG-Cluster and 10 SIMBA-100) wired across the catalog, `icm` portal, `cgs-core`, `cgs-server` routing, and `docs/dataset_cards/icm-cells-0.md` ([#2976](https://github.com/tanmay-starslab/halosight/pull/2976)).
- Confined multi-file directory input support in `crates/cgs-server/src/labs_api.rs` (`input_kind = "directory"` / `accepts_directory`, `validate_confined_input_dir`, plus `_copy_dir_confined` and `.hslab.zip` export support in `toolkits/_runtime/halosight_lab_run.py`) and `enzo-grackle` preflight wheel caveat metadata (`LAB_PREFLIGHT_CAVEATS`, exposed via `GET /api/labs` and `GET /api/labs/{id}`) ([#2977](https://github.com/tanmay-starslab/halosight/pull/2977)).
- Live `CC-BY-4.0` `tanmay-starslab/ism-the-well-web-0` bundles (`supernova_explosion_64_t29` and `supernova_explosion_64_t58`) wired into `portals/ism/data/galaxies.json` (`real_cell_bundles`), `portals/ism/index.html` (`#lic-real-cells`), `crates/cgs-server/src/hosted_raycast.rs` (`ISM_THE_WELL_LIVE_RAW_IDS`), `maps_hosted.rs`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, and `scripts/tests/test_ism_portal_the_well.py` ([#2984](https://github.com/tanmay-starslab/halosight/pull/2984)).
- Confined directory-input RAMSES lab (`toolkits/ramses/toolkit.toml`, `adapter.py`, synthetic `examples/output_00001/`, and `scripts/tests/test_lab_ramses.py`) supporting `osyris` (`3.2.1`) primary and `yt` (`4.4.4`) fallback execution, AMR/gas/phase diagnostics, `amr_overview.png` plots, and bit-exact `run.py` export ([#2985](https://github.com/tanmay-starslab/halosight/pull/2985)).
- Enzo/Grackle cooling lab (`toolkits/enzo-grackle/toolkit.toml`, `adapter.py`, `examples/demo_cgm_hm2012.param`, and `scripts/tests/test_lab_enzo_grackle.py`) supporting `gracklepy==1.2` (with legacy `pygrackle` fallback), platform wheel and Cloudy `.h5` table preflight diagnostics (with path-traversal sanitization), and `LAB_PREFLIGHT_CAVEATS` recognition in `scripts/verify_uv_env_manifests.py` ([#2986](https://github.com/tanmay-starslab/halosight/pull/2986)).
- Real-upstream `voigtfit` (`VoigtFit 3.22`) and `linetools` (`linetools 0.3.2`) lab manifests, adapters, synthetic demo spectra, diagnostic plots, bit-for-bit reproducible `run.py` exports, and unit/parity tests (`toolkits/voigtfit/`, `toolkits/linetools/`, `scripts/tests/test_lab_voigtfit.py`, `scripts/tests/test_lab_linetools.py`) using the managed `cgm` environment ([#2990](https://github.com/tanmay-starslab/halosight/pull/2990)).
- Real-upstream `bagpipes` (`bagpipes 1.4.1`, `sed` env) and `colossus` (`colossus 1.4.0`, `cgm` env) lab manifests, adapters, bundled example inputs (`examples/demo_gal_photometry.csv`, `examples/demo_halo_catalog.csv`), and tests (`scripts/tests/test_lab_bagpipes.py`, `scripts/tests/test_lab_colossus.py`) ([#2993](https://github.com/tanmay-starslab/halosight/pull/2993)).
- Real-upstream `galpy-gala` (`galpy 1.12.2` / `gala`) and `camb-class` (`camb 2.0.5` / `classy`) lab manifests, adapters, bundled example inputs (`examples/demo_orbits_ic.csv`, `examples/demo_planck_tt_sample.csv`), and tests (`scripts/tests/test_lab_galpy_gala.py`, `scripts/tests/test_lab_camb_class.py`) using the managed `dyn` environment ([#2994](https://github.com/tanmay-starslab/halosight/pull/2994)).
- Live `CC-BY-4.0` 3D self-gravitating turbulent ISM bundle `turbulence_gravity_cooling_rho4p45_Z1_T100_t49` (`64^3` uniform grid, `rho0 = 4.45 cm^-3`, `Z = 1 Zsun`, `T0 = 100 K`, `t = 21.9125 Myr`) in `tanmay-starslab/ism-the-well-web-0`, wired across `data/dataset_registry.json`, `USEOFDATA.md`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, `portals/ism/data/galaxies.json`, `portals/ism/index.html`, `crates/cgs-server/src/hosted_raycast.rs` (`ISM_THE_WELL_LIVE_RAW_IDS`), and conformance/portal tests ([#2988](https://github.com/tanmay-starslab/halosight/pull/2988)).
- Compiled-binary preflight lab manifests and adapters for 7 non-redistributable external radiative-transfer and MHD codes (`cloudy`, `vpfit`, `xspec`, `skirt`, `rascas`, `thor`, and `athena`) plus `scripts/tests/test_lab_compiled_preflights.py`, checking external executable/package requirements (`CLOUDY_EXE` with `CLOUDY_DATA_PATH` install guidance, `VPFIT_EXE`, `HEADAS` / `XSPEC_EXE`, `SKIRT_EXE` / `RADMC3D_EXE`, `RASCAS_EXE` / `COLT_EXE`, `THOR_EXE`, `ATHENA_EXE` / `athena_read`) and failing honestly when absent ([#3000](https://github.com/tanmay-starslab/halosight/pull/3000)).
- Mounted `LabView` ("Your data" tab) inside the five Tier-1 simulation and spectral toolkit modals (`RbcodesToolkitModal.ts`, `ArepoSublinkToolkitModal.ts`, `SwiftToolkitModal.ts`, `GizmoFireToolkitModal.ts`, and `MesaToolkitModal.ts`) with mount regression tests in `ui/src/components/__tests__/tier1LabViewMounts.test.ts` ([#2997](https://github.com/tanmay-starslab/halosight/pull/2997)).
- Real-upstream `trident-yt` (`trident 1.4.2` + `yt 4.4.4`, `cgm` env) and `prospector` (`astro-prospector 1.4.1` + `sedpy`, `sed` env) lab manifests, adapters, bundled demo inputs (`examples/demo_cgm_halo.hdf5`, `examples/demo_gal_photometry.csv`), and tests (`scripts/tests/test_lab_trident_yt.py`, `scripts/tests/test_lab_prospector.py`), including `SPS_HOME` preflight for FSPS/dynesty fits and non-interactive Trident ion-table handling ([#3001](https://github.com/tanmay-starslab/halosight/pull/3001)).
- Contrast `CC-BY-4.0` 3D self-gravitating turbulent ISM bundle `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49` (`64^3` uniform grid, `rho0 = 44.5 cm^-3`, `Z = 0.1 Zsun`, `T0 = 100 K`, `t = 6.9294 Myr`) in `tanmay-starslab/ism-the-well-web-0`, registered across `data/dataset_registry.json`, `USEOFDATA.md`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, `portals/ism/data/galaxies.json`, `portals/ism/index.html`, `crates/cgs-server/src/hosted_raycast.rs` (`ISM_THE_WELL_LIVE_RAW_IDS`), `maps_hosted.rs`, and tests ([#3002](https://github.com/tanmay-starslab/halosight/pull/3002)).
- Mounted `LabView` ("Your data" tab) inside the eight Wave-2 toolkit modals (`RamsesToolkitModal.ts`, `EnzoGrackleToolkitModal.ts`, `VoigtfitToolkitModal.ts`, `LinetoolsToolkitModal.ts`, `BagpipesToolkitModal.ts`, `ColossusToolkitModal.ts`, `GalpyToolkitModal.ts`, and `CambClassToolkitModal.ts`) with mount and cleanup regression tests in `ui/src/components/__tests__/wave2LabViewMounts.test.ts` ([#3003](https://github.com/tanmay-starslab/halosight/pull/3003)).
- Real-upstream `radex` (`pythonradex 3.0.2`, `radex` env), `ppxf` (`ppxf 9.6.2`, `ppxf` env), `lenstronomy` (`lenstronomy 1.14.3`, `dyn` env), and `phoebe` (`phoebe 2.5.4`, `dyn` env) lab manifests, adapters, bundled demo inputs (`examples/demo_co_sled.csv`, `examples/demo_galaxy_spectrum.csv`, `examples/demo_lens_images.csv`, `examples/demo_eb_lc_rv.csv`), and tests (`scripts/tests/test_lab_radex_ppxf_lens_phoebe.py`) ([#3005](https://github.com/tanmay-starslab/halosight/pull/3005)).
- Mounted `LabView` ("Your data" tab) inside the nine Wave-3 toolkit modals (`TridentYtToolkitModal.ts`, `ProspectorToolkitModal.ts`, `CloudyToolkitModal.ts`, `VpfitToolkitModal.ts`, `XspecToolkitModal.ts`, `SkirtToolkitModal.ts`, `RascasToolkitModal.ts`, `ThorToolkitModal.ts`, and `AthenaToolkitModal.ts`) with mount, tab-switching, and cleanup regression tests in `ui/src/components/__tests__/wave3LabViewMounts.test.ts` ([#3008](https://github.com/tanmay-starslab/halosight/pull/3008)).
- Real-upstream `pynbody-tangos` (`pynbody 2.8.0` / `tangos`, `cgm` env), `dsps` (`dsps 0.4.8` / `jax`, `jax` env), `rockstar` (`ytree 3.3.1`, `cgm` env), `galfit` (`statmorph 0.7.3` with optional external `GALFIT_EXE` / `galfit` binary mode, `sed` env), and `cigale` (`pcigale 2025.1`, `cigale` env) lab manifests, adapters, bundled demo inputs (`examples/demo_particles.csv`, `examples/demo_sfh.csv`, `examples/demo_rockstar_tree.dat`, `examples/demo_sersic_image.csv`, `examples/demo_cigale_photometry.csv`, `examples/demo_pcigale.ini`), and tests (`scripts/tests/test_lab_pynbody_dsps_rockstar_galfit_cigale.py`) ([#3010](https://github.com/tanmay-starslab/halosight/pull/3010)).
- Real-upstream `emcee-dynesty` (`emcee 3.1.6` / `dynesty`, `cgm` env), `eazy-sextractor` (`eazy 0.8.7` / `sep`, `sed` env), `halotools` (`halotools 0.9.5` / `halomod`, `dyn` env), and `rebound` (`rebound 5.2.3`, `dyn` env) lab manifests, adapters, bundled demo inputs (`examples/demo_exoplanet_rv.csv`, `examples/demo_jwst_photometry.csv`, `examples/demo_sdss_wp.csv`, `examples/demo_exoplanet_resonant.csv`), and tests (`scripts/tests/test_lab_emcee_eazy_halotools_rebound.py`) ([#3011](https://github.com/tanmay-starslab/halosight/pull/3011)).
- Literature-cited CGS calibration presets (`data/athena_units.json` with `tigress_solar_neighborhood`, `draine_warm_ionized_ism`, `molecular_cloud_gmc`, and `cats_trml_fielding2020_ism`), calibration/validation helper (`scripts/athena_units.py` with `calibrate_cgs_preset`, `calibrate_code_arrays`, `load_athena_preset`, and `load_athena_units_file`), `--athena-preset` / `X_H` integration in `scripts/hdf5_mmap_bridge.py`, container packaging (`Dockerfile`, `packaging/halosight.def`), and unit tests (`scripts/tests/test_athena_units.py`) ([#3006](https://github.com/tanmay-starslab/halosight/pull/3006)).
- Warm/diffuse `CC-BY-4.0` 3D self-gravitating turbulent ISM bundle `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49` (`64^3` uniform grid, `rho0 = 0.445 cm^-3`, `Z = 1.0 Zsun`, `T0 = 1000 K`, `t = 1.0 t_ff = 69.2936 Myr`) in `tanmay-starslab/ism-the-well-web-0`, wired across `data/dataset_registry.json`, `USEOFDATA.md`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, `portals/ism/data/galaxies.json`, `portals/ism/index.html`, `crates/cgs-server/src/hosted_raycast.rs` (`ISM_THE_WELL_LIVE_RAW_IDS`), `maps_hosted.rs`, and conformance/portal tests ([#3009](https://github.com/tanmay-starslab/halosight/pull/3009)).
- Mounted `LabView` ("Your data" tab) inside the four Wave-4 toolkit modals (`RadexToolkitModal.ts`, `PpxfToolkitModal.ts`, `LenstronomyToolkitModal.ts`, and `PhoebeToolkitModal.ts`) with mount, tab-switching, and cleanup regression tests in `ui/src/components/__tests__/wave4LabViewMounts.test.ts` ([#3012](https://github.com/tanmay-starslab/halosight/pull/3012)).
- Real-upstream `galapy` (`galapy-fit 0.6.3`, `sed` env), `galax` (`galax 0.1.0` + `jax`/`unxt`, `jax` env), `halox` (`halox 2.1.1` + `jax`/`jax_cosmo`, `jax` env), `pianistpy` (`pianistpy 0.9.0`, `jax` env), and `pyigm` (`pyigm 0.1.dev0`, `cgm` env) lab manifests, adapters, bundled demo inputs (`examples/demo_galapy_photometry.csv`, `examples/demo_orbits_ic.csv`, `examples/demo_halo_catalog.csv`, `examples/demo_halo_kinematics.csv`, `examples/demo_igm_absorbers.csv`), and tests (`scripts/tests/test_lab_galapy_galax_halox_pianistpy_pyigm.py`) ([#3014](https://github.com/tanmay-starslab/halosight/pull/3014)).
- Mounted `LabView` ("Your data" tab) inside the nine Wave-5 toolkit modals (`PynbodyToolkitModal.ts`, `DspsToolkitModal.ts`, `RockstarToolkitModal.ts`, `GalfitToolkitModal.ts`, `CigaleToolkitModal.ts`, `EmceeDynestyToolkitModal.ts`, `EazySextractorToolkitModal.ts`, `HalotoolsToolkitModal.ts`, and `ReboundToolkitModal.ts`) with mount, tab-switching, and cleanup regression tests in `ui/src/components/__tests__/wave5LabViewMounts.test.ts` ([#3015](https://github.com/tanmay-starslab/halosight/pull/3015)).
- Unbundled Python toolkit lab manifests, adapters, and preflights for `agama` (`agama 1.0`, C++ + GSL >= 2.0), `grizli` (`grizli` + uploaded `*.beams.fits`/`*.beams.fits.gz` and `GRIZLI` calibration files), `msaexp` (`msaexp` + uploaded 1D FITS/ASCII spectrum), `powderday` (`powderday` / `POWDERDAY_EXE` / `pd_front_end.py` + `hyperion` + `SPS_HOME`), and `smart` (`ch-var/SMART` / `SMART_v1.0` + uploaded photometry table) with gzip-FITS validation in `crates/cgs-server/src/labs_api.rs` (`check_input_content`) and tests in `scripts/tests/test_lab_unbundled_preflights.py` ([#3016](https://github.com/tanmay-starslab/halosight/pull/3016)).
- Live `CC-BY-4.0` 3D GIZMO MFM + Grackle MHD solar-circle bundle `wibking_mhd570_solar_circle` (`mhd_snapshot_570.hdf5` from Wibking & Krumholz 2023 `zenodo:4744917`, `217,865` native gas cells in a `4.0 kpc` cube centered at `(8.0, 0.0, 0.0)` kpc, 3D `B`-field block `flags = 3075`, and 6-species Grackle `x_HI` & `n_e`) in `tanmay-starslab/ism-the-well-web-0`, wired across `data/dataset_registry.json`, `USEOFDATA.md`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, `portals/ism/data/galaxies.json`, `portals/ism/index.html`, `crates/cgs-server/src/hosted_raycast.rs`, `maps_hosted.rs`, and conformance/portal tests ([#3017](https://github.com/tanmay-starslab/halosight/pull/3017)).
- Honest **"Use selected object"** handoff in `ui/src/components/LabView.ts` (`resolveSelectedObjectForSlot`, `inputAcceptsDirectory`, plus `input_kind` / `accepts_directory` manifest fields in `ui/src/lib/labClient.ts`), reading the active object's local snapshot path while rejecting virtual URIs, `..` traversal, and remote-only objects without silently substituting hosted mocks, with unit tests in `ui/src/components/__tests__/labViewUseSelectedObject.test.ts` ([#3018](https://github.com/tanmay-starslab/halosight/pull/3018)).
- Mounted `LabView` ("Your data" tab) inside the five Wave-5b toolkit modals (`GalapyToolkitModal.ts`, `GalaxToolkitModal.ts`, `HaloxToolkitModal.ts`, `PianistpyToolkitModal.ts`, and `PyigmToolkitModal.ts`), wired `onNotify` into their `ui/src/main.ts` factories, and added regression tests in `ui/src/components/__tests__/wave5bLabViewMounts.test.ts` ([#3019](https://github.com/tanmay-starslab/halosight/pull/3019)).
- Live `CC-BY-4.0` solar-circle HYDRO control and live-dust Milky Way-analog ISM bundles in `tanmay-starslab/ism-the-well-web-0`: `wibking_hydro1000_solar_circle` (`hydro_snapshot_1000.hdf5` from `zenodo:4744917`, `148,913` native GIZMO MFM cells, unmagnetized `flags = 3074` with 6-species Grackle `x_HI` & `n_e`) and `cosmicgrain_cg10_z0` (`CG10_output_029.tar` from Huscher, Saydjari & Finlator 2026 `zenodo:24602201`, `2,660` native GADGET-4 SPH cells in a `40.0 kpc` face-on cube with tracked 7-element gas-phase fractions, `n_e`, `SFR`, SH03 eEOS, and `PartType6` live-dust caveats, `flags = 3654`), wired across `data/dataset_registry.json`, `USEOFDATA.md`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, `portals/ism/data/galaxies.json`, `portals/ism/index.html`, `crates/cgs-server/src/hosted_raycast.rs`, `maps_hosted.rs`, and conformance/portal tests ([#3020](https://github.com/tanmay-starslab/halosight/pull/3020)).
- Mounted `LabView` ("Your data" tab) inside the final five Wave-5 toolkit modals (`AgamaToolkitModal.ts`, `GrizliToolkitModal.ts`, `MsaexpToolkitModal.ts`, `PowderdayToolkitModal.ts`, and `SmartToolkitModal.ts`, wired in `ui/src/main.ts` with tooltip copy polish and regression tests in `ui/src/components/__tests__/final5LabViewMounts.test.ts`), completing `LabView` coverage across all 46 canonical labs ([#3023](https://github.com/tanmay-starslab/halosight/pull/3023)).
- Live `CC-BY-4.0` moving-mesh AREPO decaying molecular cloud bundle `bundle_dhandha_m57_s1000` (`ism-dhandha-2024-arepo-m57`, `sim_snapshot_M57_175` from Dhandha, Faes & Smith 2024 `zenodo:8176097`, `278,717` native Voronoi cells in a `2.0 pc` cube at `t = 3.8037 Myr`, `flags = 3074` with 5-species `SGChem` `x_HI` & `n_e`, uniform `Z = 0.3785 Z_sun`, and `516` `PartType5` sinks omitted) in `tanmay-starslab/ism-the-well-web-0`, wired across `data/dataset_registry.json`, `USEOFDATA.md`, `docs/dataset_cards/README.md`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, `portals/ism/data/galaxies.json`, `portals/ism/index.html`, `crates/cgs-server/src/hosted_raycast.rs`, `maps_hosted.rs`, and conformance/portal tests ([#3024](https://github.com/tanmay-starslab/halosight/pull/3024)).
- Offline `/api/labs` HTTP contract integration test suite (`crates/cgs-server/tests/labs_contract_all46.rs`, with `LabsState::set_toolkits_override_for_test` in `crates/cgs-server/src/labs_api.rs`), verifying `GET /api/labs` (including ETag / `304 Not Modified`), `GET /api/labs/<id>` across all 46 canonical manifests, `404` unknown/traversal probes, `4xx` upload/input-reference path confinement, session lifecycle endpoints, and structured preflight responses (`/api/envs`, `/api/backends/status`, `/api/toolkit-engines`) ([#3025](https://github.com/tanmay-starslab/halosight/pull/3025)).
- Live `L0` gzip-only real 3D viz-cube metadata and viewer support in the ISM portal: backported optional `cube.webp` / `formats.webp` and optional `raw_sha256` validation, safe `cubeUrls()`, lazy `fast_viz_wasm.js` loading (`initFastVizWasm`), and `MM_FIELDS` / `MM_KEYS` / `multiMessengerList()` (preserving `Bmag` on `wibking_mhd570_solar_circle`) into `portals/ism/js/vizdata.js`; guarded download-byte totals and wired Multi-Messenger metadata (`MM_SPEC`, `MM_TIP`) in `portals/ism/js/viewer3d.js`; added `viz_cubes_base` and per-bundle `viz_manifest_url`, `viz_manifest_sha256`, `viz_resolution`, and `viz_fields` across all 9 `real_cell_bundles` in `portals/ism/data/galaxies.json` and `portals/ism/index.html` (keeping `viz: false` and leaving the 6 synthetic `ism-atlas-3d` presets untouched); and updated `scripts/tests/test_ism_portal_the_well.py` and `ui/src/__tests__/vizManifestUnknownFields.test.ts` ([#3033](https://github.com/tanmay-starslab/halosight/pull/3033)).
- Offline deterministic regression tests in `ui/src/__tests__/vizManifestUnknownFields.test.ts` covering legacy WebP `RTML_50pc` (`portals/ism/data/viz/manifest_v2.json`), gz-only `tng50-viz/2` `L0` manifests with and without `Bmag` (verifying unknown fields such as `rho` remain skipped and `multiMessengerList()` returns `Bmag`), and the `portals/ism/js/viewer3d.js` byte-size guard via newly extracted and exported `cubeDownloadBytes(c)` (reused in `dlBytes` and `getTex`) ([#3034](https://github.com/tanmay-starslab/halosight/pull/3034)).
- Live `CC-BY-4.0` moving-mesh AREPO decaying molecular cloud companion bundle `bundle_dhandha_s57_s1000` (`ism-dhandha-2024-arepo-s57`, purely solenoidal run `sim_S57.zip` / `sim_snapshot_S57_229` from Dhandha, Faes & Smith 2024 `zenodo:8176097`, `316,090` native Voronoi cells in a non-periodic `2.0 pc` sink-cluster hub cube at `t = 4.9797 Myr`, `code_id = 11`, `flags = 3074` with 5-species `SGChem` `x_HI` & `n_e`, uniform `Z = 0.3785 Z_sun`, `952` `PartType5` sinks omitted, and `128^3` `L0` `.u8.gz` viz cubes with `viz: false`) in `tanmay-starslab/ism-the-well-web-0`, wired across `data/dataset_registry.json`, `USEOFDATA.md`, `docs/dataset_cards/README.md`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, `portals/ism/data/galaxies.json`, `portals/ism/index.html` (`#lic-real-cells-dhandha`), `crates/cgs-server/src/hosted_raycast.rs` (`ISM_THE_WELL_LIVE_RAW_IDS`), `maps_hosted.rs`, `maps_hosted/tests.rs`, `scripts/tests/test_dataset_conformance.py`, and `scripts/tests/test_ism_portal_the_well.py` ([#3035](https://github.com/tanmay-starslab/halosight/pull/3035)).
- Live `L0`+`L1` (4x inner zoom) gzip-only `tng50-viz/2` real 3D viz-cube manifests and 2-level validation tests: upgraded `viz_manifest_sha256` and added `"viz_levels": ["L0", "L1"]` on the four `128^3` real ISM/MHD bundles (`wibking_mhd570_solar_circle`, `wibking_hydro1000_solar_circle`, `bundle_dhandha_m57_s1000`, and `bundle_dhandha_s57_s1000`) and `"viz_levels": ["L0"]` on the remaining six `real_cell_bundles` in `portals/ism/data/galaxies.json` and mirrored `DATA.galaxies` in `portals/ism/index.html` (keeping `viz: false` on all 10 real bundles and leaving all 6 synthetic `ism-atlas-3d` presets untouched); extended `ui/src/__tests__/vizManifestUnknownFields.test.ts` to validate 2-level `["L0", "L1"]` gz-only manifests (`L1` half-width = `L0 / 4`, `r_mask_kpc: null`, with and without `Bmag`, unknown field filtering, `cubeUrls()`, `cubeDownloadBytes()`, `viewPlan` scheduling `L0`+`L1`, and malformed `L1` rejection); and added `viz_levels` assertions to `scripts/tests/test_ism_portal_the_well.py` ([#3037](https://github.com/tanmay-starslab/halosight/pull/3037)).
- Offline HTTP error-hygiene audit suite in `crates/cgs-server/tests/server_error_hygiene.rs` covering `labs`, `volume`, `hosted`, `simulation`, `backends`, `catalog`, and `system` routes (malformed/oversize/wrong-type JSON, `405 Method Not Allowed`, oversize identifiers, and concurrent bursts) and bounded error-input reflection via `api_helpers::truncate_error_value` across `routes_labs.rs`, `routes_spectra.rs`, `routes_volume.rs`, `local_viz.rs`, `backends_api.rs`, and `backends_install.rs` ([#3046](https://github.com/tanmay-starslab/halosight/pull/3046)).

### Changed

- Dataset cards and registry accuracy: added `docs/dataset_cards/auriga-z0-web-0.md` with upstream simulation terms and corrected the `icm-atlas-derived-0` object count ([#2965](https://github.com/tanmay-starslab/halosight/pull/2965)).
- Managed Python environment modernization: raised the Python floor to `>=3.10` in `python/cgs_client` and CI, added per-group `python_version` metadata and `MIN_HOST_PYTHON = (3, 10)` diagnostics, and added `preflight_group_install` checks before `uv sync` ([#2966](https://github.com/tanmay-starslab/halosight/pull/2966)).
- Hosted ICM and CGM dataset routing: routed 20 live `TNG300-1` ICM `gas.cgs1` bundles from `tanmay-starslab/tng-illustris-z0-web-0` ahead of sightline-only packs and updated `tng50-sub488530-native` live status in `data/dataset_registry.json` ([#2968](https://github.com/tanmay-starslab/halosight/pull/2968)).
- Dataset cards and `USEOFDATA.md` provenance cleanup: aligned TNG-Cluster vs. IllustrisTNG/SIMBA scope on `icm-atlas-3d-1` / `icm-atlas-web-1`, added verified DOIs to `ism-atlas-3d`, split SIMBA-25 vs. SIMBA-100 counts, and moved owner upload checklists into `docs/dataset_cards/README.md` ([#2971](https://github.com/tanmay-starslab/halosight/pull/2971)).
- Added `supernova_explosion_64_t58` (`0.2000 Myr`) to `tanmay-starslab/ism-the-well-web-0` across `data/dataset_registry.json`, `USEOFDATA.md`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, and conformance tests ([#2979](https://github.com/tanmay-starslab/halosight/pull/2979)).
- 3D View WebGL2-missing and no-data empty states plus clearer File/Studio/Labs Hub copy: hid inert 3D toolbars/overlays and rendered `.v3d-empty-state` / `.cgs-v3d-empty-state` actions (`Open Spectra`, `Open 2D Maps`, `Open Snapshot…`) across `portals/unified3d/index.html`, `portals/shared/js/studioHostBridge.js`, `Viewport3D.ts`, and `main.ts`; simplified `TopHeader.ts` File menu labels and aligned `Studio` vs. `Labs Hub` naming across `workspaceRouter.ts`, `StudioWorkspace.ts`, `LabsHubModal.ts`, `CommandPalette.ts`, and `HelpModal.ts` ([#2978](https://github.com/tanmay-starslab/halosight/pull/2978)).
- Refreshed `docs/TOOLKIT_ENGINE_STATUS.md` and `docs/toolkit_engines_measured.json` against the `0.9.4` server and wave-2 Tier-1 labs (`46` canonical toolkits: `18` default-upstream, `8` upstream on `prefer_upstream`, `26` upstream in either mode, `20` built-in under the matrix prefix rule), recording `pyneb` (`external_pyneb` / `PyNeb 1.1.32`), `rbcodes` (`python_rbcodes_bridge` / `rbcodes 3.1.0`), and `/api/labs` upstream execution for `arepo-sublink`, `swift`, `gizmo-fire`, and `mesa` ([#2982](https://github.com/tanmay-starslab/halosight/pull/2982)).
- Batch 2 computed-style CSS audit migration (`studioCssAudit.test.ts` to `studioCssAuditComputed.test.ts`, covering `.palette-backdrop`, `:focus-visible`, cascade order, and WCAG AA contrast), source-only audit loophole fixes in `scripts/audit_ui_invariants.py`, and `>= 24x24px` minimum hit targets across modal, segmented, and inline controls ([#2983](https://github.com/tanmay-starslab/halosight/pull/2983)).
- Batch 3 final computed-style CSS audit migration to `studioCssAuditComputed.test.ts` (all 91 lazy-split stylesheet sentinel checks, `tng-salsa-banner.css`, `spectra-caliper-overlay.css`, `LocalDataBrowserModal`, and science modal breakpoints; `26` static tests remaining in `studioCssAudit.test.ts` and `34` computed-style tests in `studioCssAuditComputed.test.ts`) and `>= 24x24px` targets on `.ldb-root-pill`, `.ldb-filter-pill`, `.ldb-btn`, `.cosmo-evo-step-btn`, and `.cosmo-evo-epoch-chip` ([#2987](https://github.com/tanmay-starslab/halosight/pull/2987)).
- Refreshed `docs/toolkit_engines_measured.json` and `docs/TOOLKIT_ENGINE_STATUS.md` for wave-3 `ramses` and `enzo-grackle` labs, keeping `/api/toolkits/<slug>/run` at `builtin_rust` while documenting `/api/labs` upstream execution (`osyris 3.2.1` / `yt` and `gracklepy==1.2` / `pygrackle`) and `gracklepy` platform wheel caveats ([#2989](https://github.com/tanmay-starslab/halosight/pull/2989)).
- Deduplicated `StudioWorkspace` vs. `LabsHubModal` (showing all pinned cards plus recent/default quick-launch cards capped at `STUDIO_QUICK_LAUNCH_LIMIT = 8` at rest, plus a **Browse all labs** action while keeping full-catalog search) and replaced repeated per-card `Float Window` / `Pop Out` buttons in `LabsHubModal` with a compact `28x28` keyboard-accessible `role="menu"` window-mode popover ([#2992](https://github.com/tanmay-starslab/halosight/pull/2992)).
- `LabsHubModal.ts` and `ui/src/lib/labClient.ts` honest status labels and compact list: added cached `/api/labs` probing (`fetchLabsList`, `subscribeLabsList`), `Real upstream` / `Installed` / `Needs setup` / `Preview` / `Checking…` provenance labels (`labsHubStatusText`), real-first rank-preserving sorting (`sortByRankPreservingOrder`), and compact grouped list styling (`labs-hub-list.css`, `labs-hub-tactile-calm.css`) ([#2998](https://github.com/tanmay-starslab/halosight/pull/2998)).
- Refreshed `docs/TOOLKIT_ENGINE_STATUS.md` and `docs/toolkit_engines_measured.json` for wave-4 `/api/labs` coverage across `athena`, `bagpipes`, `camb-class`, `cloudy`, `colossus`, `galpy-gala`, `linetools`, `prospector`, `rascas`, `skirt`, `thor`, `trident-yt`, `voigtfit`, `vpfit`, and `xspec` ([#3004](https://github.com/tanmay-starslab/halosight/pull/3004)).
- Refreshed `docs/TOOLKIT_ENGINE_STATUS.md` and `docs/toolkit_engines_measured.json` across all 46 canonical manifests for wave-5 `/api/labs` coverage (`galapy`, `galax`, `halox`, `pianistpy`, `pyigm`, `pynbody-tangos`, `dsps`, `rockstar`, `galfit`, `cigale`, `emcee-dynesty`, `eazy-sextractor`, `halotools`, `rebound`, `agama`, `grizli`, `msaexp`, `powderday`, and `smart`) ([#3022](https://github.com/tanmay-starslab/halosight/pull/3022)).
- Clarified Wibking & Krumholz (2023) `Header.Time` code-time unit (`977.79 Myr`; `mhd_snapshot_570.hdf5` `~557 Myr` and `hydro_snapshot_1000.hdf5` `977.79 Myr`) vs. snapshot-label `time_myr`, spelled out the full CosmicGrain II title in `USEOFDATA.md`, and added the consistent `no 3D viz cubes yet` note to `#lic-real-cells-wibking` in `portals/ism/index.html`, updating `data/dataset_registry.json`, `docs/dataset_cards/ism-the-well-web-0.md`, `docs/ISM_PUBLIC_SIMULATIONS.md`, and `portals/ism/data/galaxies.json` ([#3027](https://github.com/tanmay-starslab/halosight/pull/3027)).
- Wired managed-environment interpreter resolution (`_upstream_python()` reading `CGS_TEST_ENVS_ROOT`, `CGS_ENVS_DIR`, and `~/.local/share/halosight` `envs/cgm/current`) into the 13 real-upstream PyNeb tests in `scripts/tests/test_lab_pyneb.py` while continuing to skip cleanly when neither host PyNeb nor a managed `cgm` env is available ([#3031](https://github.com/tanmay-starslab/halosight/pull/3031)).
- Audited `THIRD_PARTY_LICENSES.md` against bundled license files (`LICENSE`, `USEOFDATA.md`, portal vendor/font/music licenses), CLOUDY `c17.03` / `c23.01` and STScI HST/COS lookup tables, Zero-Google-Fonts CSP headers (`ui/index.html`, `src-tauri/tauri.conf.json`, `crates/cgs-server/`), and Cargo/npm/Python/`uv` lockfiles, and added offline verification in `scripts/tests/test_third_party_licenses.py` ([#3039](https://github.com/tanmay-starslab/halosight/pull/3039)).

### Fixed

- UI polish and accessibility: added a primary **Load real-cell map** action to the 2D Maps hosted empty state, replaced the raw star text glyph in `HelpModal.ts` with an accessible inline SVG, and migrated 10 CSS audit checks to HappyDOM computed-style tests (fixing `[data-theme='light'] .enzo-icon` contrast) ([#2963](https://github.com/tanmay-starslab/halosight/pull/2963)).
- Hosted 2D maps resilience and error reporting: replaced the fixed bundle download deadline with an idle-progress download timeout (`#2929`) and included `threads` in 413 `exact_budget_exceeded` details (`#2930`) ([#2964](https://github.com/tanmay-starslab/halosight/pull/2964)).
- Hosted 2D map provenance and extremum wide-cell coverage: propagated `support_capped_cells` into hosted render, job, and export provenance JSON and extended coarse-level deposition to Fast `MaxIp` and `MinIp` maps ([#2967](https://github.com/tanmay-starslab/halosight/pull/2967)).
- Hosted raycast cache root validation: allowed a symlinked Hugging Face cache root directory in `validate_cache_path_no_symlink` while preserving strict inner symlink and `..` escape confinement ([#2970](https://github.com/tanmay-starslab/halosight/pull/2970)).
- Sub-kpc ISM bridge scaling: replaced the hardcoded `1.0` kpc floor on `view_extent_kpc`, `rvir_kpc`, and box extents in `scripts/hdf5_mmap_bridge.py` with `MIN_POSITIVE_EXTENT_KPC = 1.0e-6` and added upfront positive/finite coordinate validation ([#2974](https://github.com/tanmay-starslab/halosight/pull/2974)).
- Hosted raycast URL resolution when `base_url` is omitted: added allowlisted embedded catalog (`catalog_901.json`, confined to `HF_ALLOWED_PREFIX`) and CGM shard-repo (`entry.hf_shard_repos`) fallback lookup in `resolve_option_b_candidate_urls` (`crates/cgs-server/src/hosted_raycast.rs`), preserved ICM live cell routing priority (`icm-cells-0`, `tng-illustris-z0-web-0`), and staged `ui/src/data/catalog_901.json` in `Dockerfile` and `packaging/halosight.def` ([#2981](https://github.com/tanmay-starslab/halosight/pull/2981)).
- Collapsed idle 2D Maps status area and job bar in `ui/src/components/FitsWorkspace.ts` via `.is-on` state syncing (collapsing `.cgs-fits-status` out of flex flow with a visually-hidden `1px × 1px` `position: absolute` pattern so its `status-note` live region remains in the accessibility tree, and hiding `.cgs-fits-status-actions`—plus its buttons—and `.cgs-fits-bar` with `display: none`, `hidden`, and `aria-hidden="true"`, removing ~90 px of reserved blank space above `Color scale`) while revealing them cleanly when active ([#2991](https://github.com/tanmay-starslab/halosight/pull/2991)).
- Surfaced the hosted gas-only limit (`HOSTED_GAS_ONLY_LIMIT` in `ui/src/lib/hostedCells.ts` for `particle_type_unavailable` stellar and dark-matter errors, plus the `hostedStarWhy` particle-selector tooltip/reason override for `id === 'star'` in `ui/src/components/FitsWorkspace.ts`, requiring a local simulation file with `PartType4` while `dm` uses `particleDisabledReason`), with regression tests in `ui/src/__tests__/maps2dHostedCells.test.ts` ([#2996](https://github.com/tanmay-starslab/halosight/pull/2996)).
- Closed remaining lab error-honesty and probe-parity gaps: aligned `/api/toolkits/radex/status` and `/api/toolkits/linetools/status` with `probe_managed_packages` and `python_isolation_args` (`Run` / `/api/toolkit-engines` parity), enforced physical parameter validation on `camb-class` `/run` and `/upstream` (returning HTTP `400` with `h0`/`H0`/`h` alias checks), added upload-time PyNeb line-table validation (`check_pyneb_line_table` in `crates/cgs-server/src/labs_api.rs` and `toolkits/pyneb/adapter.py`), stripped Python exception prefixes and sanitized paths in lab errors (`format_lab_job_error`), and translated Prospector `SpecModel` / `SPS_HOME` failures (`translate_prospector_error` in `upstream_sed_api.rs` and `lib.rs`) ([#2999](https://github.com/tanmay-starslab/halosight/pull/2999)).
- Disposed `PynebToolkitModal` `LabView` instances on modal close and aligned lab manifest `backend_id` / `import` / `policy_for` / `ALLOWED_UPSTREAM_MODULES` parity (`emcee-dynesty`, `trident-yt`, `skirt`, `thor`), plus aligned `enzo-grackle` status probing, upstream execution, and UI labels (`ui/src/components/EnzoGrackleToolkitModal.ts`, `ui/src/lib/toolkitRegistry.ts`) with `gracklepy` (keeping `pygrackle` fallback) and added regression tests in `scripts/tests/test_lab_manifest_backend_parity.py`, `scripts/tests/test_upstream_mcmc_sim_worker.py`, and `ui/src/components/__tests__/pynebToolkit.test.ts` ([#3021](https://github.com/tanmay-starslab/halosight/pull/3021)).
- Aligned `toolkits/galfit/toolkit.toml` (`upstream.backend_id = "statmorph"`) and `toolkits/rockstar/toolkit.toml` (`upstream.backend_id = "ytree"`) with `scripts/cgs_backends_probe.py`, tightened `scripts/tests/test_lab_manifest_backend_parity.py` to assert `spec.import_name == upstream.import` and `spec.kind == "python"` when `env != "none"`, and wired `onNotify` into `ui/src/components/DspsToolkitModal.ts` and `ui/src/main.ts` with HappyDOM test coverage in `ui/src/components/__tests__/dspsToolkit.test.ts` ([#3028](https://github.com/tanmay-starslab/halosight/pull/3028)).
- Aligned `ppxf` (`ENGINE_POLICY` row flipped to `true` in `crates/cgs-server/src/api_helpers.rs`, `docs/toolkit_engines_snapshot.json`, `docs/TOOLKIT_ENGINE_STATUS.md`, and `ppxf_toolkit_run_handler` in `crates/cgs-server/src/lib.rs`), `pyigm` (`pyigm_run_handler` in `crates/cgs-server/src/pyigm_toolkit_api.rs`), and `rebound` (`rebound_toolkit_run_handler` in `crates/cgs-server/src/rebound_toolkit_api.rs`) to delegate engine selection to `toolkit_guard::choose_engine_for`; fixed `toolkits/pynbody-tangos/adapter.py` (`tangos.core.halo.Halo` 7-argument signature for `tangos 1.13.0`) and `toolkits/rockstar/adapter.py` / `examples/demo_rockstar_tree.dat` (Consistent-Trees header and `spin_parameter` fallback for `ytree 3.3.1`), updating `scripts/tests/test_lab_pynbody_dsps_rockstar_galfit_cigale.py` ([#3029](https://github.com/tanmay-starslab/halosight/pull/3029)).
- Sub-pc Voronoi raycast probe scaling and `hsml == dx` Cartesian cell volume (`crates/cgs-core/src/raycast.rs`, `crates/cgs-core/src/volume.rs`): added `voronoi_probe_step_bounds(box_size_kpc)` to scale `(h_floor, delta_min, delta_max)` linearly for `0.0 < box_size_kpc < 1.0` while preserving `(0.05, 1e-3, 15.0)` kpc for `box_size_kpc >= 1.0`; added `cartesian_cell_hsml_is_dx`, `cartesian_hsml_is_dx` / `cartesian_hsml_is_dx_with_index` (using an `X_H`-independent grid-geometry check via `cheb_hsml_ratio`), and `cartesian_cell_volume_kpc3` so uniform Cartesian grids with `hsml == dx > 1.001e-3 kpc` use `hsml^3` rather than `(pi/6) * hsml^3` while keeping `amr_cells_from_yt` and non-Cartesian formats unchanged; replaced `half_width_kpc.max(1e-3)` clamps with `clamp_half_width_kpc` (`MIN_HALF_WIDTH_KPC = 1e-7`); preserved unclamped coarse kernel radius; and added an `ix0 > ix1 || iy0 > iy1 || iz0 > iz1` guard in the `coarse_cells` branch of `deposit_gas_level_inner` to prevent a `build_z_csr` slice panic on `bundle_dhandha_m57_s1000` `L4` (`half_width_kpc = 3.75e-6 kpc`) ([#3030](https://github.com/tanmay-starslab/halosight/pull/3030)).
- Hardened `ui/src/components/NotebookConsoleDrawer.ts` (clearing stale status on `/api/notebook/status` failures, rendering `res.error` payloads, incrementing `cellCounter` on `NetworkError`, mid-run close cancellation, `AbortController`/RAF cleanup, `256 KB` stream truncation, and plot MIME/base64 validation) and `ui/src/lib/fileDropRouter.ts` / `ui/src/lib/windowDndController.ts` (stuck drag-overlay resets, `Escape`/`onDragEnd` handling, `planMultiFileDrop`, and per-category `getMaxDroppedBytesForCategory` / `checkDroppedFileSize` guards), with HappyDOM tests in `ui/src/components/__tests__/notebookConsoleDrawer.test.ts` and `ui/src/lib/__tests__/dndOverlayHardening.test.ts` ([#3040](https://github.com/tanmay-starslab/halosight/pull/3040)).
- Hardened `host_origin_guard` in `crates/cgs-server/src/lib.rs` to reject duplicate `Host` headers and validate every `Origin` header value, added `/api/toolkit-upload`, `/api/cosmo-evo/scan-dir`, and `/api/movie` to `is_embed_session_forbidden_path`, and added offline middleware/trust-boundary tests in `crates/cgs-server/tests/router_middleware_hardening.rs` ([#3041](https://github.com/tanmay-starslab/halosight/pull/3041)).
- Hardened `crates/cgs-server/src/routes_volume.rs` (`validate_cube_resolution` bounds `MAX_VOLUME_RESOLUTION = 256`, `MAX_COMPARE_RESOLUTION = 128`, `MAX_SUPERRES_DIM = 2048`, `MAX_SUPERRES_STRIDE = 16`, spatial overflow rejection, and `finite_f32_or` / `finite_f64_or` / `finite_pair_f32` / `finite_nonneg_f64` header & JSON guards across `/api/volume*` and `/api/local-viz/*`) and `ui/src/workers/volumeDecodeCore.ts` (truncated CGS3 header rejection, `F32_MAX` emission clamp, ordered finite bound fallback, and `encoding`/`ArrayBuffer`/`cubeDim` validation), with tests in `crates/cgs-server/tests/volume_routes_hardening.rs` and `ui/src/workers/__tests__/volumeDecodeCore.test.ts` ([#3042](https://github.com/tanmay-starslab/halosight/pull/3042)).
- Hardened catalog and atlas handling across `crates/cgs-core/src/catalog.rs` (CSV quote/EOF/trailing-garbage rejection, cumulative `total_cells` cap, `> 64 KiB` cell skipping, quoted-header delimiter detection, tie-broken `deterministic_stratified_subsample`, and multi-way `join_tables` key & duplicate `JoinedCatalogSummary::id` disambiguation), `crates/cgs-core/src/atlas.rs` (`is_safe_rel_path` in `AtlasRegistry::resolve_hf_url`), and `crates/cgs-server/src/catalog_api.rs` (`try_current()` Tokio lookup, host-path redaction in `load_csv_catalog` errors, and HDF5 bridge payload length/group normalization in `build_table_from_bridge_payload`) ([#3043](https://github.com/tanmay-starslab/halosight/pull/3043)).
- Hardened `ui/src/components/MacroRecorderModal.ts` and `ui/src/state/macroStore.ts` with `validateMacroStepKind` / `stepTimeoutMs` replay guards and per-step warning reporting, `MAX_MACRO_BUNDLE_BYTES` (`2 MiB`) and schema validation on `.cgs-macro.json` import/restore, and `AbortController` / `activeTimers` lifecycle cleanup, plus HappyDOM tests in `ui/src/components/__tests__/macroRecorderHardening.test.ts` ([#3044](https://github.com/tanmay-starslab/halosight/pull/3044)).
- Aligned dual-engine routing (`toolkit_guard::choose_engine_for`), `strict_upstream` enforcement, `fallback_reason` provenance, and isolated managed-env metadata probes (`probe_managed_packages` / `find_spec`) across `crates/cgs-server/src/dsps_toolkit_api.rs`, `galapy_toolkit_api.rs`, `provenance.rs`, and `scripts/upstream_sed_worker.py`, with parity tests in `scripts/tests/test_upstream_sed_worker.py` and `scripts/tests/test_upstream_toolkit_contracts.py` ([#3045](https://github.com/tanmay-starslab/halosight/pull/3045)).
- Hardened `ui/src/components/UniversalImporterModal.ts` across multi-file/directory/unsupported-extension DnD handling, extensionless Enzo (`DDxxxx`/`RDxxxx`) and `.hierarchy`/`.ramses`/`.hydro` uploads, empty/binary-NUL/corrupt/32 MiB (`MAX_UPLOAD_BYTES`) payload validation, and `AbortController` / `histRafId` / `URL.createObjectURL` lifecycle cleanup, with HappyDOM tests in `ui/src/components/__tests__/universalImporterHardening.test.ts` ([#3047](https://github.com/tanmay-starslab/halosight/pull/3047)).
- Hardened hosted raycast and 2D maps across `crates/cgs-server/src/hosted_raycast.rs`, `maps_hosted.rs`, `routes_hosted.rs`, and `ai_workspace.rs`: added `validate_hosted_ray_inputs` before proxy/fetch, tightened `normalize_hosted_object_id` / `is_valid_sightline_id` and off-prefix/traversal `base_url`/`rel_path` rejection (HTTP `400`), keyed `FLIGHTS` by `(allowed_hf_prefix, raw_id)`, enforced symlink-refusing cache confinement (`ensure_confined_cache_file`, `confined_file_len`, `confined_disk_len`), and evicted corrupt/partial cached `gas.cgs1` bundles with explicit HTTP `502` / `403` errors ([#3048](https://github.com/tanmay-starslab/halosight/pull/3048)).

## [0.9.4] - 2026-12-17

### Added

- 2D Maps from the real hosted gas cells (server side, #2925): up to 4096 pixels, provenance and cell-size notes in every answer, and exact deposition that is fast and bounded by a time budget (`CGS_MAP_EXACT_BUDGET`, default 30 s) instead of a fixed pixel-cell refusal.
- Bricked 2D maps for objects over 512 MiB (FIRE-2, Auriga) and ICM/IGM with a `cgs-bricked/1` pack, read from the real cells when a pack exists.
- 2D Maps: star particle maps (stellar mass, age, metallicity, luminosity). Gas weights are refused for stars.
- `cgs survey run spec.toml`: batch sightline surveys from one spec file, with resume, `--workers`, `--shard I/N`, `--slurm`, CSV and Parquet tables, spectra, a covering-fraction table, a methods paragraph and a provenance manifest. Python SDK `run_survey`; see `docs/BATCH_SURVEY.md`.
- The desktop window opens maximised on first launch and remembers its size and position; pop-out windows are sized from the monitor.
- Left rail Recent, Activity and Session sections.
- Labs Hub is one compact list in a near full window with plain-word status (Real upstream, Preview, Needs setup).
- Every lab result shows one provenance line saying whether real upstream code or the built-in preview ran.
- Dataset registry and conformance gate for every hosted dataset (`data/dataset_registry.json`, `scripts/dataset_conformance.py`), with a nightly live check.
- Weekly real-data Atlas parity check on 12 hosted galaxies (`atlas-parity-live.yml`, not required).
- Upstream data licence terms (`USEOFDATA.md`) and dataset cards.

### Changed

- 18 of 46 labs (17 labs plus pPXF) run real upstream code by default. With the managed environments installed, 25 of 46 ran upstream when measured. The docs state the measured numbers (`docs/TOOLKIT_ENGINE_STATUS.md`).
- Macs with an Apple GPU get the 3D quality tier by device class.
- Menus use plain names.
- Plain menu and palette names: File menu entries for the importer, VOTable and SAMP, and project bundle; one Documentation entry in Help (the duplicate guide entries are removed); the Spectra absorber strip reads Absorbers instead of SPICE with a tooltip; Settings accent text no longer cites WCAG. The Help catalog page shows a star icon instead of a text glyph. Four studio.css source-grep tests now check computed styles in happy-dom, and `ui/scripts/qa_contrast_targets.mjs` measures 4.5:1 text contrast and 24 px targets in a headless browser (refs #2940, #2941, #2876).
- Browse in the left rail draws only the rows near the scroll view (windowed list): opening it takes about 40 ms instead of about 590 ms in headless Chrome with 507 objects; keyboard, search, counts and roles are unchanged.
- First run shows a small Get started card over the 3D View (Open a galaxy, Load a file, Try an example), remembered once dismissed and never shown when Recent already has objects. The 2D Maps empty state offers Try an example.
- The desktop window opens maximised on first launch, then restores its last size and position (written to `window-state.json` in the app config folder); a saved rectangle that is off every monitor falls back to maximised.
- Pop-out windows (labs, workspaces, docs) open at 70% x 80% of the monitor work area, at least 1100x760 and never larger than the work area, centred over the opener, wider for spectra labs. A resized pop-out is remembered per lab. One policy for the browser and the desktop shell (`ui/src/lib/popoutWindow.ts`, `src-tauri/src/window_state.rs`).
- Updates: one pill at the right end of the header replaces the corner card and the Software Update dialog. Hidden while up to date; Update available (Download, Skip this version) on builds that cannot install themselves; on signed builds the update downloads in the background (Downloading 42%) and the pill turns blue as Restart to update, with Later. Help, Check for Updates opens the same popover and ignores Skip. New shell command `desktop_update_download` stages the verified package in memory; `desktop_update_install` installs it and restarts.
- 2D `exact` deposition is fast and bounded. Pixel mass fractions come from a tabulated cumulative projected kernel (a four-corner difference per pixel, validated against direct integration to 1e-6 relative), about 100 times faster than the adaptive quadrature, and the fixed 40 million pixel-cell refusal is replaced by a time budget from a once-per-process cost calibration (`CGS_MAP_EXACT_BUDGET` seconds, default 30). Same error text when exceeded. On the 2.03 M cell 488530 bundle a 2048 by 2048 exact map takes 4.8 s on 32 threads. Mass is conserved for every cell inside the view.
- Toolkit Run tries the real upstream package by default for the 17 labs measured to run it; every run answer carries `engine_provenance` and every lab modal shows one line, `Ran PyNeb 1.1.32, upstream code, 2.6 s` or `Preview: built-in approximation, not the upstream package. Reason: ...`, with an install button when the env is missing (`prefer_upstream` still accepted). The `detected` badge text is now `installed`.
- Labs Hub is one compact list in a near full window: one 36 px row per lab, plain-word status (Real upstream, Preview, Needs setup) instead of pills, arrow keys walk the rows.
- `docs/TOOLKIT_ENGINE_STATUS.md` is generated by `scripts/gen_toolkit_matrix.py` from the server's engine route and measured runs, with default and requested engines side by side, and a test fails when it differs from the committed file. `docs/API.md` and the upstream matrix say that 35 is a count of upstream code paths, not of toolkits that ran upstream.

### Fixed

- Fast 2D maps no longer cut cells off at 24 pixels (#2928); block-averaging a 4096 px map to 512 px now changes it by a median 0.0006 dex (was 0.155).
- 3D stars and dust match the CGM Atlas again: star LOD cross-fade, dust gating, and a lossless retry when a star cube fails its checksum.
- 2D Maps star maps keep the chosen weight and offer no PV slit or velocity arrows.
- Real upstream paths for Colossus, Halotools, PyIGM, Prospector and emcee/dynesty.
- Lab status can no longer disagree with Run.
- Numbers sent to any lab are validated by name; out-of-range values return 400 instead of 200.
- UI audit at 1024 px (contrast, hover names, pointer targets, rail width).
- README citation and a flaky terminal test.
- 2D Maps: hosted objects are no longer locked to the 256 cube. The cube map still appears at once, labelled `Preview from 256 cube, voxel X kpc`; when the server advertises `capabilities.hosted_cells` the real gas cells are then rendered at any pixel size up to the advertised cap (4096), with stage progress (downloading, parsing, drawing), Cancel, Start for downloads over 100 MB, Retry and Use Fast buttons for the errors that allow them, and one line under the map from the server's provenance: cell size and pixel size, with an amber note when pixels are finer than the cells. Every option and the export now go through the server for hosted objects. Older servers and the static site keep today's behaviour. Tests run against a mock of the contract (`ui/src/test/mockHostedCells.ts`).
- `scripts/e2e_atlas_parity_live.py` and the weekly, non-required workflow `atlas-parity-live.yml`: 12 real hosted galaxies (TNG50 default and sets 0 to 3, Auriga, FIRE-2, SIMBA, Illustris, TNG100, TNG300, CAMELS) rendered in the CGM Atlas (HEAD) and in HaloSight with the same camera and software GL; fails on a mean abs difference over 2, a star cube without a hosted gzip copy, or an INEXACT decode, uploads montages and keeps one tracking issue (#2918).
- 2D Maps from bricked real cells: objects over 512 MiB (FIRE-2, Auriga) and ICM/IGM with a `cgs-bricked/1` pack are drawn from the real cells by range-reading only the bricks the view can touch, with the same pixels as the full snapshot. New packs carry a per-brick kernel bound and the full-snapshot bulk velocity; packs written before need `brick_pack` again. Provenance reports bricks, bytes and range requests.
- Left panel: Recent, Activity and Session sections under Quick Shortcuts replace the empty space at the bottom. Open sections share the leftover height and scroll inside, a collapsed one is a thin header, and the open state is remembered. Recent lists the last 10 objects and reopens one on click; Activity shows downloads and tasks from the background activity state with progress, and Cancel for tasks; Session shows the object, its source, the 3D tier and whether the server answers.
- `cgs survey run`: `manifest.json` records the SHA-256 and size of each cached gas bundle (`data.bundles`; null with a reason when the server holds it), and `--dry-run` counts planned, done and remaining rays without writing. Tests: SIGKILL-and-resume gives byte-identical outputs; remote runs say why the hash is null.
- Dataset registry and conformance gate for every hosted dataset at every scale: `data/dataset_registry.json` (one record per catalog suite, each capability `yes`, `no: reason` or `n/a: reason`), `scripts/dataset_conformance.py` (real viewer manifest validator, star gzip decode against `raw_sha256`, dust alpha, bundle and brick presence, raycast and maps smoke with a server), a fast offline CI job (`dataset-conformance`, in the required gate) and a nightly non-required live check that keeps one tracking issue. `docs/ADDING_A_DATASET.md` is the onboarding checklist; the upload scripts refuse to send a manifest, bundle or pack that has not passed (`--skip-conformance` warns loudly); `scripts/upload_viz_object.py` uploads files first and the manifest last and saves the old manifest for rollback.
- 2D Maps: Stars in the particle menu. Stellar mass, age, metallicity and luminosity maps from the snapshot's star particles, with the same kernels, projections, exports and jobs as gas. Dark matter stays off, with the reason, because no loader keeps PartType1.
- `cgs survey run spec.toml`: batch sightline surveys from one spec file (objects or suites, impact-parameter and azimuth rules or a seeded random draw, ions, instrument R and S/N, ionization model, velocity window). Casts on hosted real-cell bundles, fits Voigt components per ray and ion, optional per-cell attribution, and writes CSV and Parquet tables, NPZ spectra, a covering-fraction table (CSV and LaTeX), a methods paragraph with citations, a quick-look figure and a provenance manifest.
- Every ray is marked real cells or stand-in from the server's reply; stand-in rays are refused unless `--allow-standin` and are never pooled with real-cell rays.
- Resume after interruption, `--workers`, `--shard I/N`, and `--slurm` to write an sbatch array script (not submitted).
- Python SDK: `run_survey`, `survey_spec_to_toml`, `read_survey_table`.
- `docs/BATCH_SURVEY.md` and `examples/survey_cgm_hosted.toml`.
- Fast 2D maps no longer cut cells off at 24 pixels (issue 2928). A cell wider than 48 pixels is deposited on a coarse grid and upsampled bilinearly, so mass and shape are kept at any pixel count: 20 kpc at 4096 px on TNG50-1 488530 had 5.0 percent empty pixels, now none; block-averaging 4096 px to 512 px changes the map by a median 0.0006 dex (was 0.155); against `exact_cubic` the median difference is 0.0001 dex (was 0.166). Cost is 1.2x to 1.7x of the old Fast. `FieldMap` reports `coarse_cells` and `support_capped_cells` (extremum and sigma maps keep the cap and count the cells it cuts).
- 2D Maps star maps: a gas field as weight is refused (it read the star's age as a temperature), the chosen weight is kept when the field switches the method, and a star map offers no PV slit or velocity arrows because those cut the gas.
- 3D stars and dust match the CGM Atlas again: the star LOD cross-fade keeps at least 88.5% of the finer level, dustT is the plain transmitted ratio (no faint-light gate), and settled frames are no longer capped by the desktop quality directive (low-power tier excepted).
- A star cube whose WebP decode fails the sha256 check is retried on the main thread (WebGL there) before the inexact bytes are used; when they are used the HUD now shows `INEXACT decode: ...` and the console logs an error.
- Guard: `scripts/e2e_atlas_parity.py` (pixel parity with the Atlas shader on synthetic cubes, software GL, in the ui-e2e job) and `starDustAtlasParity.test.ts`. `scripts/make_star_gz.py` writes the missing `.rgba.gz` star copies from the lossless WebPs (not uploaded).
- UI audit of v0.9.3: the Command Palette hint text meets 4.5:1 contrast, Labs Hub card titles show their full name on hover, Spectra absorber chips have a 24 px pointer target, the rail fits its selects and Customize at 1024 px (264 px wide up to 1180 px), accent theme names are no longer cut off in Settings, and the Help menu says "Search Documentation".
- Labs on real upstream code with the request the modal sends: Colossus (Rsp/Msp definition `sp-apr-mn`, now returned in the summary; colossus 1.4 profile API), Halotools (explicit `Tcmb0` and neutrino cosmology for hmf/CAMB), PyIGM (Python 3.12 `imp` shim inside the worker, fit range 0.5 to 3.0 held at the edge and reported instead of stopping in `pdb`), Prospector (no more "SpecModel failed: 0"; missing FSPS data is stated in the provenance note and on the Run Upstream result), emcee/dynesty (the upstream worker now reads the server's `y_obs` and samples the same three-parameter models as the preview), pPXF (a real pPXF run reports `upstream_ppxf (version)` instead of `builtin_rust`). Tests: `scripts/tests/test_labs_lane_b_modal_bodies.py` (modal body fixture kept in step with the TypeScript defaults; managed-env runs with `CGS_TEST_ENVS_ROOT`), worker unit tests.
- Toolkit status can no longer disagree with Run. Every `GET /api/toolkits/<slug>/status` now carries an `engine` block (module, env, importable, version, backend mode, default engine) derived by the same code as the new `GET /api/toolkit-engines` (all 46). The radex and linetools probes imported the package inside a 3 s limit and read as absent when the import was slow; they now use `find_spec` and package metadata.
- Toolkit numbers are validated by name. A number a toolkit would silently clamp far outside its range (camb-class `h0` = -5 returned 200) is a 400 `{"error", "field"}`; a 400 or 422 about a single sent number now names it; a body that is not valid JSON (1e999) never returns 200. Generic fuzz over every numeric parameter of all 46 toolkits: 189 of 516 cases failed before, 0 after.
- The PyNeb lab refuses an upload with no numeric rows at upload time, with a message, instead of failing later with a raw `ValueError`.
- Managed env installs: the failure reason is the last error line of the failing step (and is saved in `GET /api/envs` as `last_error`, shown under the group after a reload); the cigale group is refused at once with a plain message when git or git-lfs is missing.
- Status and Run take their engine decision from one place. Every Run handler reads the saved backend mode through `toolkit_guard::backend_mode` (one alias table, so `ytree` set to preview now reaches rockstar's Run as it does its status), and the decision from mode, request (`engine_mode`, `prefer_upstream`) and toolkit default is `toolkit_guard::choose_engine`, used by radex, lenstronomy, phoebe (which ignored the saved mode, so preview mode still ran upstream), every handler that called `prefer_upstream_from_request`, and xspec, vpfit, mesa, cloudy, skirt, thor, rascas (rascas tried upstream by default while status said built-in). ppxf, rebound, powderday, rbcodes and the upload rules of galfit and swift keep their own request handling. The status route sits outside the 60 s status cache, so a mode change shows at once (it was served stale), takes `engine_mode` and `prefer_upstream` as query parameters, and `/api/toolkit-engines?slug=` answers one toolkit; an upstream-only mode with no importable package reads `unavailable`. New test binary `labs_engine_agreement` compares what Run reports with what status predicts for all 46 toolkits in the three modes (no envs), for radex against a stub env across request variants, and, on Slurm, against the real managed envs of six labs.
- A first Run that falls back because the upstream worker timed out says so: `fallback_reason` starts "Preview: the upstream package was still starting, run again" and the answer carries `"retryable": true`. The worker limit for radex, lenstronomy and phoebe is 180 s (a cold import from a network filesystem takes over 60 s); `CGS_UPSTREAM_WORKER_TIMEOUT_SECS` overrides it.
- A number clamped with a warning is still a 400 with the field name when it is grossly out of range (`rebound` `t_end` = 1e30 or `dt` = -5 returned 200); only a change of up to 10^4 in the same sign passes with its warning (a `dt` coarsened to fit the step budget).

## [0.9.3] - 2026-12-14

2D Maps get the full set of controls from TNG Viz, plus a fix for the stars and dust look.

### Added

- 2D Maps: pixel counts up to the server cap, rectangular maps, projections (orthographic, the sky projections and a Voronoi slice), kernels and smoothing, weights, field of view in several units, depth, tilt and turn with face-on, edge-on and oblique presets, auto range modes, contours, velocity arrows, a histogram inspector, and export as PNG, FITS or NPY with the settings written into the header.
- Big maps run as background jobs with a progress bar.
- The left panel can be dragged to any width.
- Display settings now stay as set across object, scale and reload, with a Reset button.
- The desktop app checks for a new version at launch and shows a corner card, with a Download button for unsigned builds.
- CI opens hosted galaxies in a browser and fails on console errors or a frozen page.
- A dataset of derived cubes for the ICM.

### Fixed

- Stars and dust look as before 0.9.0: the luma lift is off by default, and stars decode losslessly so galaxies without a gzip copy no longer draw as a ring.
- The default 3D field is nH again.
- The README citation.
- A flaky terminal test.
- The bibliography check no longer fails on HTTP 405.

## [0.9.2] - 2026-12-12

Patch release: hosted galaxies load their 3D view again.

### Fixed

- The 3D view of hosted galaxies refused manifests that list newer gas fields; the viewers now skip fields they do not know and load the rest (#2881).
- The default 3D field is nH again (#2881).
- Test setup limits for software GL: the browser smoke job and the HUD layout test now allow the time software-rendered runners need (#2881).

## [0.9.1] - 2026-12-11

Patch release for the 0.9.0 desktop lag: the app could sit at 100% CPU, the ISM/CGM/ICM/IGM buttons did nothing, Render Studio would not open and the HUD stuck at "Refining 98%".

### Fixed

- Projection/depth echo loop (the main cause of the 0.9.0 lag): the viewers announced every field-of-view, projection and depth change back to the host even when nothing changed, so the host and the viewer kept echoing each other thousands of times a second. They now report only real changes (#2879).
- IGM viewer crash on open: it referenced an emission-line setter that was never defined, so the IGM view failed to mount (#2879).
- LOD fetch queue spin: a tile that finished loading (or was cancelled) without becoming ready was re-requested in a tight loop; it now waits 250 ms after two quick retries (#2879).
- Stale "Refining N%" pill: the pill of the previous object stayed up while the next scale or galaxy loaded; it is now hidden when the stage reloads (#2879).

## [0.9.0] - 2026-12-09

One line per change. Full unabridged entries: [docs/releases/0.9.0-detailed-notes.md](docs/releases/0.9.0-detailed-notes.md).

### Added
- Bricked real cells over HTTP range reads (`cgs-bricked/1`)
- Real upstream dsps and galapy-fit run end to end (r4-dsps-galapy)
- Hosted real-cell bundles above 512 MiB
- Batch builder and uploader for the real gas cells of every hosted CGM object
- Real gas cells for hosted custom rays on TNG50-1 subhalo 488530
- `cgs-cli` 2D/3D hosted CGM sightline grid sweeps and JSON summary export (#2395, #2498)
- Pure-Python SDK astrophysics library integrity auditor and 6-domain catalog (#2532, #2559)
- Remote/SSH anti-lag, TTL status caching, and transport verification (#2201, #2209, #2217, #2221, #2231, #2236)
- 4-way Hosted Option B parity across MCP and Python SDK workflow examples (#2213, #2220)
- Core physics hardening and cross-language/catalog/lockfile/route parity auditors (#2219, #2250, #2267, #2287, #2308)
- Python SDK pure-Python astrophysics modules (`mypy --strict`) (#2237, #2248, #2254, #2262, #2269, #2279, ...)
- UI Pro-Studio shimmer skeletons and semantic cursors across modals and panels (#2225, #2238, #2240, #2242, #2247, #2251, ...)
- Pro-Studio & remote performance guide and docs-site sync (#2224, #2235)
- Pro-Studio UX parity across 3D Viewport, Spectra, Analysis, and Shortcut Discovery (#2194, #2195, #2197, #2206)
- Python SDK & CLI Hosted Option B raycast, gzip, and refresh parity (#2200, #2203)
- Live upstream toolkit matrix & hosted raycast benchmark harness (#2193)
- Hosted Option B HF CGS1 custom raycasting (#2172)
- External local-binary execution bridges for RT, Spec/Morph, and Sim codes (#2161, #2163, #2165)
- 2D Maps full-width canvas, aperture Undo/Redo/Clear, and 14-colormap colorbar studio (#2174, #2176, #2182)
- Contextual action cursors and non-blocking loading UX (#2178, #2180)
- CLI cookbook, MCP real-upstream parity for the same 35 of 46 toolkits, and Python SDK parity (#2146, #2153, #2166)
- Physics & atomic accuracy regression suites (#2142, #2149, #2158, #2159)
- Direct real `uv`-managed upstream execution for 35 of 46 toolkits; the other 11 stay on the analytical preview (#2109, #2115, #2118, #2120, #2122, #2127, ...)
- 2D Maps L1–L4 untruncated hosted zoom and expanded `tng50-viz/2` cubes + hosted PV (#2074, #2098)
- SPICE `salsa_compat` mode, explicit `--hi-model` provenance, and opt-in FG20 self-shielding (#2101, #2104, #2105)
- Real-tools Wave 3g for Agama, Athena++/PLUTO, halox, RAMSES, and ROCKSTAR (#1792)
- Real-tools Wave 3d for galpy/gala, PyNeb, linetools, pynbody/tangos, and Trident/yt (#1779)
- Real-tools Wave 3f for rbcodes, VPFIT/VoigtFit, THOR, SMART, XSPEC/Sherpa, and Powderday/Firefly (#1793)
- Real-tools Wave 3E for Bagpipes, Prospector, DSPS, GalaPy, grizli, and PIANISTpy (#1794)
- RT & simulation toolkit real-data upload, honest provenance, and hand-off (#1728)
- Real-tools Wave 3a for COLOSSUS, halotools/halomod, pyigm, CAMB/CLASS, and CIGALE (#1727)
- CLI, MCP, and agentic tool bus parity for managed-env labs, 2-point sightlines, and FITS exports (#1712)
- uv without a separate install (#1633)
- Spectra: Fitted components (#1623)
- Shared lab framework, PyNeb first (#1546)
- Shell in the Terminal workbench
- Install from Settings > Backends
- Lossless binary responses for `/api/ray/cast`, `/api/spectrum`, `/api/ray/bundle`, `/api/maps/render` and `/api/projections/map` via `Accept
- **3D Cartesian formats read through yt (FLASH, Gadget binary, AMReX, Tipsy, ytdata and others) now open in the 3D view, maps and spectra**, not only RAMSES and Enzo; ray parity against yt is tested on offline fixtures for FLASH, AMReX/BoxLib, Cholla, multi-file Gadget binary and ytdata only
- `GET /api/splats/range?pack=&start=&count=` returns the pack header plus one record slice (at most 1,048,575 records, under the 64 MiB response cap)
- `ScaleLinePreset::sightline_length_kpc` scale default sightline lengths and the THOR/SALSA validation note `docs/VALIDATION_THOR_SALSA.md` (also in the `/docs` portal)
- Spectrum-by-spectrum comparison against published SALSA TNG50-1 spectra
- Voigt fit sensitivities: `POST /api/voigt/sensitivity` returns the analytic Jacobian of the model flux with respect to each component's (v, log N, b) with the Gauss-Newton and full Hessians, and `POST /api/voigt/influence` predicts by implicit differentiation how the fitted components respond to removing or rescaling (T, Z, n_H) ray cells, with the component count held fixed and an `unstable` flag; `verify` adds the brute-force refit (core: `voigt_fit::{fit_sensitivity, fit_influence, InfluenceSession}`)
- Opt-in `hi_model: eeos` (`--hi-model eeos`): atomic H I of eEOS star-forming cells from the SH03 cold fraction times `1 - f_H2` (BR06); default unchanged (#1517)
- Help menu and command palette: Report a Problem, Send Feedback and Copy Diagnostics, with GitHub issue forms

### Changed
- Default TNG cutouts carry tracked metals (#1628, #2104)
- `cgs-server` RFC 9110 `ETag`/`304 Not Modified` caching and health uptime telemetry (#2396)
- Path-Filtered Tiered CI and `cargo-nextest` (#2184)
- `cgs-core` hot-path and UI bundle/rAF performance optimizations (#2152, #2171)
- Binary payload streaming encoder, remaining endpoints, and zero-copy typed arrays (#1522)
- Persistent Python HDF5 bridge worker (#1547)
- `scripts/sync_portals.sh` cannot destroy HaloSight portal work
- Re-opening a native HDF5 snapshot with the same file, selection and bridge reuses the cached bridge output (`<cache_dir>/snapcache`, own LRU budget `CGS_SNAP_CACHE_MAX_MB`, default 8192, `0` disables)
- `c23-fg20` now evaluates an embedded CLOUDY c23.01 / FG20 ionization table (102,480 single-zone models, same temet deck and axes as the c17.03 table, generated by `scripts/cloudy_c23_fg20_grid.py`) instead of hand-set offsets applied to the c17.03 table
- The default server ray (`/api/spectrum` without `ray`), the UI live ray and the 3D View sightline overlay use the per-scale sightline length (2 R for CGM/ICM, one box crossing for ISM/IGM) instead of 1.1 x box

### Fixed
- Exact CLOUDY c23.01 O II/O III/N II fractions replace the uncited O II/O III proxy (#2780)
- CI gate fails on wrongly skipped jobs, Python tests run for UI and Tauri changes (#2773)
- `cgs-core` numerical and physics invariant hardening across lensing, dust/SED, nebular, cooling, halo, outflow, Grackle, and absorber modules (#2368, #2522)
- Release-readiness `title=` scanner and `FitsWorkspace` duplicate declaration fixes (#2187, #2189)
- Morton (2003) atomic damping audit (#2158)
- Python SDK WebSocket thread safety and retry/timeout hardening (#2145)
- FITS, HDF5, CSV, JSON, LaTeX, and BibTeX upload validation and export escaping (#2156, #2170)
- UI `ErrorBoundary` and actionable empty/offline recovery states (#2155)
- 46/46 honest header provenance pills and 8 external binary env-var probes (#2125, #2131)
- Feature-tree audit follow-ups and CLI/MCP/Python SDK parity fixes (#2073, #2081, #2083, #2085, #2086, #2089, ...)
- Cross-platform macOS/Windows CI hardening and `DiskCache` APFS race fix (#2107, #2113)
- Two 390 px phone fixes: `Pin Ref` button `aria-label` and StatusBar centre-button overlap in 2D Maps (#2111, #2116)
- SIMBA pressurized-ISM separation, non-finite SPICE cell bridging, periodic full-box detection, and LUT clamp reporting (#2049, #2050, #2102, #2103)
- CI `yt` ray-parity gating, cross-platform Rust/Tauri checks, MCP/sdist verification, and pinned CI dependencies (#1918)
- Arepo/TNG HDF5 importer, zoom `R200c`, `GFM_Metals`, periodic wrapping, and TNG API retry resilience (#1862)
- Reference docs, `GET /?token=` cookie login, Docker/HPC CORS defaults, and parity tests (#1993)
- Toolkits & Labs Hub upload-inspect UTF-8 panics, starred sync, and modal lifecycle (#2025)
- PV slit rendering, IFU spatial units, PA parity, async canvas races, and DS9 round-trip (#1984)
- Python upstream worker stdout isolation, strict JSON (`allow_nan=False`), and PyPI package probe integrity (#2011)
- Multi-file HDF5 shard discovery, `.cgs-idx` culling, cross-shard header checks, and bbox streaming (#2022)
- Release pipeline guards, readiness checks, supply-chain pinning, and deployment docs (#1992)
- Toolkit pop-out popup-blocker detection, URL sanitization, window routing, and companion sync/provenance (#2019)
- Parity test suite, architecture/citation counts, and A&C manuscript version alignment (#1990)
- Contributor docs, architecture diagrams, `DEMO.md` shortcuts, `SECURITY.md`, and parity tests (#1989)
- AI Agent Dashboard, Astro-Orca DAG Studio, and Worker Supervisor fixes (#1902)
- RAMSES import, volume deposition, cosmology, yt bridge, and confinement fixes (#1894)
- Gadget-2/4 HDF5 classification, binary header decoding, API path support, and unit parity (#1864)
- QA, E2E, a11y, UI invariant, and release-check script hardening (#1921)
- PyNeb Wave 3d `[O II]`/`[Ar IV]` upstream diagnostics, `PROBE_CACHE` invalidation, preset deserialization, and modal UX/a11y (#1926)
- 3D scene camera deep-zoom, orthographic export/restore, spherical transitions, keyboard a11y, and session round-trip (#1868)
- PHOEBE toolkit managed env, upstream execution, LC/RV upload/export, outer Roche lobe, and UI sync (#1762)
- Zero-friction AI auth, OpenRouter OAuth PKCE with desktop loopback callback, and `server_env_allowed` parity (#1889)
- CGSPACK1 3D/2D packfile wiring, `SB_*`/`NaN` scaling, truncated LOD discovery, and validator/TOC parity (#1904)
- Cosmology propagation, CGS1 trailer parity, and high-z/degenerate kernel guards (#1893)
- ScaleRail focus preservation, filter state sync, ScaleLadderModal ARIA tablist, and catalog/unit polish (#1816)
- `emcee`/`dynesty` real-upstream UI wiring, worker column/model/evidence fixes, and managed `cgm` status probing (#1865)
- Desktop updater status honesty, async/install concurrency guards, and release verification (#1861)
- Emission-line `c23-fg20` physics, `coreClient` ion density routing, LUT extrapolation/f32 underflow, and `SpectraPane`/portal parity (#1860)
- UI theme & CSS cascade fixes (#1870)
- MCP server protocol negotiation, HTTP resilience, JSON-RPC validation, schema parity, and packaging (#1798)
- CGSPACK1 offline LOD packfiles, validation parity, and UI decoding (#1797)
- Data pipeline schema parity, simulation inspect/open fixes, and cache concurrency (#1769)
- UI shell lazy-import resilience and 3D pause/lifecycle cleanup (#1773)
- Science core COS LSF observed-frame gating, `z=0` UVB warnings, `phase_space` virial scaling/dwarf quenching, and constant/kinematics parity (#1771)
- Floating window z-order, Escape precedence, dblclick restore, pop-out lifecycle, and BroadcastChannel sync (#1801)
- Portal JS consolidation, hosted viewer parity, and `local3d` bridges (#1748)
- Spectra mobile context bar wrapping & WCAG 2.2 range slider targets (#1742)
- `/docs` portal mobile layout, off-screen sidebar accessibility, WCAG AA contrast, and target sizes (#1741)
- Real-data detection fixtures, `strided_by_budget` fallback, and inspect provenance (#1614)
- VoigtFit toolkit observed fitting, upstream run, saturated errors, atomic data, and export (#1551)
- CLOUDY grid parity in 2D Maps and 3D View (#1516, #1503)
- Render audit follow-ups (#1509)
- Generic yt formats follow-ups (#1505)
- Notebook console bridge, drawer UX, and macro validation/replay (#1654)
- Packaging follow-ups (#1552)
- `cgs` CLI audit follow-ups (#1550)
- Spectra noise and reported errors (#1639)
- PIANISTpy toolkit (#1622)
- Tracked element abundances in sightlines (#1448)
- 3D integral columns no longer depend on zoom (#1624)
- Snapshot import warnings reach the app; SWIFT smoothing lengths
- 3D View layers (#1593)
- FIRE-2 temperatures and slimmed cutouts
- Radius crops with no centre
- SIMBA / full-box HDF5 loads
- `cgs` CLI output and exit codes
- Athena++ `.athdf` loads in physical units
- One H I rule and one ionization model across sightlines, maps and volumes (#1517)
- UVB photon flux for log U (Bayesian absorber lab)
- Ionization model names
- 3D render artifacts (#1436)
- UI owner rules and WCAG 2.2 AA
- Guided mode has one explanation surface (#1527)
- Command palette search and keys (#472)
- Fe XVII 15.01 atomic data
- CLOUDY c17.03 / FG11 provenance, model-aware sightline diagnostics, FG11/HM12 separation, and multi-redshift validation (#1802)
- Slurm fresh `jobs_dir`, `sacct`/`sinfo` parsing, and bounded `.meta.json` I/O (#1979)
- c23-fg20 ion table rebuilt with CLOUDY `set trim -20`: high-ion cliffs at f < 1e-6 are gone (O VI, Ne VIII, C IV, N V, Si IV, O VII, O VIII, Fe XVII revived at the old floor), Si III at logT 3.0-3.6 is 0.1-1 dex lower (default trim overestimated it), and O II / N II / H II move down by up to 0.11 dex at nH >= 10^3.2, logT 3.8-3.9; f > 1e-6 elsewhere moves by at most one u8 step (#1540)
- c23-fg20 line emissivities use CLOUDY's own electron density (new packed row), closing the 0.4-0.6 dex dense cool gas [O II] deficit (#2783)
- [O II] 3727 and [O III] 5007 in c23-fg20 add CLOUDY's 1.7e-4 n(H0) collider term (Drawin 1969), closing the remaining 0.2 dex [O II] deficit at log n_H = 3, log T = 3.8; the other lines in this mode do not carry the term yet (#2783)
- Synthetic IFU presets now match instrument handbooks: KCWI BM 3500-5500 A, NIRSpec IFU high-res gratings 0.81-5.27 um, XRISM Resolve 1.7-12 keV with the gate valve closed (#1455)

### Security
- `cgs-server` router: auth now also covers unmatched `/api/*`, `/ws*` and `/live*` paths (401, no SPA fallback); `/auth/embed` issues expiring, scoped session cookies that are refused on host, filesystem, cluster, exec and admin routes (and, since #2154, on upstream, upload, `mcmc-sim` and `wave3d` routes); `/portals/*` remote fallback needs auth when `CGS_AUTH_TOKEN` is set; `X-Forwarded-Proto` is honoured only from `CGS_TRUSTED_PROXIES`; non-loopback binds no longer allow localhost CORS origins by default; `serve()` refuses a non-loopback bind without `CGS_AUTH_TOKEN` unless `CGS_ALLOW_UNAUTHENTICATED_REMOTE=1`; request timeout, per-peer rate limit and bounded response buffering (#1770, #2154)
- `GET /?token=` login sets an `HttpOnly; SameSite=Lax` cookie and redirects without the token in the URL; invalid tokens get 401 (#1993)
- Path confinement: sensitive `$HOME` directories (`~/.ssh`, `~/.aws`, ...) are rejected by confined-path checks; Slurm submit confines flag values, working directory and symlinks and refuses DAG-node approval when the execution policy is off; local-binary bridges (CLOUDY, SKIRT, RASCAS, THOR, Enzo/Grackle, SWIFT, GALFIT) confine uploads and output reads, bound subprocesses and strip host paths from errors; CIGALE INI input can no longer redirect file paths (#1979, #2154, #2163, #2165)
- Desktop shell: the CSP no longer trusts scripts from any loopback port, the launch token comes from the OS CSPRNG, external links and pop-outs are limited to an allowlist, capabilities are least-privilege and updater commands are restricted to the main window; cross-frame `postMessage` handlers check origin and source and `ui/index.html` gains a baseline CSP and referrer policy (#1568, #1773, #1861)
- OpenRouter OAuth binds a random `state` value to the sign-in (#1889)
- Managed environments: `CGS_ENVS_DIR` stays `0700` by default and world-writable roots are refused; group sharing is opt-in via `CGS_ENVS_SHARED=1`, which also refuses group-writable roots; the `uv` bootstrap is pinned and sha256-checked (#1587, #1633)
- Packaging and CI: startup warning for off-loopback binds without a token, `0600` HPC session URL files, pinned toolchains and lockfiles, CI actions pinned to commit SHAs, Dependabot, and `cargo-deny`, `npm audit` and `pip-audit` jobs (#1552, #1918)
- `POST /api/hosted/raycast` only downloads bundles under the project's Hugging Face dataset prefix (#2172)
- Prevent reachable HTTP/upload panic paths (UTF-8 slice and `f64::clamp` panics) in `cgs-server` FITS/text inspection, Labs Hub upload-inspect and snapshot PV-slice (#2013, #2025)

## [0.8.2] - 2026-12-03

### Fixed
- **Desktop `/docs` Documentation Portal End-to-End:** Resolved bundled `docs-site` directory lookup across all Tauri v2 `.app`/`.dmg`/Linux/Windows layouts (`resolve_docs_dir` + `.with_docs_dir(...)` on the embedded `cgs-server`), routed `openDocsPortal` and all fallback `/docs/` openers through `toServerAssetUrl` without appending bearer tokens to public `/docs` routes, wired `HaloSight Documentation` in the native macOS/desktop `Help` menu and `TopHeader` `Help` dropdown, allowed embedded sidecar origins in `FloatingWindowManager.buildPopOutUrl`, and wired `Back to HaloSight Workbench` inside floating `/docs` windows to close the floating window cleanly instead of hitting loopback root.

### Added
- **Live 3D Exposure & UI Brightness Controls:** Added a quick-access Brightness & Exposure popover on the 3D Viewport camera preset rail (`Viewport3D.ts`) and matching sliders in `Settings -> Appearance`, backed by persisted `viewportExposure` and `uiBrightness` preferences in `settingsStore` and expanded `[0.3, 4.0]` GPU post-FX exposure range across all 3D scale portals.

## [0.8.1] - 2026-12-03

### Fixed
- **macOS Desktop `.dmg` 3D Viewport & WKWebView Auth/CSP (#1382):** Unblocked the embedded 3D WebGL2/WebGPU viewport iframe on macOS Apple Silicon and Intel `.dmg` builds by passing the session auth token cleanly across the WKWebView iframe boundary and updating Tauri's Content Security Policy (`frame-src` / `connect-src`) for local sidecar communication.

### Changed
- **Core Physics Performance Batches 70–71 (#1378, #1380):** Optimized `halotools_toolkit`, `pyigm_toolkit`, `swift_toolkit`, `mock_sps`, `eazy_sextractor_toolkit`, `chem_evo`, `habitability_ebm`, `gizmo_fire_toolkit`, `arepo_sublink_toolkit`, and `multisim_compare` in `cgs-core` while preserving strict numerical parity.

## [0.8.0] - 2026-12-03

See [docs/V0_8_0_RELEASE_NOTES.md](docs/V0_8_0_RELEASE_NOTES.md) for the full narrative release notes, benchmark summaries, and PR index covering all 114 pull requests merged since `v0.7.0`.

### Added
- **Calm Graphite Workbench UX & Zero-CDN `/docs` Portal:** Introduced Calm Graphite surfaces, quiet chrome, and surface-integrated default icons (#1117), predictable workspace navigation with an explicit Split View toggle (#1121), modal/floating-window cohesion (#1119), Home/Overview and left-rail declutter (#1139), remaining view polish (#1161), global Guided/Advanced experience mode with a dynamic status bar (#1155), desktop Hands-Free head/hand tracking parity with sensitivity control (#1154), and zero-friction AI auth discovery (#1176). Shipped the full searchable zero-CDN documentation website and in-app `/docs` portal (#1124), expanded with macOS & Offline-Pack guides (#1161), Astro-3DGS / 2D Maps / DS9 / Literature / CLOUDY `c23.01` / IFU documentation (#1202), community tone refresh & 1-command macOS DMG builder (#1143), public `README.md` release polish (#1314), `v0.8.0` version/packaging alignment & release notes (#1273, #1316), and JOSS/Zenodo archival metadata (#1172).
- **Google-Earth Progressive 3D LOD (`CGSPACK1`) & Offline Data Packs:** Added the `CGSPACK1` offline volume packfile engine in `cgs-core` (#1133), Python `64^3` preview pack builder (#1134), self-hosting simulation pack validator (#1189), server lookup endpoints (`/api/packfile/status`, `/api/packfile/entry`) (#1153), and Offline Data Packs & Local Cache Manager Settings UI (#1136). Added progressive multi-resolution 3D LOD streaming (#1141), non-center-fixed SVO refinement with an IGM-to-galaxy zoom-in LOD planner (#1178), and an adaptive 60/30/24 FPS device-tier governor with WebGPU fallback (#1174).
- **Training-Free Moment-Conserving Hierarchical Astro-3DGS (`CGSSPLT1` — Strict `3D / 2D Only` Boundary):** Added the pure-Rust Astro-3DGS core engine and 64-byte `CGSSPLT1` binary format (#1191), training-free hierarchical moment-conserving merger (exact 0th mass, 1st center-of-mass, and 2nd anisotropic covariance conservation `< 1e-12` in `f64`) with prefix-streaming API (#1222), WebGPU WGSL compute EWA splatting pipeline with automatic WebGL2 hardware-accelerated instanced fallback (#1223, #1183), Render Engine Mode & Radiative Transfer selector UI (#1205), live viewport stage controller integration with dataset-bound pack selection & live reload (#1251), Python `CGSSPLT1` pack builder & exact analytical 1D sightline extractor (#1201), the reproducible Astro-3DGS vs. Grid/SPH benchmark harness (`scripts/benchmark_astro_3dgs.py`, #1214) with real FIRE-2 / TNG50 / EAGLE `--hdf5` snapshot mode (#1234), `/api/splats/benchmark-summary` live server endpoint (#1266), automated scientific boundary tests (#1283), and the *Astronomy & Computing* `elsarticle` methods manuscript (`paper/ac_astro3dgs/`, #1267) with its reproducible figure & LaTeX table generator (#1274). Astro-3DGS is 100% training-free and strictly scoped to real-time 3D & 2D rendering only; 1D QSO absorption spectroscopy remains 100% on native simulation particles and Voronoi cells.
- **Crisp `yt`-Grade 2D Maps & SAOImage DS9 Parity:** Added real `256^3` simulation volume cube 2D `ProjectionPlot` & `SlicePlot` rendering (#1187) with Calm Graphite colorbar/scalebar contrast polish (#1236), plus SAOImage DS9 `.reg` region parser/exporter and multi-frame Blink comparator (#1157).
- **Multi-Instrument Synthetic IFU, CLOUDY `c23.01`, Drishti 2D TF & 46-Toolkit Contracts:** Added the multi-instrument synthetic IFU spectroscopy data-cube engine (`MUSE`, `KCWI`, `JWST/NIRSpec`, `XRISM`) (#1163), CLOUDY `c23.01` / FG20 external HDF5 ionization grid loader and line-specific emissivity (#1175), Drishti-inspired 2D gradient-magnitude transfer function & scientific shading presets (#1181) wired into Render Studio (#1200), 3D TF histogram range drag & 20/45 deg/s orbit speed parity (#1160), X-ray/Cold-ISM scale presets & THOR/SALSA 2025 validation benchmarks (#1179), TNG API key persistence & SALSA catalog hardening (#1159), structured literature table ingestion (#1180), and 46-toolkit upstream scientific provenance & contract verification (#1188).
- **Public GitHub Actions CI Parity & `v0.8.0` Smoke Suite:** Unlocked full 4/4 green GitHub Actions CI matrix parity (#1294) and added the automated `v0.8.0` end-to-end smoke test suite (#1300).

### Changed
- **Frontend Bundle & Modular CSS Diet:** Reduced entry JS bundle below 750 kB (#1120) and below 700 kB to `663.8 kB` with zero Vite chunk warnings (#1192). Reduced entry CSS from `> 600 kB` down to **`162.30 kB`** (`24.95 kB` gzip, 0 Vite warnings) via lazy-loaded modular CSS extraction across Parts 4–16 (#1216, #1229, #1238, #1249, #1253, #1269, #1278, #1292, #1302, #1307, #1320, #1326), splitting Studio styles across 85 CSS files.
- **50+ `cgs-core` Performance Optimization Batches:** Completed 33 additional Core Perf batches since `v0.7.0` — Batches 26–55 & 57–59 (#1115, #1137, #1144, #1198, #1203, #1211, #1218, #1221, #1233, #1226, #1241, #1237, #1239, #1261, #1260, #1254, #1263, #1262, #1282, #1281, #1289, #1291, #1296, #1298, #1310, #1312, #1318, #1322, #1324, #1330, #1334, #1338, #1345) across `cgs-core` physics engines and toolkits while preserving `<= 1e-12` numerical parity.

### Fixed
- **P0 3D & UI/UX Clearance Fixes:** Set **3D View** as the default workspace mode (#1284), compacted the StatusBar GPU label with hover hardware specifications (#1276), eliminated 3D viewport HUD scalebar and LOD loading indicator overlap with a single unified LOD status pill (#1220), initialized and guarded `uBoxHalf` uniforms across the ICM, IGM, and ISM 3D portals (#1248), cleared IGM sub-halo popover (`.v3d-halo-hud`) and `.v3d-back-cosmic` layout/z-index collisions (#1259), completed **Audit 64A** resolving all 14 cross-portal overlap, z-index, and WCAG AA contrast findings (#1308), and resolved Render Studio defaults, sticky user settings, and continuous orbit behavior (#1138).
- **Astro-3DGS Hardening (Audit 63A):** Enforced byte-exact cross-language `CGSSPLT1` wire alignment, GPU Beer-Lambert `opacity_kappa` radiative transfer parity, and DoS/NaN/WebGPU leak fixes (#1286).
- **GPU Leaks, Concurrency, Security & Hygiene Audits:** Fixed 3D viewer GPU leaks, stale `requestAnimationFrame` callbacks, and async/camera races (#1156, Audit 59A); hardened server/UI concurrency, SSE caps/cleanup, `AbortController`, and timer/listener lifecycles (#1151, Audit 58A); completed security, memory & physics hardening (#1206, Audit 60A), UI/UX overlap, WCAG contrast, state consistency & raw `title` cleanup (#1243, Audit 62A), and public-repo path hygiene cleanup (#1332, Audit 65A).
- **Astrophysics Physics & Numerical Precision Audits:** Resolved physics and conservation-law findings across Toolkits 1–15 (#1116), core science labs (#1130), profiles & ionization (#1142, Audit 56C), and Audit 61A's 9-finding precision pass including `synthetic_ifu` joint absorption quadrature, uncapped narrow-line support partitioning, native throughput calibration, and dilated moment masking (#1240).

## [0.7.0] - 2026-12-02

### Added
- **Dual-Engine Upstream Workbenches (Phases B3-B6):** Added integrated upstream workers and studio modals for photoionization and radiative transfer (`UpstreamRtWorkbenchModal`), galactic dynamics and dark matter halos (`UpstreamDynamicsWorkbenchModal`), JWST/SED/cosmology pipelines (`UpstreamSedWorkbenchModal`), and universal float/backend provenance wiring.
- **Multi-Agent Orchestration & Cluster Pipelines (Phases C2-C4):** Added the Astro-Orca worker supervisor runtime (`WorkerSupervisorPanel`) with live streaming terminal attach, Visual Science DAG Studio, and Slurm/PBS cluster-native DAG orchestration.
- **Universal Data & Export Workflows:** Added the Universal Local Data Browser (`LocalDataBrowserModal`), one-click Paper Package ZIP export, and full Python SDK (`cgs_client`), headless CLI (`cgs`), and MCP server (`scripts/cgs_mcp_server.py`) parity across Phase A/B/C endpoints.
- **Container, HPC & PyPI Packaging:** Added multi-stage non-root `Dockerfile` and `.dockerignore`, Apptainer definition (`packaging/halosight.def`) targeting ASU Sol, NERSC Perlmutter, and TACC Frontera, `scripts/halosight-hpc` launcher, `python/cgs_client/pyproject.toml`, and `docs/DEPLOYMENT.md`.
- **Release Readiness Verification:** Added `CHANGELOG.md` and the automated `scripts/verify_release_readiness.py` CLI gate with unit tests in `scripts/tests/test_verify_release_readiness.py`.

### Changed
- Modularized `AnalysisView` into dedicated `ui/src/components/analysis/` modules (`analysisCanvasPrimitives`, `analysisExport`, `analysisHitTest`, `analysisLosFormat`, `analysisPlotLayout`, `analysisPlotLegend`, `analysisSeriesBuilder`, `analysisStats`, `analysisTypes`).
- Enabled frontend bundle code-splitting and slimmed Studio CSS to reduce initial payload size.
- Optimized `cgs-core` dual-engine toolkits and `cgs-server` hot paths.

### Fixed
- Hardened Phase A/B/C backend security boundaries (working-directory confinement, bearer auth token propagation in `cgs-cli`, input validation) and frontend UX (accessible `data-tip` tooltips, abort-safe data loading, `noopener` pop-out handling).
- Resolved live Slurm orchestrator edge cases and eliminated timing flake in the Jupyter timeout test.

## [0.6.0] - 2026-04-01

### Added
- **Pure-Rust Scientific Engine (`cgs-core`):** Adaptive sparse voxel octree (SVO) LOD streaming, exact SALSA Voronoi sightline ray-stepping, embedded CLOUDY c17.03/FG11 4D ionization tables (with approximate FG20 option), FP64 Weideman Voigt synthesis and Levenberg-Marquardt fitting, Bayesian MCMC and Skilling nested-sampling absorber inference, IGM Lyman-alpha forest and 21 cm EoR power spectra, FRB Macquart tomography, Lyman-alpha resonant MCRT, 3D MHD Fast-LIC, dust polarization and Zeeman diagnostics, spatially resolved SPS and mock JWST/HST/Rubin/Roman imaging, ALMA protoplanetary disk kinematics, supernova/kilonova/TDE/GRB multi-messenger modeling, and Arrow IPC columnar streaming.
- **Workstation Server, CLI, SDK & MCP (`cgs-server`, `cgs-cli`, `cgs_client`, `cgs_mcp_server.py`):** Modular Tokio/Axum HTTP and WebSocket server with live sightline sync, headless CLI, Python/Jupyter SDK, and Model Context Protocol server.
- **Interactive 3D Observatory & Desktop App (`ui/`, `src-tauri/`):** Zero-framework TypeScript/WebGL2/WebGPU plus Tauri 2.0 application featuring the 6-Tab Pro 3D Render Studio (`Volume`, `Stars`, `Camera`, `Post-FX`, `Slice`, `Presets`), 4-tab workspace (`3D View`, `2D Maps`, `Spectra`, `Studio`), Labs Hub, 46 Dual-Engine Astronomy Toolkits, Tactile Elevated Design System (Atomic Obsidian Dark / Alabaster Light), 6-Style live-switchable Icon System, and Guided Science Workflows.
- **Reproducibility & Interoperability:** Tamper-evident `.cgsproj.json` project bundles, IVOA VOTable/SAMP/TAP integration, FITS/CSV/LaTeX/PNG exports, and automated static UI and documentation invariant checks (`scripts/audit_ui_invariants.py`, `scripts/tests/test_docs_accuracy.py`).

### Changed
- Unified the local HDF5 (Rust) 3D viewport on the exact `viewer3d.js` + `raymarch.js` engine with live sightline synchronization.
- Completed HaloSight branding and canonical repository metadata parity across `Cargo.toml`, `ui/package.json`, `src-tauri/tauri.conf.json`, `python/cgs_client/pyproject.toml`, and `CITATION.cff`.

## [0.5.0] - 2026-03-15

### Added
- Expanded multi-scale astrophysical toolkits, 2D projected field maps, sightline `T-n_H` phase diagrams with CLOUDY contours, and radial `N(b)` / covering-fraction diagnostics.
- Added hosted simulation suite browsing across TNG50-1, FIRE-2, EAGLE/SWIFT, SIMBA, RAMSES, and Enzo/FOGGIE cutouts alongside local HDF5 streaming.

## [0.4.0] - 2026-02-20

### Added
- Introduced 16-ion UV/EUV/X-ray synthetic absorption spectra grid with instrumental LSF convolution (HST/COS, Keck/HIRES, XRISM), per-ion Voigt component decomposition, apparent optical depth (AOD), and `Delta v_90` kinematics.
- Added initial Python live client and batch headless CLI workflows.

## [0.3.0] - 2026-01-25

### Added
- Added WebGL2 3D volumetric raymarching viewport linked to interactive quasar sightline placement and real-time column density readouts.

## [0.2.0] - 2026-01-10

### Fixed
- Fixed Tauri `beforeBuildCommand` working directory resolution and Linux desktop release packaging dependencies.

## [0.1.0] - 2026-01-01

### Added
- Initial public prototype of the Rust (`cgs-core`, `cgs-server`, `cgs-cli`), TypeScript/WebGL2 (`ui/`), and Tauri 2.0 circumgalactic medium visualization and synthetic spectroscopy workbench.

[Unreleased]: https://github.com/tanmay-starslab/halosight/compare/v0.9.4...HEAD
[0.9.4]: https://github.com/tanmay-starslab/halosight/compare/v0.9.3...v0.9.4
[0.9.3]: https://github.com/tanmay-starslab/halosight/compare/v0.9.2...v0.9.3
[0.9.2]: https://github.com/tanmay-starslab/halosight/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/tanmay-starslab/halosight/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/tanmay-starslab/halosight/compare/v0.8.2...v0.9.0
[0.8.2]: https://github.com/tanmay-starslab/halosight/compare/v0.8.1...v0.8.2
[0.8.1]: https://github.com/tanmay-starslab/halosight/compare/v0.8.0...v0.8.1
[0.8.0]: https://github.com/tanmay-starslab/halosight/compare/v0.7.0...v0.8.0
[0.7.0]: https://github.com/tanmay-starslab/halosight/compare/v0.6.0...v0.7.0
[0.6.0]: https://github.com/tanmay-starslab/halosight/compare/v0.5.0...v0.6.0
[0.5.0]: https://github.com/tanmay-starslab/halosight/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/tanmay-starslab/halosight/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/tanmay-starslab/halosight/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/tanmay-starslab/halosight/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/tanmay-starslab/halosight/releases/tag/v0.1.0
