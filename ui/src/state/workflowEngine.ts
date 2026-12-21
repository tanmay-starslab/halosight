import type { ScaleId } from '../types';

export const WORKFLOW_STORAGE_KEY = 'cgs.activeWorkflow';

export type WorkflowCategoryId =
  | 'all'
  | 'cgm-galaxies'
  | 'stars-planets'
  | 'compact-high-energy'
  | 'cosmology-scale';

export const SUPPORTED_WORKFLOW_ACTION_IDS = [
  'spectra',
  'blindFinder',
  'bayesianLab',
  'voInterop',
  'universalImporter',
  'adaptiveLod',
  'perfProfiler',
  'dmHaloLab',
  'substructureLab',
  'chemEvo',
  'igmEor',
  'lyaMcrt',
  'frbTomography',
  'xrismSz',
  'agnSmbh',
  'gwSmbh',
  'starforgeGmc',
  'mhdTopology',
  'outflowsLab',
  'protoDisk',
  'exoplanetSpec',
  'projectBundle',
  'neutronStar',
  'transients',
  'xrayBinary',
  'cmbSpectra',
  'reionization',
  'lssBao',
  'cosmoEvo',
  'galacticDynamics',
  'stellarEvo',
  'scaleLadder',
] as const;

export type WorkflowActionId = (typeof SUPPORTED_WORKFLOW_ACTION_IDS)[number];

export interface WorkflowCategoryDef {
  id: WorkflowCategoryId;
  label: string;
}

export interface WorkflowStepDef {
  id: string;
  title: string;
  shortLabel: string;
  actionId: WorkflowActionId;
  labBadge: string;
  description: string;
  expectedOutput: string;
  pythonSnippet: string;
}

export interface ScienceWorkflowDef {
  id: string;
  title: string;
  category: Exclude<WorkflowCategoryId, 'all'>;
  categoryLabel: string;
  scientificGoal: string;
  estimatedMinutes: number;
  targetScale: ScaleId;
  sharedContextSummary: string;
  citations: readonly string[];
  keywords: string;
  steps: readonly WorkflowStepDef[];
}

export interface WorkflowContextSnapshot {
  objectId: string;
  objectName: string;
  scale: ScaleId;
  suite: string;
  redshift: number;
  bKpc: number;
  activeField: string;
  apiBase?: string;
}

export interface ActiveWorkflowState {
  activeWorkflowId: string | null;
  currentStepIndex: number;
  completedStepsByWorkflow: Record<string, string[]>;
  updatedAt: number;
}

export const WORKFLOW_CATEGORIES: readonly WorkflowCategoryDef[] = [
  { id: 'all', label: 'All' },
  { id: 'cgm-galaxies', label: 'CGM & Galaxies' },
  { id: 'stars-planets', label: 'Stars & Planets' },
  { id: 'compact-high-energy', label: 'Compact & High-Energy' },
  { id: 'cosmology-scale', label: 'Cosmology & Scale' },
];

