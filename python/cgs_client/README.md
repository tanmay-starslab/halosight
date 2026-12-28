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
- **Batch Surveys:** `run_survey(spec, out_dir, client=...)` runs `cgs survey run` from a spec dict or TOML file (sightline grids or seeded random draws, Voigt fits, covering fractions, resume, provenance manifest; real-cell and stand-in rays never mixed), `survey_spec_to_toml(spec)` writes the TOML, and `read_survey_table(out_dir, "rays")` reads the CSV tables. See `docs/BATCH_SURVEY.md`.
- **First-class JupyterLab / IPython Ergonomics:** Embed the interactive HaloSight Workbench directly in notebook cells with `embed_workbench(...)` / `HaloSightWidget` / `client.embed(...)`, and inspect structured API responses as clean, strictly HTML-escaped `_repr_html_()` summary cards (`CgsResponse`) with zero extra dependencies.
- **222-Module Pure-Python Astrophysics Library (frozen):** Zero-dependency, stdlib-only analytical physics, spectroscopy, cosmology, galaxy evolution, ISM/plasma, compact-object, and observational/statistical modules importable directly from `cgs_client.<module>` without needing a running server.

## Quickstart

```python
from cgs_client import CANONICAL_TOOLKIT_SLUGS, REAL_UPSTREAM_TOOLKIT_SLUGS, CgsClient

with CgsClient("http://127.0.0.1:8790") as cgs:
    print(cgs.health())
    # the server makes no gas up: open a file, or name a demo ("demo-cgm")
    manifest = cgs.local_viz_manifest(n=64, model="c23-fg20", object_id="demo-cgm")
    assert manifest["schema"] == "tng50-viz/2"

    ray = cgs.cast_ray(
        object_id="demo-cgm",  # leave out for the file you opened; hosted galaxies: hosted_raycast()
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

- **REST methods** raise `CgsError(status_code, message, payload)` for HTTP 4xx/5xx responses, network/transport errors (`status_code == 0`), or invalid/non-finite JSON responses. `CgsError.code` holds the server's reason: `no_snapshot`, `no_object_cells`, `no_ifu_cube`, `no_history`, `no_catalog`, `no_stars`, `no_star_ages`, `no_black_holes`, `no_bfield`, `no_sfr`, `no_hot_gas`, `not_gas` or `archive_unreachable` when it has no data to answer with. It answers with demo data only when you name a demo. `hosted_raycast(...)` raises the `CgsError` subclass `HostedRayCastUnavailableError` (exposing `object_id`, `fallback_reason`, `checked_urls`, and `oracle_note`) when no Option B gas bundle is available, unless `raise_on_unavailable=False` is passed. If Hugging Face limits requests or fails for a moment, it logs a warning, waits as long as the server says and asks again, within `timeout` and 330 s in total. The default `timeout` of 30 s is too short for that; use `CgsClient(url, timeout=600)` for a first download.
- **`/ws/live` JSON-RPC methods** (`ping_live`, `get_live_state`, `set_field`, `sync_ui_state`, `set_sightline`, `set_camera`, `set_projection_bounds`, `get_frame`) raise:
  - `LiveRpcError(code, message, data)` for JSON-RPC error replies from the server,
  - `PermissionError` when WebSocket authentication fails (HTTP 401/403),
  - `ConnectionError` / `TimeoutError` / `OSError` for WebSocket transport errors,
  - `ValueError` / `json.JSONDecodeError` for malformed or non-finite JSON frames.
- **Input validation** (invalid `base_url`, CR/LF in tokens, unknown `toolkit_id` / `task_id`, non-finite `NaN`/`Infinity` values) raises `ValueError`.

## Pure-Python Astrophysics Library

Alongside the core SDK modules (`cgs_client.client`, `cgs_client.jupyter`, `cgs_client.mcp`, and `cgs_client.tools`), `cgs_client` ships **222 standalone, zero-dependency pure-Python astrophysics modules** that work completely offline (no `cgs-server` instance or third-party packages required). The tables below list 105 of them.

The module set is frozen: no new standalone astrophysics modules are being added. Fixes to the existing modules are welcome. Physical constants come from one place, `cgs_client.units` (CODATA 2018 / IAU 2015); modules import them rather than defining their own copies, and `tests/test_units.py` fails if a module redefines one. The Eddington luminosity has one implementation, `cgs_client.units.eddington_luminosity_erg_s(mass_msun, mu_e)`; the module-level versions delegate to it (pure hydrogen, `mu_e = 1`, in `agn_feedback` and `agn_broad_line_region`; default `mu_e = 1.17` in `stellar_remnants` and `galaxy_cosmic_xray_binaries_ulx`).

### CGM, IGM & Absorption Spectroscopy (20 modules)

| Module | Summary |
| :--- | :--- |
| `cgs_client.absorber_kinematics` | QSO absorption-line kinematics and optical-depth diagnostics. |
| `cgs_client.absorption_catalog` | CGM/IGM absorber catalog incidence, velocity clustering, CDDF, and $\Omega_{\mathrm{ion}}$ mass-density utilities. |
| `cgs_client.atomic_data` | Morton (2003) CGM atomic line database & thermal/non-thermal Doppler broadening diagnostics. |
| `cgs_client.circumgalactic_profiles` | CGM radial profiles and covering-fraction statistics. |
| `cgs_client.cloud_survival` | CGM cloud crushing timescales, Gronke & Oh survival criteria, and ram-pressure stripping ratios. |
| `cgs_client.cooling_curves` | Radiative cooling (bremsstrahlung & CIE), Spitzer conduction, Field length, and precipitation ($t_{\mathrm{cool}}/t_{\mathrm{ff}}$). |
| `cgs_client.curve_of_growth` | Exact Voigt profiles, Curve-of-Growth (CoG) equivalent widths, and column-density inversion. |
| `cgs_client.diagnostics` | Sightline covering fractions, Wilson intervals, radial profile summaries, $v_{90}$ velocity widths, and LaTeX formatting. |
| `cgs_client.intergalactic_medium` | IGM Ly$\alpha$ forest, Gunn-Peterson optical depth, FGPA, and effective IGM transmission. |
| `cgs_client.ionization_equilibria` | Saha thermal ionization, Case A/B recombination, photoionization equilibrium, and Strömgren sphere utilities. |
| `cgs_client.lya_radiative_transfer` | Ly$\alpha$ resonant radiative transfer, line-center optical depth, Neufeld peak shifts, and escape fractions. |
| `cgs_client.photoionization` | CGM/IGM photoionization parameter $U$, Case A/B recombination, Strömgren radii, and Lyman-limit opacity. |
| `cgs_client.quasar_proximity` | Quasar proximity-zone photoionization, BDO88 enhancement, and Strömgren/proximity-zone radii. |
| `cgs_client.spectra_utils` | Wavelength/velocity conversion, apparent optical depth (AOD) column densities, and equivalent widths. |
| `cgs_client.spectral_stacking` | Linear resampling, inverse-variance & median stacking, bootstrap confidence bands, and continuum normalization. |
| `cgs_client.thermal_conduction` | Spitzer thermal conduction, saturated heat flux, Field length, and cloud evaporation timescales. |
| `cgs_client.voigt_profiles` | Voigt/Hjerting function and synthetic absorption line profiles. |
| `cgs_client.xray_absorption` | Soft X-ray photoelectric absorption and WHIM/CGM line diagnostics. |
| `cgs_client.xray_spectra` | X-ray CGM/ICM photoelectric absorption (Morrison & McCammon 1983) and He-like triplet $G$/$R$ diagnostics. |
| `cgs_client.xray_sz_utils` | Multi-messenger CGM/ICM diagnostics: thermal/kinetic SZ effect, FRB dispersion measure, and Faraday RM. |

```python
from cgs_client import atomic_data, cloud_survival, curve_of_growth

