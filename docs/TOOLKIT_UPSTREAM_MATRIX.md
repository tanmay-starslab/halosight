# Toolkit upstream execution matrix

Observed 2026-12-04 on `sc112` (Python 3.12.9) with `scripts/toolkit_upstream_matrix.py --write`,
in a clean venv with every upstream package that pip could install. pip failed for agama (C++ build
error on this host), pyigm, pyxspec and sherpa (no distribution); rbcodes came from its GitHub repository.
`scripts/tests/test_upstream_toolkit_contracts.py` checks this file against the code.

`docs/TOOLKIT_ENGINE_STATUS.md` (generated, tested) has the current default-versus-requested numbers; the "35" below counts toolkits with an upstream code path, not toolkits that ran upstream (25 of 46 did in the 2026-12-17 measurement: 18 by default, 7 only when requested).

Measured 2026-12-17 (v0.9.3 server, managed envs installed, headless through the API): 25 of 46 toolkits ran real
upstream code, not 35. The 35 below is the number of toolkits with an upstream path wired, not the number that ran.
`POST /api/toolkits/<id>/run` now tries the real package by default for 17 labs (`radex`, `lenstronomy`, `phoebe`,
`trident-yt`, `galfit`, `voigtfit`, `eazy-sextractor`, `camb-class`, `bagpipes`, `rockstar`, `pynbody-tangos`,
`galpy-gala`, `galax`, `halox`, `dsps`, `linetools`, `rebound`; `ppxf` already did) and every answer carries `engine_provenance`
(`kind`, `package`, `version`, `call`, `run_ms`, `reason`, `install_group`). A lab whose env is missing or whose upstream
call fails answers as a preview with the reason; `prefer_upstream: false` still asks for the preview. PyNeb runs upstream
through `/api/labs`. Still preview in every measured run: prospector (`SpecModel failed`), pyigm (`imp` removed in Python
3.12), halotools (CAMB needs `T_cmb`), colossus (needs a mass definition), cigale (env needs git-lfs), the binary labs
(cloudy, vpfit, xspec, skirt, mesa, rascas, thor, athena) and the dataset labs (ramses, arepo-sublink, gizmo-fire, swift,
enzo-grackle, grizli). `dsps` reports upstream only when the SED itself ran upstream.

Since 2026-12-23 the default Run also uses the package for `colossus`, `emcee-dynesty`, `halotools`, `pyigm`, `pyneb` and
`rbcodes` (Legendre continua; other bases stay built in). `pianistpy` (about 3 minutes), `prospector` and `galapy` run
upstream only when asked. The snapshot labs, `mesa`, `dsps`, `prospector` and `galapy` list in `needs`
(`GET /api/toolkit-engines`) the file or model data a Run is missing, and their status says `builtin_rust` until it is there.
A Run that requires upstream (`engine_mode="upstream"` or that backend mode) and cannot use it answers 503, never a preview.

Two surfaces run a toolkit:

- **Toolkit endpoint** (`/api/toolkits/<id>/run` and siblings, the toolkit window): native Rust in `crates/cgs-core`.
  35 toolkits (`agama`, `arepo-sublink`, `bagpipes`, `camb-class`, `cigale`, `colossus`, `dsps`, `eazy-sextractor`, `emcee-dynesty`, `galapy`, `galax`, `galfit`, `galpy-gala`, `gizmo-fire`, `grizli`, `halotools`, `halox`, `lenstronomy`, `linetools`, `msaexp`, `phoebe`, `pianistpy`, `ppxf`, `prospector`, `pyigm`, `pynbody-tangos`, `pyneb`, `radex`, `ramses`, `rbcodes`, `rebound`, `rockstar`, `swift`, `trident-yt`, and `voigtfit`) can hand the computation to the uv-managed upstream package directly.
- **Workbench route** (`scripts/upstream_*_worker.py`, the Upstream workbenches): calls the upstream
  package when it is importable and reports `engine_mode` (`upstream` or `builtin_preview`).

A third path, `POST /api/upstream/run` (`crates/cgs-server/src/upstream_runner.rs`), calls a named function
of any allowlisted upstream module (`scripts/cgs_upstream_inspect.py --mode allowlist`, 79 modules)
directly. `scripts/tests/test_all_upstream_workers_e2e.py` exercises it with `yt.load`. No UI, SDK or MCP
client calls it yet, so it is not counted per toolkit below.

