import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import {
  SCIENCE_EXPLAINER_CARDS,
  getScienceExplainer,
  readExplainerCollapsed,
  readShowExplanationsOverride,
  shouldDisplayPhysicalIntuition,
  subscribeShowExplanations,
  toggleShowExplanationsPreference,
  writeExplainerCollapsed,
} from '../lib/scienceExplainer';
import { syncSwipePillIndicator } from '../lib/swipePill';
import { filterToolkitSpecs, getToolkitRegistry } from '../lib/toolkitRegistry';
import {
  favoriteKeyForLab,
  favoriteKeyForToolkit,
  getLabFavorites,
  sortWithFavoritesFirst,
  subscribeLabFavorites,
  toggleLabFavorite,
} from '../state/labFavorites';
import { store } from '../state/store';
import { workspaceRouter } from '../state/workspaceRouter';
import { escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg, type IconName } from './IconSprite';

export type LabsHubCategoryId =
  | 'all'
  | 'cgm-spectroscopy'
  | 'galaxy-ism'
  | 'high-energy'
  | 'cosmology-exoplanets'
  | 'data-compute';

export type LabHubScienceCategory = Exclude<LabsHubCategoryId, 'all'>;

export interface LabsHubCategoryMeta {
  id: LabsHubCategoryId;
  label: string;
}

export const LABS_HUB_CATEGORIES: readonly LabsHubCategoryMeta[] = [
  { id: 'all', label: 'All' },
  { id: 'cgm-spectroscopy', label: 'CGM & Spectroscopy' },
  { id: 'galaxy-ism', label: 'Galaxy, ISM & Stars' },
  { id: 'high-energy', label: 'High-Energy & Clusters' },
  { id: 'cosmology-exoplanets', label: 'Cosmology & Exoplanets' },
  { id: 'data-compute', label: 'Data & Compute' },
] as const;

export type LabHubActionKey =
  | 'onOpenVoigtLab'
  | 'onOpenVpfitToolkit'
  | 'onOpenCloudyToolkit'
  | 'onOpenReboundToolkit'
  | 'onOpenColossusToolkit'
  | 'onOpenPynbodyToolkit'
  | 'onOpenBlindFinder'
  | 'onOpenBayesianLab'
  | 'onOpenIonZoom'
  | 'onOpenLyaMcrt'
  | 'onOpenMultiSimCompare'
  | 'onOpenTridentYtToolkit'
  | 'onOpenSwiftToolkit'
  | 'onOpenHalotoolsToolkit'
  | 'onOpenGalpyToolkit'
  | 'onOpenScalingExplorer'
  | 'onOpenIfuViewer'
  | 'onOpenFrbTomography'
  | 'onOpenJwstAlma'
  | 'onOpenJwstNebular'
  | 'onOpenExplainer'
  | 'onOpenOutflowsLab'
  | 'onOpenDiskIsm'
  | 'onOpenStarforgeGmc'
  | 'onOpenChemEvo'
  | 'onOpenPdrAstrochem'
  | 'onOpenGalacticDynamics'
  | 'onOpenMockSps'
  | 'onOpenBagpipesToolkit'
  | 'onOpenPpxfToolkit'
  | 'onOpenProspectorToolkit'
  | 'onOpenRadexToolkit'
  | 'onOpenMesaToolkit'
  | 'onOpenAthenaToolkit'
  | 'onOpenCigaleToolkit'
  | 'onOpenEnzoGrackleToolkit'
  | 'onOpenRamsesToolkit'
  | 'onOpenLenstronomyToolkit'
  | 'onOpenArepoSublinkToolkit'
  | 'onOpenPhoebeToolkit'
  | 'onOpenGizmoFireToolkit'
  | 'onOpenEmceeDynestyToolkit'
  | 'onOpenSedFitter'
  | 'onOpenTimeSeries'
  | 'onOpenScaleLadder'
  | 'onOpenMergerHistory'
  | 'onOpenMorphEnv'
  | 'onOpenGalfitToolkit'
  | 'onOpenMhdTopology'
  | 'onOpenDustPolarization'
  | 'onOpenSkirtToolkit'
  | 'onOpenProtoDisk'
  | 'onOpenStellarWind'
  | 'onOpenEazySextractor'
  | 'onOpenPynebToolkit'
  | 'onOpenXrismSz'
  | 'onOpenGwSmbh'
  | 'onOpenAgnSmbh'
  | 'onOpenXrayBinary'
  | 'onOpenXspecToolkit'
  | 'onOpenNeutronStar'
  | 'onOpenBlazarNeutrino'
  | 'onOpenGrbAfterglow'
  | 'onOpenCosmicRays'
  | 'onOpenTransients'
  | 'onOpenRadioObservatory'
  | 'onOpenShocksCavities'
  | 'onOpenMultiMessenger'
  | 'onOpenLssBao'
  | 'onOpenCambClassToolkit'
  | 'onOpenCamelsSuite'
  | 'onOpenCmbSpectra'
  | 'onOpenReionization'
  | 'onOpenIgmEor'
  | 'onOpenCosmoEvolution'
  | 'onOpenDmHaloLab'
  | 'onOpenSubstructureLab'
  | 'onOpenRockstarToolkit'
  | 'onOpenLensingPhaseSpace'
  | 'onOpenExoplanetSpec'
  | 'onOpenHabitabilityEbm'
  | 'onOpenStellarEvo'
  | 'onOpenUniversalImporter'
  | 'onOpenHdf5'
  | 'onOpenRemoteCompute'
  | 'onOpenProjectBundler'
  | 'onOpenFigureComposer'
  | 'onOpenExport'
  | 'onOpenMlPhaseSpace'
  | 'onOpenVoInterop'
  | 'onOpenArchiveCollector'
  | 'onOpenMacroRecorder'
  | 'onOpenWorkflowWorkbench'
  | 'onOpenAdaptiveLod'
  | 'onOpenPerfProfiler'
  | 'onToggleNotebookConsole'
  | 'onOpenAgentDashboard'
  | 'onToggleLocalTerminal'
  | 'onStartMissionBeginnerHalo'
  | 'onStartMissionFitsGalaxy';

export type LabsHubActions = Partial<Record<LabHubActionKey, () => void>>;

export interface LabsHubToolkitCallbacks {
  onPopOutToolkit?: (toolkitId: string) => void;
  onOpenToolkit?: (toolkitId: string) => void;
}

export type LabsHubModalOptions = LabsHubActions & LabsHubToolkitCallbacks;

export interface StarterMission {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly badge: string;
  readonly actionKey: LabHubActionKey;
  readonly fallbackActionKey?: LabHubActionKey;
  readonly icon: IconName;
}

export const FIRST_60_SECONDS_MISSIONS: readonly StarterMission[] = [
  {
    id: 'mission-beginner-halo',
    title: "Beginner: See a Galaxy's Invisible Halo",
    summary: 'Open the 3D galaxy halo in Explorer mode with guided sightline intuition.',
    badge: 'Beginner',
    actionKey: 'onStartMissionBeginnerHalo',
    fallbackActionKey: 'onOpenExplainer',
    icon: 'explainer',
  },
  {
    id: 'mission-observational-fits',
    title: 'Observational: Measure a 2D FITS Galaxy',
    summary: 'Inspect a 2D FITS galaxy with WCS coordinates, zscale stretch, and aperture tools.',
    badge: 'Observational',
    actionKey: 'onStartMissionFitsGalaxy',
    fallbackActionKey: 'onOpenIfuViewer',
    icon: 'ifu-cube',
  },
  {
    id: 'mission-spectroscopy-voigt',
    title: 'Spectroscopy: Fit a Quasar Absorption Line',
    summary: 'Launch the Voigt and AOD lab to fit column density log N and Doppler b.',
    badge: 'Spectroscopy',
    actionKey: 'onOpenVoigtLab',
    icon: 'explainer',
  },
  {
    id: 'mission-simulation-compare',
    title: 'Simulation: Compare TNG50 vs EAGLE vs SIMBA',
    summary: 'Benchmark radial CGM column density profiles across cosmological simulations.',
    badge: 'Simulation',
    actionKey: 'onOpenMultiSimCompare',
    icon: 'compare',
  },
] as const;

export interface LabHubEntry {
  id: string;
  actionKey: LabHubActionKey;
  title: string;
  description: string;
  category: LabHubScienceCategory;
  icon: IconName;
  keywords: readonly string[];
}

