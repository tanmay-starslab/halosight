import type { ScaleId } from '../types';

export const WORKFLOW_STORAGE_KEY = 'cgs.activeWorkflow';

export type WorkflowCategoryId =
  | 'all'
  | 'cgm-spectra'
  | 'simulations-lod'
  | 'galaxies-dm'
  | 'cosmology-mm';

export type WorkflowActionId =
  | 'spectra'
  | 'blindFinder'
  | 'bayesianLab'
  | 'voInterop'
  | 'universalImporter'
  | 'adaptiveLod'
  | 'perfProfiler'
  | 'dmHaloLab'
  | 'substructureLab'
  | 'chemEvo'
  | 'igmEor'
  | 'lyaMcrt'
  | 'frbTomography'
  | 'xrismSz'
  | 'agnSmbh'
  | 'gwSmbh'
  | 'starforgeGmc'
  | 'mhdTopology'
  | 'outflowsLab';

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
  { id: 'cgm-spectra', label: 'CGM & Spectra' },
  { id: 'simulations-lod', label: 'Simulations & LOD' },
  { id: 'galaxies-dm', label: 'Galaxies & DM' },
  { id: 'cosmology-mm', label: 'Cosmology & Multi-Messenger' },
];

export const SCIENCE_WORKFLOWS: readonly ScienceWorkflowDef[] = [
  {
    id: 'cgm-absorber-paper',
    title: 'CGM Quasar Sightline to Paper',
    category: 'cgm-spectra',
    categoryLabel: 'CGM & Spectra',
    scientificGoal:
      'Cast a 3D quasar sightline through a galaxy halo, blindly identify absorption multiplets, infer CLOUDY photoionization posteriors, and export IVOA VOTable + Auto-BibTeX.',
    estimatedMinutes: 8,
    targetScale: 'CGM',
    sharedContextSummary: 'Active galaxy, redshift z, sightline impact parameter b [kpc], and 16-ion Voigt spectrum',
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
        pythonSnippet: `ray = client.cast_ray(object_id=OBJECT_ID, impact_kpc=IMPACT_KPC, resolving_power=18000, snr=25)\nprint("Step 1 [Sightline Spectrum]:", len(ray.get("ions", [])), "ions synthesized")`,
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
        pythonSnippet: `blind = client.post("/api/absorbers/blind-find", {"object_id": OBJECT_ID, "impact_kpc": IMPACT_KPC, "snr": 25})\nprint("Step 2 [Blind Finder]:", len(blind.get("components", [])), "Voigt components recovered")`,
      },
      {
        id: 'bayesian-cloudy',
        title: 'Bayesian CLOUDY MCMC',
        shortLabel: 'MCMC Fit',
        actionId: 'bayesianLab',
        labBadge: 'CLOUDY c23',
        description:
          'Sample CLOUDY c17.03 / c23.01 photoionization posteriors for [Z/H], log n_H, and UVB slope with upper/lower limits.',
        expectedOutput: 'Corner posterior quantiles for [Z/H], log n_H, and Bayes factor',
        pythonSnippet: `mcmc = client.post("/api/cloudy/bayesian-mcmc", {"object_id": OBJECT_ID, "redshift": REDSHIFT, "n_walkers": 32, "n_steps": 400})\nprint("Step 3 [CLOUDY MCMC]: [Z/H] =", mcmc.get("summary", {}).get("log_z_median"))`,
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
        pythonSnippet: `vo = client.post("/api/vo/votable", {"object_id": OBJECT_ID, "include_bibtex": True})\nprint("Step 4 [IVOA & BibTeX]: exported", len(str(vo)), "bytes")`,
      },
    ],
  },
  {
    id: 'sim-onboarding-lod',
    title: 'Multi-Code Simulation Onboarding & LOD',
    category: 'simulations-lod',
    categoryLabel: 'Simulations & LOD',
    scientificGoal:
      'Auto-detect cosmological simulation schemas and unit systems, construct a simulation-driven Sparse Voxel Octree (SVO), and profile BVH ray-casting and memory overhead.',
    estimatedMinutes: 6,
    targetScale: 'CGM',
    sharedContextSummary: 'Imported snapshot schema, comoving/physical unit mapping, SVO brick atlas, and Rayon telemetry',
    keywords: 'simulation importer swift gadget4 arepo ramses enzo tipsy adaptive lod svo octree brick profiler memory bvh',
    steps: [
      {
        id: 'universal-importer',
        title: 'Universal Multi-Code Importer',
        shortLabel: 'Sim Importer',
        actionId: 'universalImporter',
        labBadge: 'Schema Mapper',
        description:
          'Inspect SWIFT, Gadget-4, AREPO, RAMSES, Enzo, ChaNGa, or Astropy ECSV snapshots with automatic unit validation.',
        expectedOutput: 'Validated particle/cell schema and physical unit conversion table',
        pythonSnippet: `schema = client.post("/api/importer/inspect", {"demo_id": "swift_eagle_cgm"})\nprint("Step 1 [Universal Importer]: code =", schema.get("detected_code"))`,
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
        pythonSnippet: `svo = client.post("/api/volume/svo-manifest", {"object_id": OBJECT_ID, "refinement_mode": "simulation_driven", "max_depth": 5})\nprint("Step 2 [Adaptive SVO]: VRAM savings =", svo.get("memory_savings_factor"), "x")`,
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
        pythonSnippet: `perf = client.get("/api/perf/profile")\nprint("Step 3 [Perf Profiler]: RSS =", perf.get("rss_mb"), "MB, cores =", perf.get("cpu_cores"))`,
      },
    ],
  },
  {
    id: 'dm-dynamics-chemevo',
    title: 'Galaxy Dynamics, Dark Matter & Metal Budget',
    category: 'galaxies-dm',
    categoryLabel: 'Galaxies & DM',
    scientificGoal:
      'Decompose galaxy rotation curves and the SPARC Radial Acceleration Relation, test satellite-plane anisotropy & Too-Big-to-Fail, and close the CGM missing-metals budget.',
    estimatedMinutes: 10,
    targetScale: 'CGM',
    sharedContextSummary: 'Halo virial mass M_200c, stellar mass M_*, circular velocity profile, and baryon/metal inventory',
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
        pythonSnippet: `dm = client.post("/api/dm/halo-fit", {"object_id": OBJECT_ID, "profile": "core_nfw"})\nprint("Step 1 [DM Halo & SPARC RAR]: best BIC =", dm.get("bic"))`,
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
        pythonSnippet: `sub = client.post("/api/substructure/analyze", {"object_id": OBJECT_ID, "n_mc": 500})\nprint("Step 2 [Substructure Lab]: plane c/a =", sub.get("plane_c_over_a"))`,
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
        pythonSnippet: `chem = client.post("/api/chemevo/evolve", {"object_id": OBJECT_ID, "sfe_gyr": 0.4})\nprint("Step 3 [Chemical Evolution]: CGM metal fraction =", chem.get("cgm_metal_fraction"))`,
      },
    ],
  },
  {
    id: 'highz-igm-eor-frb',
    title: 'High-z IGM, Reionization & Missing Baryons',
    category: 'cosmology-mm',
    categoryLabel: 'Cosmology & Multi-Messenger',
    scientificGoal:
      'Link high-z Ly$\\alpha$ forest $P_{1\\mathrm{D}}(k)$ and 21 cm EoR bubbles with resonant Ly$\\alpha$ MCRT radiative transfer and FRB Macquart dispersion tomography.',
    estimatedMinutes: 9,
    targetScale: 'IGM',
    sharedContextSummary: 'Cosmological redshift $z$, neutral hydrogen fraction $x_{\\mathrm{HI}}$, UVB thermal state, and cosmic baryon budget',
    keywords: 'highz high-z igm lyman alpha lya p1d 21cm eor reionization mcrt rascas lyc escape frb macquart dm missing baryons flimflam',
    steps: [
      {
        id: 'igm-eor',
        title: 'High-z IGM Ly$\\alpha$ $P_{1\\mathrm{D}}$ & 21 cm EoR',
        shortLabel: 'IGM $P_{1\\mathrm{D}}$ & 21 cm',
        actionId: 'igmEor',
        labBadge: 'DESI / HERA',
        description:
          'Compare Ly$\\alpha$ forest 1D power spectrum $P_{1\\mathrm{D}}(k)$ to DESI/eBOSS and inspect 21 cm EoR foreground wedge & ionized bubbles.',
        expectedOutput: 'IGM thermal state (T_0, gamma), tau_eff(z), and 21 cm power spectrum',
        pythonSnippet: `igm = client.post("/api/igm/eor-analyze", {"redshift": max(2.4, REDSHIFT)})\nprint("Step 1 [IGM & 21 cm EoR]: tau_eff =", igm.get("tau_eff"))`,
      },
      {
        id: 'lya-mcrt',
        title: 'Ly$\\alpha$ Resonant-Line MCRT',
        shortLabel: 'Ly$\\alpha$ MCRT',
        actionId: 'lyaMcrt',
        labBadge: 'RASCAS / MUSE',
        description:
          'Run Monte Carlo Ly$\\alpha$ resonant scattering for double-peak separation, blue/red peak ratio, and LyC escape fraction.',
        expectedOutput: 'Emergent Ly$\\alpha$ spectrum, Delta v_peak, and predicted f_esc(LyC)',
        pythonSnippet: `lya = client.post("/api/lya/mcrt", {"object_id": OBJECT_ID, "log_nhi": 19.2, "v_exp_kms": 120.0})\nprint("Step 2 [Lya MCRT]: delta_v_peak =", lya.get("delta_v_peak_kms"), "km/s")`,
      },
      {
        id: 'frb-tomography',
        title: 'FRB Macquart Tomography',
        shortLabel: 'FRB Macquart',
        actionId: 'frbTomography',
        labBadge: 'FLIMFLAM / DM',
        description:
          'Decompose $DM_{\\mathrm{cosmic}}(z)$ and CGM $DM_{\\mathrm{halo}}(\\rho/R_{200})$ to constrain $f_{\\mathrm{IGM}}$ and $f_{\\mathrm{CGM}}$ missing-baryon posteriors.',
        expectedOutput: 'Macquart DM-z relation, halo DM excess, and (f_IGM, f_CGM) posterior',
        pythonSnippet: `frb = client.post("/api/frb/tomography", {"redshift": max(0.3, REDSHIFT), "impact_kpc": IMPACT_KPC})\nprint("Step 3 [FRB Tomography]: DM_cosmic =", frb.get("dm_cosmic_pc_cm3"), "pc cm^-3")`,
      },
    ],
  },
  {
    id: 'cluster-agn-gw',
    title: 'Cluster ICM, AGN Feedback & GW Mergers',
    category: 'cosmology-mm',
    categoryLabel: 'Cosmology & Multi-Messenger',
    scientificGoal:
      'Connect XRISM Resolve Fe-K cluster turbulence and SZ hydrostatic bias to central AGN accretion/reverberation physics and LISA/PTA gravitational-wave SMBH mergers.',
    estimatedMinutes: 10,
    targetScale: 'ICM',
    sharedContextSummary: 'Cluster M_500c/T_X, non-thermal pressure support, central SMBH mass M_BH, and merger redshift',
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
        expectedOutput: 'Turbulent velocity sigma_v, Compton-y profile, and 1 - b(r) curve',
        pythonSnippet: `icm = client.post("/api/icm/xrism-sz", {"object_id": OBJECT_ID})\nprint("Step 1 [XRISM Fe-K & SZ]: sigma_v =", icm.get("sigma_v_kms"), "km/s")`,
      },
      {
        id: 'agn-smbh',
        title: 'AGN Disk & Reverberation',
        shortLabel: 'AGN & BLR Lag',
        actionId: 'agnSmbh',
        labBadge: 'SMBH / Bondi',
        description:
          'Model Shakura-Sunyaev + clumpy torus SEDs, DRW/ICCF broad-line reverberation lags, and Bondi jet quenching.',
        expectedOutput: 'AGN bolometric SED, BLR lag tau_cent, and M_BH scaling position',
        pythonSnippet: `agn = client.post("/api/agn/smbh-model", {"object_id": OBJECT_ID, "log_mbh": 9.1})\nprint("Step 2 [AGN Reverberation]: tau_BLR =", agn.get("blr_lag_days"), "days")`,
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
        pythonSnippet: `gw = client.post("/api/gw/smbh-merger", {"log_mtot": 9.2, "mass_ratio": 0.35, "redshift": max(0.15, REDSHIFT)})\nprint("Step 3 [GW SMBH Merger]: SNR =", gw.get("snr"))`,
      },
    ],
  },
  {
    id: 'gmc-mhd-outflows',
    title: 'Sub-pc Star Formation, ISM Magnetism & Winds',
    category: 'galaxies-dm',
    categoryLabel: 'Galaxies & DM',
    scientificGoal:
      'Bridge sub-pc STARFORGE protostellar feedback inside giant molecular clouds to 3D MHD magnetic drapery & Faraday RM synthesis and galactic-scale multiphase outflows.',
    estimatedMinutes: 8,
    targetScale: 'ISM',
    sharedContextSummary: 'ISM density/turbulence state, magnetic field topology B, star formation efficiency, and outflow loading',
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
        pythonSnippet: `gmc = client.post("/api/ism/starforge-gmc", {"cloud_mass_msun": 2e4})\nprint("Step 1 [STARFORGE GMC]: SFE =", gmc.get("sfe_pct"), "%")`,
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
        pythonSnippet: `mhd = client.post("/api/mhd/topology", {"object_id": OBJECT_ID})\nprint("Step 2 [MHD LIC & RM]: mean plasma beta =", mhd.get("plasma_beta"))`,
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
        pythonSnippet: `wind = client.post("/api/outflows/analyze", {"object_id": OBJECT_ID})\nprint("Step 3 [Galactic Outflows]: eta_M =", wind.get("eta_m"))`,
      },
    ],
  },
];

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
    if (!wf) return null;
    const rawStep = params.get('step');
    let stepIndex = 0;
    let explicitStep = false;
    if (rawStep !== null && rawStep.trim() !== '') {
      const parsed = Number.parseInt(rawStep.trim(), 10);
      if (Number.isFinite(parsed)) {
        explicitStep = true;
        // 1-based URL parameter (?step=1 -> index 0)
        stepIndex = Math.max(0, Math.min(wf.steps.length - 1, parsed - 1));
      }
    }
    return { workflowId: wf.id, stepIndex, explicitStep };
  };

  return tryParams(searchStr) ?? tryParams(hashStr);
}