export const SCIENCE_WORKFLOWS: readonly ScienceWorkflowDef[] = [
  {
    id: 'cgm-absorber-paper',
    title: 'CGM Quasar Sightline to Paper',
    category: 'cgm-galaxies',
    categoryLabel: 'CGM & Galaxies',
    scientificGoal:
      'Cast a 3D quasar sightline through a galaxy halo, blindly identify absorption multiplets, infer CLOUDY photoionization posteriors, and export IVOA VOTable + Auto-BibTeX.',
    estimatedMinutes: 8,
    targetScale: 'CGM',
    sharedContextSummary: 'Active galaxy, redshift z, sightline impact parameter b [kpc], and 16-ion Voigt spectrum',
    citations: ['Tumlinson et al. 2017 (ARAA)', 'Werk et al. 2014 (COS-Halos)', 'Ferland et al. 2017 (CLOUDY)'],
    keywords: 'cgm quasar sightline spectrum blind finder voigt bic bayesian cloudy mcmc votable samp bibtex paper',
    steps: [
      {
        id: 'cast-spectra',
        title: 'Sightline Spectrum',
        shortLabel: 'Spectra',
        actionId: 'spectra',
        labBadge: 'Sightline 16-Ion',
        description:
          'Cast a 3D sightline ray across the active halo and inspect synthetic 16-ion UV/EUV/X-ray Voigt profiles.',
        expectedOutput: 'Normalized multi-ion absorption profiles and column densities log N',
        pythonSnippet: `ray = client.cast_ray(object_id=OBJECT_ID, origin_kpc=[-200.0, IMPACT_KPC, 0.0], direction=[1.0, 0.0, 0.0], length_kpc=400.0, redshift=REDSHIFT, resolving_power=18000, snr=25)\nprint("Step 1 [Sightline Spectrum]:", len(ray.get("spectra", [])), "ions synthesized")`,
      },
      {
        id: 'blind-finder',
        title: 'Blind Absorption Finder',
        shortLabel: 'Blind Finder',
        actionId: 'blindFinder',
        labBadge: 'VPFIT / BIC',
        description:
          'Run sigma-clipped continuum fitting, matched-filter line search, doublet redshift ranking, and BIC Voigt deblending.',
        expectedOutput: 'Detected absorber list (z_abs, log N, b_D, BIC delta)',
        pythonSnippet: `blind = api_post("/api/spectra/blind-find", {"preset": "cos_ovi_civ", "auto_deblend_top": True})\nprint("Step 2 [Blind Finder]:", len(blind.get("systems", [])), "systems,", len((blind.get("top_deblend") or {}).get("components", [])), "Voigt components recovered")`,
      },
      {
        id: 'bayesian-cloudy',
        title: 'Bayesian CLOUDY MCMC',
        shortLabel: 'MCMC Fit',
        actionId: 'bayesianLab',
        labBadge: 'CLOUDY c17.03',
        description:
          'Sample CLOUDY c17.03 / c23.01 photoionization posteriors for [Z/H], log nₕ, and UVB slope with upper/lower limits.',
        expectedOutput: 'Corner posterior quantiles for [Z/H], log nₕ, and Bayes factor',
        pythonSnippet: `mcmc = api_post("/api/bayesian/infer", {"observations": [{"ion": "HI", "log_n": 15.2, "sigma": 0.15}, {"ion": "CIV", "log_n": 13.8, "sigma": 0.12}, {"ion": "OVI", "log_n": 14.3, "sigma": 0.10}], "redshift": REDSHIFT, "n_walkers": 32, "n_steps": 400})\nlog_z = next((p.get("median") for p in mcmc.get("parameters", []) if p.get("key") == "log_z"), None)\nprint("Step 3 [CLOUDY MCMC]: [Z/H] =", log_z)`,
      },
      {
        id: 'vo-bibtex',
        title: 'IVOA VOTable & Auto-BibTeX',
        shortLabel: 'VOTable',
        actionId: 'voInterop',
        labBadge: 'IVOA / BibTeX',
        description:
          'Export UCD1+ VOTable 1.4 XML, broadcast over SAMP to TOPCAT/Aladin, and copy session-grounded AAS Methods BibTeX.',
        expectedOutput: 'VOTable 1.4 XML, .cgs.json bundle, and verified ADS BibTeX entries',
        pythonSnippet: `vo = api_post("/api/vo/votable", {"object_id": OBJECT_ID, "response_format": "json"})\nprint("Step 4 [IVOA & BibTeX]: exported", len(vo.get("xml", "")), "bytes")`,
      },
    ],
  },
  {
    id: 'sim-onboarding-lod',
    title: 'Multi-Code Simulation Onboarding & LOD',
    category: 'cgm-galaxies',
    categoryLabel: 'CGM & Galaxies',
    scientificGoal:
      'Auto-detect cosmological simulation schemas and unit systems, construct a simulation-driven Sparse Voxel Octree (SVO), and profile BVH ray-casting and memory overhead.',
    estimatedMinutes: 6,
    targetScale: 'CGM',
    sharedContextSummary: 'Imported snapshot schema, comoving/physical unit mapping, SVO brick atlas, and Rayon telemetry',
    citations: ['Schaller et al. 2024 (SWIFT)', 'Springel et al. 2021 (Gadget-4)', 'Nelson et al. 2019 (TNG50)'],
    keywords: 'simulation importer swift gadget4 arepo ramses enzo tipsy adaptive lod svo octree brick profiler memory bvh',
    steps: [
      {
        id: 'universal-importer',
        title: 'Import Simulation from Other Codes',
        shortLabel: 'Sim Importer',
        actionId: 'universalImporter',
        labBadge: 'Schema Mapper',
        description:
          'Inspect SWIFT, Gadget-4, AREPO, RAMSES, Enzo, ChaNGa, or Astropy ECSV snapshots with automatic unit validation.',
        expectedOutput: 'Validated particle/cell schema and physical unit conversion table',
        pythonSnippet: `schema = api_get("/api/import/formats")\nprint("Step 1 [Universal Importer]: supported formats =", len(schema.get("supported_formats", [])))`,
      },
      {
        id: 'adaptive-lod',
        title: 'Adaptive Spatial LOD SVO',
        shortLabel: 'Adaptive SVO',
        actionId: 'adaptiveLod',
        labBadge: '18^3 Bricks',
        description:
          'Build a simulation-driven Sparse Voxel Octree with 18^3 ghost-apron bricks, empty-space skipping, and off-center hotspot refinement.',
        expectedOutput: 'SVO level histogram, VRAM savings factor, and refined off-center bricks',
        pythonSnippet: `svo = api_post("/api/volume/svo-manifest", {"max_depth": 4, "brick_size": 16, "slice_res": 64})\nprint("Step 2 [Adaptive SVO]: active bricks =", svo.get("non_empty_leaf_nodes"))`,
      },
      {
        id: 'perf-profiler',
        title: 'Performance & Memory Profiler',
        shortLabel: 'Perf Profiler',
        actionId: 'perfProfiler',
        labBadge: 'Rayon / BVH',
        description:
          'Benchmark Morton BVH ray-cast p50/p95 latency, RSS footprint, cache hit rates, and streaming HDF5 chunk stride.',
        expectedOutput: 'Latency waterfall, RSS budget check, and optimal HDF5 streaming plan',
        pythonSnippet: `perf = api_get("/api/perf/telemetry")\nprint("Step 3 [Perf Profiler]: tracked requests =", perf.get("total_tracked_requests"))`,
      },
    ],
  },
  {
    id: 'dm-dynamics-chemevo',
    title: 'Galaxy Dynamics, Dark Matter & Metal Budget',
    category: 'cgm-galaxies',
    categoryLabel: 'CGM & Galaxies',
    scientificGoal:
      'Decompose galaxy rotation curves and the SPARC Radial Acceleration Relation, test satellite-plane anisotropy & Too-Big-to-Fail, and close the CGM missing-metals budget.',
    estimatedMinutes: 10,
    targetScale: 'CGM',
    sharedContextSummary: 'Halo virial mass M₂₀₀c, stellar mass M★, circular velocity profile, and baryon/metal inventory',
    citations: ['Lelli et al. 2016 (SPARC)', 'Boylan-Kolchin et al. 2011 (TBTF)', 'Peeples et al. 2014 (CGM Metals)'],
    keywords: 'dark matter halo nfw einasto burkert sparc rar rotation curve substructure satellites shmf tbtf plane chemical evolution metal budget peeples',
    steps: [
      {
        id: 'dm-halo-rar',
        title: 'Dark Matter Halo & SPARC RAR',
        shortLabel: 'DM Halo & RAR',
        actionId: 'dmHaloLab',
        labBadge: 'SPARC / NFW',
        description:
          'Fit NFW, Einasto, Read+16 Core-NFW, and Burkert profiles against rotation curves and check the Radial Acceleration Relation.',
        expectedOutput: 'Best-fit halo concentration c_200, inner slope alpha_in, and RAR residual',
        pythonSnippet: `dm = api_post("/api/dm-halos/analyze", {"source": "fire2_cored_dwarf"})\nprint("Step 1 [DM Halo & SPARC RAR]: best =", dm.get("best_model_id"), "delta_BIC =", dm.get("best_delta_bic_vs_nfw"))`,
      },
      {
        id: 'substructure-planes',
        title: 'Substructure & 3D Satellite Planes',
        shortLabel: 'Satellite Planes',
        actionId: 'substructureLab',
        labBadge: 'SHMF / TBTF',
        description:
          'Measure the subhalo mass function (SHMF), Too-Big-to-Fail V_max kinematics, and Monte Carlo 3D satellite-plane flattening p-value.',
        expectedOutput: 'SHMF slope, TBTF satellite count, and inertia-tensor c/a p-value',
        pythonSnippet: `sub = api_post("/api/substructure/analyze", {"n_mc": 500})\nprint("Step 2 [Substructure Lab]: plane c/a =", sub.get("planes", {}).get("c_over_a"))`,
      },
      {
        id: 'chem-evo-budget',
        title: 'Chemical Evolution & Metal Budget',
        shortLabel: 'Metal Budget',
        actionId: 'chemEvo',
        labBadge: 'APOGEE / CGM',
        description:
          'Evolve CCSN, SN Ia, and AGB yields along [alpha/Fe] vs [Fe/H] and account for disk, ISM, and CGM missing metals.',
        expectedOutput: 'Yield tracks, [alpha/Fe] knee location, and Peeples+14 CGM metal fraction',
        pythonSnippet: `chem = api_post("/api/chem/evolve", {"sfe_gyr_inv": 0.4})\nprint("Step 3 [Chemical Evolution]: CGM metal fraction =", chem.get("metal_budget", {}).get("frac_cgm_total"))`,
      },
    ],
  },
  {
    id: 'highz-igm-eor-frb',
    title: 'High-z IGM, Reionization & Missing Baryons',
    category: 'cosmology-scale',
    categoryLabel: 'Cosmology & Scale',
    scientificGoal:
      'Link high-z Lyα forest P₁D(k) and 21 cm EoR bubbles with resonant Lyα MCRT radiative transfer and FRB Macquart dispersion tomography.',
    estimatedMinutes: 9,
    targetScale: 'IGM',
    sharedContextSummary: 'Cosmological redshift z, neutral hydrogen fraction x_HI, UVB thermal state, and cosmic baryon budget',
    citations: ['Ravoux et al. 2023 (DESI Lyα P1D)', 'Michel-Dansac et al. 2020 (RASCAS)', 'Macquart et al. 2020 (Nature)'],
    keywords: 'highz high-z igm lyman alpha lya p1d 21cm eor reionization mcrt rascas lyc escape frb macquart dm missing baryons flimflam',
    steps: [
      {
        id: 'igm-eor',
        title: 'High-z IGM Lyα P₁D & 21 cm EoR',
        shortLabel: 'IGM P₁D & 21 cm',
        actionId: 'igmEor',
        labBadge: 'DESI / HERA',
        description:
          'Compare Lyα forest 1D power spectrum P₁D(k) to DESI/eBOSS and inspect 21 cm EoR foreground wedge & ionized bubbles.',
        expectedOutput: 'IGM thermal state (T_0, gamma), tau_eff(z), and 21 cm power spectrum',
        pythonSnippet: `igm = api_post("/api/igm/lya-p1d", {"redshift": max(2.4, REDSHIFT)})\nprint("Step 1 [IGM & 21 cm EoR]: tau_eff =", igm.get("tau_eff"))`,
      },
      {
        id: 'lya-mcrt',
        title: 'Lyα Resonant-Line MCRT',
        shortLabel: 'Lyα MCRT',
        actionId: 'lyaMcrt',
        labBadge: 'RASCAS / MUSE',
        description:
          'Run Monte Carlo Lyα resonant scattering for double-peak separation, blue/red peak ratio, and LyC escape fraction.',
        expectedOutput: 'Emergent Lyα spectrum, Δv(peak), and predicted f(esc)(LyC)',
        pythonSnippet: `lya = api_post("/api/lya-mcrt/run-shell", {"log_nhi": 19.2, "v_exp_kms": 120.0})\nprint("Step 2 [Lya MCRT]: delta_v_peak =", lya.get("delta_v_peak_kms"), "km/s")`,
      },
      {
        id: 'frb-tomography',
        title: 'FRB Macquart Tomography',
        shortLabel: 'FRB Macquart',
        actionId: 'frbTomography',
        labBadge: 'FLIMFLAM / DM',
        description:
          'Decompose DM_cosmic(z) and CGM DM_halo(ρ/R₂₀₀) to constrain f_IGM and f_CGM missing-baryon posteriors.',
        expectedOutput: 'Macquart DM-z relation, halo DM excess, and (f_IGM, f_CGM) posterior',
        pythonSnippet: `frb = api_post("/api/frb/macquart", {"pdf_z": max(0.3, REDSHIFT)})\nprint("Step 3 [FRB Tomography]: DM_cosmic(z=1) =", frb.get("dm_cosmic_z1"), "pc cm^-3")`,
      },
    ],
  },
  {
    id: 'cluster-agn-gw',
    title: 'Cluster ICM, AGN Feedback & GW Mergers',
    category: 'compact-high-energy',
    categoryLabel: 'Compact & High-Energy',
    scientificGoal:
      'Connect XRISM Resolve Fe-K cluster turbulence and SZ hydrostatic bias to central AGN accretion/reverberation physics and LISA/PTA gravitational-wave SMBH mergers.',
    estimatedMinutes: 10,
    targetScale: 'ICM',
    sharedContextSummary: 'Cluster M₅₀₀c/T(X), non-thermal pressure support, central SMBH mass M(BH), and merger redshift',
    citations: ['Hitomi Collaboration 2016 (Nature)', 'Shakura & Sunyaev 1973', 'Agazie et al. 2023 (NANOGrav 15-yr)'],
    keywords: 'cluster icm xrism fe-k sz compton hydrostatic bias agn accretion disk reverberation smbh gw gravitational wave lisa nanograv pta binary merger',
    steps: [
      {
        id: 'xrism-sz',
        title: 'XRISM Fe-K & SZ Lab',
        shortLabel: 'XRISM Fe-K & SZ',
        actionId: 'xrismSz',
        labBadge: 'XRISM / Planck',
        description:
          'Synthesize 5 eV XRISM Resolve Fe XXV/XXVI triplets, tSZ/kSZ Compton-y maps, and radial hydrostatic mass bias 1 - b(r).',
        expectedOutput: 'Turbulent velocity σᵥ, Compton-y profile, and 1 − b(r) curve',
        pythonSnippet: `icm = api_post("/api/xrism/spectrum", {})\nprint("Step 1 [XRISM Fe-K & SZ]: sigma_v =", icm.get("recovered_sigma_turb_kms"), "km/s")`,
      },
      {
        id: 'agn-smbh',
        title: 'AGN Disk & Reverberation',
        shortLabel: 'AGN & BLR Lag',
        actionId: 'agnSmbh',
        labBadge: 'SMBH / Bondi',
        description:
          'Model Shakura-Sunyaev + clumpy torus SEDs, DRW/ICCF broad-line reverberation lags, and Bondi jet quenching.',
        expectedOutput: 'AGN bolometric SED, BLR lag τ(cent), and M(BH) scaling position',
        pythonSnippet: `agn = api_post("/api/agn/reverberation", {"log_m_bh": 9.1})\nprint("Step 2 [AGN Reverberation]: tau_BLR =", agn.get("tau_cent_days"), "days")`,
      },
      {
        id: 'gw-smbh',
        title: 'GW SMBH Binary Merger',
        shortLabel: 'GW SMBH Merger',
        actionId: 'gwSmbh',
        labBadge: 'LISA / PTA',
        description:
          'Compute PhenomA characteristic strain h_c(f) against LISA & NANOGrav 15-yr PTA, Final-Parsec hardening, and recoil kick.',
        expectedOutput: 'GW strain SNR, coalescence timescale, and host CGM recoil offset',
        pythonSnippet: `gw = api_post("/api/gw/analyze", {"log10_m1_msun": 9.2, "mass_ratio_q": 0.35, "redshift": max(0.15, REDSHIFT)})\nprint("Step 3 [GW SMBH Merger]: SNR =", gw.get("snr_lisa"))`,
      },
    ],
  },
  {
    id: 'gmc-mhd-outflows',
    title: 'Sub-pc Star Formation, ISM Magnetism & Winds',
    category: 'stars-planets',
    categoryLabel: 'Stars & Planets',
    scientificGoal:
      'Bridge sub-pc STARFORGE protostellar feedback inside giant molecular clouds to 3D MHD magnetic drapery & Faraday RM synthesis and galactic-scale multiphase outflows.',
    estimatedMinutes: 8,
    targetScale: 'ISM',
    sharedContextSummary: 'ISM density/turbulence state, magnetic field topology B, star formation efficiency, and outflow loading',
    citations: ['Grudić et al. 2021 (STARFORGE)', 'Cabral & Leedom 1993 (LIC)', 'Kim et al. 2020 (SMAUG Outflows)'],
    keywords: 'starforge gmc sub-pc star formation protostar imf mhd fast-lic lic magnetic drapery faraday rm outflows winds loading p-cygni',
    steps: [
      {
        id: 'starforge-gmc',
        title: 'STARFORGE GMC Lab',
        shortLabel: 'STARFORGE GMC',
        actionId: 'starforgeGmc',
        labBadge: 'Sub-pc / IMF',
        description:
          'Inspect PartType5 protostars, bipolar jets, Chabrier/Kroupa IMF, column density N-PDF, and virial parameter alpha_vir.',
        expectedOutput: 'Protostellar IMF slope, SFE(t), and magnetized cloud virial state',
        pythonSnippet: `gmc = api_post("/api/starforge/analyze", {"preset_id": "m2e4_fiducial"})\nprint("Step 1 [STARFORGE GMC]: SFE =", gmc.get("sfe_current"))`,
      },
      {
        id: 'mhd-topology',
        title: '3D MHD Fast-LIC & Faraday RM',
        shortLabel: 'MHD LIC & RM',
        actionId: 'mhdTopology',
        labBadge: 'LIC / RM-CLEAN',
        description:
          'Visualize Cabral-Leedom LIC magnetic drapery, Helmholtz solenoidal/compressive turbulence E_K(k)/E_B(k), and RM-CLEAN.',
        expectedOutput: 'Plasma beta, Alfven Mach number, and Faraday depth dispersion spectrum',
        pythonSnippet: `mhd = api_post("/api/mhd/analyze", {})\nprint("Step 2 [MHD LIC & RM]: mean plasma beta =", mhd.get("turbulence", {}).get("mean_beta"))`,
      },
      {
        id: 'multiphase-outflows',
        title: 'Multiphase Galactic Outflows',
        shortLabel: 'Galactic Outflows',
        actionId: 'outflowsLab',
        labBadge: 'Loading / DTB',
        description:
          'Measure mass, energy, and metal loading factors (eta_M, eta_E, eta_Z), Bernoulli escape vs fountain, and P-Cygni profiles.',
        expectedOutput: 'Phase-resolved loading factors and synthetic down-the-barrel absorption',
        pythonSnippet: `wind = api_post("/api/outflows/analyze", {})\nprint("Step 3 [Galactic Outflows]: eta_M =", wind.get("loading", {}).get("peak_eta_m"))`,
      },
    ],
  },
  {
    id: 'star-to-planet-cradle',
    title: 'Star-to-Planet Cradle',
    category: 'stars-planets',
    categoryLabel: 'Stars & Planets',
    scientificGoal:
      'Trace baryons from sub-parsec STARFORGE molecular clouds and protostellar jets through ALMA DSHARP protoplanetary disk rings to JWST exoplanet transmission spectra and a reproducible .cgsproj.json bundle.',
    estimatedMinutes: 10,
    targetScale: 'ISM',
    sharedContextSummary: 'GMC core mass, dust-to-gas ratio, planet-carved disk gaps, atmospheric C/O & metallicity, and SHA-256 project state',
    citations: ['Grudić et al. 2021 (STARFORGE)', 'Andrews et al. 2018 (ALMA DSHARP)', 'JWST Transiting Exoplanet ERS Team 2023 (Nature)'],
    keywords: 'starforge gmc protostellar jets protoplanetary disk alma dsharp gaps rings exoplanet jwst nirspec miri transmission spectroscopy cgsproj reproducibility',
    steps: [
      {
        id: 'cradle-starforge',
        title: 'STARFORGE GMC & Protostellar Jets',
        shortLabel: 'STARFORGE GMC',
        actionId: 'starforgeGmc',
        labBadge: 'Sub-pc / Jets',
        description:
          'Explore turbulent magnetized molecular cloud collapse, protostellar outflow momentum feedback, and IMF emergence.',
        expectedOutput: 'Protostellar mass distribution, cloud virial state, and jet energetics',
        pythonSnippet: `gmc = api_post("/api/starforge/analyze", {"preset_id": "m2e4_fiducial"})\nprint("Step 1 [STARFORGE GMC]: SFE =", gmc.get("sfe_current"))`,
      },
      {
        id: 'cradle-protodisk',
        title: 'Protoplanetary Disks & ALMA DSHARP',
        shortLabel: 'ALMA DSHARP',
        actionId: 'protoDisk',
        labBadge: 'Dust / Snowline',
        description:
          'Synthesize 1.25 mm ALMA continuum rings, Toomre Q stability, CO/H₂O snowlines, and planet-carved Kanagawa gap depths.',
        expectedOutput: 'Synthetic ALMA continuum map, radial optical depth profile, and gap masses',
        pythonSnippet: `disk = api_post("/api/proto-disk/synthesize", {"preset": "hd163296", "grid_size": 64, "n_radial": 96})\nprint("Step 2 [ALMA DSHARP]: disk mass =", disk.get("m_disk_msun"), "Msun")`,
      },
      {
        id: 'cradle-exoplanet',
        title: 'Exoplanet JWST Atmospheric Spectroscopy',
        shortLabel: 'JWST Exoplanet',
        actionId: 'exoplanetSpec',
        labBadge: 'NIRSpec / MIRI',
        description:
          'Simulate JWST NIRSpec/MIRI transmission & secondary eclipse spectra with H₂O, CO₂, CH₄, SO₂, and cloud-deck degeneracies.',
        expectedOutput: 'Transit depth spectrum (ppm), atmospheric scale height H, and species sigma',
        pythonSnippet: `exo = api_post("/api/exoplanet/analyze", {"preset": "wasp39b", "instrument": "nirspec_prism"})\nprint("Step 3 [JWST Exoplanet]: scale height =", exo.get("scale_height_km"), "km")`,
      },
      {
        id: 'cradle-project-bundle',
        title: 'Save Reproducible .cgsproj.json',
        shortLabel: '.cgsproj.json',
        actionId: 'projectBundle',
        labBadge: 'SHA-256 / JOSS',
        description:
          'Package the active viewport, dataset, lab presets, and SHA-256 integrity fingerprint into a shareable .cgsproj.json project bundle.',
        expectedOutput: 'Verified .cgsproj.json bundle, deep-link URL, and publication Methods card',
        pythonSnippet: `tpls = api_get("/api/project/templates")\nprint("Step 4 [Project Bundle]: starter templates available =", tpls.get("count"))`,
      },
    ],
  },
  {
    id: 'compact-multimessenger',
    title: 'Compact-Object Multi-Messenger',
    category: 'compact-high-energy',
    categoryLabel: 'Compact & High-Energy',
    scientificGoal:
      'Unify dense-matter neutron star TOV equations of state and GW170817 kilonova light curves with relativistic black hole X-ray binary Fe Kα spin spectroscopy and supermassive black hole gravitational-wave mergers.',
    estimatedMinutes: 11,
    targetScale: 'ISM',
    sharedContextSummary: 'Compact-object mass M, dimensionless spin a*, nuclear EoS stiffness, r-process ejecta, and GW strain sensitivity',
    citations: ['Riley et al. 2021 (NICER)', 'Abbott et al. 2017 (GW170817)', 'Reynolds 2021 (ARAA BH Spin)', 'LISA Consortium 2024'],
    keywords: 'compact object multi-messenger neutron star tov eos nicer tidal deformability gw170817 kilonova transients bhxrb xray binary fe k-alpha spin kerr isco gw smbh lisa pta',
    steps: [
      {
        id: 'mm-neutron-star',
        title: 'Neutron Star TOV EoS & NICER M–R',
        shortLabel: 'NS TOV & NICER',
        actionId: 'neutronStar',
        labBadge: 'TOV / Λ₁.₄',
        description:
          'Integrate Tolman-Oppenheimer-Volkoff M–R sequences across SLy4/APR4/DD2 EoS models and compare against NICER & GW170817 tidal limits.',
        expectedOutput: 'Maximum mass M_TOV, canonical radius R_1.4, and tidal deformability Λ_1.4',
        pythonSnippet: `ns = api_post("/api/neutron-star/analyze", {"eos_preset": "sly4", "target_mass_msun": 1.4})\nprint("Step 1 [Neutron Star TOV]: M_TOV =", ns.get("m_tov_msun"), "Msun, R_1.4 =", ns.get("r_14_km"), "km")`,
      },
      {
        id: 'mm-kilonova-transients',
        title: 'GW170817 Kilonova & Transients',
        shortLabel: 'Kilonova',
        actionId: 'transients',
        labBadge: 'AT2017gfo / r-Proc',
        description:
          'Model blue + red lanthanide kilonova bolometric light curves, multi-band AB magnitudes, and supernova remnant ISM feedback.',
        expectedOutput: 'Multi-band kilonova light curve, peak luminosity, and ejecta velocity',
        pythonSnippet: `kn = api_post("/api/transients/lightcurve", {"kind": "kilonova", "n_points": 64})\nprint("Step 2 [GW170817 Kilonova]: lightcurve points =", len(kn.get("lightcurve", [])))`,
      },
      {
        id: 'mm-xray-binary',
        title: 'Black Hole X-Ray Binary Fe Kα Spin',
        shortLabel: 'BHXRB Fe Kα',
        actionId: 'xrayBinary',
        labBadge: 'Kerr ISCO / HID',
        description:
          'Ray-trace relativistic Kerr Fe Kα diskline red wings, broadband diskbb + nthComp X-ray SEDs, and hardness-intensity hysteresis.',
        expectedOutput: 'Kerr r_ISCO/r_g, radiative efficiency η, Fe Kα EW, and spectral state',
        pythonSnippet: `xrb = api_post("/api/xray-binary/analyze", {"preset": "cygnus_x1"})\nprint("Step 3 [BHXRB Fe K-alpha]: r_ISCO =", xrb.get("r_isco_rg"), "r_g, EW =", xrb.get("fe_ew_ev"), "eV")`,
      },
      {
        id: 'mm-gw-smbh',
        title: 'Gravitational-Wave SMBH Mergers',
        shortLabel: 'GW SMBH',
        actionId: 'gwSmbh',
        labBadge: 'LISA / PTA',
        description:
          'Evaluate PhenomA inspiral-merger-ringdown strain h_c(f) across LISA and PTA bands together with gravitational recoil kicks.',
        expectedOutput: 'Characteristic strain curve, LISA/PTA SNR, and final-spin recoil velocity',
        pythonSnippet: `gw = api_post("/api/gw/analyze", {"log10_m1_msun": 7.0, "mass_ratio_q": 0.5, "redshift": 1.0})\nprint("Step 4 [GW SMBH Mergers]: SNR =", gw.get("snr_lisa"))`,
      },
    ],
  },
  {
    id: 'precision-cosmology-triad',
    title: 'Precision Cosmology Triad',
    category: 'cosmology-scale',
    categoryLabel: 'Cosmology & Scale',
    scientificGoal:
      'Cross-check ΛCDM and dynamical dark energy across 13.8 Gyr from Planck/ACT/BICEP CMB angular power spectra through JWST Epoch of Reionization and DESI BAO/RSD clustering to FRB missing-baryon tomography.',
    estimatedMinutes: 12,
    targetScale: 'IGM',
    sharedContextSummary: 'Cosmological parameters (H₀, Ωₘ, Ω(b), σ₈, τₑ, r(d)), reionization history x(HI)(z), and baryon census',
    citations: ['Planck Collaboration 2020 (A&A)', 'DESI Collaboration 2024 (DR1 BAO)', 'Harikane et al. 2024 (JWST UVLF)', 'Macquart et al. 2020 (Nature)'],
    keywords: 'precision cosmology cmb tt te ee bb lensing planck act bicep reionization cosmic dawn jwst uvlf lss power spectrum p(k) bao desi rsd frb missing baryons macquart',
    steps: [
      {
        id: 'cosmo-cmb',
        title: 'CMB TT/TE/EE/BB & Lensing Spectra',
        shortLabel: 'CMB Spectra',
        actionId: 'cmbSpectra',
        labBadge: 'Planck / BK18',
        description:
          'Compute acoustic peak geometry (100θ_*, ℓ_A, ℓ_D), primordial tensor B-modes, and lensing φφ power against Planck, ACT, SPT & BK18.',
        expectedOutput: 'D(ℓ) TT/TE/EE/BB spectra, sound horizon rₛ★, and acoustic multipole scale',
        pythonSnippet: `cmb = api_post("/api/cmb/analyze", {"preset": "planck18_lcdm"})\nprint("Step 1 [CMB Spectra]: 100*theta_* =", cmb.get("geometry", {}).get("hundred_theta_star"))`,
      },
      {
        id: 'cosmo-reionization',
        title: 'Cosmic Dawn, JWST UVLF & Reionization',
        shortLabel: 'Reionization',
        actionId: 'reionization',
        labBadge: 'JWST / 21 cm',
        description:
          'Evolve neutral fraction x_HI(z), Thomson optical depth τ_e, z = 8–14 JWST UV luminosity functions, and the global 21 cm spin-temperature trough.',
        expectedOutput: 'Reionization history x_HI(z), τ_e constraint, and z = 8–14 UVLF fits',
        pythonSnippet: `eor = api_post("/api/reionization/analyze", {"preset": "fiducial_jwst_planck"})\nprint("Step 2 [Reionization]: tau_e =", eor.get("tau_e"))`,
      },
      {
        id: 'cosmo-lss-bao',
        title: 'Large-Scale Structure P(k), BAO & DESI RSD',
        shortLabel: 'LSS & DESI BAO',
        actionId: 'lssBao',
        labBadge: 'DESI DR1 / HMF',
        description:
          'Evaluate linear and baryonic-feedback matter power spectra P(k), 150 Mpc BAO correlation peaks, Kaiser/FoG RSD, and Tinker+10 halo mass functions.',
        expectedOutput: 'Sound horizon r_d, P(k) suppression ratio, ξ(r) BAO peak, and fσ_8(z)',
        pythonSnippet: `lss = api_post("/api/lss/analyze", {"preset": "planck18_tng300", "n_k": 96, "rsd_grid_size": 48})\nprint("Step 3 [LSS & DESI BAO]: r_d =", lss.get("r_d_mpc"), "Mpc")`,
      },
      {
        id: 'cosmo-frb-baryons',
        title: 'FRB Missing-Baryons Tomography',
        shortLabel: 'FRB Macquart',
        actionId: 'frbTomography',
        labBadge: 'Macquart / Ω_b',
        description:
          'Close the low-z cosmic baryon census using localized FRB dispersion measures DM_cosmic(z) and foreground halo intersections.',
        expectedOutput: 'Macquart DM(z) curve, IGM/CGM baryon partition, and Ω_b consistency',
        pythonSnippet: `frb = api_post("/api/frb/macquart", {"pdf_z": 0.5})\nprint("Step 4 [FRB Tomography]: DM_cosmic(z=1) =", frb.get("dm_cosmic_z1"), "pc cm^-3")`,
      },
    ],
  },
  {
    id: 'milky-way-gaia-assembly',
    title: 'Milky Way Assembly & Gaia DR3',
    category: 'cgm-galaxies',
    categoryLabel: 'CGM & Galaxies',
    scientificGoal:
      'Connect the cosmological baryon-cycle assembly of a Milky Way-mass halo to 3D symplectic tidal-stream orbits, Gaia DR3 color-magnitude diagrams & asteroseismology, and the 18-order-of-magnitude Cosmic Scale Ladder.',
    estimatedMinutes: 10,
    targetScale: 'CGM',
    sharedContextSummary: 'Milky Way virial assembly M(vir)(z), 3-component Galactic potential, Gaia DR3 phase space, and multi-scale context',
    citations: ['Wetzel et al. 2023 (FIRE-2)', 'Bovy 2015 (galpy)', 'Gaia Collaboration 2023 (DR3)', 'Choi et al. 2016 (MIST Isochrones)'],
    keywords: 'milky way assembly gaia dr3 halo evolution baryon cycle fire2 galactic dynamics orbits tidal streams gd1 palomar5 stellar evolution cmd isochrone asteroseismology scale ladder',
    steps: [
      {
        id: 'mw-cosmo-assembly',
        title: 'Cosmological Halo Assembly & Baryon-Cycle',
        shortLabel: 'Halo Assembly',
        actionId: 'cosmoEvo',
        labBadge: 'FIRE-2 / SHMR',
        description:
          'Track dark-matter halo accretion, star formation history, CGM cooling vs outflows, and <1% baryon closure across 90 cosmological epochs.',
        expectedOutput: 'M(vir)(z), M★(z), SFR(z), SHMR trajectory, and baryon closure diagnostics',
        pythonSnippet: `evo = api_post("/api/cosmo-evo/analyze", {"preset": "fire2_m12i_mw"})\nprint("Step 1 [Halo Assembly]: max baryon closure err =", evo.get("max_baryon_conservation_err"))`,
      },
      {
        id: 'mw-galactic-dynamics',
        title: 'Galactic Dynamics 3D Orbits & Stellar Streams',
        shortLabel: 'MW Orbits',
        actionId: 'galacticDynamics',
        labBadge: 'Yoshida-4 / GD-1',
        description:
          'Integrate 4th-order symplectic 3D orbits and Fardal+15 particle-spray tidal streams (GD-1, Palomar 5, Sgr, GSE) with action-angle (E, L_z) diagnostics.',
        expectedOutput: 'r_peri, r_apo, eccentricity e, symplectic energy drift, and tidal stream map',
        pythonSnippet: `orb = api_post("/api/galactic-dynamics/integrate", {"preset": "gd1_stream"})\nprint("Step 2 [MW Orbits]: e =", orb.get("diagnostics", {}).get("eccentricity"))`,
      },
      {
        id: 'mw-stellar-evo',
        title: 'Stellar Evolution, Gaia DR3 CMD & Asteroseismology',
        shortLabel: 'Gaia DR3 CMD',
        actionId: 'stellarEvo',
        labBadge: 'MIST / Kepler',
        description:
          'Fit Gaia DR3 cluster color-magnitude diagrams with MIST-calibrated isochrones and probe Kepler red-giant Δν, ν_max, and ΔΠ₁ period spacings.',
        expectedOutput: 'Cluster turnoff mass, evolutionary tracks, and asteroseismic PSD',
        pythonSnippet: `stel = api_post("/api/stellar-evo/analyze", {"preset": "m67"})\nprint("Step 3 [Gaia DR3 CMD]: turnoff mass =", stel.get("turnoff_mass_msun"), "Msun")`,
      },
      {
        id: 'mw-scale-ladder',
        title: 'Cosmic Scale Ladder Overview',
        shortLabel: 'Scale Ladder',
        actionId: 'scaleLadder',
        labBadge: '10⁻⁹–10⁹ pc',
        description:
          'Zoom seamlessly across 18 orders of magnitude from exoplanet atmospheres (10⁻⁹ pc) to the 1 Gpc (10⁹ pc) cosmic web and inspect how Milky Way scales anchor the ladder.',
        expectedOutput: 'Interactive logarithmic scale comparator (km, AU, pc, kpc, Mpc, Gpc)',
        pythonSnippet: `health = client.health()\nprint("Step 4 [Scale Ladder]: HaloSight status =", health.get("status", "ok"))`,
      },
    ],
  },
];