ovi = atomic_data.get_transition("OVI_1032")
ew_ma = curve_of_growth.curve_of_growth_ew_ma(log_n_cm2=14.3, b_kms=30.0, transition=ovi)
ratio, regime = cloud_survival.gronke_oh_survival_ratio(t_cool_mix_myr=8.0, t_cc_myr=20.0)
print(f"{ovi.name} ({ovi.lambda_rest_a:.2f} A): EW = {ew_ma:.1f} mA; cloud = {regime} (ratio = {ratio:.2f})")
```

### Cosmology, Clusters & Large-Scale Structure (17 modules)

| Module | Summary |
| :--- | :--- |
| `cgs_client.bao_distances` | BAO distance scales ($D_H$, $D_V$), Alcock-Paczynski $F_{\mathrm{AP}}$, and sound horizon $r_d$. |
| `cgs_client.cmb_cosmology` | CMB temperature, energy/photon densities, matter-radiation equality, and Thomson reionization optical depth. |
| `cgs_client.cosmic_time` | Hubble time, lookback time, cosmic age, redshift intervals, and Sandage-Loeb redshift drift. |
| `cgs_client.cosmic_web` | Halo multiplicity, linear bias, and spherical top-hat window utilities. |
| `cgs_client.cosmology_utils` | Flat $\Lambda$CDM $E(z)$, $H(z)$, comoving, angular-diameter, and luminosity distances. |
| `cgs_client.galaxy_clustering` | Galaxy clustering, projected correlation, pair-count estimators, and Kaiser RSD utilities. |
| `cgs_client.galaxy_clusters` | Cluster ICM hydrostatic mass, $R_{500c}$, Evrard velocity dispersion, Arnaud gNFW pressure, and self-similar $T_{500}$. |
| `cgs_client.gravitational_lensing` | Critical surface density, point-mass & SIS Einstein radii, magnification, and NFW convergence. |
| `cgs_client.halo_concentration` | Dark-matter halo $c_{200c}(M, z)$, Bryan & Norman virial overdensity, splashback radius, and spin parameter. |
| `cgs_client.halo_profiles` | Analytic NFW density, enclosed mass, circular/escape velocity, and CGM/ICM gas profiles. |
| `cgs_client.icm_entropy` | Cool-core ICM entropy (Cavagnolo+09, Voit+05) and Vikhlinin+ (2006) cluster temperature/pressure profiles. |
| `cgs_client.radio_21cm` | 21 cm H I frequency/redshift conversion, column density, H I mass, and EoR brightness temperature $\delta T_b$. |
| `cgs_client.reionization_budget` | Epoch-of-Reionization photon budget, IGM recombination time, critical emissivity, and ionizing mean free path. |
| `cgs_client.stellar_mass_halo_mass` | Stellar-to-halo mass relation (SHMR), baryon conversion efficiency, and halo mass inversion. |
| `cgs_client.structure_growth` | Linear structure growth factor $D(z)$, growth rate $f(z)$, and top-hat window function. |
| `cgs_client.weak_lensing` | Galaxy-galaxy weak lensing excess surface density ($\Delta\Sigma$ for SIS/NFW), tangential/reduced shear, and shape noise. |
| `cgs_client.xray_clusters` | X-ray galaxy cluster scaling relations and hydrostatic mass utilities. |

```python
from cgs_client import cosmology_utils, halo_concentration, halo_profiles