export const LABS_HUB_CATALOG: readonly LabHubEntry[] = [
  // 1. CGM & Spectroscopy (11)
  {
    id: 'voigt-lab',
    actionKey: 'onOpenVoigtLab',
    title: 'Voigt & AOD',
    description: 'Fit multi-component Voigt profiles and apparent optical depth.',
    category: 'cgm-spectroscopy',
    icon: 'explainer',
    keywords: ['voigt', 'aod', 'column density', 'line fitting', 'cos', 'absorber'],
  },
  {
    id: 'vpfit-toolkit',
    actionKey: 'onOpenVpfitToolkit',
    title: 'VPFIT / VoigtFit Studio',
    description: 'Tied thermal and turbulent multi-ion Voigt modeling with .f26 and VoigtFit export.',
    category: 'cgm-spectroscopy',
    icon: 'explainer',
    keywords: ['vpfit', 'voigtfit', 'f26', 'thermal', 'turbulent', 'tying', 'absorber'],
  },
  {
    id: 'blind-finder',
    actionKey: 'onOpenBlindFinder',
    title: 'Blind Line Finder',
    description: 'Detect absorption doublets and redshift systems automatically.',
    category: 'cgm-spectroscopy',
    icon: 'search',
    keywords: ['blind', 'doublet', 'redshift', 'finder', 'civ', 'mgii', 'ovi'],
  },
  {
    id: 'bayesian-lab',
    actionKey: 'onOpenBayesianLab',
    title: 'Bayesian Photoionization',
    description: 'Infer cloud density and metallicity with CLOUDY MCMC grids.',
    category: 'cgm-spectroscopy',
    icon: 'scatter',
    keywords: ['bayesian', 'mcmc', 'cloudy', 'photoionization', 'metallicity', 'posterior'],
  },
  {
    id: 'cloudy-toolkit',
    actionKey: 'onOpenCloudyToolkit',
    title: 'CLOUDY Photoionization Studio',
    description: 'Build .in decks and evaluate 10-ion fractions and cooling curves.',
    category: 'cgm-spectroscopy',
    icon: 'scatter',
    keywords: ['cloudy', 'photoionization', 'cooling', 'hm12', 'fg20', 'agn', 'hden', 'deck'],
  },
  {
    id: 'rebound-toolkit',
    actionKey: 'onOpenReboundToolkit',
    title: 'REBOUND N-Body Dynamics Studio',
    description: 'Integrate exoplanets, Kozai-Lidov triples, and binary SMBHs with WHFast and MEGNO.',
    category: 'cosmology-exoplanets',
    icon: 'scatter',
    keywords: ['rebound', 'n-body', 'symplectic', 'whfast', 'verlet', 'kozai', 'megno', 'chaos'],
  },
  {
    id: 'colossus-toolkit',
    actionKey: 'onOpenColossusToolkit',
    title: 'COLOSSUS Cosmology & Splashback Studio',
    description: 'Compute P(k), Tinker+08/Despali+16 HMF, DJ19 c(M, z), and DK14 splashback profiles.',
    category: 'cosmology-exoplanets',
    icon: 'scatter',
    keywords: ['colossus', 'cosmology', 'splashback', 'dk14', 'diemer', 'concentration', 'hmf', 'nfw', 'einasto'],
  },
  {
    id: 'pynbody-tangos',
    actionKey: 'onOpenPynbodyToolkit',
    title: 'pynbody / Tangos Halo Profiler',
    description: 'Align halos face-on/edge-on, decompose circularity, and trace Tangos merger trees.',
    category: 'galaxy-ism',
    icon: 'scatter',
    keywords: ['pynbody', 'tangos', 'halo', 'disk', 'circularity', 'rotation curve', 'toomre', 'merger tree'],
  },
  {
    id: 'ion-zoom',
    actionKey: 'onOpenIonZoom',
    title: 'Ion Zoom',
    description: 'Inspect single-ion velocity profiles, LSF, and S/N.',
    category: 'cgm-spectroscopy',
    icon: 'search',
    keywords: ['ion', 'zoom', 'velocity', 'lsf', 'spectrum', 'absorber'],
  },
  {
    id: 'lya-mcrt',
    actionKey: 'onOpenLyaMcrt',
    title: 'Lyα Radiative Transfer',
    description: 'Simulate resonant Lyman-alpha scattering and escape fractions.',
    category: 'cgm-spectroscopy',
    icon: 'explainer',
    keywords: ['lya', 'lyman', 'mcrt', 'radiative transfer', 'scattering', 'escape'],
  },
  {
    id: 'multisim-compare',
    actionKey: 'onOpenMultiSimCompare',
    title: 'Multi-Sim Compare',
    description: 'Compare TNG50, FIRE-2, SIMBA, and EAGLE CGM profiles.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['compare', 'tng50', 'fire', 'simba', 'eagle', 'benchmark'],
  },
  {
    id: 'trident-yt',
    actionKey: 'onOpenTridentYtToolkit',
    title: 'yt / Trident / SALSA Studio',
    description: 'Multi-code light-ray preview, LSF mock spectra, and Python script export.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['yt', 'trident', 'salsa', 'turk', 'hummels', 'boyd', 'light ray', 'tng', 'fire', 'eagle', 'simba', 'enzo', 'ramses', 'swift'],
  },
  {
    id: 'swift',
    actionKey: 'onOpenSwiftToolkit',
    title: 'SWIFT / swiftsimio SPH Studio',
    description: 'EAGLE-XL, COLIBRE, and FLAMINGO baryon fractions, GSMF, SFRD(z), and phase diagrams.',
    category: 'cosmology-exoplanets',
    icon: 'compare',
    keywords: ['swift', 'swiftsimio', 'velociraptor', 'soap', 'eagle-xl', 'colibre', 'flamingo', 'sph', 'sphenix', 'baryon fraction', 'gsmf', 'sfrd'],
  },
  {
    id: 'galpy-gala',
    actionKey: 'onOpenGalpyToolkit',
    title: 'galpy / gala Dynamics Studio',
    description: 'MWPotential2014 + rotating bar orbits, Staeckel actions, and Fardal+15 tidal streams.',
    category: 'galaxy-ism',
    icon: 'compare',
    keywords: ['galpy', 'gala', 'bovy', 'price-whelan', 'orbit', 'staeckel', 'action', 'jacobi', 'stream', 'fardal', 'gd-1', 'pal5', 'bar'],
  },
  {
    id: 'camels-suite',
    actionKey: 'onOpenCamelsSuite',
    title: 'CAMELS Feedback Suite',
    description: 'Compare IllustrisTNG, SIMBA, and Astrid across 1P and LH feedback parameters.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['camels', 'illustristng', 'simba', 'astrid', 'feedback', 'agn', 'sn', '1p', 'lh', 'baryon'],
  },
  {
    id: 'scaling-explorer',
    actionKey: 'onOpenScalingExplorer',
    title: 'Scaling Relations',
    description: 'Plot column density, covering fraction, and halo mass trends.',
    category: 'cgm-spectroscopy',
    icon: 'scatter',
    keywords: ['scaling', 'covering fraction', 'halo mass', 'impact parameter', 'atlas'],
  },
  {
    id: 'ifu-viewer',
    actionKey: 'onOpenIfuViewer',
    title: 'IFU Viewer',
    description: 'Inspect 3D MUSE and KCWI emission cubes and spaxels.',
    category: 'cgm-spectroscopy',
    icon: 'ifu-cube',
    keywords: ['ifu', 'muse', 'kcwi', 'cube', 'spaxel', 'emission'],
  },
  {
    id: 'frb-tomography',
    actionKey: 'onOpenFrbTomography',
    title: 'FRB Tomography',
    description: 'Compute dispersion measure and CGM electron density budgets.',
    category: 'cgm-spectroscopy',
    icon: 'radio-dish',
    keywords: ['frb', 'dispersion measure', 'dm', 'electron', 'tomography', 'macquart'],
  },
  {
    id: 'jwst-alma',
    actionKey: 'onOpenJwstAlma',
    title: 'JWST & ALMA Photometry',
    description: 'Synthesize rest-frame UV/IR and sub-mm line photometry.',
    category: 'cgm-spectroscopy',
    icon: 'jwst-prism',
    keywords: ['jwst', 'alma', 'nircam', 'nirspec', 'photometry', 'submm'],
  },
  {
    id: 'jwst-nebular',
    actionKey: 'onOpenJwstNebular',
    title: 'JWST BPT & Nebular Diagnostics',
    description: 'Analyze NIRSpec/MIRI BPT, VO87, WHAN, direct Tₑ, and doublet nₑ.',
    category: 'cgm-spectroscopy',
    icon: 'jwst-prism',
    keywords: ['jwst', 'nirspec', 'miri', 'bpt', 'vo87', 'whan', 'metallicity', 'te', 'ne'],
  },
  {
    id: 'spectrum-explainer',
    actionKey: 'onOpenExplainer',
    title: 'Spectrum Explainer',
    description: 'Trace sightline radiative transfer from gas cells to flux.',
    category: 'cgm-spectroscopy',
    icon: 'explainer',
    keywords: ['explainer', 'radiative transfer', 'optical depth', 'sightline', 'guide'],
  },

  // 2. Galaxy, ISM & Stars (15)
  {
    id: 'outflows-lab',
    actionKey: 'onOpenOutflowsLab',
    title: 'Galactic Outflows',
    description: 'Model multiphase biconical winds and mass loading factors.',
    category: 'galaxy-ism',
    icon: 'shockwave',
    keywords: ['outflows', 'winds', 'mass loading', 'biconical', 'feedback'],
  },
  {
    id: 'disk-ism',
    actionKey: 'onOpenDiskIsm',
    title: 'Disk & ISM Slab',
    description: 'Explore TIGRESS multiphase turbulence and vertical scale heights.',
    category: 'galaxy-ism',
    icon: 'folder-layers',
    keywords: ['disk', 'ism', 'tigress', 'turbulence', 'multiphase', 'slab'],
  },
  {
    id: 'starforge-gmc',
    actionKey: 'onOpenStarforgeGmc',
    title: 'STARFORGE GMC',
    description: 'Analyze giant molecular cloud collapse and IMF assembly.',
    category: 'galaxy-ism',
    icon: 'star',
    keywords: ['starforge', 'gmc', 'molecular cloud', 'star formation', 'imf'],
  },
  {
    id: 'chem-evo',
    actionKey: 'onOpenChemEvo',
    title: 'Chemical Evolution',
    description: 'Track alpha-element enrichment, SN Ia delays, and metallicity.',
    category: 'galaxy-ism',
    icon: 'scatter',
    keywords: ['chemical', 'metallicity', 'alpha', 'supernova', 'enrichment'],
  },
  {
    id: 'pdr-astrochem',
    actionKey: 'onOpenPdrAstrochem',
    title: 'PDR & Astrochemistry',
    description: 'Solve photodissociation regions, CO, and [C II] cooling.',
    category: 'galaxy-ism',
    icon: 'hex',
    keywords: ['pdr', 'astrochemistry', 'co', 'cii', 'molecular', 'cooling'],
  },
  {
    id: 'galactic-dynamics',
    actionKey: 'onOpenGalacticDynamics',
    title: 'Galactic Dynamics',
    description: 'Compute rotation curves, Jeans equilibria, and Toomre Q.',
    category: 'galaxy-ism',
    icon: 'morph-web',
    keywords: ['dynamics', 'rotation curve', 'jeans', 'toomre', 'orbits'],
  },
  {
    id: 'mock-sps',
    actionKey: 'onOpenMockSps',
    title: 'Mock SPS & SEDs',
    description: 'Generate stellar population spectra and dust-attenuated SEDs.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['sps', 'sed', 'stellar population', 'dust', 'attenuation'],
  },
  {
    id: 'bagpipes-toolkit',
    actionKey: 'onOpenBagpipesToolkit',
    title: 'Bagpipes Galaxy Studio',
    description: 'Model spectro-photometric SEDs, SFHs, dust, and export run_bagpipes.py.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['bagpipes', 'sfh', 'sed', 'photometry', 'quenching', 'carnall', 'salim', 'calzetti'],
  },
  {
    id: 'ppxf-toolkit',
    actionKey: 'onOpenPpxfToolkit',
    title: 'pPXF Kinematics Studio',
    description: 'Fit Gauss-Hermite stellar LOSVD and nebular emission lines.',
    category: 'cgm-spectroscopy',
    icon: 'jwst-prism',
    keywords: ['ppxf', 'losvd', 'kinematics', 'gauss-hermite', 'sigma', 'cappellari', 'emission'],
  },
  {
    id: 'prospector-toolkit',
    actionKey: 'onOpenProspectorToolkit',
    title: 'Prospector SED Studio',
    description: 'Dual-engine FSPS SED modeling, continuity SFH, and dynesty script export.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['prospector', 'fsps', 'sed', 'sfh', 'dynesty', 'kriek', 'agn'],
  },
  {
    id: 'radex-toolkit',
    actionKey: 'onOpenRadexToolkit',
    title: 'RADEX / DESPOTIC RT Studio',
    description: 'Non-LTE molecular line radiative transfer, CO SLED, T_ex, and optical depth diagnostics.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['radex', 'despotic', 'lvg', 'non-lte', 'co', 'sled', 'hcn', 'hco+', 'cs', 'molecular'],
  },
  {
    id: 'mesa-toolkit',
    actionKey: 'onOpenMesaToolkit',
    title: 'MESA Stellar Evolution Studio',
    description: '1D stellar evolution tracks, HR diagram, Kippenhahn interior zones, and MESA inlist export.',
    category: 'galaxy-ism',
    icon: 'timeseries',
    keywords: ['mesa', 'stellar evolution', 'kippenhahn', 'hr diagram', 'overshooting', 'reimers', 'dutch'],
  },
  {
    id: 'cigale-toolkit',
    actionKey: 'onOpenCigaleToolkit',
    title: 'CIGALE UV-to-Radio SED',
    description: 'Energy-balance stellar, dust, AGN torus, and radio SEDs with pcigale.ini export.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['cigale', 'sed', 'energy balance', 'dl2014', 'dale2014', 'skirtor', 'radio', 'pcigale'],
  },
  {
    id: 'ramses-toolkit',
    actionKey: 'onOpenRamsesToolkit',
    title: 'RAMSES / Pymses AMR Studio',
    description: 'Adaptive octree refinement, Truelove Jeans floor, RT/MHD turbulent SFE, and ramses.nml export.',
    category: 'galaxy-ism',
    icon: 'sliders',
    keywords: ['ramses', 'pymses', 'amr', 'octree', 'truelove', 'jeans', 'mhd', 'rt', 'mach', 'nml'],
  },
  {
    id: 'lenstronomy-toolkit',
    actionKey: 'onOpenLenstronomyToolkit',
    title: 'lenstronomy Strong Lensing',
    description: 'SIE + external shear + NFW subhalo strong lensing maps, caustics, and H0 time-delay cosmography.',
    category: 'cosmology-exoplanets',
    icon: 'morph-web',
    keywords: ['lenstronomy', 'strong lensing', 'einstein ring', 'quad quasar', 'caustics', 'fermat', 'h0'],
  },
  {
    id: 'arepo-sublink-toolkit',
    actionKey: 'onOpenArepoSublinkToolkit',
    title: 'AREPO / SubLink Studio',
    description: 'Moving-mesh Voronoi cells, TNG SMBH kinetic vs thermal quenching, and SubLink merger trees.',
    category: 'galaxy-ism',
    icon: 'history-tree',
    keywords: ['arepo', 'sublink', 'voronoi', 'moving mesh', 'tng', 'illustris', 'merger tree', 'ex-situ'],
  },
  {
    id: 'phoebe-toolkit',
    actionKey: 'onOpenPhoebeToolkit',
    title: 'PHOEBE Eclipsing Binary Studio',
    description: 'Roche-potential binary geometry, limb-darkened light curves, and Keplerian RVs.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['phoebe', 'eclipsing', 'binary', 'roche', 'light curve', 'rv', 'algol', 'w uma'],
  },
  {
    id: 'gizmo-fire-toolkit',
    actionKey: 'onOpenGizmoFireToolkit',
    title: 'GIZMO / FIRE-2 Outflow Studio',
    description: 'Dual-engine bursty SFH, feedback loading, multiphase CGM outflows, and KS depletion.',
    category: 'galaxy-ism',
    icon: 'morph-web',
    keywords: ['gizmo', 'fire', 'fire-2', 'outflow', 'feedback', 'sfh', 'cgm', 'wetzel', 'hopkins'],
  },
  {
    id: 'emcee-dynesty-toolkit',
    actionKey: 'onOpenEmceeDynestyToolkit',
    title: 'emcee / dynesty Bayesian Studio',
    description: 'Affine-invariant ensemble MCMC, dynamic nested sampling log-evidence, and corner posteriors.',
    category: 'data-compute',
    icon: 'scatter',
    keywords: ['emcee', 'dynesty', 'mcmc', 'nested sampling', 'bayesian', 'evidence', 'bayes factor', 'corner'],
  },
  {
    id: 'sed-fitter',
    actionKey: 'onOpenSedFitter',
    title: 'Broadband SED MCMC Fitter',
    description: 'Bayesian affine-invariant MCMC broadband SED fitting with delayed-tau SFH, dust, AGN, and Madau IGM.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['sed', 'mcmc', 'prospector', 'bagpipes', 'photometry', 'sfh', 'dust', 'agn', 'igm', 'jwst'],
  },
  {
    id: 'time-series',
    actionKey: 'onOpenTimeSeries',
    title: 'Time-Series Studio',
    description: 'Scrub halo evolution across snapshots and star-formation bursts.',
    category: 'galaxy-ism',
    icon: 'timeseries',
    keywords: ['time series', 'snapshots', 'evolution', 'history', 'animation'],
  },
  {
    id: 'scale-ladder',
    actionKey: 'onOpenScaleLadder',
    title: 'Cosmic Scale Ladder',
    description: 'Navigate physical regimes from parsec clouds to cosmic web.',
    category: 'galaxy-ism',
    icon: 'sliders',
    keywords: ['scale', 'ladder', 'ism', 'cgm', 'icm', 'igm'],
  },
  {
    id: 'merger-history',
    actionKey: 'onOpenMergerHistory',
    title: 'Merger Trees',
    description: 'Inspect halo assembly histories, progenitors, and major mergers.',
    category: 'galaxy-ism',
    icon: 'history-tree',
    keywords: ['merger', 'tree', 'progenitor', 'assembly', 'sublink'],
  },
  {
    id: 'morph-env',
    actionKey: 'onOpenMorphEnv',
    title: 'Morphology & Environment',
    description: 'Measure CAS, Gini-M20, Sersic profiles, and local density.',
    category: 'galaxy-ism',
    icon: 'morph-web',
    keywords: ['morphology', 'sersic', 'gini', 'environment', 'cas'],
  },
  {
    id: 'galfit-toolkit',
    actionKey: 'onOpenGalfitToolkit',
    title: 'GALFIT / statmorph Studio',
    description: '2D Sersic and disk fitting, PSF convolution, CAS, Gini-M20, and galfit.feedme export.',
    category: 'galaxy-ism',
    icon: 'morph-web',
    keywords: ['galfit', 'statmorph', 'sersic', 'morphology', 'gini', 'm20', 'cas', 'feedme'],
  },
  {
    id: 'mhd-topology',
    actionKey: 'onOpenMhdTopology',
    title: 'MHD Field Topology',
    description: 'Visualize magnetic streamlines, plasma beta, and Faraday RM.',
    category: 'galaxy-ism',
    icon: 'mhd-field',
    keywords: ['mhd', 'magnetic', 'plasma beta', 'faraday', 'streamlines'],
  },
  {
    id: 'athena-toolkit',
    actionKey: 'onOpenAthenaToolkit',
    title: 'Athena++ / PLUTO MHD Studio',
    description: '1D/2D HLL and HLLD grid MHD shocks, Sedov-Taylor blast, and Kelvin-Helmholtz.',
    category: 'galaxy-ism',
    icon: 'mhd-field',
    keywords: ['athena', 'pluto', 'mhd', 'hlld', 'hll', 'sod', 'brio-wu', 'sedov', 'kelvin-helmholtz'],
  },
  {
    id: 'dust-polarization',
    actionKey: 'onOpenDustPolarization',
    title: 'Dust Polarization',
    description: 'Compute Stokes Q/U maps and grain alignment in dense gas.',
    category: 'galaxy-ism',
    icon: 'mhd-field',
    keywords: ['dust', 'polarization', 'stokes', 'magnetic', 'planck'],
  },
  {
    id: 'skirt-radmc3d-toolkit',
    actionKey: 'onOpenSkirtToolkit',
    title: 'SKIRT / RADMC-3D Studio',
    description: '3D dust radiative transfer, UV-to-mm SED, mock ALMA maps, and .ski export.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['skirt', 'radmc3d', 'dust', 'radiative transfer', 'sed', 'alma', 'attenuation', 'ski'],
  },
  {
    id: 'proto-disk',
    actionKey: 'onOpenProtoDisk',
    title: 'Protoplanetary Disk',
    description: 'Model Keplerian disk temperature, snowlines, and dust traps.',
    category: 'galaxy-ism',
    icon: 'morph-web',
    keywords: ['protoplanetary', 'disk', 'snowline', 'alma', 'keplerian'],
  },
  {
    id: 'stellar-wind',
    actionKey: 'onOpenStellarWind',
    title: 'Stellar Winds & Bubbles',
    description: 'Simulate O-star wind bubbles and Weaver shock expansion.',
    category: 'galaxy-ism',
    icon: 'shockwave',
    keywords: ['stellar wind', 'bubble', 'weaver', 'feedback', 'shock'],
  },
  {
    id: 'eazy-sextractor',
    actionKey: 'onOpenEazySextractor',
    title: 'EAZY Photo-z & SExtractor/SEP',
    description: 'Estimate NNLS p(z) posteriors and extract 2D Kron photometry.',
    category: 'galaxy-ism',
    icon: 'search',
    keywords: ['eazy', 'photo-z', 'sextractor', 'sep', 'kron', 'deblend', 'photometry', 'catalog'],
  },
  {
    id: 'pyneb-toolkit',
    actionKey: 'onOpenPynebToolkit',
    title: 'PyNeb Nebular Diagnostics',
    description: 'Solve 5-level nebular diagnostics, ionic abundances, and ICFs.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['pyneb', 'nebular', 'oiii', 'nii', 'sii', 'oii', 'ariv', 'abundance', 'icf'],
  },

  // 3. High-Energy & Clusters (12)
  {
    id: 'xrism-sz',
    actionKey: 'onOpenXrismSz',
    title: 'XRISM & SZ Clusters',
    description: 'Synthesize high-resolution X-ray microcalorimeter and tSZ maps.',
    category: 'high-energy',
    icon: 'shockwave',
    keywords: ['xrism', 'sz', 'cluster', 'icm', 'xray', 'microcalorimeter'],
  },
  {
    id: 'gw-smbh',
    actionKey: 'onOpenGwSmbh',
    title: 'GW & SMBH Binaries',
    description: 'Compute LISA and PTA gravitational-wave strains from mergers.',
    category: 'high-energy',
    icon: 'explainer',
    keywords: ['gw', 'gravitational wave', 'smbh', 'lisa', 'pta', 'binary'],
  },
  {
    id: 'agn-smbh',
    actionKey: 'onOpenAgnSmbh',
    title: 'AGN Torus & Reverberation',
    description: 'Model broad-line region lags, accretion disks, and dusty tori.',
    category: 'high-energy',
    icon: 'scatter',
    keywords: ['agn', 'smbh', 'torus', 'reverberation', 'blr', 'accretion'],
  },
  {
    id: 'xray-binary',
    actionKey: 'onOpenXrayBinary',
    title: 'X-Ray Binaries',
    description: 'Explore accretion state transitions and reflection spectra.',
    category: 'high-energy',
    icon: 'explainer',
    keywords: ['xray', 'binary', 'xrb', 'accretion', 'corona', 'black hole'],
  },
  {
    id: 'xspec-toolkit',
    actionKey: 'onOpenXspecToolkit',
    title: 'XSPEC / Sherpa Spectral Studio',
    description: 'Fit 0.3-10 keV X-ray spectra with phabs, apec, powerlaw, and diskbb.',
    category: 'high-energy',
    icon: 'explainer',
    keywords: ['xspec', 'sherpa', 'xray', 'phabs', 'apec', 'diskbb', 'cstat', 'chandra', 'xmm', 'xrism'],
  },
  {
    id: 'neutron-star',
    actionKey: 'onOpenNeutronStar',
    title: 'Neutron Star & TOV',
    description: 'Integrate TOV mass-radius relations and tidal deformability.',
    category: 'high-energy',
    icon: 'hex',
    keywords: ['neutron star', 'tov', 'eos', 'pulsar', 'nicer'],
  },
  {
    id: 'blazar-neutrino',
    actionKey: 'onOpenBlazarNeutrino',
    title: 'Blazar & Neutrino',
    description: 'Compute leptohadronic jet SEDs and IceCube neutrino fluxes.',
    category: 'high-energy',
    icon: 'shockwave',
    keywords: ['blazar', 'neutrino', 'icecube', 'jet', 'gamma ray'],
  },
  {
    id: 'grb-afterglow',
    actionKey: 'onOpenGrbAfterglow',
    title: 'GRB Afterglow',
    description: 'Model relativistic blast-wave synchrotron light curves.',
    category: 'high-energy',
    icon: 'timeseries',
    keywords: ['grb', 'afterglow', 'synchrotron', 'blast wave', 'jet'],
  },
  {
    id: 'cosmic-rays',
    actionKey: 'onOpenCosmicRays',
    title: 'Cosmic Rays',
    description: 'Solve cosmic-ray diffusion, streaming, and gamma-ray emission.',
    category: 'high-energy',
    icon: 'mhd-field',
    keywords: ['cosmic rays', 'diffusion', 'streaming', 'fermi', 'pressure'],
  },
  {
    id: 'transients',
    actionKey: 'onOpenTransients',
    title: 'Optical Transients',
    description: 'Compare supernova, kilonova, and TDE bolometric light curves.',
    category: 'high-energy',
    icon: 'timeseries',
    keywords: ['transients', 'supernova', 'kilonova', 'tde', 'rubin', 'light curve'],
  },
  {
    id: 'radio-observatory',
    actionKey: 'onOpenRadioObservatory',
    title: 'Radio & 21 cm',
    description: 'Simulate H I 21 cm profiles, synchrotron maps, and SKA beams.',
    category: 'high-energy',
    icon: 'radio-dish',
    keywords: ['radio', '21cm', 'hi', 'ska', 'vla', 'synchrotron'],
  },
  {
    id: 'shocks-cavities',
    actionKey: 'onOpenShocksCavities',
    title: 'Shocks & AGN Cavities',
    description: 'Measure Mach numbers, X-ray cavities, and cluster heating.',
    category: 'high-energy',
    icon: 'shockwave',
    keywords: ['shocks', 'cavities', 'icm', 'agn', 'mach', 'bubbles'],
  },
  {
    id: 'multi-messenger',
    actionKey: 'onOpenMultiMessenger',
    title: 'Multi-Messenger',
    description: 'Combine EM, gravitational-wave, and neutrino horizon budgets.',
    category: 'high-energy',
    icon: 'compare',
    keywords: ['multi-messenger', 'gw', 'neutrino', 'horizon', 'counterpart'],
  },

  // 4. Cosmology & Exoplanets (12)
  {
    id: 'enzo-grackle-toolkit',
    actionKey: 'onOpenEnzoGrackleToolkit',
    title: 'Enzo / Grackle AMR & Cooling',
    description: '9-species primordial chemistry, Pop III Jeans collapse tracks, and block-AMR diagnostics.',
    category: 'cosmology-exoplanets',
    icon: 'morph-web',
    keywords: ['enzo', 'grackle', 'pygrackle', 'amr', 'pop3', 'primordial', 'cooling', 'jeans', 'minihalo'],
  },
  {
    id: 'lss-bao',
    actionKey: 'onOpenLssBao',
    title: 'LSS & BAO',
    description: 'Compute matter power spectra, BAO peaks, and growth rates.',
    category: 'cosmology-exoplanets',
    icon: 'morph-web',
    keywords: ['lss', 'bao', 'power spectrum', 'cosmology', 'desi', 'clustering'],
  },
  {
    id: 'camb-class-toolkit',
    actionKey: 'onOpenCambClassToolkit',
    title: 'CAMB / CLASS Boltzmann Studio',
    description: 'Compute CMB TT/TE/EE/BB, lensing, and matter P(k,z) with massive neutrinos and w0-wa.',
    category: 'cosmology-exoplanets',
    icon: 'morph-web',
    keywords: ['camb', 'class', 'classy', 'boltzmann', 'cmb', 'pk', 'halofit', 'hmcode', 'neutrinos', 'w0wa'],
  },
  {
    id: 'halotools',
    actionKey: 'onOpenHalotoolsToolkit',
    title: 'halotools / halomod HOD Studio',
    description: 'Model Zheng+07 HOD, 1h+2h galaxy P(k), projected w_p(r_p), and galaxy bias.',
    category: 'cosmology-exoplanets',
    icon: 'morph-web',
    keywords: ['halotools', 'halomod', 'hod', 'zheng07', 'clustering', 'bias', 'satellite', 'sdss', 'boss', 'desi'],
  },
  {
    id: 'cmb-spectra',
    actionKey: 'onOpenCmbSpectra',
    title: 'CMB Power Spectra',
    description: 'Explore TT, TE, EE acoustic peaks and cosmological parameters.',
    category: 'cosmology-exoplanets',
    icon: 'explainer',
    keywords: ['cmb', 'planck', 'acoustic', 'power spectrum', 'cosmology'],
  },
  {
    id: 'reionization',
    actionKey: 'onOpenReionization',
    title: 'Reionization',
    description: 'Model ionized bubble topology and 21 cm global signal.',
    category: 'cosmology-exoplanets',
    icon: 'radio-dish',
    keywords: ['reionization', 'eor', '21cm', 'bubbles', 'escape fraction'],
  },
  {
    id: 'igm-eor',
    actionKey: 'onOpenIgmEor',
    title: 'IGM & Lyman-α Forest',
    description: 'Analyze IGM temperature-density relations and Gunn-Peterson troughs.',
    category: 'cosmology-exoplanets',
    icon: 'explainer',
    keywords: ['igm', 'eor', 'lyman alpha forest', 'gunn-peterson', 'whim'],
  },
  {
    id: 'cosmo-evolution',
    actionKey: 'onOpenCosmoEvolution',
    title: 'Cosmological Evolution',
    description: 'Track cosmic SFRD, stellar mass density, and baryon budgets.',
    category: 'cosmology-exoplanets',
    icon: 'timeseries',
    keywords: ['cosmological', 'sfrd', 'madau', 'redshift', 'baryon'],
  },
  {
    id: 'dm-halo-lab',
    actionKey: 'onOpenDmHaloLab',
    title: 'Dark Matter Halos',
    description: 'Fit NFW, Einasto, and Burkert density and concentration profiles.',
    category: 'cosmology-exoplanets',
    icon: 'hex',
    keywords: ['dark matter', 'nfw', 'einasto', 'halo', 'concentration'],
  },
  {
    id: 'substructure-lab',
    actionKey: 'onOpenSubstructureLab',
    title: 'Halo Substructure',
    description: 'Inspect satellite mass functions, tidal stripping, and streams.',
    category: 'cosmology-exoplanets',
    icon: 'scatter',
    keywords: ['substructure', 'satellites', 'subhalos', 'streams', 'tidal'],
  },
  {
    id: 'rockstar-toolkit',
    actionKey: 'onOpenRockstarToolkit',
    title: 'ROCKSTAR / Consistent-Trees',
    description: 'Find 6D phase-space halos, subhalos, spin, SHMF, and merger-tree MAH.',
    category: 'cosmology-exoplanets',
    icon: 'hex',
    keywords: ['rockstar', 'consistent-trees', 'fof', 'phase-space', 'halo', 'subhalo', 'shmf', 'mah', 'spin'],
  },
  {
    id: 'lensing-phase-space',
    actionKey: 'onOpenLensingPhaseSpace',
    title: 'Gravitational Lensing',
    description: 'Compute convergence, shear, Einstein radii, and caustics.',
    category: 'cosmology-exoplanets',
    icon: 'morph-web',
    keywords: ['lensing', 'einstein', 'convergence', 'shear', 'caustic'],
  },
  {
    id: 'exoplanet-spec',
    actionKey: 'onOpenExoplanetSpec',
    title: 'Exoplanet JWST Spectra',
    description: 'Simulate transmission spectra with H2O, CO2, and CH4 bands.',
    category: 'cosmology-exoplanets',
    icon: 'jwst-prism',
    keywords: ['exoplanet', 'jwst', 'transmission', 'atmosphere', 'spectrum'],
  },
  {
    id: 'habitability-ebm',
    actionKey: 'onOpenHabitabilityEbm',
    title: 'Habitability EBM',
    description: 'Solve 1D energy-balance climates and habitable-zone limits.',
    category: 'cosmology-exoplanets',
    icon: 'sun',
    keywords: ['habitability', 'ebm', 'climate', 'albedo', 'exoplanet'],
  },
  {
    id: 'stellar-evo',
    actionKey: 'onOpenStellarEvo',
    title: 'Stellar Evolution & Gaia',
    description: 'Plot isochrones, HR diagrams, and Gaia color-magnitude tracks.',
    category: 'cosmology-exoplanets',
    icon: 'star',
    keywords: ['stellar', 'isochrone', 'gaia', 'hr diagram', 'cmd'],
  },

  // 5. Data & Compute (14)
  {
    id: 'open-hdf5',
    actionKey: 'onOpenHdf5',
    title: 'Open Simulation & TNG',
    description: 'Load local HDF5, FITS, NPZ snapshots or IllustrisTNG cutouts.',
    category: 'data-compute',
    icon: 'folder',
    keywords: ['open', 'hdf5', 'fits', 'npz', 'tng', 'cutout', 'snapshot'],
  },
  {
    id: 'universal-importer',
    actionKey: 'onOpenUniversalImporter',
    title: 'Import Simulation',
    description: 'Ingest Gadget, Arepo, Gizmo, Enzo, Ramses, and Athena++ data.',
    category: 'data-compute',
    icon: 'folder-layers',
    keywords: ['import', 'gadget', 'arepo', 'gizmo', 'enzo', 'ramses', 'athena'],
  },
  {
    id: 'remote-compute',
    actionKey: 'onOpenRemoteCompute',
    title: 'Remote Compute (HPC)',
    description: 'Connect SSH clusters and submit Slurm, PBS, or LSF jobs.',
    category: 'data-compute',
    icon: 'server-cluster',
    keywords: ['remote', 'hpc', 'ssh', 'slurm', 'pbs', 'cluster', 'compute'],
  },
  {
    id: 'project-bundler',
    actionKey: 'onOpenProjectBundler',
    title: 'Project Bundle',
    description: 'Package reproducible workspaces, snapshots, and provenance.',
    category: 'data-compute',
    icon: 'folder-layers',
    keywords: ['project', 'bundle', 'reproducible', 'provenance', 'archive'],
  },
  {
    id: 'figure-composer',
    actionKey: 'onOpenFigureComposer',
    title: 'Figure Composer',
    description: 'Assemble multi-panel journal layouts with vector export.',
    category: 'data-compute',
    icon: 'file',
    keywords: ['figure', 'composer', 'journal', 'layout', 'svg', 'pdf'],
  },
  {
    id: 'export-studio',
    actionKey: 'onOpenExport',
    title: 'Export & Citations',
    description: 'Export publication figures, FITS/CSV tables, and BibTeX.',
    category: 'data-compute',
    icon: 'download',
    keywords: ['export', 'bibtex', 'citation', 'csv', 'fits', 'png', 'pdf'],
  },
  {
    id: 'ml-phase-space',
    actionKey: 'onOpenMlPhaseSpace',
    title: 'ML Phase-Space Clustering',
    description: 'Segment gas phases with UMAP, GMM, and k-means diagnostics.',
    category: 'data-compute',
    icon: 'scatter',
    keywords: ['ml', 'machine learning', 'clustering', 'umap', 'gmm', 'phase'],
  },
  {
    id: 'vo-interop',
    actionKey: 'onOpenVoInterop',
    title: 'VO Interop & SAMP',
    description: 'Exchange VOTables and connect with TOPCAT, Aladin, and DS9.',
    category: 'data-compute',
    icon: 'compare',
    keywords: ['vo', 'votable', 'samp', 'topcat', 'aladin', 'ds9', 'ivao'],
  },
  {
    id: 'archive-collector',
    actionKey: 'onOpenArchiveCollector',
    title: 'Archive Collector',
    description: 'Query MAST, NED, SIMBAD, and observational CGM catalogs.',
    category: 'data-compute',
    icon: 'search',
    keywords: ['archive', 'mast', 'ned', 'simbad', 'catalog', 'query'],
  },
  {
    id: 'macro-recorder',
    actionKey: 'onOpenMacroRecorder',
    title: 'Macro Recorder',
    description: 'Record studio actions and export Python or Jupyter scripts.',
    category: 'data-compute',
    icon: 'terminal',
    keywords: ['macro', 'recorder', 'python', 'jupyter', 'ipynb', 'batch'],
  },
  {
    id: 'workflow-workbench',
    actionKey: 'onOpenWorkflowWorkbench',
    title: 'Workflow Workbench',
    description: 'Run guided multi-step scientific analysis pipelines.',
    category: 'data-compute',
    icon: 'sliders',
    keywords: ['workflow', 'pipeline', 'guided', 'steps', 'workbench'],
  },
  {
    id: 'adaptive-lod',
    actionKey: 'onOpenAdaptiveLod',
    title: 'Adaptive LOD',
    description: 'Inspect sparse octree bricking and GPU memory budgets.',
    category: 'data-compute',
    icon: 'ifu-cube',
    keywords: ['lod', 'octree', 'svo', 'gpu', 'memory', 'bricks'],
  },
  {
    id: 'perf-profiler',
    actionKey: 'onOpenPerfProfiler',
    title: 'Performance Profiler',
    description: 'Measure frame timing, voxelization, and ray-cast throughput.',
    category: 'data-compute',
    icon: 'timeseries',
    keywords: ['performance', 'profiler', 'fps', 'benchmark', 'timing'],
  },
  {
    id: 'notebook-console',
    actionKey: 'onToggleNotebookConsole',
    title: 'Notebook Console',
    description: 'Copy reproducible Python scripts and inspect live state.',
    category: 'data-compute',
    icon: 'terminal',
    keywords: ['notebook', 'console', 'python', 'code', 'script'],
  },
  {
    id: 'agent-dashboard',
    actionKey: 'onOpenAgentDashboard',
    title: 'Agent Dashboard',
    description: 'Manage AI tasks, artifacts, skills, automations, and BYO-AI tools.',
    category: 'data-compute',
    icon: 'terminal',
    keywords: ['agent', 'ai', 'workspace', 'tasks', 'artifacts', 'skills', 'automations', 'mcp'],
  },
  {
    id: 'local-terminal',
    actionKey: 'onToggleLocalTerminal',
    title: 'Local Terminal',
    description: 'Run opt-in local CLI commands and save outputs as artifacts.',
    category: 'data-compute',
    icon: 'terminal',
    keywords: ['terminal', 'shell', 'cli', 'bash', 'python', 'squeue', 'artifact'],
  },
] as const;