export function clampWorkflowStepIndex(
  stepCount: number,
  stepIndex: number,
  fallbackIndex = 0,
): number {
  if (!Number.isFinite(stepCount) || stepCount <= 0) return 0;
  const maxIdx = Math.max(0, Math.trunc(stepCount) - 1);
  let candidate: number;
  if (typeof stepIndex !== 'number' || Number.isNaN(stepIndex)) {
    if (typeof fallbackIndex !== 'number' || Number.isNaN(fallbackIndex)) {
      candidate = 0;
    } else if (fallbackIndex === Infinity) {
      candidate = maxIdx;
    } else if (fallbackIndex === -Infinity) {
      candidate = 0;
    } else {
      candidate = Math.trunc(fallbackIndex);
    }
  } else if (stepIndex === Infinity) {
    candidate = maxIdx;
  } else if (stepIndex === -Infinity) {
    candidate = 0;
  } else {
    candidate = Math.trunc(stepIndex);
  }
  const clamped = Math.max(0, Math.min(maxIdx, candidate));
  return clamped === 0 ? 0 : clamped;
}

const STRICT_INT_RE = /^[+-]?\d+$/;

function getValidStepIdSet(wf: ScienceWorkflowDef): Set<string> {
  return new Set(wf.steps.map((s) => s.id));
}