d_l = cosmology_utils.luminosity_distance_mpc(z=0.5)
c200 = halo_concentration.dutton_maccio14_c200c(m200c_msun=1e12, redshift=0.0)
v_circ = halo_profiles.nfw_circular_velocity_kms(r_kpc=50.0, m200c_msun=1e12, r200c_kpc=210.0, concentration=c200)
print(f"D_L(z=0.5) = {d_l:.1f} Mpc, c200c = {c200:.2f}, v_circ(50 kpc) = {v_circ:.1f} km/s")
```

### Galaxy Evolution, Dynamics & Star Formation (21 modules)

| Module | Summary |
| :--- | :--- |
| `cgs_client.chemical_enrichment` | Closed/leaky-box galactic chemical evolution, effective yields, and $[\mathrm{X}/\mathrm{Y}]$ abundance conversions. |
| `cgs_client.cosmic_budgets` | Madau & Dickinson SFRD, Moster SHMR, cosmic baryon budgets, and Peeples+ (2014) metal budgets. |
| `cgs_client.galactic_potentials` | Miyamoto-Nagai disk, logarithmic halo, and isochrone analytic galactic potentials & circular velocities. |
| `cgs_client.galactic_winds` | Chevalier-Clegg (1985) superwind solutions and Thompson+ (2016) radiative wind cooling radii. |
| `cgs_client.galaxy_mergers` | Galaxy merger timescales (Boylan-Kolchin, Jiang), close-pair observability, and Spitzer impulse flybys. |
| `cgs_client.galaxy_quenching` | Galaxy quenching timescales and environmental/halo quenching physics utilities. |
| `cgs_client.galaxy_rotation` | Galaxy rotation curves, Baryonic Tully-Fisher, and Oort constants. |
| `cgs_client.galaxy_scaling` | Baryonic Tully-Fisher, Tremonti MZR, Speagle SFMS, specific SFR, and mass-doubling time. |
| `cgs_client.galaxy_size_evolution` | Galaxy size-mass evolution, halo-disk scaling, and compactness relations. |
| `cgs_client.gas_depletion` | Kennicutt-Schmidt & Bigiel star-formation laws, Tacconi molecular depletion times, and gas-regulator states. |
| `cgs_client.gravitational_dynamics` | Jeans length/mass, free-fall time, Toomre $Q$ disk stability, and Bondi-Hoyle accretion. |
| `cgs_client.kinematics_3d` | 3D galaxy disk-plane projection, orthonormal bases, sightline endpoints for impact parameter $b$, and azimuthal angles. |
| `cgs_client.metal_enrichment` | CGM/ISM metal budgets, dust depletion, and $[\alpha/\mathrm{Fe}]$ enrichment. |
| `cgs_client.orbital_dynamics` | Circular orbital periods, crossing times, Jacobi tidal radii, dynamical friction, and Wolf (2010) virial mass. |
| `cgs_client.sersic_morphology` | Sérsic (1968) $b_n$, surface brightness profiles, total luminosity, and ellipticity conversions. |
| `cgs_client.star_clusters` | Plummer-sphere density, enclosed mass, velocity dispersion, and Spitzer half-mass relaxation times. |
| `cgs_client.star_formation_tracers` | Multi-wavelength SFR calibrations and star-forming main sequence utilities. |
| `cgs_client.stellar_feedback` | Salpeter/Kroupa IMFs, main-sequence lifetimes, supernova energy rates, and ionizing photon production. |
| `cgs_client.stellar_populations` | IMF mass fractions/mean masses, core-collapse SN yields per $M_\odot$, and Simple Stellar Population summaries. |
| `cgs_client.tidal_stripping` | Ram-pressure & Gunn-Gott disk stripping radii and Jacobi tidal truncation radii. |
| `cgs_client.uv_luminosity` | Schechter UV luminosity functions, $M_{\mathrm{AB}} \leftrightarrow L_\nu$ conversions, cosmic SFRD, and IRX-$\beta$ attenuation. |

```python
from cgs_client import galaxy_scaling, gas_depletion