export function filterLabsHubEntries(
  entries: readonly LabHubEntry[],
  category: LabsHubCategoryId,
  query: string,
): LabHubEntry[] {
  const normalizedQuery = query.trim().toLowerCase();
  const tokens = normalizedQuery.length > 0 ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  return entries.filter((entry) => {
    if (category !== 'all' && entry.category !== category) return false;
    if (tokens.length === 0) return true;
    const haystack = `${entry.title} ${entry.description} ${entry.keywords.join(' ')}`.toLowerCase();
    return tokens.every((tok) => haystack.includes(tok));
  });
}

export const LABS_HUB_PANEL_ID = 'labs-hub-panel';

export function labsHubTabId(category: LabsHubCategoryId): string {
  return `labs-hub-tab-${category}`;
}

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

export function resolveFocusTrapTarget<T>(
  focusables: readonly T[],
  active: T | null,
  containsActive: boolean,
  shiftKey: boolean,
): T | 'container' | null {
  if (focusables.length === 0) {
    return 'container';
  }
  const first = focusables[0];
  const last = focusables[focusables.length - 1];
  if (!active || !containsActive) {
    return shiftKey ? last : first;
  }
  if (focusables.length === 1) {
    return first;
  }
  if (shiftKey && active === first) {
    return last;
  }
  if (!shiftKey && active === last) {
    return first;
  }
  return null;
}