`not installed` means pip or the binary was not available on this host, so the route was only seen in
its built-in mode. Binary codes (CLOUDY, RASCAS, VPFIT, GALFIT, XSPEC, SKIRT, MESA, Rockstar) were not
installed and are not verified.

| Toolkit | Installed here | Toolkit endpoint | Workbench route | Workbench engine_mode (version) |
|---|---|---|---|---|
| agama | not installed | native Rust or upstream (conditional when `agama` is importable and backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | dynamics agama orbit | builtin_preview |
| arepo-sublink | not installed | native Rust or upstream (when HDF5 `upload_ref` is supplied and backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | mcmc-sim arepo-sublink | analytical_preview |
| athena | not installed | native Rust | none | - |
| bagpipes | bagpipes 1.4.1 | native Rust or upstream (when backend mode is `Upstream`, JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | sed bagpipes | builtin_preview |
| camb-class | camb 2.0.5 | native Rust or upstream (when backend mode is `Upstream`, JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | cosmo_igm camb-class | upstream (2.0.5) |
| cigale | not installed | native Rust or upstream `pcigale` (when backend mode is `Upstream`, JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | none | - |
| cloudy | not installed | native Rust | rt cloudy | builtin_preview |
| colossus | colossus 1.4.0 | native Rust or upstream (JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | dynamics colossus hmf | upstream (1.4.0) |
| dsps | dsps 0.4.8 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | sed dsps | builtin_preview |
| eazy-sextractor | eazy 0.8.7, sep 1.4.1 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | none | - |
| emcee-dynesty | emcee 3.1.6, dynesty 3.2.0 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | sed sampler emcee<br>sed sampler dynesty | upstream (3.1.6)<br>upstream (3.2.0) |
| enzo-grackle | not installed | native Rust | mcmc-sim enzo-grackle | analytical_preview |
| galapy | galapy-fit 0.6.2 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | sed galapy | builtin_preview |
| galax | galax 0.1.0 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | dynamics galax potential | builtin_preview |
| galfit | not installed | native Rust or upstream `statmorph` companion (compiled GALFIT C binary external; when backend mode is `Upstream`, JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | mcmc-sim galfit | analytical_preview |
| galpy-gala | gala 1.13.0, galpy 1.12.2 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | dynamics galpy orbit<br>dynamics gala orbit | upstream (1.12.2)<br>upstream (1.13.0) |
| gizmo-fire | not installed | native Rust or upstream (when HDF5 `upload_ref` is supplied and backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | mcmc-sim gizmo-fire | analytical_preview |
| grizli | grizli 1.14.3 | native Rust or upstream (when `beams_fits_path` `*.beams.fits` is supplied) | sed grizli | builtin_preview |
| halotools | halotools 0.9.5 | native Rust / upstream via POST /api/toolkits/halotools/upstream | cosmo_igm halotools | analytical_preview |
| halox | halox 2.1.1 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | dynamics halox hmf | upstream (2.1.1) |
| lenstronomy | lenstronomy 1.14.3 | upstream (1.14.3) / analytical_preview | none | - |
| linetools | linetools 0.3.2 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | spec line_id | upstream (0.3.2) |
| mesa | not installed | native Rust | none | - |
| msaexp | msaexp 0.9.20 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | sed msaexp | upstream (0.9.20) |
| phoebe | phoebe 2.5.4 | upstream (2.5.4) / analytical_preview | none | - |
| pianistpy | pianistpy 1.0.2 | native Rust or upstream (when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | none | - |
| powderday | not installed | native Rust | rt powderday | builtin_preview |
| ppxf | ppxf 9.6.2 | upstream (9.6.2) / analytical_preview | sed ppxf | upstream (9.6.2)<br>builtin_preview |
| prospector | astro-prospector 1.4.1 | native Rust or upstream (when backend mode is `Upstream`, JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | sed prospector | builtin_preview |
| pyigm | not installed | native Rust or upstream (JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | cosmo_igm pyigm | analytical_preview |
| pynbody-tangos | pynbody 2.8.0 | native Rust or upstream (when backend mode is `Upstream`, JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | wave3d pynbody | analytical_preview |
| pyneb | PyNeb 1.1.32 | native Rust or upstream (observed `external_pyneb`) | rt pyneb | upstream (1.1.32) |
| radex | pythonradex 3.0.2 | upstream (3.0.2) / analytical_preview | none | - |
| ramses | not installed | native Rust or upstream (when RAMSES/AMR `upload_ref` is supplied and backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`) | mcmc-sim ramses | analytical_preview |
| rascas | not installed | native Rust | rt rascas | builtin_preview |
| rbcodes | rbcodes 3.1.0 | native Rust or upstream (observed `python_rbcodes_bridge`) | spec aodm | builtin_preview |
| rebound | rebound 5.2.3 | native Rust or upstream (`execution_mode="upstream"` in auto/upstream mode) | none | - |
| rockstar | not installed | native Rust or upstream (`upstream_pynbody (<ver>)` via `prefer_upstream=true` or `/upstream`) | none | - |
| skirt | not installed | native Rust | none | - |
| smart | not installed | native Rust | rt smart | builtin_preview |
| swift | not installed | native Rust or upstream `swiftsimio` reader (when confined `snapshot_path` `*.hdf5`/`*.h5` is supplied via `/run` or `/upstream`) | mcmc-sim swift | analytical_preview |
| thor | not installed | native Rust | rt thor | builtin_preview |
| trident-yt | yt 4.4.4, trident 1.4.2 | native Rust or upstream (when backend mode is `Upstream`, JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | spec trident_ray | upstream (1.4.2) |
| voigtfit | VoigtFit 3.23.2 | native Rust or upstream (when backend mode is `Upstream`, JSON `prefer_upstream=true` / `engine_mode="upstream"`, or `/upstream`) | spec voigt_fit | builtin_preview |
| vpfit | not installed | native Rust | none | - |
| xspec | not installed | native Rust | none | - |

Installed here but the workbench route did not execute it:

- bagpipes (sed bagpipes): Detected installed bagpipes (1.4.1); executed HaloSight built-in physical SED/JWST forward model with emcee posterior sampler and exported a reproducible bagpipes Python script.
- dsps (sed dsps): Detected installed dsps (0.4.8); executed HaloSight built-in physical SED/JWST forward model with emcee posterior sampler and exported a reproducible dsps Python script.
- galapy (sed galapy): Detected installed galapy (v0.6.2); executed HaloSight built-in physical SED/JWST forward model with emcee posterior sampler and exported a reproducible galapy Python script.
- galax (dynamics galax potential): galax native execution failed (object.__init__() takes exactly one argument (the instance to initialize)); using symplectic built-in preview
- grizli (sed grizli): grizli fits slitless grism beams, not photometry, so this run is HaloSight's built-in photometric SED preview with the emcee sampler. The exported grizli script is for real *.beams.fits files and was not executed. (Note text updated with the worker change; the row was observed with grizli 1.14.3 installed.)
- ppxf (sed ppxf): Detected installed ppxf (9.6.2); executed HaloSight built-in physical SED/JWST forward model with emcee posterior sampler and exported a reproducible ppxf Python script.
- prospector (sed prospector): Detected installed prospector (1.4.1); executed HaloSight built-in physical SED/JWST forward model with emcee posterior sampler and exported a reproducible prospector Python script.
- rbcodes (spec aodm): Executed Built-in Preview Savage & Sembach (1991) AODM integration; export the reproducible Python script to run rbcodes/linetools directly.
- voigtfit (spec voigt_fit): Executed Built-in Preview bounded Levenberg-Marquardt Voigt fitter (scipy.special.wofz); export the reproducible Python script to run VoigtFit directly.

Endpoint upstream conditions:

- agama: `upstream_agama (<ver>)` via `POST /api/toolkits/agama/run` when `agama` is importable and backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/agama_toolkit_api.rs`, `scripts/upstream_dynamics_worker.py`)
- arepo-sublink: `upstream_illustris_python (<ver>)` via `POST /api/toolkits/arepo-sublink/run` when an HDF5 `upload_ref` is supplied and backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/arepo_sublink_toolkit_api.rs`, `scripts/upstream_mcmc_sim_worker.py`)
- bagpipes: `upstream_bagpipes (<ver>)` via `POST /api/toolkits/bagpipes/upstream` or `POST /api/toolkits/bagpipes/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/lib.rs`, `scripts/upstream_bagpipes_prospector_worker.py`)
- camb-class: `engine_mode="upstream"` via `POST /api/toolkits/camb-class/upstream` or `POST /api/toolkits/camb-class/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/camb_class_toolkit_api.rs`)
- cigale: `upstream_pcigale (<ver>)` via `POST /api/toolkits/cigale/upstream` or `POST /api/toolkits/cigale/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/lib.rs`, `scripts/upstream_cosmo_igm_worker.py`)
- colossus: `upstream_colossus (<ver>)` via `POST /api/toolkits/colossus/upstream` or `POST /api/toolkits/colossus/run` with JSON `prefer_upstream=true` or `engine_mode="upstream"` (`crates/cgs-server/src/colossus_toolkit_api.rs`)
- dsps: `upstream_dsps (<ver>)` via `POST /api/toolkits/dsps/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/dsps_toolkit_api.rs`, `scripts/upstream_dsps_worker.py`)
- eazy-sextractor: `upstream_sep (<ver>)` via `POST /api/toolkits/eazy-sextractor/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/lib.rs`, `scripts/upstream_eazy_sextractor_worker.py`)
- emcee-dynesty: `upstream_emcee` / `upstream_dynesty (<ver>)` via `POST /api/toolkits/emcee-dynesty/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/emcee_dynesty_api.rs`, `scripts/upstream_emcee_dynesty_worker.py`)
- galapy: `upstream_galapy (<ver>)` via `POST /api/toolkits/galapy/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/galapy_toolkit_api.rs`, `scripts/upstream_galapy_worker.py`)
- galax: `upstream_galax (<ver>)` via `POST /api/toolkits/galax/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/galax_toolkit_api.rs`, `scripts/upstream_dynamics_worker.py`)
- galfit: `upstream_statmorph (<ver>)` Python companion (compiled GALFIT C binary is external/user-installed only) via `POST /api/toolkits/galfit/upstream` or `POST /api/toolkits/galfit/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/galfit_toolkit_api.rs`, `scripts/upstream_mcmc_sim_worker.py`)
- galpy-gala: `upstream_galpy` / `upstream_gala (<ver>)` via `POST /api/toolkits/galpy-gala/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/galpy_toolkit_api.rs`, `scripts/upstream_dynamics_worker.py`)
- gizmo-fire: `upstream_gizmo_analysis (<ver>)` via `POST /api/toolkits/gizmo-fire/run` when an HDF5 `upload_ref` is supplied and backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/gizmo_fire_toolkit_api.rs`, `scripts/upstream_mcmc_sim_worker.py`)
- grizli: `engine_mode="upstream"` via `POST /api/toolkits/grizli/run` when `beams_fits_path` (`*.beams.fits`) is supplied and backend mode is not `preview` (`crates/cgs-server/src/grizli_toolkit_api.rs`)
- halotools: upstream halomod/halotools via `POST /api/toolkits/halotools/upstream` or `POST /api/toolkits/halotools/run?prefer_upstream=true` (`scripts/upstream_cosmo_igm_worker.py`)
- halox: `upstream_halox (<ver>)` via `POST /api/toolkits/halox/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/halox_toolkit_api.rs`, `scripts/upstream_dynamics_worker.py`)
- lenstronomy: `engine_used="upstream"` / `engine_mode="upstream"` via `POST /api/toolkits/lenstronomy/run` when `lenstronomy` is installed and `engine_mode` is `auto` or `upstream` (`crates/cgs-server/src/lenstronomy_toolkit_api.rs`)
- linetools: `upstream_linetools (<ver>)` via `POST /api/toolkits/linetools/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/linetools_toolkit_api.rs`, `scripts/upstream_spec_worker.py`)
- msaexp: `upstream_msaexp (<ver>)` via `POST /api/toolkits/msaexp/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/msaexp_toolkit_api.rs`, `scripts/upstream_sed_worker.py`)
- phoebe: `engine_used="upstream_phoebe"` / `engine_mode="upstream"` via `POST /api/toolkits/phoebe/run` when `phoebe` is installed and `engine_mode` is `auto` or `upstream` (`crates/cgs-server/src/phoebe_toolkit_api.rs`)
- pianistpy: `upstream_pianistpy (<ver>)` via `POST /api/toolkits/pianistpy/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/pianistpy_toolkit_api.rs`, `scripts/upstream_pianistpy_worker.py`)
- ppxf: `engine_mode="upstream"` via `POST /api/toolkits/ppxf/run` when `ppxf` is installed and `engine_mode` is `auto` or `upstream` (`crates/cgs-server/src/lib.rs`)
- prospector: `upstream_prospector (<ver>)` via `POST /api/toolkits/prospector/upstream` or `POST /api/toolkits/prospector/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/lib.rs`, `scripts/upstream_bagpipes_prospector_worker.py`)
- pyigm: `upstream_pyigm (<ver>)` via `POST /api/toolkits/pyigm/upstream` or `POST /api/toolkits/pyigm/run` with JSON `prefer_upstream=true` or `engine_mode="upstream"` (`crates/cgs-server/src/pyigm_toolkit_api.rs`)
- pynbody-tangos: `upstream_pynbody (<ver>)` via `POST /api/toolkits/pynbody-tangos/upstream` or `POST /api/toolkits/pynbody-tangos/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/pynbody_toolkit_api.rs`, `scripts/upstream_wave3d_worker.py`)
- pyneb: `external_pyneb` when PyNeb is installed and mode is `external_pyneb` / `Upstream` (`crates/cgs-server/src/pyneb_toolkit_api.rs`)
- radex: `engine_used="upstream_pythonradex"` / `engine_mode="upstream"` via `POST /api/toolkits/radex/run` when `pythonradex` is installed and `engine_mode` is `auto` or `upstream` (`crates/cgs-server/src/radex_toolkit_api.rs`)
- ramses: `upstream_osyris` / `upstream_yt (<ver>)` via `POST /api/toolkits/ramses/run` when a RAMSES/AMR `upload_ref` is supplied and backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/ramses_toolkit_api.rs`, `scripts/upstream_mcmc_sim_worker.py`)
- rbcodes: `python_rbcodes_bridge` when `prefer_python_bridge`, Legendre continuum, `rbcodes` is installed and its line list has the requested line within one pixel; its `log N` is used only when `rbcodes`' own `f`-value equals the request `f_osc` and it is a detection (`crates/cgs-core/src/rbcodes_toolkit.rs`)
- rebound: `execution_mode="upstream"` via `POST /api/toolkits/rebound/run` when `rebound` is installed and `engine_mode` is `auto` or `upstream` (`crates/cgs-server/src/rebound_toolkit_api.rs`)
- rockstar: `upstream_pynbody (<ver>)`, pynbody measuring the built-in finder's host halo, via `POST /api/toolkits/rockstar/upstream` or `POST /api/toolkits/rockstar/run` when backend mode is `Upstream` or `prefer_upstream=true` (`crates/cgs-server/src/rockstar_toolkit_api.rs`)
- swift: `upstream_swiftsimio (<ver>)` HDF5 snapshot reader (compiled SWIFT C/MPI binary is external/user-installed only) via `POST /api/toolkits/swift/upstream` or `POST /api/toolkits/swift/run` when confined `snapshot_path` (`*.hdf5`/`*.h5`) is supplied and backend mode is not `preview` (`crates/cgs-server/src/swift_toolkit_api.rs`, `scripts/upstream_mcmc_sim_worker.py`)
- trident-yt: `upstream_yt` / `upstream_yt+trident (<ver>)` via `POST /api/toolkits/trident-yt/upstream` or `POST /api/toolkits/trident-yt/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/trident_yt_api.rs`, `scripts/upstream_wave3d_worker.py`)
- voigtfit: `upstream_voigtfit (<ver>)` via `POST /api/toolkits/voigtfit/upstream` or `POST /api/toolkits/voigtfit/run` when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"` (`crates/cgs-server/src/voigtfit_toolkit_api.rs`)
