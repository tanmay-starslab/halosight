import type { IconName } from '../components/IconSprite';
import { registerLabsHubCatalog } from '../state/shortcutsStore';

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
  | 'onOpenUpstreamSpecPipeline'
  | 'onOpenVoigtfitToolkit'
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
  | 'onOpenYtWorkbenchToolkit'
  | 'onOpenSwiftToolkit'
  | 'onOpenHalotoolsToolkit'
  | 'onOpenHaloxToolkit'
  | 'onOpenDspsToolkit'
  | 'onOpenPowderdayToolkit'
  | 'onOpenGalpyToolkit'
  | 'onOpenGalapyToolkit'
  | 'onOpenRbcodesToolkit'
  | 'onOpenGalaxToolkit'
  | 'onOpenMsaexpToolkit'
  | 'onOpenGrizliToolkit'
  | 'onOpenPyigmToolkit'
  | 'onOpenPianistpyToolkit'
  | 'onOpenAgamaToolkit'
  | 'onOpenLinetoolsToolkit'
  | 'onOpenRascasToolkit'
  | 'onOpenSmartToolkit'
  | 'onOpenThorToolkit'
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
  | 'onOpenUpstreamSedWorkbench'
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
  | 'onOpenUpstreamRtWorkbench'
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
  | 'onOpenLocalDataBrowser'
  | 'onOpenUpstreamDynamicsWorkbench'
  | 'onStartMissionBeginnerHalo'
  | 'onStartMissionFitsGalaxy';

export type LabsHubActions = Partial<Record<LabHubActionKey, () => void>>;