sfr = galaxy_scaling.speagle14_sfms_sfr_msun_yr(m_star_msun=5e10, cosmic_age_gyr=13.7)
t_dep = gas_depletion.tacconi18_molecular_depletion_time_gyr(redshift=1.0, log10_mstar_msun=10.7)
print(f"SFMS SFR = {sfr:.2f} Msun/yr, molecular t_dep(z=1) = {t_dep:.2f} Gyr")
```

### ISM, Dust, Plasma & Radiative Transfer (17 modules)

| Module | Summary |
| :--- | :--- |
| `cgs_client.blackbody_sed` | Planck $B_\nu$ / $B_\lambda$, Wien peak wavelength, Stefan-Boltzmann flux, and modified blackbody (MBB) dust SEDs. |
| `cgs_client.cosmic_rays` | Magnetic & cosmic-ray pressures, Alfvén speed, plasma $\beta$, and Larmor gyroradius. |
| `cgs_client.dust_emission` | Modified blackbody dust emission, sub-mm dust mass, and high-$z$ CMB heating. |
| `cgs_client.dust_extinction` | CCM89 & Calzetti (2000) dust extinction/attenuation curves, flux dereddening, and Balmer-decrement $E(B-V)$. |
| `cgs_client.dust_sputtering` | Thermal grain sputtering timescales, sub-mm dust opacity $\kappa_\nu$, dust masses, and dust-to-gas ratios. |
| `cgs_client.hii_regions` | H II region expansion, radiation pressure, and emission diagnostics. |
| `cgs_client.magnetic_fields` | Astrophysical magnetic fields, MHD plasma diagnostics, and Zeeman physics. |
| `cgs_client.mhd_waves` | Fast/slow magnetosonic phase speeds, Spitzer magnetic diffusivity, Lundquist number, and Sweet-Parker reconnection. |
| `cgs_client.molecular_ism` | CO luminosity $L'_{\mathrm{CO}}$, molecular gas mass, $X_{\mathrm{CO}}$ $\mathrm{H}_2$ columns, and Kennicutt-Schmidt scaling. |
| `cgs_client.nebular_lines` | BPT $[\mathrm{N\,\textsc{ii}}]$ demarcation & classification (Kewley+01, Kauffmann+03) and PP04 strong-line metallicities. |
| `cgs_client.nebular_te_ne` | Direct $[\mathrm{O\,\textsc{iii}}]$ electron temperature $T_e$, $[\mathrm{S\,\textsc{ii}}]/[\mathrm{O\,\textsc{ii}}]$ electron densities $n_e$, and Izotov+ (2006) abundances. |
| `cgs_client.pdr_chemistry` | Habing $G_0$ / Draine $\chi$ FUV fields, Draine & Bertoldi $\mathrm{H}_2$ self-shielding, and Bakes & Tielens photoelectric heating. |
| `cgs_client.plasma_microphysics` | Debye length, plasma frequency, Spitzer Coulomb logarithm, proton mean free path, and $e$–$i$ equilibration. |
| `cgs_client.radiative_transfer` | Formal radiative transfer solutions, Thomson & Kramers opacities, Sobolev/sphere escape probabilities, and bremsstrahlung. |
| `cgs_client.shock_physics` | Rankine-Hugoniot jump conditions, Mach number inversion, strong-shock temperatures, and Sedov-Taylor blast waves. |
| `cgs_client.stellar_winds` | Stellar wind bubbles, momentum-driven shells, and bow-shock utilities. |
| `cgs_client.turbulence_ism` | Sonic/Alfvénic Mach numbers, log-normal density PDF & variance, and eddy turnover times. |

```python
from cgs_client import dust_extinction, nebular_lines