export function getWorkflowById(id: string | null | undefined): ScienceWorkflowDef | null {
  if (!id) return null;
  const trimmed = id.trim();
  return SCIENCE_WORKFLOWS.find((w) => w.id === trimmed) ?? null;
}

export function parseWorkflowUrlParams(
  searchStr: string = typeof window !== 'undefined' ? window.location.search : '',
  hashStr: string = typeof window !== 'undefined' ? window.location.hash : '',
): { workflowId: string; stepIndex: number; explicitStep: boolean } | null {
  const tryParams = (raw: string): { workflowId: string; stepIndex: number; explicitStep: boolean } | null => {
    const cleaned = raw.replace(/^[?#]/, '').trim();
    if (!cleaned) return null;
    const params = new URLSearchParams(cleaned);
    const wfParam = (params.get('workflow') ?? '').trim();
    if (!wfParam) return null;
    const wf = getWorkflowById(wfParam);
    if (!wf || wf.steps.length === 0) return null;
    const rawStep = params.get('step');
    let stepIndex = 0;
    let explicitStep = false;
    if (rawStep !== null) {
      const trimmedStep = rawStep.trim();
      if (STRICT_INT_RE.test(trimmedStep)) {
        const parsed = Number.parseInt(trimmedStep, 10);
        if (Number.isFinite(parsed)) {
          explicitStep = true;
          // 1-based URL parameter (?step=1 -> index 0)
          stepIndex = clampWorkflowStepIndex(wf.steps.length, parsed - 1);
        }
      }
    }
    return { workflowId: wf.id, stepIndex, explicitStep };
  };

  return tryParams(searchStr) ?? tryParams(hashStr);
}

export function buildWorkflowShareUrl(workflowId: string, stepIndex = 0): string {
  const wf = getWorkflowById(workflowId);
  const canonicalId = wf ? wf.id : workflowId.trim();
  const clampedStep = wf ? clampWorkflowStepIndex(wf.steps.length, stepIndex) : 0;
  const oneBasedStep = clampedStep + 1;

  if (typeof window === 'undefined') {
    return `?workflow=${encodeURIComponent(canonicalId)}&step=${oneBasedStep}`;
  }
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete('live_token');
    url.searchParams.delete('code');
    url.searchParams.set('workflow', canonicalId);
    url.searchParams.set('step', String(oneBasedStep));
    return url.toString();
  } catch {
    return `${window.location.origin}${window.location.pathname}?workflow=${encodeURIComponent(canonicalId)}&step=${oneBasedStep}`;
  }
}

export function syncWorkflowUrl(workflowId: string | null, stepIndex = 0): void {
  if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') {
    return;
  }
  try {
    const url = new URL(window.location.href);
    const wf = workflowId ? getWorkflowById(workflowId) : null;
    if (wf && wf.steps.length > 0) {
      const clamped = clampWorkflowStepIndex(wf.steps.length, stepIndex);
      url.searchParams.set('workflow', wf.id);
      url.searchParams.set('step', String(clamped + 1));
    } else {
      url.searchParams.delete('workflow');
      url.searchParams.delete('step');
    }
    window.history.replaceState(window.history.state, '', url.toString());
  } catch {
    // Ignore history API restrictions in sandboxed/file origins
  }
}