export interface LabsHubToolkitCallbacks {
  onPopOutToolkit?: (toolkitId: string) => void;
  onFloatToolkit?: (toolkitId: string) => void;
  onOpenToolkit?: (toolkitId: string) => void;
  onOpenBackendSettings?: (toolkitId?: string) => void;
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
    id: 'upstream-spec-pipeline',
    actionKey: 'onOpenUpstreamSpecPipeline',
    title: 'Upstream Spectroscopy Pipeline',
    description: '5-step pipeline on real FITS/HDF5/ASCII spectra using Trident, linetools, VoigtFit, rbcodes, and pyigm, plus a built-in EW limit.',
    category: 'cgm-spectroscopy',
    icon: 'explainer',
    keywords: ['upstream', 'fits', 'x1d', 'spec1d', 'trident', 'linetools', 'voigtfit', 'rbcodes', 'pyigm', 'equivalent-width', 'continuum', 'optical-depth', 'spectroscopy'],
  },
  {
    id: 'voigtfit',
    actionKey: 'onOpenVoigtfitToolkit',
    title: 'VoigtFit QSO & DLA Fitter',
    description: 'Multi-component, multi-ion tied-kinematics Voigt synthesis, LM fitting, and thermal/turbulent b decomposition.',
    category: 'cgm-spectroscopy',
    icon: 'explainer',
    keywords: ['voigtfit', 'jkrogager', 'dla', 'sub-dla', 'cgm', 'qso', 'voigt', 'levenberg-marquardt', 'thermal', 'turbulent', 'cos'],
  },
  {
    id: 'vpfit-toolkit',
    actionKey: 'onOpenVpfitToolkit',
    title: 'VPFIT / VoigtFit',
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
    title: 'CLOUDY Photoionization',
    description: 'Build .in decks and evaluate 10-ion fractions and cooling curves.',
    category: 'cgm-spectroscopy',
    icon: 'scatter',
    keywords: ['cloudy', 'photoionization', 'cooling', 'hm12', 'fg20', 'agn', 'hden', 'deck'],
  },
  {
    id: 'rebound-toolkit',
    actionKey: 'onOpenReboundToolkit',
    title: 'REBOUND N-Body Dynamics',
    description: 'Integrate exoplanets, Kozai-Lidov triples, and binary SMBHs with WHFast and MEGNO.',
    category: 'cosmology-exoplanets',
    icon: 'scatter',
    keywords: ['rebound', 'n-body', 'symplectic', 'whfast', 'verlet', 'kozai', 'megno', 'chaos'],
  },
  {
    id: 'colossus-toolkit',
    actionKey: 'onOpenColossusToolkit',
    title: 'COLOSSUS Cosmology & Splashback',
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
    description: 'Compare the gas of two hosted galaxies: maps, profiles and phase diagrams.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['compare', 'tng50', 'fire', 'simba', 'eagle', 'benchmark'],
  },
  {
    id: 'trident-yt',
    actionKey: 'onOpenTridentYtToolkit',
    title: 'yt / Trident / SALSA',
    description: 'Multi-code light-ray preview, LSF mock spectra, and Python script export.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['yt', 'trident', 'salsa', 'turk', 'hummels', 'boyd', 'light ray', 'tng', 'fire', 'eagle', 'simba', 'enzo', 'ramses', 'swift'],
  },
  {
    id: 'yt-workbench',
    actionKey: 'onOpenYtWorkbenchToolkit',
    title: 'Native yt Workbench',
    description: 'Local yt.load() dataset browser, visual cut_region and boolean container builder, unyt derived fields, and interactive 6-mode plotting.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['yt', 'unyt', 'workbench', 'enzo', 'arepo', 'gizmo', 'ramses', 'flash', 'athena', 'gadget', 'nyx', 'slice', 'projection', 'phase', 'profile', 'cut_region'],
  },
  {
    id: 'pyigm',
    actionKey: 'onOpenPyigmToolkit',
    title: 'pyigm IGM & CGM Statistics',
    description: 'H I CDDF f(N_HI, X), pLLS/LLS/DLA incidence l(z), Worseck+14 mean free path, and CGM covering fraction.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['pyigm', 'igm', 'cgm', 'cddf', 'lls', 'plls', 'dla', 'mean free path', 'worseck', 'inoue', 'prochaska', 'cos-halos', 'covering fraction'],
  },
  {
    id: 'swift',
    actionKey: 'onOpenSwiftToolkit',
    title: 'SWIFT / swiftsimio SPH',
    description: 'EAGLE-XL, COLIBRE, and FLAMINGO baryon fractions, GSMF, SFRD(z), and phase diagrams.',
    category: 'cosmology-exoplanets',
    icon: 'compare',
    keywords: ['swift', 'swiftsimio', 'velociraptor', 'soap', 'eagle-xl', 'colibre', 'flamingo', 'sph', 'sphenix', 'baryon fraction', 'gsmf', 'sfrd'],
  },
  {
    id: 'galpy-gala',
    actionKey: 'onOpenGalpyToolkit',
    title: 'galpy / gala Dynamics',
    description: 'MWPotential2014 + rotating bar orbits, Staeckel actions, and Fardal+15 tidal streams.',
    category: 'galaxy-ism',
    icon: 'compare',
    keywords: ['galpy', 'gala', 'bovy', 'price-whelan', 'orbit', 'staeckel', 'action', 'jacobi', 'stream', 'fardal', 'gd-1', 'pal5', 'bar'],
  },
  {
    id: 'galapy',
    actionKey: 'onOpenGalapyToolkit',
    title: 'GalaPy Panchromatic SED',
    description: 'UV-to-radio SED synthesis with Charlot & Fall dust attenuation, energy-balanced MBB + PAH re-emission, and radio continuum.',
    category: 'galaxy-ism',
    icon: 'compare',
    keywords: ['galapy', 'panchromatic', 'sed', 'charlot', 'fall', 'dust', 'mbb', 'pah', 'synchrotron', 'free-free', 'radio', 'dsfg', 'photometry'],
  },
  {
    id: 'rbcodes',
    actionKey: 'onOpenRbcodesToolkit',
    title: 'rbcodes CGM Spectroscopy',
    description: 'Legendre/Chebyshev continuum fitting, rest-frame equivalent width, AODM column density, and v90 kinematics.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['rbcodes', 'rb_spec', 'bordoloi', 'continuum', 'legendre', 'chebyshev', 'aodm', 'equivalent width', 'v90', 'cos', 'hires', 'uves', 'muse', 'jwst'],
  },
  {
    id: 'galax',
    actionKey: 'onOpenGalaxToolkit',
    title: 'galax Differentiable Dynamics',
    description: 'Symplectic Yoshida4/Leapfrog Milky Way orbits, Chen+25/Fardal+15 streams, and forward-mode gradients.',
    category: 'galaxy-ism',
    icon: 'compare',
    keywords: ['galax', 'jax', 'autodiff', 'jacfwd', 'yoshida4', 'leapfrog', 'symplectic', 'chen25', 'fardal15', 'tidal stream', 'nfw', 'gradient'],
  },
  {
    id: 'halox',
    actionKey: 'onOpenHaloxToolkit',
    title: 'halox Differentiable HMF',
    description: 'Differentiable Tinker+08/10 HMF, linear bias b(M, z), c(M, z), and autodiff sigma8/Omega_m sensitivities.',
    category: 'cosmology-exoplanets',
    icon: 'compare',
    keywords: ['halox', 'jax', 'autodiff', 'hmf', 'tinker08', 'tinker10', 'bias', 'concentration', 'diemer19', 'dutton14', 'sigma8', 'omega_m', 'sensitivity'],
  },
  {
    id: 'dsps',
    actionKey: 'onOpenDspsToolkit',
    title: 'DSPS / Diffstar Differentiable SPS',
    description: 'Differentiable Diffstar SFH(t), SSP convolution across Z(t), Calzetti/Charlot-Fall dust, JWST/HST/SDSS/LSST AB photometry, and analytic gradients.',
    category: 'galaxy-ism',
    icon: 'compare',
    keywords: ['dsps', 'diffstar', 'sps', 'sed', 'sfh', 'jax', 'autodiff', 'calzetti', 'charlot-fall', 'dust', 'jwst', 'hst', 'sdss', 'lsst', 'photometry', 'quenching'],
  },
  {
    id: 'powderday',
    actionKey: 'onOpenPowderdayToolkit',
    title: 'Powderday / Firefly Dust-RT',
    description: 'Hydro-snapshot FSPS SEDs, 3D dust radiative equilibrium T_dust(r), UV/Optical/JWST/ALMA mock images, and Firefly full-spectrum inversion.',
    category: 'galaxy-ism',
    icon: 'compare',
    keywords: ['powderday', 'firefly', 'dust', 'radiative transfer', 'fsps', 'fire2', 'tng', 'gizmo', 'jwst', 'alma', 'pah', 'sed', 'inversion', 'age', 'metallicity'],
  },
  {
    id: 'msaexp',
    actionKey: 'onOpenMsaexpToolkit',
    title: 'msaexp JWST NIRSpec MSA',
    description: 'PRISM/G140M/G235M/G395M 1D optimal extraction, wavelength-dependent LSF, z = 0 to 15 template fitting, and Balmer E(B-V).',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['msaexp', 'jwst', 'nirspec', 'msa', 'prism', 'g140m', 'g235m', 'g395m', 'z_spec', 'redshift', 'balmer', 'brammer', 'oiii', 'lya'],
  },
  {
    id: 'grizli',
    actionKey: 'onOpenGrizliToolkit',
    title: 'grizli JWST & HST Slitless Grism',
    description: 'Synthetic forward model (not upstream grizli): NIRISS GR150R/C, NIRCam WFSS and HST WFC3 G102/G141 multi-PA 2D beams, contamination subtraction, template p(z) and measured line fluxes.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['grizli', 'jwst', 'hst', 'niriss', 'gr150r', 'gr150c', 'nircam', 'wfss', 'wfc3', 'g102', 'g141', 'grism', 'slitless', 'contamination', 'line map', 'brammer'],
  },
  {
    id: 'pianistpy',
    actionKey: 'onOpenPianistpyToolkit',
    title: 'PIANISTpy Anisotropic Halo IC',
    description: 'Osipkov-Merritt & Cuddeford equilibrium halos, Eddington DF f(E,L), LOS dispersion, and seeded N-body ICs.',
    category: 'galaxy-ism',
    icon: 'compare',
    keywords: ['pianistpy', 'anisotropy', 'osipkov-merritt', 'cuddeford', 'eddington', 'n-body', 'ic', 'virial', 'jeans', 'nfw', 'hernquist', 'dehnen', 'plummer'],
  },
  {
    id: 'agama',
    actionKey: 'onOpenAgamaToolkit',
    title: 'Agama Action-Angle Dynamics',
    description: 'Staeckel-fudge actions (J_r, J_z, J_phi), DoublePowerLaw & QuasiIsothermal f(J), self-consistent bulge+disk+halo models, and mock stars.',
    category: 'galaxy-ism',
    icon: 'compare',
    keywords: ['agama', 'vasiliev', 'action', 'angle', 'staeckel', 'doublepowerlaw', 'quasiisothermal', 'self-consistent', 'rotation curve', 'velocity ellipsoid'],
  },
  {
    id: 'linetools',
    actionKey: 'onOpenLinetoolsToolkit',
    title: 'linetools CGM Absorption',
    description: 'Morton 2003 / Cashman+17 UV & optical line catalog, velocity slicing, AODM, W_r, and multi-ion CGM AbsSystem builder.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['linetools', 'pypeit', 'morton', 'cashman', 'aodm', 'equivalent width', 'velocity stack', 'abssystem', 'cgm', 'dla', 'doublet'],
  },
  {
    id: 'rascas',
    actionKey: 'onOpenRascasToolkit',
    title: 'RASCAS / COLT Resonant-Line IFU',
    description: 'Cosmological resonant-line MCRT (Lyα, Mg II, C IV) for CGM emission halos, mock MUSE/KCWI IFU cubes, moment maps, and f_esc.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['rascas', 'colt', 'mcrt', 'lya', 'lyman-alpha', 'mgii', 'civ', 'muse', 'kcwi', 'ifu', 'escape fraction', 'cgm halo'],
  },
  {
    id: 'smart',
    actionKey: 'onOpenSmartToolkit',
    title: 'SMART JWST RT-SED MCMC Fitter',
    description: 'Bayesian MCMC radiative-transfer SED fitter (starburst, AGN torus, cirrus host) for JWST NIRCam/MIRI, HST, and ALMA galaxies across z = 0..15.',
    category: 'galaxy-ism',
    icon: 'compare',
    keywords: ['smart', 'jwst', 'nircam', 'miri', 'alma', 'radiative transfer', 'sed', 'mcmc', 'agn torus', 'starburst', 'cirrus', 'silicate'],
  },
  {
    id: 'thor',
    actionKey: 'onOpenThorToolkit',
    title: 'THOR Voronoi MCRT',
    description: 'Byrohl & Nelson (2026) Voronoi Monte Carlo radiative transfer for Ly-α, Mg II, and C IV halos with core-skipping and SB(r) profiles.',
    category: 'cgm-spectroscopy',
    icon: 'compare',
    keywords: ['thor', 'byrohl', 'nelson', 'voronoi', 'mcrt', 'lya', 'lyman', 'mgii', 'civ', 'resonant', 'radiative transfer', 'f_esc', 'surface brightness'],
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
    title: 'Bagpipes SED Fitting',
    description: 'Model spectro-photometric SEDs, SFHs, dust, and export run_bagpipes.py.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['bagpipes', 'sfh', 'sed', 'photometry', 'quenching', 'carnall', 'salim', 'calzetti'],
  },
  {
    id: 'ppxf-toolkit',
    actionKey: 'onOpenPpxfToolkit',
    title: 'pPXF Kinematics',
    description: 'Fit Gauss-Hermite stellar LOSVD and nebular emission lines.',
    category: 'cgm-spectroscopy',
    icon: 'jwst-prism',
    keywords: ['ppxf', 'losvd', 'kinematics', 'gauss-hermite', 'sigma', 'cappellari', 'emission'],
  },
  {
    id: 'prospector-toolkit',
    actionKey: 'onOpenProspectorToolkit',
    title: 'Prospector SED',
    description: 'Dual-engine FSPS SED modeling, continuity SFH, and dynesty script export.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['prospector', 'fsps', 'sed', 'sfh', 'dynesty', 'kriek', 'agn'],
  },
  {
    id: 'radex-toolkit',
    actionKey: 'onOpenRadexToolkit',
    title: 'RADEX / DESPOTIC RT',
    description: 'Non-LTE molecular line radiative transfer, CO SLED, T_ex, and optical depth diagnostics.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['radex', 'despotic', 'lvg', 'non-lte', 'co', 'sled', 'hcn', 'hco+', 'cs', 'molecular'],
  },
  {
    id: 'mesa-toolkit',
    actionKey: 'onOpenMesaToolkit',
    title: 'MESA Stellar Evolution',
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
    title: 'RAMSES / Pymses AMR',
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
    title: 'AREPO / SubLink',
    description: 'Moving-mesh Voronoi cells, TNG SMBH kinetic vs thermal quenching, and SubLink merger trees.',
    category: 'galaxy-ism',
    icon: 'history-tree',
    keywords: ['arepo', 'sublink', 'voronoi', 'moving mesh', 'tng', 'illustris', 'merger tree', 'ex-situ'],
  },
  {
    id: 'phoebe-toolkit',
    actionKey: 'onOpenPhoebeToolkit',
    title: 'PHOEBE Eclipsing Binary',
    description: 'Roche-potential binary geometry, limb-darkened light curves, and Keplerian RVs.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['phoebe', 'eclipsing', 'binary', 'roche', 'light curve', 'rv', 'algol', 'w uma'],
  },
  {
    id: 'gizmo-fire-toolkit',
    actionKey: 'onOpenGizmoFireToolkit',
    title: 'GIZMO / FIRE-2 Outflow',
    description: 'Dual-engine bursty SFH, feedback loading, multiphase CGM outflows, and KS depletion.',
    category: 'galaxy-ism',
    icon: 'morph-web',
    keywords: ['gizmo', 'fire', 'fire-2', 'outflow', 'feedback', 'sfh', 'cgm', 'wetzel', 'hopkins'],
  },
  {
    id: 'emcee-dynesty-toolkit',
    actionKey: 'onOpenEmceeDynestyToolkit',
    title: 'emcee / dynesty Bayesian Sampling',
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
    id: 'upstream-sed-workbench',
    actionKey: 'onOpenUpstreamSedWorkbench',
    title: 'Upstream JWST & SED Workbench',
    description: 'Real upstream msaexp, grizli, GalaPy, DSPS, Prospector, Bagpipes, pPXF, lenstronomy, emcee, and dynesty workbench with local FITS/CSV loader and posterior corner plots.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['upstream', 'jwst', 'sed', 'msaexp', 'grizli', 'galapy', 'dsps', 'prospector', 'bagpipes', 'ppxf', 'lenstronomy', 'emcee', 'dynesty', 'photometry', 'fits', 'corner'],
  },
  {
    id: 'time-series',
    actionKey: 'onOpenTimeSeries',
    title: 'Halo Time Series',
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
    title: 'GALFIT / statmorph',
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
    title: 'Athena++ / PLUTO MHD',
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
    title: 'SKIRT / RADMC-3D',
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
  {
    id: 'upstream-rt-workbench',
    actionKey: 'onOpenUpstreamRtWorkbench',
    title: 'Upstream RT & Photoionization Workbench',
    description: 'Generate native decks and execute local CLOUDY, PyNeb, RASCAS, Powderday, THOR, and SMART pipelines.',
    category: 'galaxy-ism',
    icon: 'jwst-prism',
    keywords: ['cloudy', 'pyneb', 'rascas', 'powderday', 'thor', 'smart', 'photoionization', 'radiative transfer', 'upstream', 'deck'],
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
    title: 'XSPEC / Sherpa Spectral Fitting',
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
    title: 'CAMB / CLASS Boltzmann',
    description: 'Compute CMB TT/TE/EE/BB, lensing, and matter P(k,z) with massive neutrinos and w0-wa.',
    category: 'cosmology-exoplanets',
    icon: 'morph-web',
    keywords: ['camb', 'class', 'classy', 'boltzmann', 'cmb', 'pk', 'halofit', 'hmcode', 'neutrinos', 'w0wa'],
  },
  {
    id: 'halotools',
    actionKey: 'onOpenHalotoolsToolkit',
    title: 'halotools / halomod HOD',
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
    id: 'local-data-browser',
    actionKey: 'onOpenLocalDataBrowser',
    title: 'Universal Local Data Browser',
    description: 'Browse confined /home, /scratch, and CGS_DATA_DIR directories and open HDF5, FITS, CSV/DAT, or yt snapshots in one click.',
    category: 'data-compute',
    icon: 'folder-layers',
    keywords: ['browse', 'local', 'data', 'picker', 'hpc', 'scratch', 'home', 'hdf5', 'fits', 'csv', 'dat', 'yt', 'snapshot'],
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
  {
    id: 'upstream-dynamics-workbench',
    actionKey: 'onOpenUpstreamDynamicsWorkbench',
    title: 'Upstream Dynamics & DM Halo Workbench',
    description: 'Wrap real Agama, galax, gala, galpy, halox, and colossus for orbits, actions, tidal streams, and HMF.',
    category: 'galaxy-ism',
    icon: 'scatter',
    keywords: ['agama', 'galax', 'gala', 'galpy', 'halox', 'colossus', 'orbit', 'action', 'stream', 'hmf', 'dynamics', 'halo'],
  },
] as const;

export function filterLabsHubEntries(
  entries: readonly LabHubEntry[],
  category: LabsHubCategoryId,
  query: string,
): LabHubEntry[] {
  const pool = Array.isArray(entries) ? entries : [];
  if (category !== undefined && category !== null && typeof category !== 'string') {
    return [];
  }
  const normalizedCategory = typeof category === 'string' ? category.trim() : 'all';
  const normalizedQuery = typeof query === 'string' ? query.trim().toLowerCase() : '';
  const tokens = normalizedQuery.length > 0 ? normalizedQuery.split(/\s+/).filter(Boolean) : [];
  const seenIds = new Set<string>();
  const out: LabHubEntry[] = [];
  for (const entry of pool) {
    if (!entry || typeof entry !== 'object') continue;
    const rawId = typeof entry.id === 'string' ? entry.id.trim().toLowerCase() : '';
    if (rawId) {
      if (seenIds.has(rawId)) continue;
      seenIds.add(rawId);
    }
    if (normalizedCategory && normalizedCategory !== 'all' && entry.category !== normalizedCategory) {
      continue;
    }
    if (tokens.length === 0) {
      out.push(entry);
      continue;
    }
    const title = typeof entry.title === 'string' ? entry.title : '';
    const description = typeof entry.description === 'string' ? entry.description : '';
    const keywords = Array.isArray(entry.keywords)
      ? entry.keywords.filter((k: unknown): k is string => typeof k === 'string')
      : [];
    const haystack = `${title} ${description} ${keywords.join(' ')}`.toLowerCase();
    if (tokens.every((tok) => haystack.includes(tok))) {
      out.push(entry);
    }
  }
  return out;
}

export const LABS_HUB_PANEL_ID = 'labs-hub-panel';

// Hydrate shortcutsStore with the full catalog once this lazy chunk loads.
registerLabsHubCatalog(LABS_HUB_CATALOG);

export function labsHubTabId(category: LabsHubCategoryId): string {
  return `labs-hub-tab-${category}`;
}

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
  if (focusables.indexOf(active) === -1) {
    return shiftKey ? last : first;
  }
  return null;
}