a_ratio = dust_extinction.ccm89_a_lambda_over_a_v(wavelength_a=1500.0, r_v=3.1)
bpt_class = nebular_lines.classify_bpt_nii(log_nii_ha=-0.7, log_oiii_hb=0.1)
print(f"A(1500 A) / A_V = {a_ratio:.2f}, BPT class = {bpt_class}")
```

### Compact Objects, AGN, Transients & High-Energy (19 modules)

| Module | Summary |
| :--- | :--- |
| `cgs_client.accretion_disks` | Shakura-Sunyaev thin-disk temperatures, Kerr ISCO radius & radiative efficiency, and Barvainis dust sublimation. |
| `cgs_client.agn_feedback` | Eddington luminosity & accretion rate, Salpeter time, Schwarzschild radius, and Bondi accretion. |
| `cgs_client.agn_unification` | AGN dust sublimation radii, $\alpha_{\mathrm{ox}}$ relations, Kellermann radio-loudness, and unification summaries. |
| `cgs_client.binary_tde` | Eggleton Roche-lobe radii, Keplerian binary periods/mass functions, and SMBH TDE tidal radii & fallback times. |
| `cgs_client.black_hole_scaling` | Kormendy & Ho $M$–$\sigma$ / $M$–$M_{\mathrm{bulge}}$, Reines & Volonteri $M$–$M_*$, sphere of influence, and BLR virial masses. |
| `cgs_client.exoplanet_transits` | Transit depth, surface gravity, atmospheric scale height, transmission spectroscopy signal, and equilibrium temperature. |
| `cgs_client.gravitational_waves` | Peters (1964) quadrupole inspiral: chirp mass, ISCO GW frequency, coalescence time, strain $h_0$, and GW luminosity. |
| `cgs_client.grb_afterglow` | Relativistic Lorentz/Doppler factors, apparent superluminal motion, and GRB isotropic energy $E_{\mathrm{iso}}$. |
| `cgs_client.kilonovae` | $r$-process radioactive heating rates and kilonova peak time, luminosity, temperature, and component classification. |
| `cgs_client.neutrino_astro` | $pp$/$p\gamma$ neutrino energies, $\gamma\gamma$ pair thresholds, IceCube diffuse flux, and isotropic neutrino energies. |
| `cgs_client.planetary_disks` | Protoplanetary Keplerian frequency, disk scale height, Hill radius, water snow line, and Epstein Stokes number. |
| `cgs_client.pulsar_timing` | Pulsar/magnetar characteristic age, surface $B$-field, spin-down luminosity, light cylinder, and radio dispersion delay. |
| `cgs_client.radio_continuum` | Radio continuum SFR, FIR-radio correlation, brightness temperature, and Faraday RM. |
| `cgs_client.stellar_remnants` | White dwarf Chandrasekhar mass/radius/Mestel cooling, neutron star compactness, and Kerr black hole models. |
| `cgs_client.stellar_structure` | Kelvin-Helmholtz & dynamical timescales, Stefan-Boltzmann stellar luminosity/radius, and Chandrasekhar mass. |
| `cgs_client.supernova_remnants` | Supernova remnant (SNR) Sedov-Taylor blastwaves, shell formation, and terminal momentum utilities. |
| `cgs_client.supernovae` | $^{56}\mathrm{Ni}$/$^{56}\mathrm{Co}$ radioactive heating, Arnett (1982) diffusion time, ejecta kinetic energy, and Phillips (1993) SN Ia relation. |
| `cgs_client.synchrotron_ic` | Synchrotron critical frequency, CMB-equivalent $B$-field, IC-CMB/synchrotron ratio, and radiative cooling times. |
| `cgs_client.xray_radio_scaling` | Mineo/Lehmer XRB $L_X$, Bell 1.4 GHz SFR, Merloni Black Hole Fundamental Plane, and Marconi X-ray bolometric corrections. |

```python
from cgs_client import agn_feedback, gravitational_waves