export function buildWorkflowShareUrl(workflowId: string, stepIndex = 0): string {
  const wf = getWorkflowById(workflowId);
  const clampedStep = wf ? Math.max(0, Math.min(wf.steps.length - 1, stepIndex)) : 0;
  const oneBasedStep = clampedStep + 1;

  if (typeof window === 'undefined') {
    return `?workflow=${encodeURIComponent(workflowId)}&step=${oneBasedStep}`;
  }
  try {
    const url = new URL(window.location.href);
    url.searchParams.set('workflow', workflowId);
    url.searchParams.set('step', String(oneBasedStep));
    return url.toString();
  } catch {
    return `${window.location.origin}${window.location.pathname}?workflow=${encodeURIComponent(workflowId)}&step=${oneBasedStep}`;
  }
}

export function syncWorkflowUrl(workflowId: string | null, stepIndex = 0): void {
  if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') {
    return;
  }
  try {
    const url = new URL(window.location.href);
    if (workflowId) {
      const wf = getWorkflowById(workflowId);
      const clamped = wf ? Math.max(0, Math.min(wf.steps.length - 1, stepIndex)) : 0;
      url.searchParams.set('workflow', workflowId);
      url.searchParams.set('step', String(clamped + 1));
    } else {
      url.searchParams.delete('workflow');
      url.searchParams.delete('step');
    }
    window.history.replaceState(null, '', url.toString());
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
  const apiBase = ctx?.apiBase || 'http://127.0.0.1:8795';

  const stepBlocks = wf.steps
    .map((step, idx) => {
      const cleanTitle = step.title.replace(/\$[^$]*\$/g, (m) => m.replace(/\$|\\mathrm|\\alpha/g, (t) => (t === '\\alpha' ? 'alpha' : '')));
      return [
        `    # -------------------------------------------------------------------------`,
        `    # Step ${idx + 1}/${wf.steps.length}: ${cleanTitle} (${step.labBadge})`,
        `    # Goal: ${step.description.replace(/\$/g, '').replace(/\\mathrm\{([^}]*)\}/g, '$1').replace(/\\alpha/g, 'alpha')}`,
        `    # Expected output: ${step.expectedOutput.replace(/\$/g, '')}`,
        `    # -------------------------------------------------------------------------`,
        ...step.pythonSnippet.split('\n').map((line) => `    ${line}`),
      ].join('\n');
    })
    .join('\n\n');

  return [
    `#!/usr/bin/env python3`,
    `"""`,
    `Cosmic Gas Studio -- Guided Science Workflow Pipeline`,
    `Workflow : ${wf.title} (${wf.id})`,
    `Scale    : ${scale} | Target: ${objectName} (${suite})`,
    `Share URL: ${buildWorkflowShareUrl(wf.id, 0)}`,
    `"""`,
    ``,
    `from cgs_client import StudioClient`,
    ``,
    `API_BASE = ${JSON.stringify(apiBase)}`,
    `OBJECT_ID = ${JSON.stringify(objectId)}`,
    `SCALE = ${JSON.stringify(scale)}`,
    `REDSHIFT = ${redshift.toFixed(4)}`,
    `IMPACT_KPC = ${bKpc.toFixed(2)}`,
    `ACTIVE_FIELD = ${JSON.stringify(activeField)}`,
    ``,
    ``,
    `def run_workflow() -> None:`,
    `    client = StudioClient(base_url=API_BASE)`,
    `    print(f"Running workflow '${wf.id}' on {OBJECT_ID} (scale={SCALE}, z={REDSHIFT:.3f})")`,
    ``,
    stepBlocks,
    ``,
    `    print("Workflow '${wf.id}' finished cleanly.")`,
    ``,
    ``,
    `if __name__ == "__main__":`,
    `    run_workflow()`,
    ``,
  ].join('\n');
}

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

    const validActive =
      typeof parsed.activeWorkflowId === 'string' && getWorkflowById(parsed.activeWorkflowId)
        ? parsed.activeWorkflowId
        : null;
    const activeWf = validActive ? getWorkflowById(validActive) : null;
    const maxIdx = activeWf ? activeWf.steps.length - 1 : 0;
    const currentStepIndex =
      typeof parsed.currentStepIndex === 'number' && Number.isFinite(parsed.currentStepIndex)
        ? Math.max(0, Math.min(maxIdx, Math.trunc(parsed.currentStepIndex)))
        : 0;

    const completedMap: Record<string, string[]> = {};
    if (parsed.completedStepsByWorkflow && typeof parsed.completedStepsByWorkflow === 'object') {
      for (const [wfId, stepIds] of Object.entries(parsed.completedStepsByWorkflow)) {
        const wf = getWorkflowById(wfId);
        if (!wf || !Array.isArray(stepIds)) continue;
        const validSet = new Set(wf.steps.map((s) => s.id));
        const filtered = Array.from(
          new Set(stepIds.filter((s): s is string => typeof s === 'string' && validSet.has(s))),
        );
        if (filtered.length > 0) {
          completedMap[wfId] = filtered;
        }
      }
    }

    return {
      activeWorkflowId: validActive,
      currentStepIndex,
      completedStepsByWorkflow: completedMap,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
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
    return getWorkflowById(this.state.activeWorkflowId);
  }

  getCurrentStep(): WorkflowStepDef | null {
    const wf = this.getActiveWorkflow();
    if (!wf) return null;
    const idx = Math.max(0, Math.min(wf.steps.length - 1, this.state.currentStepIndex));
    return wf.steps[idx] ?? null;
  }

  getCompletedStepIds(workflowId: string): string[] {
    return this.state.completedStepsByWorkflow[workflowId] ?? [];
  }

  getCompletedCount(workflowId: string): number {
    return this.getCompletedStepIds(workflowId).length;
  }

  isStepCompleted(workflowId: string, stepId: string): boolean {
    return this.getCompletedStepIds(workflowId).includes(stepId);
  }

  getNextIncompleteStepIndex(workflowId: string): number {
    const wf = getWorkflowById(workflowId);
    if (!wf) return 0;
    const done = new Set(this.getCompletedStepIds(workflowId));
    const idx = wf.steps.findIndex((s) => !done.has(s.id));
    return idx >= 0 ? idx : wf.steps.length - 1;
  }

  startWorkflow(workflowId: string, stepIndex?: number): ScienceWorkflowDef | null {
    const wf = getWorkflowById(workflowId);
    if (!wf) return null;
    const resolvedIdx =
      typeof stepIndex === 'number' && Number.isFinite(stepIndex)
        ? Math.max(0, Math.min(wf.steps.length - 1, Math.trunc(stepIndex)))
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
    if (!wf) return null;
    const clamped = Math.max(0, Math.min(wf.steps.length - 1, Math.trunc(stepIndex)));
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
    if (!wf || !wf.steps.some((s) => s.id === stepId)) return;
    const prev = this.getCompletedStepIds(workflowId);
    if (prev.includes(stepId)) return;
    this.state = {
      ...this.state,
      completedStepsByWorkflow: {
        ...this.state.completedStepsByWorkflow,
        [workflowId]: [...prev, stepId],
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
      return { workflow: null, completedWorkflow: false, nextStep: null, nextStepIndex: 0 };
    }
    const curIdx = Math.max(0, Math.min(wf.steps.length - 1, this.state.currentStepIndex));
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
    delete nextMap[workflowId];
    this.state = {
      ...this.state,
      currentStepIndex: this.state.activeWorkflowId === workflowId ? 0 : this.state.currentStepIndex,
      completedStepsByWorkflow: nextMap,
      updatedAt: Date.now(),
    };
    this.persistAndNotify(this.state.activeWorkflowId === workflowId);
  }

  closeActiveWorkflow(): void {
    if (this.state.activeWorkflowId === null) return;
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
    const wf = this.startWorkflow(parsed.workflowId, parsed.stepIndex);
    if (!wf) return null;
    return { workflow: wf, stepIndex: parsed.stepIndex, explicitStep: parsed.explicitStep };
  }
}

export const workflowEngine = new WorkflowEngine();