export interface FocusRestoreCandidate {
  isConnected: boolean;
  hidden?: boolean;
  tagName?: string;
  closest?: (selector: string) => unknown;
  focus: () => void;
}

export function resolveLabsHubRestoreFocusTarget<T extends FocusRestoreCandidate>(
  previouslyFocused: T | null,
  fallbackTrigger: T | null,
  isInsideClosingModal?: (el: T) => boolean,
  isVisible?: (el: T) => boolean,
): T | null {
  const isUsable = (el: T | null): el is T => {
    if (!el || !el.isConnected) return false;
    const tag = (el.tagName ?? '').toUpperCase();
    if (tag === 'BODY' || tag === 'HTML') return false;
    if (el.hidden) return false;
    if (el.closest && el.closest('[hidden]')) return false;
    if (isInsideClosingModal && isInsideClosingModal(el)) return false;
    if (isVisible && !isVisible(el)) return false;
    return true;
  };
  if (isUsable(previouslyFocused)) return previouslyFocused;
  if (isUsable(fallbackTrigger)) return fallbackTrigger;
  return null;
}

const LABS_HUB_SHORT_CATEGORY_LABELS: Record<LabHubScienceCategory, string> = {
  'cgm-spectroscopy': 'CGM & Spec',
  'galaxy-ism': 'Galaxy & ISM',
  'high-energy': 'High-Energy',
  'cosmology-exoplanets': 'Cosmo & Exo',
  'data-compute': 'Data & HPC',
};