export function exportWorkflowPython(
  workflowId: string,
  ctx?: Partial<WorkflowContextSnapshot>,
): string {
  const wf = getWorkflowById(workflowId) ?? SCIENCE_WORKFLOWS[0];
  const objectId = ctx?.objectId ?? 'cgm-488530';
  const objectName = ctx?.objectName ?? 'TNG50-1 #488530';
  const scale = ctx?.scale ?? wf.targetScale;
  const suite = ctx?.suite ?? 'IllustrisTNG';
  const redshift = typeof ctx?.redshift === 'number' && Number.isFinite(ctx.redshift) ? ctx.redshift : 0.0;
  const bKpc = typeof ctx?.bKpc === 'number' && Number.isFinite(ctx.bKpc) ? ctx.bKpc : 45.0;
  const activeField = ctx?.activeField ?? 'nH';
  const apiBase =
    ctx?.apiBase ||
    (typeof window !== 'undefined' && window.location?.origin && window.location.origin !== 'null'
      ? window.location.origin
      : 'http://127.0.0.1:8790');

  const stepBlocks = wf.steps
    .map((step, idx) => {
      return [
        `        # ---------------------------------------------------------------------`,
        `        # Step ${idx + 1}/${wf.steps.length}: ${step.title} (${step.labBadge})`,
        `        # Goal: ${step.description}`,
        `        # Expected output: ${step.expectedOutput}`,
        `        # ---------------------------------------------------------------------`,
        ...step.pythonSnippet.split('\n').map((line) => `        ${line}`),
      ].join('\n');
    })
    .join('\n\n');

  return [
    `#!/usr/bin/env python3`,
    `"""`,
    `HaloSight -- Guided Science Workflow Pipeline`,
    `Workflow  : ${wf.title} (${wf.id})`,
    `Category  : ${wf.categoryLabel}`,
    `Scale     : ${scale}; Target: ${objectName} (${suite})`,
    `References: ${wf.citations.join('; ')}`,
    `Share URL : ${buildWorkflowShareUrl(wf.id, 0)}`,
    `"""`,
    ``,
    `import json`,
    `import urllib.request`,
    `from typing import Any`,
    ``,
    `from cgs_client import CgsClient`,
    ``,
    `API_BASE = ${JSON.stringify(apiBase)}`,
    `OBJECT_ID = ${JSON.stringify(objectId)}`,
    `SCALE = ${JSON.stringify(scale)}`,
    `REDSHIFT = ${redshift.toFixed(4)}`,
    `IMPACT_KPC = ${bKpc.toFixed(2)}`,
    `ACTIVE_FIELD = ${JSON.stringify(activeField)}`,
    ``,
    ``,
    `def _api_request(`,
    `    client: CgsClient,`,
    `    method: str,`,
    `    path: str,`,
    `    payload: dict[str, Any] | None = None,`,
    `) -> dict[str, Any]:`,
    `    headers = {"Accept": "application/json"}`,
    `    data = None`,
    `    if payload is not None:`,
    `        headers["Content-Type"] = "application/json"`,
    `        data = json.dumps(payload).encode("utf-8")`,
    `    if client.token:`,
    `        headers["Authorization"] = f"Bearer {client.token}"`,
    `    req = urllib.request.Request(`,
    `        f"{client.base_url}{path}",`,
    `        data=data,`,
    `        headers=headers,`,
    `        method=method,`,
    `    )`,
    `    with urllib.request.urlopen(req, timeout=client.timeout) as resp:`,
    `        raw = resp.read().decode("utf-8")`,
    `        return json.loads(raw) if raw else {}`,
    ``,
    ``,
    `def run_workflow() -> None:`,
    `    with CgsClient(base_url=API_BASE) as client:`,
    `        def api_get(path: str) -> dict[str, Any]:`,
    `            return _api_request(client, "GET", path)`,
    ``,
    `        def api_post(path: str, payload: dict[str, Any]) -> dict[str, Any]:`,
    `            return _api_request(client, "POST", path, payload)`,
    ``,
    `        print(f"Running workflow '${wf.id}' on {OBJECT_ID} (scale={SCALE}, z={REDSHIFT:.3f})")`,
    ``,
    stepBlocks,
    ``,
    `        print("Workflow '${wf.id}' finished cleanly.")`,
    ``,
    ``,
    `if __name__ == "__main__":`,
    `    run_workflow()`,
    ``,
  ].join('\n');
}