l_edd = agn_feedback.eddington_luminosity_erg_s(m_bh_msun=1e8)
m_chirp = gravitational_waves.chirp_mass_msun(m1_msun=36.0, m2_msun=29.0)
t_coal = gravitational_waves.peters_coalescence_time_gyr(m1_msun=1.4, m2_msun=1.4, a0_au=0.01)
print(f"L_Edd(1e8 Msun) = {l_edd:.2e} erg/s, M_chirp = {m_chirp:.2f} Msun, t_coal = {t_coal:.3f} Gyr")
```

### Observational, Coordinate & Statistical Tools (11 modules)

| Module | Summary |
| :--- | :--- |
| `cgs_client.astro_time` | Gregorian $\leftrightarrow$ JD/MJD conversions, Julian epochs, and sidereal time. |
| `cgs_client.coordinates` | Angular separation, position angle, and RA/Dec HMS/DMS coordinate transforms. |
| `cgs_client.instrument_lsf` | Resolving power $R \leftrightarrow$ FWHM/$\sigma$, observatory spectrograph presets, and Gaussian LSF convolution. |
| `cgs_client.observational_planning` | Kasten-Young airmass, diffraction limit, CCD S/N, exposure-time calculator, and wavelength-dependent seeing. |
| `cgs_client.photometry` | Jy $\leftrightarrow$ AB magnitude, $f_\lambda \leftrightarrow f_\nu$ CGS conversions, and distance modulus. |
| `cgs_client.polarimetry` | Stokes linear intensity, polarization fraction, EVPA rotation, and Davis-Chandrasekhar-Fermi (DCF) magnetic fields. |
| `cgs_client.spectral_indices` | UV slope $\beta$, Balogh (1999) $D_n(4000)$, Bruzual (1983) $D(4000)$, and radio spectral index $\alpha$. |
| `cgs_client.spectrograph_metrics` | Astronomical spectrograph resolving power, CCD S/N, and EW limit metrics. |
| `cgs_client.statistics_astro` | MAD $\sigma$, biweight location/scale, Kaplan-Meier censored survival analysis, and weighted linear regression. |
| `cgs_client.survey_volumes` | Differential & integrated cosmological comoving survey volumes and Schechter luminosity/mass functions. |
| `cgs_client.units` | Astrophysical unit conversions (`kpc`/`Mpc`/`cm`, $M_\odot$/`g`) and CGM/ICM plasma thermodynamics. |

```python
from cgs_client import coordinates, photometry, statistics_astro

sep_arcsec = coordinates.angular_separation_arcsec(180.0, 0.0, 180.01, 0.0)
ab_mag = photometry.flux_jy_to_ab_mag(flux_jy=1e-3)
loc = statistics_astro.biweight_location([14.1, 14.2, 14.3, 14.2, 16.5])
print(f"sep = {sep_arcsec:.1f} arcsec, 1 mJy = {ab_mag:.2f} AB, biweight = {loc:.2f}")
```