export class LabsHubModal {
  private _unsubStore: (() => void) | null = null;
  private _unsubFavorites: (() => void) | null = null;
  readonly el: HTMLElement;
  private windowEl!: HTMLElement;
  private searchInput!: HTMLInputElement;
  private tabsWrap!: HTMLElement;
  private bodyEl!: HTMLElement;
  private gridEl!: HTMLElement;
  private countBadgeEl!: HTMLElement;
  private emptyEl!: HTMLElement;
  private missionsEl!: HTMLElement;
  private toolkitsEl!: HTMLElement;
  private toolkitsGridEl!: HTMLElement;
  private toolkitsFilterBtn!: HTMLButtonElement;
  private starredFilterBtn!: HTMLButtonElement;
  private starredCountEl!: HTMLElement;
  private intuitionStripEl!: HTMLElement;
  private intuitionBodyEl!: HTMLElement;
  private intuitionToggleBtn!: HTMLButtonElement;
  private intuitionObservableEl!: HTMLElement;
  private intuitionRegimeEl!: HTMLElement;
  private intuitionTextEl!: HTMLElement;
  private intuitionPillsEl!: HTMLElement;
  private showExplanationsBtn!: HTMLButtonElement;
  private activeCategory: LabsHubCategoryId = 'all';
  private toolkitsOnly = false;
  private starredOnly = false;
  private activeIntuitionId: string = SCIENCE_EXPLAINER_CARDS[0].id;
  private intuitionCollapsed = false;
  private searchQuery = '';
  private openState = false;
  private previouslyFocused: HTMLElement | null = null;
  private keydownHandler: (e: KeyboardEvent) => void;

