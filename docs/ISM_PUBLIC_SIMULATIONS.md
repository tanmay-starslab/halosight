# Public 3D ISM-Scale Hydro/MHD Simulation Catalog & License Audit

**Audit date:** 2026-12-19  
**Tracking issue:** [#2961](https://github.com/tanmay-starslab/halosight/issues/2961)  
**Scope:** Replace or supplement HaloSight's 6 hosted ISM-scale volumes in `tanmay-starslab/ism-atlas-3d` (whose real-simulation provenance is not documented in this repository; see [`USEOFDATA.md`](../USEOFDATA.md#7-data-use-terms-by-source)) with **real, publicly accessible 3D ISM-scale hydro/MHD simulations**.

**Status (2026-12-21):** done for the first ten bundles. The owner decided to promote the ten real CC-BY-4.0 bundles of `tanmay-starslab/ism-the-well-web-0` into the ISM picker and to drop the six presets from the app. The picker, the app catalog (`ui/src/data/catalog_901.json`, now 905 objects: ISM 10, CGM 507, ICM 382, IGM 6) and the registry list the real bundles only; the six preset records sit under `retired_datasets` in `data/dataset_registry.json`, and the `ism-atlas-3d` dataset itself is kept on Hugging Face.

**Status (2026-12-22):** four more families are in the ISM picker, each in its own dataset: TIGRESS R8 (6 objects, `tanmay-starslab/ism-tigress-web-0`), STARFORGE (7, `ism-starforge-web-0`), SILCC (8, `ism-silcc-web-0`) and FIRE-2 disc and centre patches (7, `ism-fire2-web-0`). The app catalog now has 945 objects (ISM 38, CGM 519, ICM 382, IGM 6). STARFORGE and SILCC state no licence; the owner decided on 2026-12-21 to release ISM simulation products and handles the permission question with the upstream teams (terms quoted in `USEOFDATA.md` Section 7). A CATS dataset (7 objects) is converted but not uploaded, so it is not in the picker. Converters: `scripts/convert_{tigress,starforge,silcc,fire2}_ism.py`.

Every URL, DOI, Globus collection ID, file size, HDF5 dataset shape, and license quote in this document was retrieved directly from the publisher's server or DOI registry API on **2026-12-19**. Anything that could not be verified directly is explicitly marked **unverified** or **terms not found**. No external simulation data were redistributed by the audit itself. DREAMS was outside this audit; since the owner's decision of 2026-12-21, derived DREAMS products are hosted for the CGM tab (`USEOFDATA.md` Section 7), the original snapshots are not.

---

## 1. Redistribution License Summary (Gate Before Any Public Upload)

HaloSight's MIT license covers first-party code only. Before uploading derived `gas.cgs1` bundles or viz cubes of any new external simulation to a public Hugging Face repository, redistribution permission must be verified:

| Dataset / Suite | Formal License Verified? | Verified Terms (Read 2026-12-19) | Ready for Public HF Redistribution? |
| :--- | :--- | :--- | :--- |
| **The Well** — `turbulence_gravity_cooling`, `supernova_explosion_64` (+ 2D `turbulent_radiative_layer_2D`) | **Yes — CC-BY 4.0** | Explicit `license: cc-by-4.0` in Hugging Face dataset-card YAML **and** `arXiv:2412.00568v3` Q43 (`CC-BY-4.0`). | **Yes** (with CC-BY 4.0 attribution & indication of changes) |
| **The Well** — `turbulent_radiative_layer_3D`, `MHD_64`, `supernova_explosion_128` | **Paper Q43: CC-BY 4.0** (HF card YAML absent) | `arXiv:2412.00568v3` Q43 states `CC-BY-4.0` for The Well datasets; individual HF repos return `cardData: null` (no YAML license tag). | **Verify per-repo** (check upstream paper/owner or wait for HF card tag) |
| **STARFORGE** (`STARFORGE_RT` v1.0–v1.4) | **No formal license found** | Flatiron `README.md` / `README_BEFORE_ACCESSING_DATA.md`: *"These data are freely available for use by the astrophysics community; please just remember to cite the suggested papers if you use these for your own work."* **Prior CC-BY 4.0 claim in `USEOFDATA.md` §4 is unconfirmed.** | **No — ask owners** before public HF redistribution |
| **CATS** (`mhdturbulence.com`) | **No formal license found** | Home page calls contents *"open-source simulation resources"* and asks users to cite Burkhart et al. (2020) plus the suite paper(s). No CC-BY/MIT/Apache file found on HTTP dirs checked. | **No — ask owners** before public HF redistribution |
| **TIGRESS** (`10.34770/ackh-7y71`) | **DataCite DOI metadata: CC-BY 4.0** (DataSpace HTML HTTP 401; repo has no `LICENSE`) | DataCite API (`10.34770/ackh-7y71`) returns HTTP 200 with `rightsIdentifier: cc-by-4.0` (`Creative Commons Attribution 4.0 International`). However, Princeton DataSpace HTML returned HTTP 401 ("Verification required") so the landing page could not be read directly, and `PrincetonUniversity/astro-tigress` has no `LICENSE` file (HTTP 404; README "License and Attribution" requests citations only). | **Verify landing page / ask owners** before public HF redistribution |
| **SILCC** (DR01–DR07, DR09) | **No formal license found** | `http://silcc.mpa-garching.mpg.de/` footer states `© The SILCC collaboration 2015-2025` with no open-content license or redistribution text. `documentation/SILCC-docu.pdf` returned HTTP 404. | **No — ask owners** before public HF redistribution |
| **TIGRESS-NCR** / **GalactISM** | **Unverified** | No public raw HDF5 snapshot repository verified on 2026-12-19. | **No** |

---

## 2. SOL Local Data Audit (2026-12-19)

No unrelated directories were modified:

- `/scratch/tsingh65/cgm_work/data/public_sims/` holds cosmological/CGM suites (`agora`, `auriga`, `camels`, `cutouts`) — no STARFORGE, TIGRESS, CATS, or SILCC snapshots.
- `/scratch/tsingh65/cgm_work/data/cells_pilot_ism/RTML_50pc/` holds a pre-existing pilot (`gas.cgs1`, 805,306,520 B; six `map_*.f32`, 16,777,216 B each; `pack/`), untouched.
- `/scratch/tsingh65/ism-absorber-explorer/` is a sibling repository checkout (no raw public ISM snapshots).
- `/data/sborthak/` (`cgm_absorber_requirements/fire2`, `emission-experiments/`, `m61/`) contains FIRE-2/TNG50 CGM and M61 products — no public ISM suites.
- New sample inspection directory created: `/scratch/tsingh65/cgm_work/data/ism_public/` (contains 1 downloaded CATS Athena++ sample + its `athinput`, see Section 4).

---

## 3. Detailed Public 3D ISM Simulation Catalog

### 3.1 The Well (Polymathic AI) — Real 3D Astrophysical HDF5 Time Series

- **Portal / Paper:** Ohana et al. (2024), *NeurIPS* 37, 44989–45037 — DOI [`10.52202/079017-1430`](https://doi.org/10.52202/079017-1430), `arXiv:2412.00568v3` (Q43 specifies `CC-BY-4.0` for datasets; GitHub code repo `PolymathicAI/the_well` is BSD-3-Clause).
- **Direct access:** Hugging Face Hub (`https://huggingface.co/datasets/polymathic-ai/<name>`, no auth required for public metadata/downloads). No single file is `< 500 MiB`, so none was test-downloaded in this pass.

| HF Dataset | Code & Physics | Grid / Domain | Fields | Size (HDF5 count, total, smallest file) | HF Card License | Primary Citation & DOI |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| `polymathic-ai/turbulence_gravity_cooling` | **ASURA-FDPS** (SPH); turbulent ISM with self-gravity, radiative cooling, filament formation; open BC | $64^3 \times 50$ steps; $L$ varies by $\rho_0 \in \{0.445, 4.45, 44.5\}\,\mathrm{cm}^{-3}$, $Z$, $T_0$ | `pressure`, `density`, `temperature`, `velocity` | 81 files, 793.12 GiB, min **3,032.0 MiB** (`rho0_0.445_Z_0.1_T0_10.hdf5`) | `cc-by-4.0` | Hirashima et al. (2023), *MNRAS*, 526, 4054 — DOI [`10.1093/mnras/stad2864`](https://doi.org/10.1093/mnras/stad2864) |
| `polymathic-ai/supernova_explosion_64` | **ASURA-FDPS** (SPH); SN blastwave in turbulent MW-like ISM ($\gamma = 5/3$, open BC) | $64^3 \times 59$ steps; $L = 60\,\mathrm{pc}$, $t = 0\text{--}0.2\,\mathrm{Myr}$ | `pressure`, `density`, `temperature`, `velocity` | 111 files, 258.42 GiB, min **736.0 MiB** (`Msun_0.1_dim64_file_00.hdf5`) | `cc-by-4.0` | Hirashima et al. (2023), *MNRAS*, 526, 4054 — DOI [`10.1093/mnras/stad2864`](https://doi.org/10.1093/mnras/stad2864); `arXiv:2311.08460` |
| `polymathic-ai/supernova_explosion_128` | Same as above at $2\times$ resolution | $128^3 \times 59$ steps; $L = 60\,\mathrm{pc}$ | `pressure`, `density`, `temperature`, `velocity` | 39 files, 719.06 GiB, min **5,664.0 MiB** | None in HF YAML (paper Q43: CC-BY 4.0) | Same as above |
| `polymathic-ai/turbulent_radiative_layer_3D` | **Athena++**; 3D Kelvin-Helmholtz radiative turbulent mixing layer (periodic $x,y$; open $z$) | $128\times128\times256 \times 101$ steps; $x,y\in[-0.5,0.5]$, $z\in[-1,1]$ (dimensionless) | `density`, `pressure`, `velocity_{x,y,z}` | 27 files, 710.16 GiB, min **8,080.0 MiB** (`tcool_0.03.hdf5`) | None in HF YAML (paper Q43: CC-BY 4.0) | Fielding et al. (2020), *ApJL*, 894, L24 — DOI [`10.3847/2041-8213/ab8d2c`](https://doi.org/10.3847/2041-8213/ab8d2c) |
| `polymathic-ai/MHD_64` | Fortran+MPI; isothermal compressible MHD turbulence ($\mathcal{M}_s \in [0.5,7]$, $\mathcal{M}_A$, periodic; downsampled from `MHD_256`) | $64^3 \times 100$ steps; dimensionless | `density`, `velocity_{x,y,z}`, `magnetic_field_{x,y,z}` | 31 files, 75.78 GiB, min **700.0 MiB** (`MHD_Ma_0.7_Ms_0.5.hdf5`) | None in HF YAML (paper Q43: CC-BY 4.0) | Burkhart et al. (2020), *ApJ*, 905, 14 — DOI [`10.3847/1538-4357/abc484`](https://doi.org/10.3847/1538-4357/abc484) |

Note: `polymathic-ai/turbulent_radiative_layer_2D` also carries `license: cc-by-4.0`, but is 2D only (not suited for 3D HaloSight cubes). `MHD_256` is referenced in The Well docs, but its Flatiron HTTP directory returned HTTP 403 and no `polymathic-ai/MHD_256` repo appeared in the HF listing on 2026-12-19.

- **HaloSight ingestion path:** Uniform Cartesian HDF5 cubes with `density`, `pressure`/`temperature`, `velocity` (and `magnetic_field` for `MHD_64`). For `polymathic-ai/supernova_explosion_64`, use [`scripts/convert_the_well_ism.py`](../scripts/convert_the_well_ism.py) (tested in [`scripts/tests/test_convert_the_well_ism.py`](../scripts/tests/test_convert_the_well_ism.py); verified end-to-end in Section 6 below). For other Well suites, verify physical unit definitions in each upstream paper before populating `nh_cm3`/`temp_k`/`vx_kms`.

---

### 3.2 STARFORGE (GIZMO R-MHD Giant Molecular Clouds & Star Clusters)

- **Project / Data Docs:** <https://starforge.space/>, <https://starforge.space/data.html>, <https://starforge-tools.readthedocs.io/en/latest/getdata.html>, simulation index spreadsheet <https://starforge.space/spreadsheet.html>.
- **Access URLs & Globus ID (verified 2026-12-19):**
  - **Globus collection (`STARFORGE@CCA`):** `ffefc2be-a4cf-47c5-9e62-7b7186a86958` (<https://app.globus.org/file-manager/collections/ffefc2be-a4cf-47c5-9e62-7b7186a86958>).
  - **Direct HTTP mirror (Flatiron Rusty):** <https://users.flatironinstitute.org/~mgrudic/starforge_data/>
    - `starforge_benchmark/snapshot_2510.hdf5` — v1.2 fiducial `M2e4_R10` (~6.2 Myr), **3,325,018,190 B (3.10 GiB)**, HTTP 200.
    - `STARFORGE_RT/STARFORGE_v1.0/` through `STARFORGE_v1.4/` (incl. `1.3.csv`, `1.4.csv`).
    - Small evolved v1.3 runs over HTTP:
      - `M2e2_R1/M2e2_R1_Z1_S0_A2_B0.1_I1_Res27_n2_sol0.5_42/output/` — `2e4` gas cells, `0.01 Msun` mass res, $M=200\,M_\odot$, $R=1\,\mathrm{pc}$, 751 snapshots (~3.3–3.5 MB each).
      - `M2e2_R1/M2e2_R1_Z1_S0_A2_B0.1_I1_Res58_n2_sol0.5_42/output/` — `2e5` gas cells, `0.001 Msun` mass res, 751 snapshots (~30–33 MB each).
      - Larger runs present on HTTP: `M2e3_R3` (36.87 GB–1.863 TB dirs), `M1e3_R0.26` (174.9 GB–1.058 TB), `M2e4_R10` (`Res58` IC 22.65 MB; `Res271` 108 GB–1.069 TB dirs).
  - **Sink-particle-only archive (Carnegie):** <https://data.obs.carnegiescience.edu/starforge/M2e3_R3.tar.gz> (167,770,799 B, HTTP 200 — sink particles only, Grudić et al. 2023, *not* 3D gas HDF5).
- **Code & Physics:** GIZMO-MFM radiation-MHD with individual `PartType5` protostars, jets, winds, radiation, cooling, dust, and supernovae. Native HDF5 units from `M2e2_R1` `params.txt`: `UnitLength_in_cm = 3.09e18` (1 pc), `UnitMass_in_g = 1.99e33` (1 $M_\odot$), `UnitVelocity_in_cm_per_s = 1.00e2` (1 m/s).
- **License status:** **No formal CC-BY 4.0 license found** (Flatiron README asks only for paper citation; `starforge_tools` GitHub repo has no `LICENSE` file, HTTP 404). Ask Mike Grudić / collaboration before public HF redistribution.
- **Primary Citations (CrossRef verified):** Grudić et al. (2021), *MNRAS*, 506, 2199 — DOI [`10.1093/mnras/stab1347`](https://doi.org/10.1093/mnras/stab1347); Grudić et al. (2022), *MNRAS*, 512, 216 — DOI [`10.1093/mnras/stac526`](https://doi.org/10.1093/mnras/stac526); Guszejnov et al. (2021), *MNRAS*, 502, 3646 — DOI [`10.1093/mnras/stab278`](https://doi.org/10.1093/mnras/stab278); Guszejnov et al. (2022), *MNRAS*, 515, 4929 — DOI [`10.1093/mnras/stac2060`](https://doi.org/10.1093/mnras/stac2060).
- **HaloSight ingestion path:** Native GIZMO HDF5 (`PartType0` gas + `PartType5` sink/protostars). `scripts/hdf5_mmap_bridge.py` already detects STARFORGE schemas (`ProtoStellarStage`, `ProtoStellarRadius_inSolar`, `MolecularMassFraction`). Note sub-kpc `rvir_kpc` / `view_extent_kpc` / `hsml_kpc` floor caveat in Section 5.

---

### 3.3 CATS (Catalogue for Astrophysical Turbulence Simulations)

- **Portal:** <https://www.mhdturbulence.com/> (Rutgers / Simons Foundation Flatiron CCA).
- **Direct HTTP mirror:** `https://users.flatironinstitute.org/~bburkhart/data/CATS/` (directory root returns HTTP 403; verified HTTP 200 subdirectories below):
  - `athena/` — **Athena++ `.athdf` HDF5** 3D radiative turbulent mixing layers (Fielding et al. 2020, *ApJL*, 894, L24 — DOI [`10.3847/2041-8213/ab8d2c`](https://doi.org/10.3847/2041-8213/ab8d2c)): `data_mixing_layer_tshtcool10_Mach03_chi100_128/` and `data_mixing_layer_tshtcool00_Mach03_chi100_128/` (each snapshot **127.0 MiB**, SMR level 3 = $128^3$ in mixing layer; **test-downloaded snapshot `00070`**, see Section 4).
  - `flash/multiphase/` — **FLASH 4.2 HDF5** multiphase SN-driven stratified ISM (`t = 200 Myr`, Gaussian cgs units, `dens`, `temp`, `vel{x,y,z}`, optional `mag{x,y,z}` for `bx5` runs; Hill et al. 2018, *ApJ*, 862, 55 — DOI [`10.3847/1538-4357/aacce2`](https://doi.org/10.3847/1538-4357/aacce2)). Verified sizes: 4 pc hydro `plt_cnt_0200` = **477.1 MiB** (500,229,012 B); 4 pc `bx5` magnetized = **762.1 MiB**; 2 pc = **1.407 GB**.
  - `flash/mhd/b={.3,.5,1}/` — FLASH MHD turbulence HDF5 (`b=1/HDTurb_hdf5_plt_cnt_0020` = **449.4 MiB**).
  - `flash/SNe/` — Stratified-box SN runs (`Strat_Box_M3e3_006pc_hdf5_plt_cnt_*`, **751.3 MB–1.797 GB**).
  - `enzo/P54_CATS/Beta{0.2,2,20}/` — Enzo AMR self-gravitating MHD turbulence (`C12_Beta2_256_*.h5`, **896.0 MB/file**; Collins et al. 2012, *ApJ*, 750, 13 — DOI [`10.1088/0004-637x/750/1/13`](https://doi.org/10.1088/0004-637x/750/1/13); Burkhart et al. 2015, *ApJ*, 808, 48 — DOI [`10.1088/0004-637x/808/1/48`](https://doi.org/10.1088/0004-637x/808/1/48)).
  - `enzo/SNe/` — Multi-CPU Enzo SN superbubble dumps (`DD0070/` etc., **135.3 MB/dump**).
  - `arepo/` — AREPO moving-mesh MHD (`mhd256GB{1,10,30,100}M10/snap_*.hdf5`, ~**2.26–2.31 GB/snap**) and `UniformSnaps_arepo_turb/` ($512^3$ uniform HDF5, 1–3 GB/field).
  - `MHD/{256,512,HI,machine_learning,3PCF}/` — Cho & Lazarian (2003), *MNRAS*, 345, 325 — DOI [`10.1046/j.1365-8711.2003.06941.x`](https://doi.org/10.1046/j.1365-8711.2003.06941.x) compressible MHD boxes (2.45–3.99 GB/run dir at $256^3$).
- **License status:** **No formal CC-BY license verified** (citation of Burkhart et al. 2020, *ApJ*, 905, 14 — DOI [`10.3847/1538-4357/abc484`](https://doi.org/10.3847/1538-4357/abc484) plus the suite paper is requested). Ask Blakesley Burkhart / suite authors before public HF redistribution.
- **HaloSight ingestion path:** `athena/` maps directly to `SimFormat::AthenaPP` (`--athena-units` required); `flash/*` and `enzo/*` map to `SimFormat::YtGeneric` / `SimFormat::Enzo`; `arepo/` maps to `SimFormat::ArepoTng` / Voronoi.

---

### 3.4 TIGRESS (Solar-Neighborhood Multiphase Galactic Disk MHD)

- **DOI / Ark:** [`10.34770/ackh-7y71`](https://doi.org/10.34770/ackh-7y71) (`ark:/88435/dsp01s7526g63n`). DataCite metadata (`https://api.datacite.org/dois/10.34770/ackh-7y71`) returns HTTP 200 with `rightsIdentifier: cc-by-4.0` (`Creative Commons Attribution 4.0 International`). Note: Princeton DataSpace HTML returned HTTP 401 ("Verification required") on 2026-12-19 and could not be read directly.
- **Repo / Docs:** <https://github.com/PrincetonUniversity/astro-tigress> (no `LICENSE` file; `https://princetonuniversity.github.io/astro-tigress/` returned a 58 B stub).
- **Access URLs & Globus IDs:**
  - Globus origin linked in `astro-tigress/README.md` (read 2026-12-19): `bb151d8e-ea3f-4612-b357-94d07f538f0c`, path `/10.34770/ackh-7y71/330/`.
  - Globus origin cited in DataSpace search snippets: `dc43f461-0ca7-4203-848c-33a9fc00a464`, path `/ackh-7y71/` (**unverified directly** due to HTTP 401).
  - **Direct HTTP tutorial mirror** (`R8_2pc`, snapshot `0300`, 2 pc resolution, solar neighborhood midplane $\pm 512\,\mathrm{pc}$ / full $\pm 3072\,\mathrm{pc}$): <https://tigress-web.princeton.edu/~munan/astro-tigress/R8_2pc/0300/>
    - `MHD/R8_2pc.0300.vtk` — **6.0 GB** (Athena VTK).
    - `MHD_PI/R8_2pc.0300.vtk` — **32 GB** (Athena VTK, post-processed UV photoionization).
    - `chem/Z1/R8_2pc-Z1.0300.athdf` — **15 GB** + `.xdmf` (5.3 MB) (Athena++ HDF5 chemistry post-processing).
    - `CO_lines/` — RADMC-3D binary cubes.
- **License status:** **DataCite DOI metadata declares `cc-by-4.0`** (Creative Commons Attribution 4.0 International), while `PrincetonUniversity/astro-tigress` has no `LICENSE` file (README lists citation requirements only) and Princeton DataSpace HTML returned HTTP 401; confirm DataSpace landing-page terms / ask owners before public HF redistribution.
- **Primary Citations:** Kim & Ostriker (2017), *ApJ*, 846, 133 — DOI [`10.3847/1538-4357/aa8599`](https://doi.org/10.3847/1538-4357/aa8599); Gong et al. (2018), *ApJ*, 858, 16 — DOI [`10.3847/1538-4357/aab9af`](https://doi.org/10.3847/1538-4357/aab9af); Gong et al. (2020), *ApJ*, 903, 142 — DOI [`10.3847/1538-4357/abbdab`](https://doi.org/10.3847/1538-4357/abbdab); for `MHD_PI`, `astro-tigress` README links `2020ApJ...897..143K` (OpenAlex resolves vol. 897, p. 143 to Kado-Fong et al. 2020 — DOI [`10.3847/1538-4357/ab9abd`](https://doi.org/10.3847/1538-4357/ab9abd); confirm exact ADS author list before citing).
- **TIGRESS-NCR:** Kim et al. (2023), *ApJ*, 946, 3 — DOI [`10.3847/1538-4357/acbd3a`](https://doi.org/10.3847/1538-4357/acbd3a). No separate public raw snapshot release/DOI/license verified on 2026-12-19 (**unverified**).
- **HaloSight ingestion path:** `chem/*/*.athdf` maps to `SimFormat::AthenaPP` (15 GB — likely needs bricked `gas.cgsb` packing, see [`bricked-cells.md`](bricked-cells.md), or downsampled viz cube); `MHD/*.vtk` requires `yt` (`SimFormat::YtGeneric`).

---

### 3.5 SILCC (Stratified Multiphase ISM Disk, FLASH4 AMR HDF5)

- **Project page:** <https://hera.ph1.uni-koeln.de/~silcc/>
- **Data portal (use plain `http://` — `https://` fails with TLS `TLSV1_UNRECOGNIZED_NAME`):** <http://silcc.mpa-garching.mpg.de/>
  - Lists DR01–DR10. Verified live `md5sums.txt` + HTTP 200 FLASH4 HDF5 `SILCC_hdf5_plt_cnt_*` files on 2026-12-19:
    - **DR01** (Walch et al. 2015 `10.1093/mnras/stv1975`; Girichidis et al. 2016 `10.1093/mnras/stv2742`): 1,337 `plt_cnt` files (e.g. `S10-highSN-mix/0000` **470.8 MB**, `S10-KS-clus-mag3/0200` **1,243.7 MB**, `S10-lowSN-rand/1030` **972.8 MB**).
    - **DR02** (753 files, sample 468.6 MB), **DR03** (568 files, sample 512.7 MB), **DR04** (71 files, sample 845.2 MB), **DR05** (711 files, sample 2,809.0 MB, cosmic rays).
    - **DR06** (Girichidis et al. 2018 `10.1093/mnras/sty2016`, magnetized `B0`/`B3`/`B6` 1–2 pc): 501 files (`B0-1pc-ht/0000` **59.6 MB**, `B3-2pc/0100` **175.8 MB**, `B3-2pc/0500` **464.1 MB**, `B6-2pc/6100` **341.7 MB**).
    - **DR07** (Rathjen et al. 2021 `10.1093/mnras/stab900`): 606 files (sample 1,116–2,281 MB).
    - **DR09** (Rathjen et al. 2023 `10.1093/mnras/stad1104`, Rathjen et al. 2025 `10.1093/mnras/staf792`): 924 files (sample 1,486–4,123 MB).
    - **DR08** and **DR10** (Brugaletta et al. 2025 `10.1093/mnras/staf039`, `10.1093/mnras/staf1713`): `md5sums.txt` returned HTTP 404 (DR10 directory listing is HTTP 200; individual HDF5 availability **unverified**).
- **License status:** **No formal open-content license stated** (`© The SILCC collaboration 2015-2025`); contact `philipp@girichidis.com` / PI Stefanie Walch-Gassner before public HF redistribution.
- **HaloSight ingestion path:** FLASH4 AMR HDF5 (`SILCC_hdf5_plt_cnt_*`), supported by `scripts/hdf5_mmap_bridge.py` (`SimFormat::YtGeneric` via `yt`).

---

### 3.6 Other Audited Candidates & Related CC-BY 4.0 Zenodo Records

| Resource | DOI / URL | License | Findings (2026-12-19) |
| :--- | :--- | :--- | :--- |
| **GalactISM** (Jeffreson et al. 2024, *ApJ*, 975, 113) | [`10.3847/1538-4357/ad793f`](https://doi.org/10.3847/1538-4357/ad793f) | Unverified | No public raw HDF5 snapshot release URL verified. |
| **ELfS Cloudy 25.00 grids** (Rathjen 2026) | [`10.5281/zenodo.23219002`](https://doi.org/10.5281/zenodo.23219002) | `cc-by-4.0` | Emission-line interpolation libraries & gas-state grids (6.07 GiB `.zst`); not 3D hydro cubes, useful for emission post-processing. |
| **Dilatation-dominated turbulence** (Alam, Federrath & Schumacher 2026) | [`10.5281/zenodo.20561768`](https://doi.org/10.5281/zenodo.20561768) | `cc-by-4.0` | Post-processed PDFs/spectra/scripts (64.4 MiB total); `.h5` files are $\le 0.13$ MiB summary tables plus one 64.00 MiB 2D slice (`div_density_slice.h5`), not 3D grids. |
| **Delayed & Displaced CCSNe** (Wagg 2025) | [`10.5281/zenodo.15273993`](https://doi.org/10.5281/zenodo.15273993) | `cc-by-4.0` | `cogsworth` binary stellar populations & SN positions (37.92 GiB); not 3D hydro cubes. |
| **3D Incompressible MHD snapshot** (2026) | [`10.5281/zenodo.19501098`](https://doi.org/10.5281/zenodo.19501098) | `cc-by-4.0` | Single 24.00 GiB `.h5` file; incompressible (not multiphase compressible ISM); uninspected. |
| **Cloud-Edge Mixing benchmark** (2024) | [`10.5281/zenodo.13813360`](https://doi.org/10.5281/zenodo.13813360) | `cc-by-4.0` | 15.03 GiB `.tar` (`KainzEtAl2024JAMES.tar`); confirmed atmospheric LES / cloud-droplet microphysics (submitted manuscript to *Journal of Atmospheric Sciences*), not astrophysical ISM. |

---

## 4. Test-Downloaded Representative Snapshot & Verified HDF5 Schema

No CC-BY 4.0 3D compressible ISM snapshot under 500 MiB was found on Hugging Face (`polymathic-ai` smallest is 700.0 MiB) or Zenodo. Per local inspection scope only (**do not upload to public HF until redistribution terms are confirmed**), one 127.0 MiB real Athena++ 3D radiative turbulent mixing layer snapshot from CATS was downloaded to `/scratch/tsingh65/cgm_work/data/ism_public/`:

- **File:** `mixing_layer_tshtcool10_Mach03_chi100_128.prim.00070.athdf` (+ `athinput.mixing_layer_tshtcool10_Mach03_chi100_128.sh`, 2,181 B)
- **Source URL:** `https://users.flatironinstitute.org/~bburkhart/data/CATS/athena/data_mixing_layer_tshtcool10_Mach03_chi100_128/mixing_layer_tshtcool10_Mach03_chi100_128.prim.00070.athdf`
- **Size:** `133,163,848` bytes (127.0 MiB)
- **SHA-256:** `ee56f0841a096421689f265fb14ece26c0687371116b3546d29af7ab92508b28`
- **Note on `athinput` vs directory name:** The directory is named `tshtcool10` while `athinput` sets `problem_id = mixing_layer_tmixtcool100_Mach03_chi100_128`, `Lambda_cool = 0.0612372436`, `s_Lambda = 0.7498942093`, `density_contrast = 100.0`, `gamma = 5/3`.

### 4.1 `h5py` Schema Inspection

- **Root attributes:** `Coordinates = b'cartesian'`, `DatasetNames = [b'prim']`, `VariableNames = [b'rho', b'press', b'vel1', b'vel2', b'vel3']`, `RootGridSize = [16, 16, 160]`, `RootGridX1 = [-0.5, 0.5, 1.0]`, `RootGridX2 = [-0.5, 0.5, 1.0]`, `RootGridX3 = [-5.0, 5.0, 1.0]`, `MeshBlockSize = [16, 16, 32]`, `NumMeshBlocks = 810`, `MaxLevel = 3`, `NumCycles = 290086`, `Time = 350.00134`.
- **Total leaf cells:** `810 × 16 × 16 × 32 = 6,635,520` (SMR level distribution: `{0: 2, 1: 8, 2: 32, 3: 768}`; `dx_min = 0.007812`, `dx_max = 0.0625`).
- **Datasets:**
  - `prim`: `(5, 810, 32, 16, 16)` `float32` — indexed `[var, meshblock, k, j, i]`, all finite:
    - `rho`: min `0.93619`, p1 `0.97742`, p50 `0.98323`, p99 `0.99779`, max `132.97`
    - `press`: min `0.54687`, p1 `0.96219`, p50 `0.97208`, p99 `0.99478`, max `1.3987`
    - `vel1`: min `-0.21747`, p50 `0.20410`, max `0.30026`
    - `vel2`: min `-0.11688`, p50 `-2.393e-5`, max `0.25053`
    - `vel3`: min `-0.40063`, p50 `-0.15543`, max `0.044834`
    - `press / rho` ($\propto T$ in code units): min `0.0084125`, p50 `0.98865`, max `1.0026` (**119.2× temperature contrast**).
  - `Levels`: `(810,)` `>i4`; `LogicalLocations`: `(810, 3)` `>i8`.
  - `x1f`, `x2f`: `(810, 17)` `float32`; `x3f`: `(810, 33)` `float32`; cell centers `x1v`, `x2v`: `(810, 16)` `float32`; `x3v`: `(810, 32)` `float32`.

### 4.2 Verified `scripts/hdf5_mmap_bridge.py --inspect` Result

Running HaloSight's existing bridge in inspect mode succeeded in **290 ms**:
- `sim_code: "Athena++"`, `code_type_id: 5`, `format: "athdf"`, `gas_count: 6635520`, `coordinates: "cartesian"`.
- Emitted expected `units_error` requesting an `athena_units.json` sidecar (or `--athena-units FILE`) specifying `length_unit`, `mass_unit`, `time_unit`, and optional `mu`, `gamma`, `iso_sound_speed`, `periodicity`.

---

## 5. Field Mapping to `gas.cgs1` & Next-Wave Ingestion Caveats

| `gas.cgs1` Field | Athena++ `.athdf` Source (CATS TRML) | Notes / Unit Conversion |
| :--- | :--- | :--- |
| `x_kpc`, `y_kpc`, `z_kpc` | `x1v`, `x2v`, `x3v` (per leaf MeshBlock) | Multiply by `length_unit` converted to `kpc` (requires `athena_units.json`). |
| `vx_kms`, `vy_kms`, `vz_kms` | `prim[2]`, `prim[3]`, `prim[4]` (`vel1`, `vel2`, `vel3`) | Multiply by `(length_unit / time_unit)` converted to `km/s`. |
| `nh_cm3` | `prim[0]` (`rho`) | `rho_cgs * X_H / m_p` (`scripts/hdf5_mmap_bridge.py:4851` uses `np.maximum(rho * XH_DEFAULT / PROTON_MASS_G, 1e-12)` with `XH_DEFAULT = 0.76`). |
| `temp_k` | `prim[1] / prim[0]` (`press / rho`) | `mu * m_H * (P_cgs / rho_cgs) / k_B` (independent of `gamma`; `gamma` enters only if converting internal energy to temperature). |
| `hsml_kpc` | `x1f`, `x2f`, `x3f` cell widths | `dx = x1f[:, 1:] - x1f[:, :-1]`, etc.; scaled to `kpc` (note: bridge lines 3784, 4858, 4860 enforce a `1e-3` kpc = `1 pc` floor). |
| `mass_msun` | `prim[0] * dx * dy * dz` | Converted to $M_\odot$. |
| `z_zsun` | Not in file | Default scalar set in bridge (`0.3` solar fallback: `"metallicity"` defaults to `0.3 * Z_SOLAR` mass fraction at line 4779 and divides by `Z_SOLAR` at line 4854). |
| `x_hi` | Not in file | `0.0` (triggers CLOUDY equilibrium ionization in HaloSight). |
| `bx_ug`, `by_ug`, `bz_ug` | Not in file (hydro TRML) | Absent; omit `CGS1_FLAG_BFIELD` (present in MHD CATS/TIGRESS/SILCC/STARFORGE runs). |

### Engineering Caveat for Sub-kpc Boxes

In `scripts/hdf5_mmap_bridge.py` (`amr_cells_from_yt`, lines 4858, 4860, 4908, 4915; and the HDF5 path at lines 3784, 4070, 4075, 4173):
- `view_extent_kpc` applies a `1.0 kpc` lower floor (`max(2.0 * crop_radius_kpc, 1.0)`) only when `crop_radius_kpc is not None` (line 4908; uncropped runs use `box_size_kpc`),
- `rvir_kpc` unconditionally enforces a **`1.0 kpc` lower floor** (`max(min(r_p90, 0.5 * view_extent_kpc), 1.0)`, line 4915), and
- `hsml_kpc` unconditionally enforces a **`1e-3 kpc` (`1 pc`) lower floor** (`np.maximum(..., 1e-3)`, lines 3784, 4858, 4860).

Before ingesting real sub-kpc ISM boxes (e.g., 10–500 pc mixing layers or 1–20 pc GMCs) into `gas.cgs1` and nested viz cubes, the next wave should remove or scale those floors for non-cosmological ISM formats (`SimFormat::AthenaPP`, `SimFormat::GizmoFire` — corresponding to `SimCodeKind::GizmoStarforge` in `crates/cgs-core/src/io/schema.rs:37` — and `SimFormat::YtGeneric`, `crates/cgs-core/src/snapshot.rs:200-218`). Also note `is_periodic_full_box` (`bool(np.all(per)) and not has_radius and bbox is None`, line 4902) is `False` for the TRML domain (`periodic: [true, true, false]`) due to non-periodic $z$ (not its non-cubic `1 × 1 × 10` geometry; `is_cubic_domain` at lines 4897–4906 only gates `periodic_origin_kpc`).

### Recommended Ingestion Gate

Every newly ingested real public ISM suite must follow [`ADDING_A_DATASET.md`](ADDING_A_DATASET.md):
1. Record verified redistribution license/terms in `USEOFDATA.md` Section 7 and add a card under `docs/dataset_cards/`.
2. Add or update the suite entry in `data/dataset_registry.json`.
3. Validate `manifest_v2.json` via `node scripts/_validate_manifest.mjs`, pass `scripts/dataset_conformance.py DATASET_ID --local STAGED`, and upload files first and manifest last.

---

## 6. Verified The Well (`supernova_explosion_64`) Converter & End-to-End `cgs-server` Raycast

An end-to-end prototype conversion and Rust `cgs-server` raycast was verified for one `CC-BY-4.0` volume from `polymathic-ai/supernova_explosion_64` (neither the raw HDF5 nor the derived `gas.cgs1` is committed to git):

- **Converter & Unit Test:** [`scripts/convert_the_well_ism.py`](../scripts/convert_the_well_ism.py) and [`scripts/tests/test_convert_the_well_ism.py`](../scripts/tests/test_convert_the_well_ism.py) (synthetic $4^3$ HDF5 fixture).
- **Verified Input HDF5 (local only):** `data/test/supernova_explosion_Msun_0.1_dim64_file_00.hdf5` (`771,751,936` B, SHA-256 `d0bed320c9384a45f9bd74c5cd02def0f9f29281ff7f90355a2691ca9dfd9f67`, `CC-BY-4.0`; Hirashima et al. 2023 *MNRAS* 526:4054, doi:[`10.1093/mnras/stad2864`](https://doi.org/10.1093/mnras/stad2864), [`arXiv:2302.00026`](https://arxiv.org/abs/2302.00026); Hirashima et al. 2023, [`arXiv:2311.08460`](https://arxiv.org/abs/2311.08460); Ohana et al. 2024, doi:[`10.52202/079017-1430`](https://doi.org/10.52202/079017-1430), [`arXiv:2412.00568`](https://arxiv.org/abs/2412.00568)).
- **Physical Calibration & Output Bundle (`traj=0`, `timestep=29`, $t = 0.10\,\mathrm{Myr}$):**
  - ASURA-FDPS code units $M_u = 10^6\,M_\odot$, $L_u = 60.0\,\mathrm{pc}$ (`box_size_kpc = 0.060`, `rvir_kpc = 0.030`, $\Delta x = 0.9375\,\mathrm{pc} = 0.0009375\,\mathrm{kpc}$), $G=1$ ($\rho_u = 3.1333 \times 10^{-22}\,\mathrm{g\,cm^{-3}}$, $v_u = 8.46652\,\mathrm{km\,s^{-1}}$; cross-checked against HDF5 $P/(\rho T) \approx 1.868 \times 10^{-4}$ for $\mu = 0.616$).
  - Generated `gas.cgs1`: `12,583,160` B (`262,144` cells, cell-centered tiling `[-0.030 + dx/2, +0.030 - dx/2]^3` kpc, CGS1 v4, `code_id = 5` / `SimFormat::AthenaPP` for `SfGasModel::None` and `is_cartesian_grid = true`, `flags = 3072` `VSYS | FILE_BASIS`, SHA-256 `3a6d2f0ea8033e04999fc4f464279f6969b65d520de8acbee00ad04df7ff2502`).
- **Honest Field Provenance & Caveats:** `temp_k` and unit-scaled `velocity` come from native HDF5 fields; `nh_cm3` is derived assuming $X_H = 0.76$; `mass_msun` is $\rho_{\rm sim} \times (M_u / 64^3)$; `hsml_kpc = 0.0009375\,\mathrm{kpc}$ (triggers `volume.rs` exact `dx^3` fallback for $N \ge 60$; low-$N < 60$ uses $(\pi/6)\,\mathrm{hsml}^3$); `z_zsun` broadcasts the scalar `Z = 1.0 Zsun` uniformly; `x_hi = 0.0` delegates H I ionization to CLOUDY (`hi_source = "cloudy_table"`); optional CGS1 blocks (`element_abundances`, $n_e$, $\mathbf{B}$, SFR, dust, stars, BHs) are absent (`abundance_source = "solar_scaled_Z"`); and the $64^3$ ($\sim 0.94\,\mathrm{pc}$) Eulerian resampling smooths sub-parsec shock substructure.
- **Verified End-to-End Rust `cgs-server` Raycast (`POST /api/hosted/raycast`, `prefer_local: true`):** Returned `HTTP 200` with `source = "hosted_option_b"`, `synthetic = false`, `data_provenance = "simulation_cells"`, `hi_source = "cloudy_table"`, `abundance_source = "solar_scaled_Z"`:
  - **Axis sightline** (`p0 = [-0.029, 0, 0]`, `p1 = [0.029, 0, 0]`): `num_cells_intersected = 62`, `total_nh_cm2 = 6.545e+21`, $\log_{10} N(\mathrm{H\,I}) = 21.82$, $\log_{10} N(\mathrm{C\,II}) = 18.00$, $\log_{10} N(\mathrm{Si\,II}) = 17.30$, $\log_{10} N(\mathrm{Mg\,II}) = 17.42$, $\log_{10} N(\mathrm{O\,VI}) = 11.47$, $\log_{10} N(\mathrm{O\,VII}) = 14.00$.
  - **Angular sightline** (`scale = "ISM"`, `impact_b = 0.1`, `azimuth_deg = 25`, `inclination_deg = 60`): `num_cells_intersected = 106`, `total_nh_cm2 = 2.974e+21`, $\log_{10} N(\mathrm{H\,I}) = 21.47$, $\log_{10} N(\mathrm{C\,II}) = 17.72$, $\log_{10} N(\mathrm{C\,IV}) = 11.85$, $\log_{10} N(\mathrm{O\,VI}) = 13.61$, $\log_{10} N(\mathrm{O\,VII}) = 15.30$.
- **Live Public Hugging Face Bundles (`tanmay-starslab/ism-the-well-web-0`, HF commit `afb942b862529af63a0cf6b0a5e632023e45b0b6`, verified 2026-12-20):**
  - **Repository & License:** <https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0> (`CC-BY-4.0`, HaloSight's ten live public `CC-BY-4.0` real 3D ISM & MHD simulation bundles across five distinct families: `polymathic-ai/supernova_explosion_64` (`t=29` at $0.1000\,\mathrm{Myr}$ & `t=58` at $0.2000\,\mathrm{Myr}$), `polymathic-ai/turbulence_gravity_cooling` (`rho4p45_Z1_T100_t49` at $1.0\,t_{\rm ff} = 21.9125\,\mathrm{Myr}$, contrast `rho44p5_Z0p1_T100_t49` at $1.0\,t_{\rm ff} = 6.9294\,\mathrm{Myr}$, & warm/diffuse `rho0p445_Z1_T1000_t49` at $1.0\,t_{\rm ff} = 69.2936\,\mathrm{Myr}$), Wibking & Krumholz (2023) GIZMO MFM + Grackle MHD `wibking_mhd570_solar_circle` (snapshot label `570` / `time_myr = 570.0`, `Header.Time = 0.57` $\approx 557\,\mathrm{Myr}$ / Zenodo `~556 Myr`) and unmagnetized HYDRO control `wibking_hydro1000_solar_circle` (snapshot label `1000` / `time_myr = 1000.0`, `Header.Time = 1.0` $= 977.79\,\mathrm{Myr}$ / Zenodo `~976 Myr`) from Zenodo `10.5281/zenodo.4744917`, CosmicGrain II GADGET-4 live-dust Milky Way analog `cosmicgrain_cg10_z0` ($z = 0$ `CG10_output_029.tar`) from Zenodo `10.5281/zenodo.24602201`, and Dhandha, Faes & Smith (2024) AREPO decaying molecular cloud turbulence hubs `bundle_dhandha_m57_s1000` ($t = 3.8037\,\mathrm{Myr} \approx 0.585\,t_{\rm ff}$, mixed 2:1 turbulence, `sim_M57.zip` / `sim_snapshot_M57_175`) and purely solenoidal companion `bundle_dhandha_s57_s1000` ($t = 4.9797\,\mathrm{Myr}$, `sim_S57.zip` / `sim_snapshot_S57_229`) from Zenodo `10.5281/zenodo.8176097`; registered under `standalone_datasets` in `data/dataset_registry.json`, documented in [`docs/dataset_cards/ism-the-well-web-0.md`](dataset_cards/ism-the-well-web-0.md), wired into [`portals/ism/data/galaxies.json`](../portals/ism/data/galaxies.json) / [`portals/ism/index.html`](../portals/ism/index.html) `real_cell_bundles` discovery metadata without removing the six `ism-atlas-3d` volumes, and resolved in [`crates/cgs-server/src/hosted_raycast.rs`](../crates/cgs-server/src/hosted_raycast.rs) and [`crates/cgs-server/src/maps_hosted.rs`](../crates/cgs-server/src/maps_hosted.rs)).
  - **Verified File List & SHA-256:**
    - `supernova_explosion_64_t29/gas.cgs1`: `12,583,160` B, SHA-256 `aa71a990e8724b12c951d30a06a3f3cfc16d5cee399ddaf42381c760eef2779a` ($64^3 = 262,144$ cells, `traj=0, t=29`, $0.1000\,\mathrm{Myr}$, $60\,\mathrm{pc}$ box, `hsml = dx = 0.0009375 kpc`, `code_id = 5`, `flags = 3072`).
    - `supernova_explosion_64_t29/manifest.json`: `5,061` B, SHA-256 `05827d06a0415f4bd90bbb179553f19bf101e8202c627b6eb311830fdb9c0c13`
    - `supernova_explosion_64_t58/gas.cgs1`: `12,583,160` B, SHA-256 `ee11ac07447ee0d8dcca89e292967224995d33c8b82b8f390ba65d8d46d95fe5` ($64^3 = 262,144$ cells, `traj=0, t=58`, $0.2000\,\mathrm{Myr}$, $60\,\mathrm{pc}$ box, `hsml = dx = 0.0009375 kpc`, `code_id = 5`, `flags = 3072`).
    - `supernova_explosion_64_t58/manifest.json`: `5,062` B, SHA-256 `c2255f251eaed47742fb9597cbc989b614e8d9e33910e1264cd0a465d4a54fed`
    - `turbulence_gravity_cooling_rho4p45_Z1_T100_t49/gas.cgs1`: `12,583,160` B, SHA-256 `ad40da9ae79741a950f0b59599015cf009284cebaafa9a64211d9e45c576d2a8` ($64^3 = 262,144$ cells, `traj=0, t=49`, $t = 1.0\,t_{\rm ff} = 21.9125\,\mathrm{Myr}$, $L = 129.27\,\mathrm{pc}$ / $0.12926608\,\mathrm{kpc}$, $\rho_0 = 4.45\,\mathrm{cm}^{-3}$, $Z = 1.0\,Z_\odot$, $T_0 = 100\,\mathrm{K}$, $M_{\rm gas} = 233,456.13\,M_\odot$, self-gravitating turbulent ISM with cooling/heating, `hsml = dx = 0.00201978 kpc`, `code_id = 5`, `flags = 3072`; upstream `polymathic-ai/turbulence_gravity_cooling` `data/test/turbulence_gravity_cooling_rho0_4.45_Z_1_T0_100.hdf5`, LFS SHA-256 `d03e585524ae67cc5b37df06137c43db8a38385156e32f25154805f43055d20b`).
    - `turbulence_gravity_cooling_rho4p45_Z1_T100_t49/manifest.json`: `5,326` B, SHA-256 `67b3f96ecb79c020b7f524663a816ee4023d0673b3f8d34ef02d079485b48e92`
    - `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49/gas.cgs1`: `12,583,160` B, SHA-256 `a740ebbea4399250f1282e482836134390b0718d5c6c6cb307fcb7e67f9f16f6` ($64^3 = 262,144$ cells, `traj=0, t=49`, $t = 1.0\,t_{\rm ff} = 6.9294\,\mathrm{Myr}$, $L = 60.00\,\mathrm{pc}$ / $0.060000\,\mathrm{kpc}$, $\rho_0 = 44.5\,\mathrm{cm}^{-3}$, $Z = 0.1\,Z_\odot$, $T_0 = 100\,\mathrm{K}$, $M_{\rm gas} = 333,515.40\,M_\odot$, contrast self-gravitating turbulent ISM with weak cooling, `hsml = dx = 0.0009375 kpc`, `code_id = 5`, `flags = 3072`; upstream `polymathic-ai/turbulence_gravity_cooling` `data/test/turbulence_gravity_cooling_rho0_44.5_Z_0.1_T0_100.hdf5`, LFS SHA-256 `d86bb480a0873ec7dbceb69434710b87abf6cfd889ce698648ca529086872951`).
    - `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49/manifest.json`: `5,378` B, SHA-256 `654cde942ce6545a3382320443263792ea5e30b28e0e98b9b10a4886f1c0b1eb`
    - `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49/gas.cgs1`: `12,583,160` B, SHA-256 `c4171260765ff0d4a0c2d5fa2ca6561ac1cc21541b7c4baa7d1227f0a50a0268` ($64^3 = 262,144$ cells, `traj=0, t=49`, $t = 1.0\,t_{\rm ff} = 69.2936\,\mathrm{Myr}$, $L = 278.50\,\mathrm{pc}$ / $0.27849533\,\mathrm{kpc}$, $\rho_0 = 0.445\,\mathrm{cm}^{-3}$, $Z = 1.0\,Z_\odot$, $T_0 = 1000\,\mathrm{K}$, $M_{\rm gas} = 179,993.57\,M_\odot$, warm/diffuse self-gravitating turbulent ISM, `hsml = dx = 0.00435149 kpc`, `code_id = 5`, `flags = 3072`; upstream `polymathic-ai/turbulence_gravity_cooling` `data/test/turbulence_gravity_cooling_rho0_0.445_Z_1_T0_1000.hdf5`, LFS SHA-256 `d5e4106373d2afec39941c4a8e9ac3b4be324fb84aee9bfddd3be666553a70d7`).
    - `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49/manifest.json`: `5,646` B, SHA-256 `049940a254d1b8a33b00897aaa56fbd4f7ce1f88f8f4ba6ca4353dcd7c8835b9`
    - `wibking_mhd570_solar_circle/gas.cgs1`: `13,943,608` B (`13.30 MiB`), SHA-256 `74edd0702394ce782e944b7c7ad7e22545caba1e9bdec7d9317a617f43109e4d` (`217,865` native GIZMO MFM cells from `mhd_snapshot_570.hdf5`, snapshot label `570` / `time_myr = 570.0`, `Header.Time = 0.57` $\approx 557\,\mathrm{Myr}$ / Zenodo `~556 Myr`, non-periodic `4.0 kpc` cube centered at `(8.0, 0.0, 0.0)` kpc, $M_{\rm gas} = 1.9296 \times 10^8\,M_\odot$, `hsml_kpc` median `0.04140` kpc, `code_id = 2` `GizmoFire`, `flags = 3075` = `BFIELD | NE | VSYS | FILE_BASIS`, $|\mathbf{B}|$ median `4.476` $\mu\mathrm{G}$ / max `331.90` $\mu\mathrm{G}$, 6-species Grackle chemistry `x_hi` median `0.9683` & `ne_cm3` median `0.0961 cm^-3`; upstream Zenodo [`10.5281/zenodo.4744917`](https://doi.org/10.5281/zenodo.4744917) `mhd_snapshot_570.hdf5`, `2,294,016,192` B, MD5 `3d1c763b99924fdffac7d4977dfb5c41`, SHA-256 `c44b712638abfd510bdd5be4068d54783896dd85f7e764d8b22a301baedfb5b2`; verified local `cgs-server` raycast `HTTP 200` `rust-loaded` `simulation_cells` `hi_source="snapshot_x_HI"` `abundance_source="solar_scaled_Z"`, `vertical_midplane_pierce` `53` cells / $N_{\rm H} = 9.748 \times 10^{20}\,\mathrm{cm}^{-2}$ / $N_{\rm HI} = 7.527 \times 10^{20}\,\mathrm{cm}^{-2}$ and `midplane_radial` `118` cells / $N_{\rm H} = 1.770 \times 10^{22}\,\mathrm{cm}^{-2}$ / $N_{\rm HI} = 1.698 \times 10^{22}\,\mathrm{cm}^{-2}$).
    - `wibking_mhd570_solar_circle/manifest.json`: `6,983` B, SHA-256 `9c0a810ce3dd5acb1f6ea8bf9a3e215b3d1c47e103c5e9024b924e0b9950cda3`
    - `wibking_hydro1000_solar_circle/gas.cgs1`: `7,743,724` B (`7.385 MiB`), SHA-256 `b06d62124ce9b46c2d4f1e569b93a7a7d3c8f0621fcab33bb44a41bfb4b31333` (unmagnetized HYDRO control paired with `wibking_mhd570_solar_circle`: `148,913` native GIZMO MFM cells from `hydro_snapshot_1000.hdf5`, snapshot label `1000` / `time_myr = 1000.0`, `Header.Time = 1.0` $= 977.79\,\mathrm{Myr}$ / Zenodo `~976 Myr`, non-periodic `4.0 kpc` cube centered at `(8.0, 0.0, 0.0)` kpc, $M_{\rm gas} = 1.3481 \times 10^8\,M_\odot$, `hsml_kpc` median `0.04524` kpc, `code_id = 2` `GizmoFire`, `flags = 3074` = `NE | VSYS | FILE_BASIS` with **no `B`-field block**, 6-species Grackle chemistry `x_hi` median `0.9643` & `ne_cm3` median `0.0854 cm^-3`; upstream Zenodo [`10.5281/zenodo.4744917`](https://doi.org/10.5281/zenodo.4744917) `hydro_snapshot_1000.hdf5`, `2,230,686,832` B, MD5 `6a9a800642e647a36f98fb8e58d5031c`, SHA-256 `83f6fd2b350c4a68231c3f92623f04363b839bb5f4a887672f422786923f932b`; verified local `cgs-server` raycast `HTTP 200` `rust-loaded` `simulation_cells` `hi_source="snapshot_x_HI"` `abundance_source="solar_scaled_Z"`, `vertical_midplane_pierce` `67` cells / $N_{\rm H} = 2.368 \times 10^{21}\,\mathrm{cm}^{-2}$ / $N_{\rm HI} = 2.097 \times 10^{21}\,\mathrm{cm}^{-2}$ and `midplane_radial` `72` cells / $N_{\rm H} = 2.431 \times 10^{21}\,\mathrm{cm}^{-2}$ / $N_{\rm HI} = 2.117 \times 10^{21}\,\mathrm{cm}^{-2}$).
    - `wibking_hydro1000_solar_circle/manifest.json`: `6,880` B, SHA-256 `841ee8c421a2b00a33bba19d709a67d3820aec2b8101cc3936b68385f3ce4e6d`
    - `cosmicgrain_cg10_z0/gas.cgs1`: `223,712` B (`218.47 KiB`), SHA-256 `ca5b62fd4bcf5d28417876009c72c694916b21c51387e301f18bc449bd17fc3f` (`2,660` native GADGET-4 SPH cells from `CG10_output_029.tar`, $z = 0$ `snapdir_029`, `40.0 kpc` face-on cube centered on `CG10` halo 441, $M_{\rm gas} = 7.536 \times 10^9\,M_\odot$, SFR `2.885 Msun/yr`, `hsml_kpc` median `1.772` kpc, `code_id = 1` `SimFormat::Gadget4` SH03 eEOS, `flags = 3654` = `NE | SFR | ELEMENT_ABUNDANCES | COSMOLOGY | VSYS | FILE_BASIS`, tracked 7-element gas-phase abundances `C,N,O,Ne,Mg,Si,Fe` with `abundance_source="tracked_element_fractions"`, `x_hi = 0.0` `hi_source="cloudy_table"`, discrete `PartType6` live dust `43,258` superparticles / `9.2610e+06 Msun` omitted from `CGS1_FLAG_DUST`; upstream Zenodo [`10.5281/zenodo.24602201`](https://doi.org/10.5281/zenodo.24602201) `CG10_output_029.tar`, `340,029,440` B, MD5 `59d5ead7d49b58b0811c5f493e806555`, SHA-256 `bab72fc6c83f68477757bef357abee661a703748f3d28bc7e72b267e33a5040e`; verified local `cgs-server` raycast `HTTP 200` `rust-loaded` `simulation_cells` `hi_source="cloudy_table"` `abundance_source="tracked_element_fractions"`, `faceon_disc_pierce` `25` cells / $N_{\rm H} = 1.732 \times 10^{22}\,\mathrm{cm}^{-2}$ / $N_{\rm HI} = 1.667 \times 10^{22}\,\mathrm{cm}^{-2}$ and `edgeon_midplane_radial` `33` cells / $N_{\rm H} = 3.757 \times 10^{22}\,\mathrm{cm}^{-2}$ / $N_{\rm HI} = 3.622 \times 10^{22}\,\mathrm{cm}^{-2}$).
    - `cosmicgrain_cg10_z0/manifest.json`: `12,614` B, SHA-256 `88b0678ac1e902d690860ce86537a8d3e176e68f745a03cbda0cd452c79100bf`
    - `bundle_dhandha_m57_s1000/gas.cgs1`: `14,493,532` B (`13.822 MiB`), SHA-256 `42a7e3d0a8530de12d45d1563246dcab20a8396dea902b2f638269e7abc498fd` (`278,717` native moving-mesh AREPO Voronoi cells from `sim_M57.zip` / `sim_snapshot_M57_175`, $t = 3.8037\,\mathrm{Myr} \approx 0.585\,t_{\rm ff}$, non-periodic `2.0 pc` / `0.002 kpc` cube centered on the 516-sink center of mass at `(30.2530, 27.3250, 30.4036) pc`, $M_{\rm gas} = 680.40\,M_\odot$, `hsml_kpc` median `8.907e-6` kpc, `code_id = 11` `SimFormat::YtGeneric`, `flags = 3074` = `NE | VSYS | FILE_BASIS`, 5-species `SGChem` chemistry `x_hi` median `8.21e-3` & `ne_cm3` median `0.1311 cm^-3`, uniform gas-phase `Z = 0.3785 Z_sun` `solar_scaled_Z`, unmagnetized, `516` `PartType5` sinks omitted; upstream Zenodo [`10.5281/zenodo.8176097`](https://doi.org/10.5281/zenodo.8176097) `sim_M57.zip`, `1,641,710,308` B, MD5 `41084edf62edd0f3e6af1ee745a54803`, SHA-256 `39a87ec2f467312557482e70f233197a20bfacb8b42726c705f44a5b720403b6`; verified local `cgs-server` raycast `HTTP 200` `rust-loaded` `simulation_cells` `hi_source="snapshot_x_HI"` `abundance_source="solar_scaled_Z"`, `central_z_pierce_2pc` `158` cells / $N_{\rm H} = 1.733 \times 10^{23}\,\mathrm{cm}^{-2}$ / $N_{\rm HI} = 1.525 \times 10^{21}\,\mathrm{cm}^{-2}$ and `central_x_pierce_2pc` `89` cells / $N_{\rm H} = 3.654 \times 10^{22}\,\mathrm{cm}^{-2}$ / $N_{\rm HI} = 3.959 \times 10^{21}\,\mathrm{cm}^{-2}$).
    - `bundle_dhandha_m57_s1000/manifest.json`: `12,779` B, SHA-256 `30dfcf297588fbeeac1541d5fd3c980e9943e84fc3791c7b9949b99ed109cb73`
    - `bundle_dhandha_s57_s1000/gas.cgs1`: `16,436,928` B (`15.675 MiB`), SHA-256 `ab42595bafc6bada77017ef76a8346fc4f0dc1eea67b2313ac30c588a27ac7b5` (purely solenoidal companion to `bundle_dhandha_m57_s1000`: `316,090` native moving-mesh AREPO Voronoi cells from `sim_S57.zip` / `sim_snapshot_S57_229`, $t = 4.9797\,\mathrm{Myr}$, $M_{\rm sink} = 1,013.24\,M_\odot$, non-periodic `2.0 pc` / `0.002 kpc` cube centered on the 952-sink center of mass at `(28.8307, 29.7617, 31.6349) pc`, $M_{\rm gas} = 615.78\,M_\odot$, `hsml_kpc` median `8.546e-6` kpc, `code_id = 11` `SimFormat::YtGeneric`, `flags = 3074` = `NE | VSYS | FILE_BASIS`, 5-species `SGChem` chemistry `x_hi` median `0.01520` & `ne_cm3` median `0.1869 cm^-3`, uniform gas-phase `Z = 0.3785 Z_sun` `solar_scaled_Z`, unmagnetized, `952` `PartType5` sinks omitted; upstream Zenodo [`10.5281/zenodo.8176097`](https://doi.org/10.5281/zenodo.8176097) `sim_S57.zip`, `1,671,621,527` B, MD5 `79000bd59c905d78f1007e0cda7c2587`, SHA-256 `2b068737641b4ea41aef85e548bb1b515ead1f9e7027ca33df0076411fee776c`).
    - `bundle_dhandha_s57_s1000/manifest.json`: `13,045` B, SHA-256 `7df32ce38be9ef47e45e9bd2e4e4e57c79154f3305c1b5d42a1e753a2789b857`
    - `bundle_dhandha_s57_s1000/viz/manifest_v2.json`: `18,540` B, SHA-256 `c13100f17f318d258ab266a2a652a3572d243c90b6e0fb2833c2c5be4ff523f8` (`128^3` `L0` and `L1` `.u8.gz` cubes for `nH`, `T`, `vx`, `vy`, `vz`)
    - `README.md`: `45,490` B, SHA-256 `51f6f81706d2db92b5dc9fed7562cef156c36b086d45fd2e3b2c6835842a0163`
    - `.gitattributes`: `3,283` B, SHA-256 `ed37c3348144ebc4225bf2e267a297a5ff405c136d4485384cf95bc4ca3e323d`
    - Note: all five live HF `gas.cgs1` Well uploads (`aa71a990...` for `t=29`, `ee11ac07...` for `t=58`, `ad40da9a...` for `turbulence_gravity_cooling_rho4p45_Z1_T100_t49`, `a740ebbe...` for `turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49`, and `c4171260...` for `turbulence_gravity_cooling_rho0p445_Z1_T1000_t49`) use `dimensions/{x,y,z} * half_kpc` coordinate scaling as recorded in their `manifest.json`, whereas post-upload commit `70084d49` updated `scripts/convert_the_well_ism.py` to cell-centered `dx^3` voxel tiling (`3a6d2f0e...` above). Meanwhile, `wibking_mhd570_solar_circle` (`flags=3075`) and `wibking_hydro1000_solar_circle` (`flags=3074`, no `B`-field block) write native unstructured GIZMO MFM coordinates shifted to `[-2.0, +2.0]^3` kpc around `(8, 0, 0)` kpc with mass-weighted bulk rotation subtracted (differential shear preserved), 6-species Grackle chemistry replacing Gadget placeholder `ElectronAbundance=1.0` / `NeutralHydrogenAbundance=GrackleHI`, `Z / 0.0127` (`Z_SOLAR_WIERSMA09`, simulation $Z=0.02$ floor $\to 1.5748\,Z_\odot$), and snapshot-label `time_myr` (`570.0` / `1000.0`, whereas GIZMO `Header.Time = 0.57` / `1.0` with `UnitLength=1 kpc, UnitVelocity=1 km/s` is `~557 Myr` / `977.79 Myr`, cited as `~556 Myr` / `~976 Myr` in Zenodo prose); `cosmicgrain_cg10_z0` writes `2,660` native GADGET-4 SPH cells in a `40.0 kpc` face-on cube (`code_id=1` SH03 eEOS, `flags=3654`) with genuine 7-element gas-phase fractions (`tracked_element_fractions`), `x_hi=0` (`cloudy_table`), and discrete `PartType6` live dust omitted from `PartType0`; and `bundle_dhandha_m57_s1000` (`278,717` cells) and `bundle_dhandha_s57_s1000` (`316,090` cells) write native moving-mesh AREPO Voronoi cells in `2.0 pc` (`0.002 kpc`) sink-cluster hub cubes (`code_id=11` `YtGeneric`, `flags=3074`, unmagnetized) with 5-species `SGChem` `x_hi` (`snapshot_x_HI`) and `ne_cm3`, uniform `Z = 0.3785 Z_sun` (`solar_scaled_Z`), and `PartType5` sinks omitted (`516` in `M57`, `952` in `S57`).
  - **Attribution:** Hirashima et al. (2023), *MNRAS* 526(3):4054–4066 (`doi:10.1093/mnras/stad2864`, `arXiv:2302.00026`); Hirashima et al. (2023), `arXiv:2311.08460`; Ohana et al. (2024), `doi:10.52202/079017-1430` (`arXiv:2412.00568`); Wibking & Krumholz (2023), *MNRAS* 521(4), 5972–5990 (`doi:10.1093/mnras/stac2648`, `arXiv:2105.04136`, Zenodo [`10.5281/zenodo.4744917`](https://doi.org/10.5281/zenodo.4744917)); Huscher, Saydjari & Finlator (2026), CosmicGrain II `CG10` (Zenodo [`10.5281/zenodo.24602201`](https://doi.org/10.5281/zenodo.24602201), concept [`10.5281/zenodo.24602200`](https://doi.org/10.5281/zenodo.24602200), code [`10.5281/zenodo.24600005`](https://doi.org/10.5281/zenodo.24600005)); Dhandha, Faes & Smith (2024), *MNRAS* 529(4), 4699–4718 (`doi:10.1093/mnras/stae862`, `arXiv:2307.12428`, Zenodo [`10.5281/zenodo.8176097`](https://doi.org/10.5281/zenodo.8176097), concept [`10.5281/zenodo.7946648`](https://doi.org/10.5281/zenodo.7946648)).
- **Integration status (2026-12-21):** `ism-the-well-web-0` is in `ui/src/data/catalog_901.json` and in the `datasets` table of `data/dataset_registry.json` (owner decision), with gzip-only viz cubes and `manifest_v2.json` per object. Still open: the five Well bundles carry `SimFormat::AthenaPP` (`5`) in their CGS1 header as a uniform-Cartesian-grid reader tag. It does not name the simulation code (the picker shows ASURA-FDPS), and a dedicated `SimFormat` variant in [`crates/cgs-core/src/snapshot.rs`](../crates/cgs-core/src/snapshot.rs) would need new bundle files, so it is left as a follow-up.
