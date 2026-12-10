# Use of Data, Scientific Provenance & Attribution

Every volumetric cube, sightline spectrum, ionization fraction, and line surface brightness map in **HaloSight** traces back to a documented cosmological/hydrodynamical simulation suite, an embedded CLOUDY c17.03 / c23.01 lookup table, or an explicitly labeled synthetic benchmark preset. This document records all upstream data sources, DOIs, physical transformations, and scientific limitations for ApJ, MNRAS, A&A, NASA, and JOSS reproducibility.

---

## 1. Hosted 901-Object Multi-Scale Simulation Suites

All hosted volumetric cubes (`5-level 256^3`), sightline catalogs (`catalog.json`), and `TNGS` v1/v2 sightline binaries (`s/<sid>.bin`) are distributed via `https://huggingface.co/datasets/tanmay-starslab/{multiphase-ism,cgm-atlas,icm-atlas,igm-atlas}` and cached locally on first access under `~/.cache/cosmic-gas-studio/hf/`. Bulk raw simulation snapshots remain hosted by their respective collaborations.

| Scale | Suite | Objects | Physical Scale | Primary Citation &amp; DOI |
| :--- | :--- | ---: | :--- | :--- |
| **CGM / IGM** | **IllustrisTNG (TNG50-1, TNG100-1, TNG300-1)** | 248 (CGM) + 3 (IGM) | 12 pc – 303 Mpc | Nelson et al. (2019), *ComAC*, 6, 2 — DOI [`10.1186/s40668-019-0028-x`](https://doi.org/10.1186/s40668-019-0028-x); Pillepich et al. (2019), *MNRAS*, 490, 3196 — DOI [`10.1093/mnras/stz2338`](https://doi.org/10.1093/mnras/stz2338) |
| **ICM** | **TNG-Cluster** | 352 (ICM) | 15 kpc – 4 Mpc | Nelson et al. (2024), *A&amp;A*, 686, A157 — DOI [`10.1051/0004-6361/202348608`](https://doi.org/10.1051/0004-6361/202348608) |
| **CGM / IGM** | **Illustris-1** | 20 (CGM) + 1 (IGM) | 50 pc – 106 Mpc | Vogelsberger et al. (2014), *MNRAS*, 444, 1518 — DOI [`10.1093/mnras/stu1536`](https://doi.org/10.1093/mnras/stu1536); Nelson et al. (2015), *A&amp;C*, 13, 12 — DOI [`10.1016/j.ascom.2015.09.003`](https://doi.org/10.1016/j.ascom.2015.09.003) |
| **CGM** | **FIRE-2** | 23 (CGM) | 12 pc – 300 kpc | Hopkins et al. (2018), *MNRAS*, 480, 800 — DOI [`10.1093/mnras/sty1690`](https://doi.org/10.1093/mnras/sty1690); Wetzel et al. (2023), *ApJS*, 265, 44 — DOI [`10.3847/1538-4365/acb99a`](https://doi.org/10.3847/1538-4365/acb99a) |
| **CGM / ICM / IGM** | **SIMBA (SIMBA-25, SIMBA-100)** | 100 (CGM) + 10 (ICM) + 1 (IGM) | 100 pc – 147 Mpc | Davé et al. (2019), *MNRAS*, 486, 2827 — DOI [`10.1093/mnras/stz937`](https://doi.org/10.1093/mnras/stz937) |
| **CGM** | **Auriga** | 67 (CGM) | 30 pc – 300 kpc | Grand et al. (2017), *MNRAS*, 467, 179 — DOI [`10.1093/mnras/stx071`](https://doi.org/10.1093/mnras/stx071); Grand et al. (2024), *MNRAS*, 532, 1814 — DOI [`10.1093/mnras/stae1598`](https://doi.org/10.1093/mnras/stae1598) |
| **CGM / IGM** | **CAMELS (CAMELS-TNG / SIMBA)** | 48 (CGM) + 1 (IGM) | 50 pc – 37 Mpc | Villaescusa-Navarro et al. (2021), *ApJ*, 915, 71 — DOI [`10.3847/1538-4357/abf7ba`](https://doi.org/10.3847/1538-4357/abf7ba) |
| **CGM** | **AGORA (AGORA-AREPO)** | 1 (CGM) | 20 pc – 200 kpc | Kim et al. (2014), *ApJS*, 210, 14 — DOI [`10.1088/0067-0049/210/1/14`](https://doi.org/10.1088/0067-0049/210/1/14); Kim et al. (2016), *ApJ*, 833, 202 — DOI [`10.3847/1538-4357/833/2/202`](https://doi.org/10.3847/1538-4357/833/2/202) |
| **Sub-pc GMC / Protostellar** | **STARFORGE (GIZMO-MFM)** | Calibrated GMC presets + BYO `PartType0`/`PartType5` HDF5 | 10 AU – 20 pc ($\Delta m \sim 10^{-3}\,M_\odot$) | Grudić et al. (2021), *MNRAS*, 506, 2199 — DOI [`10.1093/mnras/stab1347`](https://doi.org/10.1093/mnras/stab1347); Grudić et al. (2022), *MNRAS*, 512, 216 — DOI [`10.1093/mnras/stac526`](https://doi.org/10.1093/mnras/stac526); Guszejnov et al. (2021), *MNRAS*, 502, 3646 — DOI [`10.1093/mnras/stab278`](https://doi.org/10.1093/mnras/stab278); Guszejnov et al. (2022), *MNRAS*, 515, 4929 — DOI [`10.1093/mnras/stac2060`](https://doi.org/10.1093/mnras/stac2060) |
| **ISM** | **TIGRESS-ISM** | Included in 6 ISM regimes | 2 pc – 1 kpc | Kim &amp; Ostriker (2017), *ApJ*, 846, 133 — DOI [`10.3847/1538-4357/aa8599`](https://doi.org/10.3847/1538-4357/aa8599) |
| **ISM** | **SILCC** | Included in 6 ISM regimes | 3.9 pc – 500 pc | Walch et al. (2015), *MNRAS*, 454, 238 — DOI [`10.1093/mnras/stv1975`](https://doi.org/10.1093/mnras/stv1975) |
| **ISM** | **Cloud Crushing / Mist / RTML-Athena++** | Included in 6 ISM regimes | 0.01 pc – 50 pc | Gronke &amp; Oh (2018), *MNRAS*, 480, L111 — DOI [`10.1093/mnrasl/sly131`](https://doi.org/10.1093/mnrasl/sly131); McCourt et al. (2018), *MNRAS*, 473, 5407 — DOI [`10.1093/mnras/stx2687`](https://doi.org/10.1093/mnras/stx2687) |
| **Local Open Sim** | **EAGLE / Swift-EAGLE** | Supported locally | Native HDF5 | Schaye et al. (2015), *MNRAS*, 446, 521 — DOI [`10.1093/mnras/stu2058`](https://doi.org/10.1093/mnras/stu2058); Crain et al. (2015), *MNRAS*, 450, 1937 — DOI [`10.1093/mnras/stv725`](https://doi.org/10.1093/mnras/stv725) |
| **Local Open Sim** | **Enzo / FOGGIE** | Supported locally | Native HDF5 / FITS | Peeples et al. (2019), *ApJ*, 873, 129 — DOI [`10.3847/1538-4357/ab0654`](https://doi.org/10.3847/1538-4357/ab0654); Bryan et al. (2014), *ApJS*, 211, 19 — DOI [`10.1088/0067-0049/211/2/19`](https://doi.org/10.1088/0067-0049/211/2/19) |
| **Local Open Sim** | **Athena++ / RAMSES / Gadget-4** | Supported locally | Native HDF5 / NPZ / FITS | Stone et al. (2020), *ApJS*, 249, 4 — DOI [`10.3847/1538-4365/ab929b`](https://doi.org/10.3847/1538-4365/ab929b); Teyssier (2002), *A&amp;A*, 385, 337 — DOI [`10.1051/0004-6361:20011817`](https://doi.org/10.1051/0004-6361:20011817) |

---

## 2. Photoionization, Atomic Data & Algorithmic References

| Component | Source &amp; Specification | Reference &amp; DOI |
| :--- | :--- | :--- |
| **Photoionization &amp; Emission Tables** | **CLOUDY c17.03** (`cloudy_ions_16.bin`, `cloudy_emissivity_z0.bin`) and **CLOUDY c23.01** (`cloudy_ions_16_c23_fg20.bin`) | Ferland et al. (2017), *RMxAA*, 53, 385 — arXiv:[1705.10877](https://arxiv.org/abs/1705.10877); Chatzikos et al. (2023), *RMxAA*, 59, 327 — DOI [`10.22201/ia.01851101p.2023.59.02.12`](https://doi.org/10.22201/ia.01851101p.2023.59.02.12) |
| **UV Background (UVB)** | **FG11** (for `cloudy_ions_16.bin` / `cloudy_emissivity_z0.bin`) and **FG20** (for `cloudy_ions_16_c23_fg20.bin`) metagalactic UV/X-ray backgrounds (with `temet` `hydrogen.uvbPhotoionAtten` self-shielding) | Faucher-Giguère et al. (2009), *ApJ*, 703, 1416 (2011 update) — DOI [`10.1088/0004-637X/703/2/1416`](https://doi.org/10.1088/0004-637X/703/2/1416); Faucher-Giguère (2020), *MNRAS*, 493, 1614 — DOI [`10.1093/mnras/staa302`](https://doi.org/10.1093/mnras/staa302); Rahmati et al. (2013), *MNRAS*, 430, 2427 — DOI [`10.1093/mnras/stt066`](https://doi.org/10.1093/mnras/stt066) |
| **Solar Abundances** | **GASS10** (Grevesse et al. 2010 in CLOUDY grids) and **Asplund et al. (2009)** $(X/\mathrm{H})_\odot$ scaling for ion densities and ion-ratio bands | Grevesse et al. (2010), *Ap&amp;SS*, 328, 179 — DOI [`10.1007/s10509-010-0288-z`](https://doi.org/10.1007/s10509-010-0288-z); Asplund et al. (2009), *ARA&amp;A*, 47, 481 — DOI [`10.1146/annurev.astro.46.060407.145222`](https://doi.org/10.1146/annurev.astro.46.060407.145222) |
| **Atomic Transition Data** | Rest wavelengths $\lambda_0$, oscillator strengths $f_{\mathrm{osc}}$, and damping constants $\Gamma$ for all 16 UV/EUV/X-ray resonance transitions (`HI`–`FeXVII`) | Morton (2003), *ApJS*, 149, 205 — DOI [`10.1086/377639`](https://doi.org/10.1086/377639); Verner, Verner &amp; Ferland (1996), *ADNDT*, 64, 1 — DOI [`10.1006/adnd.1996.0018`](https://doi.org/10.1006/adnd.1996.0018); `FeXVII` 15.01 from the NIST Atomic Spectra Database (see [docs/VALIDATION_THOR_SALSA.md](docs/VALIDATION_THOR_SALSA.md)) |
| **Voronoi Ray-Tracing &amp; 3D Phases** | Exact SALSA Voronoi bisector ray-stepping (Appendix A) and THOR multiphase transfer function | Nelson et al. (2025), arXiv:[2510.19904](https://arxiv.org/abs/2510.19904); Byrohl &amp; Nelson (2025), THOR Live Display |
| **SALSA Published Spectra (validation fixture)** | Idealized TNG50-1 z = 0.1 `n1000d2-fullbox` optical depths and sightline cell lists for a few sightlines, plus the raw snapshot-91 fields of those cells, in `crates/cgs-core/tests/data/salsa_tng50_z0p1_fixture.json.gz` (test only; see [docs/VALIDATION_SALSA_SPECTRA.md](docs/VALIDATION_SALSA_SPECTRA.md)) | Nelson et al. (2025), arXiv:[2510.19904](https://arxiv.org/abs/2510.19904); Nelson et al. (2019), *ComAC*, 6, 2 — DOI [`10.1186/s40668-019-0028-x`](https://doi.org/10.1186/s40668-019-0028-x) |
| **TNG50-1 subhalo 488530 native gas pack (hybrid zoom pilot)** | Per-cell gas positions, kernel supports, masses, n_H, 12 ion densities, T, Z and velocities of the 2,028,706 cells of the 400 kpc cutout, Morton-sorted with a CGSI brick index (`scripts/pack_hybrid_zoom.py`; format in [docs/hybrid-zoom.md](docs/hybrid-zoom.md)). Ion and T values are the yt/Trident per-cell values the hosted cubes are deposited from. Not committed; the planned Hugging Face dataset is private by default and is not uploaded yet. The test fixture `crates/cgs-core/tests/data/native_pack/` is synthetic (`demo`). | Nelson et al. (2019), *ComAC*, 6, 2 — DOI [`10.1186/s40668-019-0028-x`](https://doi.org/10.1186/s40668-019-0028-x); IllustrisTNG data terms of use apply before any public release |
| **Faddeeva / Voigt Quadrature &amp; AOD** | 40-term FP64 rational Faddeeva function $w(z)$ and Apparent Optical Depth method | Weideman (1994), *SIAM J. Numer. Anal.*, 31, 1497 — DOI [`10.1137/0731077`](https://doi.org/10.1137/0731077); Savage &amp; Sembach (1991), *ApJ*, 379, 245 — DOI [`10.1086/170498`](https://doi.org/10.1086/170498) |
| **Sub-Grid Cold Phase (eEOS)** | Springel &amp; Hernquist (2003) effective equation of state reconstruction | Springel &amp; Hernquist (2003), *MNRAS*, 339, 289 — DOI [`10.1046/j.1365-8711.2003.06206.x`](https://doi.org/10.1046/j.1365-8711.2003.06206.x) |
| **HST/COS Line Spread Functions** | STScI theoretical FUV LSF tables, G130M/1291 and G160M/1611 at lifetime position 4 (`crates/cgs-core/data/cos_lsf/`, every 4th 5 Å column of `aa_LSFTable_*_LP4_cn.dat`); dispersion 9.97 / 12.23 mÅ pix⁻¹ | STScI COS Spectral Resolution page (https://www.stsci.edu/hst/instrumentation/cos/performance/spectral-resolution); COS ISR 2018-07; COS Instrument Handbook, Table 5.1 |

---

## 3. Data Transformations, Quantization & Derived Products

To keep desktop downloads compact and real-time GPU raymarching smooth without sacrificing quantitative accuracy, HaloSight applies the following documented transformations:

1. **CLOUDY Ionization LUT Quantization (`cloudy_ions_16.bin` [c17.03 / FG11] and `cloudy_ions_16_c23_fg20.bin` [c23.01 / FG20]):**
   - Grid axes: $z \in \{0.0, 0.5, 1.0, 2.0, 3.0\}$, $\log_{10}(n_{\mathrm{H}}/\mathrm{cm}^{-3}) \in [-7, +4]$ (56 points), $\log_{10}(Z/Z_\odot) \in [-3, +1]$ (6 points), $\log_{10}(T/\mathrm{K}) \in [3, 9]$ (61 points).
   - Quantized to `u8` over $\log_{10} f_{\mathrm{ion}} \in [-12.0, 0.0]$ (`0.047 dex` step), evaluated with quadrilinear interpolation. Validated at **`< 0.02 dex` median $|\Delta \log_{10} f_{\mathrm{ion}}|$** against full-precision FP32 `grid_ions.hdf5` across all 16 ions (`cloudy_ions_c23_fg20_meta.json` documents the c23.01 / FG20 grid provenance and generator `scripts/cloudy_c23_fg20_grid.py`). The same grid also supplies `cloudy_ions_extra_c23_fg20.bin` (O II, O III, N II; same axes and encoding; meta key `extra`), so c23.01 [O II] 3727, [O III] 5007 and [N II] 6583 use exact CLOUDY fractions. The c17.03 ion table has no O II/O III stages: on c17.03 and external tables, `evaluate_line_emissivity` falls back to an uncited approximation from C II/C III/C IV and reports it in `ion_fraction_source`; the c17.03 `SB_<line>` maps use the CLOUDY emissivity table instead. Queries outside the grid domain clamp strictly to boundary axes.
2. **CLOUDY Emission LUT Quantization (`cloudy_emissivity_z0.bin`):**
   - 12 lines at $z = 0$ over `(56 nH × 6 Z × 61 T)` quantized to `u8` over $\log_{10} \epsilon \in [-48.0, -12.0]$ (`q == 0` maps to `-60.0` negligible). Surface brightness applies exact solid-angle conversion and cosmological dimming $(1+z)^{-4}$:
     $$\mathrm{SB} = \frac{1}{4\pi (1+z)^4 \cdot 4.254517\times 10^{10}} \int \epsilon\,ds_{\mathrm{cm}} \quad [\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}]$$
3. **Springel &amp; Hernquist (2003) eEOS Cold-Phase Override:**
   - For cosmological simulations employing an effective ISM equation of state (e.g., IllustrisTNG, Illustris-1, EAGLE), star-forming gas (SFR > 0 and $n_{\mathrm{H}} \ge 0.085\,\mathrm{cm}^{-3}$ when the snapshot has per-cell SFR, else $n_{\mathrm{H}} \ge 0.10\,\mathrm{cm}^{-3}$) has effective pressures higher than its true cold kinetic temperature. `cgs-core::snapshot` reconstructs these cells to $T_{\mathrm{cold}} = 10^3\,\mathrm{K}$ prior to thermal Doppler broadening and CLOUDY evaluation.
4. **5-Level Nested Voxelization (`L0–L4`) for 3D Display:**
   - For local snapshots, `cgs-core::volume` splats unstructured cells into concentric nested `u8` cubes (`128^3` default, `256^3` optional) using fixed per-field display bounds matching `tng50-viz/2`. **Important:** All absorption spectra, column densities, equivalent widths, and 1D `los_profile` measurements are computed directly on the un-voxelized 3D Voronoi/SPH gas cells (`cgs-core::raycast`), never from display-quantized `u8` cubes.
5. **1D `los_profile` Extrema-Preserving Decimation:**
   - Ray traversals exceeding `256` cells are downsampled to `<= 256` `LosSample` points for UI plotting while explicitly preserving per-bucket density and temperature extrema. Full cell-by-cell arrays are used internally for Voigt optical depth integration.
6. **Hosted gas-cell bundles (`gas.cgs1`) for custom sightlines:**
   - `POST /api/hosted/raycast` casts on the object's real gas cells from `<hf_base_url>/gas.cgs1`. The bundle is built by `scripts/build_hosted_cells.py` from the object's public cutout: every cell, no subsampling, with per-cell `GFM_Metals` element fractions and `X_H` (tracked abundances) and the snapshot `NeutralHydrogenAbundance`. Cells are rotated into the viz pack frame (`manifest_v2.json` `frame.rows`), the frame the 3D picker uses.
   - TNG50-1 subhalo 488530: built from `tanmay-starslab/tng50-sub488530-cgm/cutout_slim_R400_sub488530.hdf5` (2,028,706 cells, r − h < 400 kpc). That slim cutout has no `StarFormationRate`, so star-forming cells are found by the n_H ≥ 0.10 cm⁻³ threshold (Section 3, item 3), not by SFR > 0.

---

## 4. Synthetic Demo Presets vs. Cosmological Simulations

HaloSight ships 4 deterministic analytical presets (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`, default `100,000` cells) generated in `cgs-core::snapshot` for offline unit tests, CI benchmarks, and zero-download quick-start runs. These presets are **never mixed with or labeled as cosmological simulations**; they appear strictly under explicit `demo-*` identifiers and are intended for software verification and interactive pedagogy only.

The PyNeb lab ships one synthetic line file, `toolkits/pyneb/examples/demo-synthetic-nebula.dat`, offered as Demo file in the lab. PyNeb itself generated it (`make_demo_lines.py` next to it) for two made-up objects with known T_e, n_e, ionic abundances and, for one of them, E(B-V) = 0.20. It is not an observation and exists so tests can check that a lab run recovers the input values.

### STARFORGE Sub-pc GMC Attribution & Public Data Access (CC-BY 4.0)

- **Scale Placement:** **STARFORGE** occupies the **Sub-pc Giant Molecular Cloud (GMC) & Individual Star-Formation** scale tier ($R_{\rm cloud} \sim 10\text{--}20\,\mathrm{pc}$, $\Delta m \sim 10^{-3}\,M_\odot$, resolving individual `PartType5` protostars, bipolar jets, winds, radiation, and supernovae down to $\sim 10\text{--}100\,\mathrm{AU}$), below kpc-scale ISM disks (`TIGRESS`, `FIRE-2`).
- **CC-BY 4.0 Attribution:** Public STARFORGE simulation releases are distributed under **CC-BY 4.0** with attribution to **"Dávid Guszejnov, Mike Grudić, and the STARFORGE Project"** (users should verify individual FlatHUB / Zenodo dataset README and license files prior to redistribution).
- **Primary Citations:** Grudić et al. (2021), *MNRAS*, 506, 2199; Grudić et al. (2022), *MNRAS*, 512, 216; Guszejnov et al. (2021), *MNRAS*, 502, 3646; Guszejnov et al. (2022), *MNRAS*, 515, 4929.
- **Public Access & BYO HDF5 Strategy:** Raw multi-GB STARFORGE snapshots are never bundled in this repository. Researchers can download public releases via [`starforge-tools`](https://starforge-tools.readthedocs.io/en/latest/getdata.html), Flatiron CCA / FlatHUB, and Zenodo, and inspect native GIZMO HDF5 files (`PartType0` molecular gas + `PartType5` sink/protostar particles) directly alongside the calibrated physical cloud presets in the STARFORGE GMC Lab.

---

## 5. Explicit Physical Limitations

Researchers citing quantitative measurements from HaloSight should note the following physical scope boundaries:

- **Ionization Equilibrium (CIE + PIE Only):** Embedded CLOUDY c17.03 / FG11 and CLOUDY c23.01 / FG20 tables assume steady-state collisional and photoionization equilibrium under a spatially uniform FG11 or FG20 UVB (with `temet` density self-shielding). Non-equilibrium ionization (NEI) in rapid shocks/cooling flows, local ionizing radiation from young star clusters or AGN proximity zones, and cosmic-ray ionization are not modeled.
- **Optically Thin Line Emission:** The 12-line CLOUDY surface brightness engine integrates volume emissivity $\epsilon$ in the optically thin limit. Resonance scattering and radiative transfer effects — particularly for **Ly$\alpha$ 1216 Å** (and to a lesser extent Mg II / C IV in dense disks) — are not modeled; Ly$\alpha$ SB maps represent intrinsic unscattered emission only.
- **Mock Emission PPV Cubes:** `cgs-core::ppv` spreads each cell's CLOUDY emissivity over velocity with its thermal Doppler profile ($\sigma^2 = k_B T / m$), the relativistic Doppler factor $\gamma (1 + \beta_{\mathrm{LOS}})$ in the halo frame for an observer at $-\hat{l}$ ($\gamma$ from the full speed, so the transverse Doppler shift is kept), and an optional Gaussian instrument LSF; the deposition is the SB map's, so the cube summed over wavelength reproduces it. Same optically thin limit as above (Ly$\alpha$ profiles are intrinsic, not radiatively transferred). Lines tabulated as summed doublets ([O II], Mg II, C IV, O VI, O VIII) are refused because the table has no component ratio. H$\alpha$ and Ly$\alpha$ fine-structure components are not split. No PSF, spaxel resampling, noise or Hubble flow is applied. Air table wavelengths above 2000 Å are converted to vacuum. The relativistic shift sits $\beta^2 c/2$ ($\beta$ the full speed; 1.7 km/s at 1000 km/s) redward of the absorption spectra, whose velocity axis is $v_{\mathrm{LOS}}$ itself. Doppler boosting of the intensity (first order in $\beta$) is not applied, as in the SB maps. The FITS celestial WCS has the sky parity of that observer (East along camera right, so `CDELT1 > 0` when `(right × up) · los > 0`), matching the 2D map FITS celestial WCS export so the two align without mirroring under a WCS match. When no channel width is given, channels widen from 10 km/s until the window holds 99.9% of the flux.
- **Emission Table Redshift Baseline:** `cloudy_emissivity_z0.bin` stores emissivities tabulated at $z = 0$ UVB while scaling surface brightness by cosmological $(1+z)^{-4}$; high-redshift ($z > 1$) photoionized emission lines should therefore be interpreted with caution when the UVB intensity differs significantly from $z = 0$.
- **Single-Element Solar Abundance Ratios:** Ion densities scale linearly with total metallicity $Z/Z_\odot$ assuming solar relative abundance patterns (Asplund et al. 2009 / GASS10) rather than individual tracked nucleosynthetic yields (`[alpha/Fe]`, `[C/O]`) unless provided directly per cell.
- **Line-of-Sight Kinematics:** Voigt synthesis incorporates bulk cell peculiar velocity $v_{\mathrm{LOS}}$ and thermal broadening $b_{\mathrm{th}} = \sqrt{2 k_B T / m_{\mathrm{ion}}}$; unresolved sub-grid microturbulence is not added artificially unless configured by the user.

---

## 6. Data Attribution & Third-Party Simulation Notice

The MIT License in [LICENSE](LICENSE) applies exclusively to the first-party source code,
documentation, and vector brand assets of HaloSight.

Hosted volumetric cubes, sightline catalogs, photoionization/emission tables,
and any locally loaded simulation snapshots remain the scientific intellectual
property of their respective collaborations and authors, including:
IllustrisTNG (TNG50-1, TNG100-1, TNG300-1) & TNG-Cluster, Illustris-1, FIRE-2,
SIMBA, EAGLE / Swift-EAGLE, Auriga, CAMELS, AGORA, TIGRESS, STARFORGE / SILCC,
Enzo / FOGGIE, Athena++, RAMSES, CLOUDY c17.03 (Ferland et al. 2017; FG11
UVB), and CLOUDY c23.01 (Chatzikos et al. 2023; FG20 UVB, Faucher-Giguère 2020;
GASS10 / Asplund et al. 2009 solar abundances; Morton 2003 & Verner et al.
1996 atomic data).

Publications using derived visualizations, column densities, equivalent widths,
or synthetic spectra produced with HaloSight must cite the relevant
upstream simulation papers and CLOUDY release listed in this document.

---

## 7. Data-Use Terms by Source

Checked against the publishers' own pages on 2026-12-09.

- **IllustrisTNG, TNG50, TNG100, TNG300** (<https://www.tng-project.org/data/docs/background/>, Citation Request). The project states no formal licence and no redistribution terms. It asks that work using the data cite the data release paper, Nelson et al. (2019), arXiv:[1812.05609](https://arxiv.org/abs/1812.05609). TNG100 and TNG300 users also cite Pillepich et al. (2018b), Springel et al. (2018), Nelson et al. (2018a), Naiman et al. (2018) and Marinacci et al. (2018). TNG50 users also cite Nelson et al. (2019, outflows) and Pillepich et al. (2019). Papers on model or numerical details can cite Weinberger et al. (2017) and Pillepich et al. (2018a). Supplementary catalogues carry their own requested citations (<https://www.tng-project.org/data/docs/specifications/>). The project asks for the names "IllustrisTNG" or "TNG", and "TNG50", "TNG100", "TNG300" for single runs. Because no redistribution licence is stated, derived TNG cutouts and cubes hosted on Hugging Face rest on the project's public data release and are not relicensed by HaloSight's MIT licence. Users must cite as above.
- **FIRE-2** (<https://flathub.flatironinstitute.org/fire>). The public release is under CC BY 4.0. Cite Wetzel et al. (2023) and Wetzel et al. (2025), Hopkins (2015) for GIZMO, Hopkins et al. (2018) for the FIRE-2 model, and the paper that introduced each simulation used (Tables 1 to 3 of Wetzel et al. 2023 and the Data Release 2 table of Wetzel et al. 2025). CC BY 4.0 requires attribution and an indication of changes. The cutouts, cubes and spectra HaloSight derives from FIRE-2 are such changes.
- **STARFORGE**: see Section 4.
- **CLOUDY tables, atomic data, other simulation suites**: citations as listed in Sections 1 and 2.

Not verified here (no primary source read, so treat as open):

- The terms of the Illustris-1, SIMBA, Auriga, CAMELS, AGORA, EAGLE, FOGGIE, TIGRESS and SILCC data releases, and of the DREAMS products.
- The licence text of CLOUDY and of the STScI COS LSF tables as redistributed in `crates/cgs-core/data/`.
- The licences of the optional upstream Python engines that the Dual-Engine toolkits call (they are not vendored).
- The Hugging Face dataset cards of `tanmay-starslab/{multiphase-ism,cgm-atlas,icm-atlas,igm-atlas}`. They were not readable without a token from the audit host. Each card should name the source simulation, its data release and citation, and the FIRE-2 CC BY 4.0 notice for FIRE-derived files.