export const exportWorkflowToPython = exportWorkflowPython;

function readPersistedWorkflowState(): ActiveWorkflowState {
  const empty: ActiveWorkflowState = {
    activeWorkflowId: null,
    currentStepIndex: 0,
    completedStepsByWorkflow: {},
    updatedAt: 0,
  };
  if (typeof localStorage === 'undefined') return empty;
  try {
    const raw = localStorage.getItem(WORKFLOW_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<ActiveWorkflowState> | null;
    if (!parsed || typeof parsed !== 'object') return empty;

    const activeWf =
      typeof parsed.activeWorkflowId === 'string' ? getWorkflowById(parsed.activeWorkflowId) : null;
    const validActive = activeWf && activeWf.steps.length > 0 ? activeWf.id : null;
    const currentStepIndex =
      validActive && activeWf && typeof parsed.currentStepIndex === 'number'
        ? clampWorkflowStepIndex(activeWf.steps.length, parsed.currentStepIndex)
        : 0;

    const completedMap: Record<string, string[]> = {};
    if (parsed.completedStepsByWorkflow && typeof parsed.completedStepsByWorkflow === 'object') {
      for (const [wfId, stepIds] of Object.entries(parsed.completedStepsByWorkflow)) {
        const wf = getWorkflowById(wfId);
        if (!wf || !Array.isArray(stepIds)) continue;
        const validSet = getValidStepIdSet(wf);
        const existing = completedMap[wf.id] ?? [];
        const merged = Array.from(
          new Set([
            ...existing,
            ...stepIds.filter((s): s is string => typeof s === 'string' && validSet.has(s)),
          ]),
        );
        if (merged.length > 0) {
          completedMap[wf.id] = merged;
        }
      }
    }

    return {
      activeWorkflowId: validActive,
      currentStepIndex,
      completedStepsByWorkflow: completedMap,
      updatedAt:
        typeof parsed.updatedAt === 'number' && Number.isFinite(parsed.updatedAt) && parsed.updatedAt >= 0
          ? parsed.updatedAt
          : Date.now(),
    };
  } catch {
    return empty;
  }
}

type WorkflowListener = (state: ActiveWorkflowState) => void;

export class WorkflowEngine {
  private state: ActiveWorkflowState;
  private listeners = new Set<WorkflowListener>();

  constructor() {
    this.state = readPersistedWorkflowState();
  }

  getState(): ActiveWorkflowState {
    return this.state;
  }

  subscribe(listener: WorkflowListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private persistAndNotify(syncUrl = true): void {
    try {
      if (typeof localStorage !== 'undefined') {
        localStorage.setItem(WORKFLOW_STORAGE_KEY, JSON.stringify(this.state));
      }
    } catch {
      // Ignore storage quota / privacy mode errors
    }
    if (syncUrl) {
      syncWorkflowUrl(this.state.activeWorkflowId, this.state.currentStepIndex);
    }
    for (const listener of this.listeners) {
      listener(this.state);
    }
  }

  getActiveWorkflow(): ScienceWorkflowDef | null {
    const wf = getWorkflowById(this.state.activeWorkflowId);
    if (!wf || wf.steps.length === 0) return null;
    return wf;
  }

  getCurrentStep(): WorkflowStepDef | null {
    const wf = this.getActiveWorkflow();
    if (!wf) return null;
    const idx = clampWorkflowStepIndex(wf.steps.length, this.state.currentStepIndex);
    return wf.steps[idx] ?? null;
  }

  getCompletedStepIds(workflowId: string): string[] {
    const wf = getWorkflowById(workflowId);
    if (!wf) return [];
    const raw = this.state.completedStepsByWorkflow[wf.id];
    if (!Array.isArray(raw) || raw.length === 0) return [];
    const validSet = getValidStepIdSet(wf);
    return Array.from(new Set(raw.filter((id): id is string => typeof id === 'string' && validSet.has(id))));
  }

  getCompletedCount(workflowId: string): number {
    return this.getCompletedStepIds(workflowId).length;
  }

  isStepCompleted(workflowId: string, stepId: string): boolean {
    if (typeof stepId !== 'string') return false;
    return this.getCompletedStepIds(workflowId).includes(stepId);
  }

  getNextIncompleteStepIndex(workflowId: string): number {
    const wf = getWorkflowById(workflowId);
    if (!wf || wf.steps.length === 0) return 0;
    const done = new Set(this.getCompletedStepIds(wf.id));
    const idx = wf.steps.findIndex((s) => !done.has(s.id));
    return idx >= 0 ? idx : wf.steps.length - 1;
  }

  startWorkflow(workflowId: string, stepIndex?: number): ScienceWorkflowDef | null {
    const wf = getWorkflowById(workflowId);
    if (!wf || wf.steps.length === 0) return null;
    const resolvedIdx =
      typeof stepIndex === 'number' && !Number.isNaN(stepIndex)
        ? clampWorkflowStepIndex(wf.steps.length, stepIndex)
        : this.getNextIncompleteStepIndex(wf.id);
    this.state = {
      ...this.state,
      activeWorkflowId: wf.id,
      currentStepIndex: resolvedIdx,
      updatedAt: Date.now(),
    };
    this.persistAndNotify(true);
    return wf;
  }

  goToStep(stepIndex: number): WorkflowStepDef | null {
    const wf = this.getActiveWorkflow();
    if (!wf) {
      if (this.state.activeWorkflowId !== null) {
        this.state = {
          ...this.state,
          activeWorkflowId: null,
          currentStepIndex: 0,
          updatedAt: Date.now(),
        };
        this.persistAndNotify(true);
      }
      return null;
    }
    if (typeof stepIndex !== 'number' || Number.isNaN(stepIndex)) {
      const healed = clampWorkflowStepIndex(wf.steps.length, NaN, this.state.currentStepIndex);
      if (healed !== this.state.currentStepIndex) {
        this.state = {
          ...this.state,
          currentStepIndex: healed,
          updatedAt: Date.now(),
        };
        this.persistAndNotify(true);
      }
      return null;
    }
    const clamped = clampWorkflowStepIndex(wf.steps.length, stepIndex, this.state.currentStepIndex);
    this.state = {
      ...this.state,
      currentStepIndex: clamped,
      updatedAt: Date.now(),
    };
    this.persistAndNotify(true);
    return wf.steps[clamped] ?? null;
  }

  markStepCompleted(workflowId: string, stepId: string): void {
    const wf = getWorkflowById(workflowId);
    if (!wf || typeof stepId !== 'string' || !wf.steps.some((s) => s.id === stepId)) return;
    const prev = this.getCompletedStepIds(wf.id);
    if (prev.includes(stepId)) return;
    this.state = {
      ...this.state,
      completedStepsByWorkflow: {
        ...this.state.completedStepsByWorkflow,
        [wf.id]: [...prev, stepId],
      },
      updatedAt: Date.now(),
    };
    this.persistAndNotify(false);
  }

  markCurrentDoneAndNext(): {
    workflow: ScienceWorkflowDef | null;
    completedWorkflow: boolean;
    nextStep: WorkflowStepDef | null;
    nextStepIndex: number;
  } {
    const wf = this.getActiveWorkflow();
    if (!wf) {
      if (this.state.activeWorkflowId !== null) {
        this.state = {
          ...this.state,
          activeWorkflowId: null,
          currentStepIndex: 0,
          updatedAt: Date.now(),
        };
        this.persistAndNotify(true);
      }
      return { workflow: null, completedWorkflow: false, nextStep: null, nextStepIndex: 0 };
    }
    const curIdx = clampWorkflowStepIndex(wf.steps.length, this.state.currentStepIndex);
    const curStep = wf.steps[curIdx];
    const prevDone = this.getCompletedStepIds(wf.id);
    const nextDone = curStep && !prevDone.includes(curStep.id) ? [...prevDone, curStep.id] : prevDone;
    const isLast = curIdx >= wf.steps.length - 1;
    const nextIdx = isLast ? curIdx : curIdx + 1;
    const completedWorkflow = nextDone.length >= wf.steps.length;

    this.state = {
      ...this.state,
      currentStepIndex: nextIdx,
      completedStepsByWorkflow: {
        ...this.state.completedStepsByWorkflow,
        [wf.id]: nextDone,
      },
      updatedAt: Date.now(),
    };
    this.persistAndNotify(true);

    return {
      workflow: wf,
      completedWorkflow,
      nextStep: isLast ? null : wf.steps[nextIdx] ?? null,
      nextStepIndex: nextIdx,
    };
  }

  resetWorkflowProgress(workflowId: string): void {
    const wf = getWorkflowById(workflowId);
    if (!wf) return;
    const nextMap = { ...this.state.completedStepsByWorkflow };
    delete nextMap[wf.id];
    const isActive = this.getActiveWorkflow()?.id === wf.id;
    this.state = {
      ...this.state,
      currentStepIndex: isActive ? 0 : this.state.currentStepIndex,
      completedStepsByWorkflow: nextMap,
      updatedAt: Date.now(),
    };
    this.persistAndNotify(isActive);
  }

  closeActiveWorkflow(): void {
    if (this.state.activeWorkflowId === null && this.state.currentStepIndex === 0) return;
    this.state = {
      ...this.state,
      activeWorkflowId: null,
      currentStepIndex: 0,
      updatedAt: Date.now(),
    };
    this.persistAndNotify(true);
  }

  applyUrlDeepLink(
    searchStr?: string,
    hashStr?: string,
  ): { workflow: ScienceWorkflowDef; stepIndex: number; explicitStep: boolean } | null {
    const parsed = parseWorkflowUrlParams(searchStr, hashStr);
    if (!parsed) return null;
    const activeWf = this.getActiveWorkflow();
    const stepArg = parsed.explicitStep
      ? parsed.stepIndex
      : activeWf?.id === parsed.workflowId && Number.isFinite(this.state.currentStepIndex)
        ? this.state.currentStepIndex
        : undefined;
    const wf = this.startWorkflow(parsed.workflowId, stepArg);
    if (!wf) return null;
    return {
      workflow: wf,
      stepIndex: this.state.currentStepIndex,
      explicitStep: parsed.explicitStep,
    };
  }
}

export const workflowEngine = new WorkflowEngine();