  constructor(private readonly actions: LabsHubModalOptions) {
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop labs-hub-backdrop';
    this.el.dataset.labsHubModal = 'true';
    this.keydownHandler = (e: KeyboardEvent) => this.handleKeydown(e);
    this.intuitionCollapsed = readExplainerCollapsed('labs-hub');
    this.renderShell();
    this._unsubStore = store.subscribe((state, changed) => {
      if (changed.has('uiMode')) {
        this.syncPhysicalIntuition(state.uiMode);
      }
    });
    subscribeShowExplanations(() => {
      this.syncPhysicalIntuition(store.get().uiMode);
    });
    this._unsubFavorites = subscribeLabFavorites(() => {
      this.syncStarredFilterBtn();
      this.renderGrid();
    });
  }

  getActions(): LabsHubActions {
    return this.actions;
  }

  private renderShell(): void {
    const categoryCounts = new Map<LabsHubCategoryId, number>();
    categoryCounts.set('all', LABS_HUB_CATALOG.length);
    for (const entry of LABS_HUB_CATALOG) {
      categoryCounts.set(entry.category, (categoryCounts.get(entry.category) ?? 0) + 1);
    }

    const tabsHtml = LABS_HUB_CATEGORIES.map((cat) => {
      const count = categoryCounts.get(cat.id) ?? 0;
      const isSelected = cat.id === this.activeCategory;
      return `
        <button
          type="button"
          id="${labsHubTabId(cat.id)}"
          class="labs-hub-tab${isSelected ? ' active' : ''}"
          role="tab"
          aria-selected="${isSelected ? 'true' : 'false'}"
          aria-controls="${LABS_HUB_PANEL_ID}"
          tabindex="${isSelected ? '0' : '-1'}"
          data-category="${cat.id}"
        >
          <span>${escapeHtml(cat.label)}</span>
          <span class="labs-hub-tab-count">${count}</span>
        </button>
      `;
    }).join('');

    const missionsHtml = FIRST_60_SECONDS_MISSIONS.map(
      (mission) => `
        <button
          type="button"
          class="labs-hub-mission-card"
          data-mission-id="${escapeHtml(mission.id)}"
          data-action-key="${escapeHtml(mission.actionKey)}"
          ${mission.fallbackActionKey ? `data-fallback-action-key="${escapeHtml(mission.fallbackActionKey)}"` : ''}
        >
          <span class="labs-hub-mission-top">
            <span class="labs-hub-mission-icon" aria-hidden="true">${iconSvg(mission.icon, 15)}</span>
            <span class="labs-hub-mission-badge">${escapeHtml(mission.badge)}</span>
          </span>
          <span class="labs-hub-mission-title">${escapeHtml(mission.title)}</span>
          <span class="labs-hub-mission-summary">${escapeHtml(mission.summary)}</span>
        </button>
      `,
    ).join('');

    const intuitionPillsHtml = SCIENCE_EXPLAINER_CARDS.map((card) => {
      const isSelected = card.id === this.activeIntuitionId;
      return `
        <button
          type="button"
          class="physical-intuition-pill${isSelected ? ' active' : ''}"
          data-intuition-id="${escapeHtml(card.id)}"
          aria-pressed="${isSelected ? 'true' : 'false'}"
        >${escapeHtml(card.observable)}</button>
      `;
    }).join('');

    this.el.innerHTML = `
      <div
        class="labs-hub-window"
        role="dialog"
        aria-modal="true"
        aria-labelledby="labs-hub-title"
        tabindex="-1"
      >
        <div class="labs-hub-header">
          <div class="labs-hub-title-group">
            <h2 id="labs-hub-title" class="labs-hub-title">Labs &amp; Tools</h2>
            <span class="labs-hub-count" data-slot="count" aria-live="polite" aria-atomic="true">${LABS_HUB_CATALOG.length} tools</span>
          </div>
          <div class="labs-hub-controls">
            <div class="labs-hub-search-wrap">
              ${iconSvg('search', 14, 'labs-hub-search-icon')}
              <input
                type="search"
                class="labs-hub-search"
                data-slot="search"
                placeholder="Filter labs by name, physics, or instrument…"
                aria-label="Filter labs and tools"
                autocomplete="off"
                spellcheck="false"
              />
            </div>
            <button
              type="button"
              class="cgs-starred-filter-pill"
              data-action="toggle-starred-filter"
              aria-pressed="false"
              data-tooltip="Show only your starred labs and toolkits"
            >
              ${iconSvg('star-filled', 13)}
              <span>Starred</span>
              <span class="cgs-starred-count" data-slot="starred-count">0</span>
            </button>
            <button
              type="button"
              class="labs-hub-explainer-toggle labs-hub-toolkits-toggle"
              data-action="toggle-toolkits-filter"
              aria-pressed="false"
              data-tooltip="Filter to Dual-Engine Pop-Out Astronomy Toolkits"
            >Toolkits (${getToolkitRegistry().length})</button>
            <button
              type="button"
              class="labs-hub-explainer-toggle"
              data-action="toggle-explanations"
              aria-pressed="false"
              data-tooltip="Toggle Physical Intuition explanations"
            >Show Explanations</button>
            <button
              type="button"
              class="labs-hub-close-btn"
              data-action="close"
              aria-label="Close Labs Hub"
              data-tooltip="Close Labs Hub (Esc)"
            >
              <span>Close</span>
              <kbd class="kbd">Esc</kbd>
            </button>
          </div>
        </div>

        <div class="labs-hub-tabs cgs-swipe-pills" role="tablist" aria-label="Lab categories" data-slot="tabs">
          ${tabsHtml}
        </div>

        <div
          id="${LABS_HUB_PANEL_ID}"
          class="labs-hub-body"
          role="tabpanel"
          aria-labelledby="${labsHubTabId(this.activeCategory)}"
          data-slot="body"
        >
          <div class="beginner-callout labs-beginner-callout" data-beginner-callout="labs-intuition" role="note" aria-label="Beginner scientific intuition">
            <span class="beginner-callout-badge">Guide</span>
            <span class="beginner-callout-text">Start with Spectrum Explainer or Voigt Line Lab to build intuition for how halo gas temperature, density, and velocity shape absorption lines.</span>
          </div>

          <section
            class="physical-intuition-strip"
            data-slot="physical-intuition-strip"
            aria-label="Physical Intuition"
            hidden
          >
            <button
              type="button"
              class="physical-intuition-head"
              data-action="toggle-intuition-collapse"
              aria-expanded="true"
              aria-controls="labs-hub-intuition-body"
            >
              <span class="physical-intuition-kicker">Physical Intuition</span>
              <span class="physical-intuition-observable" data-slot="intuition-observable">HI 1216</span>
              <span class="physical-intuition-regime" data-slot="intuition-regime">Cool neutral gas (10⁴ K)</span>
              <span class="physical-intuition-chevron" aria-hidden="true"></span>
            </button>
            <div id="labs-hub-intuition-body" class="physical-intuition-body" data-slot="intuition-body">
              <p class="physical-intuition-text" data-slot="intuition-text"></p>
              <div class="physical-intuition-pills" data-slot="intuition-pills" role="group" aria-label="Core observables">
                ${intuitionPillsHtml}
              </div>
            </div>
          </section>

          <section
            class="labs-hub-missions"
            data-slot="starter-missions"
            aria-label="First 60 Seconds starter missions"
          >
            <div class="labs-hub-missions-head">
              <h3 class="labs-hub-missions-title">First 60 Seconds</h3>
              <span class="labs-hub-missions-sub">Guided interactive starter missions</span>
            </div>
            <div class="labs-hub-missions-grid">
              ${missionsHtml}
            </div>
          </section>
          <section
            class="labs-hub-toolkits"
            data-slot="dual-engine-toolkits"
            aria-label="Dual-Engine Astronomy Toolkits"
          >
            <div class="labs-hub-missions-head">
              <h3 class="labs-hub-missions-title">Dual-Engine Toolkits</h3>
              <span class="labs-hub-missions-sub">Instant Rust engine paired with external code bridge</span>
            </div>
            <div class="labs-hub-toolkits-grid" data-slot="toolkits-grid"></div>
          </section>

          <div class="labs-hub-grid" data-slot="grid"></div>
          <div class="labs-hub-empty" data-slot="empty" hidden>
            <p class="labs-hub-empty-msg">No labs match your filter.</p>
            <button type="button" class="labs-hub-clear-btn" data-action="clear-filter">Show all labs</button>
          </div>
        </div>
      </div>
    `;

    this.windowEl = this.el.querySelector<HTMLElement>('.labs-hub-window')!;
    this.searchInput = this.el.querySelector<HTMLInputElement>('[data-slot="search"]')!;
    this.tabsWrap = this.el.querySelector<HTMLElement>('[data-slot="tabs"]')!;
    this.bodyEl = this.el.querySelector<HTMLElement>('[data-slot="body"]')!;
    this.gridEl = this.el.querySelector<HTMLElement>('[data-slot="grid"]')!;
    this.countBadgeEl = this.el.querySelector<HTMLElement>('[data-slot="count"]')!;
    this.emptyEl = this.el.querySelector<HTMLElement>('[data-slot="empty"]')!;
    this.missionsEl = this.el.querySelector<HTMLElement>('[data-slot="starter-missions"]')!;
    this.toolkitsEl = this.el.querySelector<HTMLElement>('[data-slot="dual-engine-toolkits"]')!;
    this.toolkitsGridEl = this.el.querySelector<HTMLElement>('[data-slot="toolkits-grid"]')!;
    this.toolkitsFilterBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-toolkits-filter"]')!;
    this.starredFilterBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-starred-filter"]')!;
    this.starredCountEl = this.el.querySelector<HTMLElement>('[data-slot="starred-count"]')!;
    this.intuitionStripEl = this.el.querySelector<HTMLElement>('[data-slot="physical-intuition-strip"]')!;
    this.intuitionBodyEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-body"]')!;
    this.intuitionToggleBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-intuition-collapse"]')!;
    this.intuitionObservableEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-observable"]')!;
    this.intuitionRegimeEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-regime"]')!;
    this.intuitionTextEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-text"]')!;
    this.intuitionPillsEl = this.el.querySelector<HTMLElement>('[data-slot="intuition-pills"]')!;
    this.showExplanationsBtn = this.el.querySelector<HTMLButtonElement>('[data-action="toggle-explanations"]')!;

    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.el.querySelector('[data-action="close"]')?.addEventListener('click', () => {
      this.close();
    });

    this.el.querySelector('[data-action="clear-filter"]')?.addEventListener('click', () => {
      uisfx.play('click');
      this.activeCategory = 'all';
      this.toolkitsOnly = false;
      this.starredOnly = false;
      this.searchQuery = '';
      this.searchInput.value = '';
      this.syncStarredFilterBtn();
      this.syncToolkitsFilterBtn();
      this.syncTabs();
      this.renderGrid();
      this.searchInput.focus();
    });

    this.starredFilterBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.starredOnly = !this.starredOnly;
      if (this.starredOnly) {
        this.toolkitsOnly = false;
      }
      this.syncStarredFilterBtn();
      this.syncToolkitsFilterBtn();
      this.syncTabs();
      this.renderGrid();
    });

    this.toolkitsFilterBtn.addEventListener('click', () => {
      uisfx.play('select');
      this.toolkitsOnly = !this.toolkitsOnly;
      if (this.toolkitsOnly) {
        this.starredOnly = false;
      }
      this.syncStarredFilterBtn();
      this.syncToolkitsFilterBtn();
      this.syncTabs();
      this.renderGrid();
    });

    this.toolkitsGridEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const starBtn = target.closest<HTMLButtonElement>('[data-action="toggle-star"]');
      if (starBtn) {
        e.stopPropagation();
        const favId = starBtn.dataset.favoriteId;
        if (!favId) return;
        const wasFocused = document.activeElement === starBtn;
        toggleLabFavorite(favId);
        uisfx.play('select');
        if (wasFocused) {
          const nextBtn = Array.from(
            this.toolkitsGridEl.querySelectorAll<HTMLButtonElement>('[data-action="toggle-star"]'),
          ).find((b) => b.dataset.favoriteId === favId);
          (nextBtn ?? this.starredFilterBtn).focus();
        }
        return;
      }
      const popoutBtn = target.closest<HTMLButtonElement>('[data-action="popout-toolkit"]');
      if (popoutBtn) {
        e.stopPropagation();
        const tkId = popoutBtn.dataset.toolkitId;
        if (!tkId) return;
        uisfx.play('popover-open');
        if (this.actions.onPopOutToolkit) {
          this.actions.onPopOutToolkit(tkId);
        } else {
          workspaceRouter.popOutToolkit(tkId);
        }
        return;
      }
      const openBtn = target.closest<HTMLElement>('[data-action="open-toolkit"]');
      if (openBtn) {
        const tkId = openBtn.dataset.toolkitId;
        if (!tkId) return;
        uisfx.play('popover-open');
        this.close({ silent: true, restoreFocus: true });
        if (this.actions.onOpenToolkit) {
          this.actions.onOpenToolkit(tkId);
        } else {
          workspaceRouter.popOutToolkit(tkId);
        }
      }
    });

    this.searchInput.addEventListener('input', () => {
      this.searchQuery = this.searchInput.value;
      this.renderGrid();
    });

    this.searchInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'ArrowDown') {
        const firstTarget =
          (!this.toolkitsOnly
            ? this.gridEl.querySelector<HTMLButtonElement>('.labs-hub-card')
            : null) ??
          this.toolkitsGridEl.querySelector<HTMLButtonElement>('[data-action="open-toolkit"]');
        if (firstTarget) {
          e.preventDefault();
          if (e.key === 'Enter') {
            firstTarget.click();
          } else {
            firstTarget.focus();
          }
        }
      }
    });

    const tabButtons = Array.from(this.tabsWrap.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    bindRovingTablist(this.tabsWrap, '[role="tab"]');

    for (const btn of tabButtons) {
      btn.addEventListener('click', () => {
        const cat = (btn.dataset.category ?? 'all') as LabsHubCategoryId;
        if (cat === this.activeCategory && !this.toolkitsOnly && !this.starredOnly) return;
        uisfx.play('select');
        this.activeCategory = cat;
        this.toolkitsOnly = false;
        this.starredOnly = false;
        this.syncStarredFilterBtn();
        this.syncToolkitsFilterBtn();
        this.syncTabs();
        this.renderGrid();
      });
    }

    this.gridEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement;
      const starBtn = target.closest<HTMLButtonElement>('[data-action="toggle-star"]');
      if (starBtn) {
        e.stopPropagation();
        const favId = starBtn.dataset.favoriteId;
        if (!favId) return;
        const wasFocused = document.activeElement === starBtn;
        toggleLabFavorite(favId);
        uisfx.play('select');
        if (wasFocused) {
          const nextBtn = Array.from(
            this.gridEl.querySelectorAll<HTMLButtonElement>('[data-action="toggle-star"]'),
          ).find((b) => b.dataset.favoriteId === favId);
          (nextBtn ?? this.starredFilterBtn).focus();
        }
        return;
      }
      const card = target.closest<HTMLButtonElement>('.labs-hub-card');
      if (!card) return;
      const actionKey = card.dataset.actionKey as LabHubActionKey | undefined;
      if (!actionKey) return;
      const handler = this.actions[actionKey];
      uisfx.play('popover-open');
      this.close({ silent: true, restoreFocus: true });
      handler?.();
    });

    this.missionsEl.addEventListener('click', (e) => {
      const card = (e.target as HTMLElement).closest<HTMLButtonElement>('.labs-hub-mission-card');
      if (!card) return;
      const actionKey = card.dataset.actionKey as LabHubActionKey | undefined;
      const fallbackKey = card.dataset.fallbackActionKey as LabHubActionKey | undefined;
      const handler = (actionKey ? this.actions[actionKey] : undefined) ??
        (fallbackKey ? this.actions[fallbackKey] : undefined);
      uisfx.play('popover-open');
      this.close({ silent: true, restoreFocus: true });
      handler?.();
    });

    this.showExplanationsBtn.addEventListener('click', () => {
      uisfx.play('select');
      const uiMode = store.get().uiMode;
      toggleShowExplanationsPreference(uiMode);
      this.syncPhysicalIntuition(uiMode);
    });

    this.intuitionToggleBtn.addEventListener('click', () => {
      uisfx.play('click');
      this.intuitionCollapsed = !this.intuitionCollapsed;
      writeExplainerCollapsed('labs-hub', this.intuitionCollapsed);
      this.syncPhysicalIntuition(store.get().uiMode);
    });

    this.intuitionPillsEl.addEventListener('click', (e) => {
      const pill = (e.target as HTMLElement).closest<HTMLButtonElement>('.physical-intuition-pill');
      if (!pill) return;
      const nextId = pill.dataset.intuitionId;
      if (!nextId || nextId === this.activeIntuitionId) return;
      uisfx.play('select');
      this.activeIntuitionId = nextId;
      this.syncPhysicalIntuition(store.get().uiMode);
    });

    this.renderGrid();
    this.syncPhysicalIntuition(store.get().uiMode);
  }

  private syncPhysicalIntuition(uiMode: 'explorer' | 'research'): void {
    const showOverride = readShowExplanationsOverride();
    const visible = shouldDisplayPhysicalIntuition(uiMode, showOverride);
    this.intuitionStripEl.hidden = !visible;
    this.intuitionStripEl.classList.toggle('collapsed', this.intuitionCollapsed);
    this.intuitionBodyEl.hidden = this.intuitionCollapsed;
    this.intuitionToggleBtn.setAttribute('aria-expanded', String(!this.intuitionCollapsed));

    this.showExplanationsBtn.setAttribute('aria-pressed', String(visible));
    this.showExplanationsBtn.classList.toggle('active', visible);
    this.showExplanationsBtn.textContent = visible ? 'Hide Explanations' : 'Show Explanations';

    const card = getScienceExplainer(this.activeIntuitionId) ?? SCIENCE_EXPLAINER_CARDS[0];
    this.intuitionObservableEl.textContent = card.observable;
    this.intuitionRegimeEl.textContent = card.regime;
    this.intuitionTextEl.textContent = card.intuition;

    const pills = this.intuitionPillsEl.querySelectorAll<HTMLButtonElement>('.physical-intuition-pill');
    for (const pill of pills) {
      const active = pill.dataset.intuitionId === card.id;
      pill.classList.toggle('active', active);
      pill.setAttribute('aria-pressed', String(active));
    }
  }

  private syncTabs(): void {
    const tabButtons = Array.from(this.tabsWrap.querySelectorAll<HTMLButtonElement>('[role="tab"]'));
    syncRovingTablistState(
      tabButtons,
      (btn) => !this.starredOnly && !this.toolkitsOnly && btn.dataset.category === this.activeCategory,
    );
    const activeTab =
      !this.starredOnly && !this.toolkitsOnly
        ? tabButtons.find((btn) => btn.dataset.category === this.activeCategory) ?? null
        : null;
    syncSwipePillIndicator(this.tabsWrap, activeTab);
    if (this.toolkitsOnly || this.starredOnly) {
      this.bodyEl.removeAttribute('aria-labelledby');
    } else {
      this.bodyEl.setAttribute('aria-labelledby', labsHubTabId(this.activeCategory));
    }
  }

  private syncStarredFilterBtn(): void {
    const favorites = getLabFavorites();
    const labCount = LABS_HUB_CATALOG.filter((e) => favorites.has(favoriteKeyForLab(e.id))).length;
    const tkCount = getToolkitRegistry().filter((t) => favorites.has(favoriteKeyForToolkit(t.id))).length;
    this.starredCountEl.textContent = String(labCount + tkCount);
    this.starredFilterBtn.setAttribute('aria-pressed', String(this.starredOnly));
  }

  private syncToolkitsFilterBtn(): void {
    const total = getToolkitRegistry().length;
    this.toolkitsFilterBtn.setAttribute('aria-pressed', String(this.toolkitsOnly));
    this.toolkitsFilterBtn.classList.toggle('active', this.toolkitsOnly);
    this.toolkitsFilterBtn.textContent = `Toolkits (${total})`;
  }

  private renderToolkitsSection(): number {
    const favorites = getLabFavorites();
    const allToolkits = getToolkitRegistry();
    const matchedToolkits = filterToolkitSpecs(this.searchQuery, 'all', allToolkits);
    const visibleToolkits = this.starredOnly
      ? matchedToolkits.filter((spec) => favorites.has(favoriteKeyForToolkit(spec.id)))
      : sortWithFavoritesFirst(matchedToolkits, (spec) => favoriteKeyForToolkit(spec.id), favorites);
    const showSection =
      this.toolkitsOnly ||
      (this.starredOnly && visibleToolkits.length > 0) ||
      (this.activeCategory === 'all' && visibleToolkits.length > 0);
    this.toolkitsEl.hidden = !showSection;
    if (!showSection) {
      this.toolkitsGridEl.innerHTML = '';
      return 0;
    }

    this.toolkitsGridEl.innerHTML = visibleToolkits
      .map((spec) => {
        const favKey = favoriteKeyForToolkit(spec.id);
        const starred = favorites.has(favKey);
        return `
          <div class="labs-hub-toolkit-card${starred ? ' is-starred' : ''}" data-toolkit-id="${escapeHtml(spec.id)}">
            <div class="labs-hub-toolkit-top">
              <button
                type="button"
                class="labs-hub-toolkit-open"
                data-action="open-toolkit"
                data-toolkit-id="${escapeHtml(spec.id)}"
              >
                <span class="labs-hub-toolkit-name">${escapeHtml(spec.name)}</span>
                <span class="labs-hub-toolkit-domain">${escapeHtml(spec.domainLabel)}</span>
              </button>
              <div class="labs-hub-toolkit-actions">
                <button
                  type="button"
                  class="cgs-star-btn"
                  data-action="toggle-star"
                  data-favorite-id="${escapeHtml(favKey)}"
                  aria-pressed="${starred ? 'true' : 'false'}"
                  aria-label="${starred ? `Unstar ${escapeHtml(spec.name)} toolkit` : `Star ${escapeHtml(spec.name)} toolkit`}"
                  data-tooltip="${starred ? 'Remove toolkit from Starred' : 'Pin toolkit to Starred'}"
                >${iconSvg(starred ? 'star-filled' : 'star', 14)}</button>
                ${
                  spec.supportsPopout
                    ? `<button
                        type="button"
                        class="labs-hub-toolkit-popout"
                        data-action="popout-toolkit"
                        data-toolkit-id="${escapeHtml(spec.id)}"
                        aria-label="Pop out ${escapeHtml(spec.name)} toolkit in new window"
                        data-tooltip="Open ${escapeHtml(spec.name)} in dedicated full-window companion tab"
                      >
                        ${iconSvg('fullscreen', 13)}
                        <span>Pop Out</span>
                      </button>`
                    : ''
                }
              </div>
            </div>
            <p class="labs-hub-toolkit-summary">${escapeHtml(spec.summary)}</p>
            <div class="labs-hub-toolkit-badges">
              <span class="labs-hub-toolkit-badge is-rust">${escapeHtml(spec.nativeEngineLabel)}</span>
              <span class="labs-hub-toolkit-badge is-bridge">${escapeHtml(spec.externalCodeName)}</span>
            </div>
          </div>
        `;
      })
      .join('');
    return visibleToolkits.length;
  }

  private renderGrid(): void {
    const favorites = getLabFavorites();
    const visibleToolkitCount = this.renderToolkitsSection();
    this.syncStarredFilterBtn();
    this.syncToolkitsFilterBtn();

    if (this.toolkitsOnly) {
      const totalToolkits = getToolkitRegistry().length;
      this.missionsEl.hidden = true;
      this.gridEl.hidden = true;
      this.gridEl.innerHTML = '';
      this.countBadgeEl.textContent =
        visibleToolkitCount === totalToolkits
          ? `${totalToolkits} toolkits`
          : `${visibleToolkitCount} of ${totalToolkits} toolkits`;
      this.emptyEl.hidden = visibleToolkitCount > 0;
      return;
    }

    this.gridEl.hidden = false;
    const baseVisible = filterLabsHubEntries(
      LABS_HUB_CATALOG,
      this.starredOnly ? 'all' : this.activeCategory,
      this.searchQuery,
    );
    const visible = this.starredOnly
      ? baseVisible.filter((entry) => favorites.has(favoriteKeyForLab(entry.id)))
      : sortWithFavoritesFirst(baseVisible, (entry) => favoriteKeyForLab(entry.id), favorites);
    const hasSearch = this.searchQuery.trim().length > 0;
    this.missionsEl.hidden = this.starredOnly || this.activeCategory !== 'all' || hasSearch;
    if (this.starredOnly) {
      const totalStarred = visible.length + visibleToolkitCount;
      this.countBadgeEl.textContent = `${totalStarred} starred`;
    } else if (visible.length === 0 && visibleToolkitCount > 0) {
      this.countBadgeEl.textContent = `${visibleToolkitCount} ${visibleToolkitCount === 1 ? 'toolkit' : 'toolkits'}`;
    } else if (hasSearch && visibleToolkitCount > 0) {
      this.countBadgeEl.textContent = `${visible.length} of ${LABS_HUB_CATALOG.length} tools, ${visibleToolkitCount} ${visibleToolkitCount === 1 ? 'toolkit' : 'toolkits'}`;
    } else {
      this.countBadgeEl.textContent =
        visible.length === LABS_HUB_CATALOG.length
          ? `${LABS_HUB_CATALOG.length} tools`
          : `${visible.length} of ${LABS_HUB_CATALOG.length} tools`;
    }

    if (visible.length === 0 && visibleToolkitCount === 0) {
      this.gridEl.innerHTML = '';
      const msgEl = this.emptyEl.querySelector<HTMLElement>('.labs-hub-empty-msg');
      if (msgEl) {
        msgEl.textContent =
          this.starredOnly && !hasSearch
            ? 'No starred labs or toolkits yet. Click the star on any card to pin it here.'
            : 'No labs match your filter.';
      }
      this.emptyEl.hidden = false;
      return;
    }

    this.emptyEl.hidden = true;
    this.gridEl.innerHTML = visible
      .map((entry) => {
        const favKey = favoriteKeyForLab(entry.id);
        const starred = favorites.has(favKey);
        const catLabel = LABS_HUB_SHORT_CATEGORY_LABELS[entry.category] ?? entry.category;
        return `
          <div class="labs-hub-card-shell${starred ? ' is-starred' : ''}" data-lab-id="${escapeHtml(entry.id)}">
            <button
              type="button"
              class="labs-hub-card"
              data-lab-id="${escapeHtml(entry.id)}"
              data-action-key="${escapeHtml(entry.actionKey)}"
            >
              <span class="labs-hub-card-icon" aria-hidden="true">${iconSvg(entry.icon, 16)}</span>
              <span class="labs-hub-card-text">
                <span class="labs-hub-card-title">${escapeHtml(entry.title)}</span>
                <span class="labs-hub-card-desc">${escapeHtml(entry.description)}</span>
                <span class="labs-hub-card-meta-row">
                  <span class="cgs-cat-pill" data-cat-tone="${escapeHtml(entry.category)}">${escapeHtml(catLabel)}</span>
                </span>
              </span>
            </button>
            <button
              type="button"
              class="cgs-star-btn"
              data-action="toggle-star"
              data-favorite-id="${escapeHtml(favKey)}"
              aria-pressed="${starred ? 'true' : 'false'}"
              aria-label="${starred ? `Unstar ${escapeHtml(entry.title)}` : `Star ${escapeHtml(entry.title)}`}"
              data-tooltip="${starred ? 'Remove from Starred labs' : 'Pin to Starred labs'}"
            >${iconSvg(starred ? 'star-filled' : 'star', 14)}</button>
          </div>
        `;
      })
      .join('');
  }

  private handleKeydown(e: KeyboardEvent): void {
    if (!this.openState) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }

    if (e.key === 'Tab') {
      const focusables = this.getFocusableElements();
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      const target = resolveFocusTrapTarget(
        focusables,
        active,
        active !== null && this.windowEl.contains(active),
        e.shiftKey,
      );
      if (target === 'container') {
        e.preventDefault();
        this.windowEl.focus({ preventScroll: true });
      } else if (target !== null) {
        e.preventDefault();
        target.focus();
      }
    }
  }

  private getFocusableElements(): HTMLElement[] {
    return Array.from(this.windowEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => {
        if (!el.isConnected || el.hidden || el.closest('[hidden]')) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && el.tabIndex >= 0;
      },
    );
  }

  open(): void {
    if (this.openState) {
      this.searchInput.focus();
      return;
    }
    this.previouslyFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    this.activeCategory = 'all';
    this.toolkitsOnly = false;
    this.starredOnly = false;
    this.searchQuery = '';
    this.searchInput.value = '';
    this.syncStarredFilterBtn();
    this.syncTabs();
    this.renderGrid();
    this.syncPhysicalIntuition(store.get().uiMode);

    this.openState = true;
    this.el.classList.add('open');
    document.addEventListener('keydown', this.keydownHandler, true);
    uisfx.play('popover-open');
    requestAnimationFrame(() => {
      this.syncTabs();
      this.searchInput.focus();
    });
  }

  close(opts?: { silent?: boolean; restoreFocus?: boolean }): void {
    if (!this.openState) return;
    this.openState = false;
    this.el.classList.remove('open');
    document.removeEventListener('keydown', this.keydownHandler, true);
    if (!opts?.silent) {
      uisfx.play('popover-close');
    }
    if (opts?.restoreFocus !== false) {
      const fallback = document.querySelector<HTMLElement>('[data-shortcut="labs-hub"]');
      const target = resolveLabsHubRestoreFocusTarget(
        this.previouslyFocused,
        fallback,
        (el) => this.el.contains(el),
        (el) => {
          const style = window.getComputedStyle(el);
          return style.display !== 'none' && style.visibility !== 'hidden';
        },
      );
      target?.focus();
    }
    this.previouslyFocused = null;
  }

  isOpen(): boolean {
    return this.openState;
  }

  destroy(): void {
    this.close({ silent: true });
    this._unsubStore?.();
    this._unsubStore = null;
    this._unsubFavorites?.();
    this._unsubFavorites = null;
    this.el.remove();
  }
}
