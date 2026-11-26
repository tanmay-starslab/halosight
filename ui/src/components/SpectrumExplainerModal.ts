import { CATALOG_OBJECTS, NATIVE_BENCHMARK_CLUSTER, NATIVE_BENCHMARK_GALAXY } from '../data/catalog';
import { AOD_CONST, C_KMS } from '../lib/kinematics';
import { store } from '../state/store';
import type { CosmicObject, ScaleId } from '../types';
import { uisfx } from '../utils/uisfx';

export type ExplainerCaseId = 'ism' | 'cgm' | 'icm' | 'igm' | 'voronoi';

export interface SpectrumExplainerModalOptions {
  onClose?: () => void;
  onExploreScale?: (scale: ScaleId, caseId: ExplainerCaseId) => void;
}

export interface ExplainerStageDef {
  index: number;
  shortLabel: string;
  title: string;
  equation: string;
  summary: string;
  detail: string;
  takeaway: string;
}

interface SyntheticCellTemplate {
  /** Longitudinal position along sightline in [-0.92, 0.92]. */
  sNorm: number;
  /** Radial sensitivity factor (higher = stronger in inner sightlines, lower = persists at outer b). */
  radialScale: number;
  /** Peak log10(n_H / cm^-3) at small impact parameter. */
  baseLogNh: number;
  /** Characteristic temperature log10(T / K). */
  logT: number;
  /** Metallicity Z / Z_sun. */
  zSolar: number;
  /** Line-of-sight velocity at nominal impact parameter [km/s]. */
  vLosKms: number;
  /** Turbulent Doppler parameter [km/s]. */
  bTurbKms: number;
  /** Characteristic chord length fraction of path length. */
  dlFrac: number;
  /** Physical phase label for inspection. */
  phaseLabel: string;
}

export interface ExplainerCaseSpec {
  id: ExplainerCaseId;
  shortName: string;
  rangeBadge: string;
  title: string;
  subtitle: string;
  suites: string;
  targetScale: ScaleId;
  unit: 'pc' | 'kpc' | 'Mpc';
  impactMin: number;
  impactMax: number;
  impactDefault: number;
  impactStep: number;
  pathLengthPhys: number;
  velWindowKms: number;
  defaultR: number;
  defaultSnr: number;
  ionLabel: string;
  ionSpecies: string;
  ionMassAmu: number;
  lambda0A: number;
  fOsc: number;
  gammaS: number;
  logTpeak: number;
  tSigmaDex: number;
  solarAbund: number;
  featuredIons: readonly string[];
  portalUrl: string;
  portalLabel: string;
  stageOverrides: Readonly<Record<number, { detail: string; takeaway: string }>>;
  cells: readonly SyntheticCellTemplate[];
}

interface EvaluatedCell {
  sNorm: number;
  logNh: number;
  logT: number;
  zSolar: number;
  fIon: number;
  dlPhys: number;
  logN: number;
  nCol: number;
  vLosKms: number;
  bDopplerKms: number;
  phaseLabel: string;
}

interface MergedVoigtComponent {
  vCenter: number;
  logN: number;
  bDoppler: number;
  cellCount: number;
  colorIndex: number;
}

interface PipelineSimResult {
  vel: Float64Array;
  tauCells: Float64Array[];
  tauTotal: Float64Array;
  fluxIntrinsic: Float64Array;
  fluxLsf: Float64Array;
  fluxNoisy: Float64Array;
  fluxVoigt: Float64Array;
  voigtCompFlux: Float64Array[];
  cells: EvaluatedCell[];
  components: MergedVoigtComponent[];
  totalLogN: number;
  logNAod: number;
  ewMa: number;
  dv90Kms: number;
  v05Kms: number;
  v95Kms: number;
  lsfFwhmKms: number;
  peakTau: number;
  saturated: boolean;
}

const STYLE_ELEMENT_ID = 'cgs-spectrum-explainer-modal-styles';

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

const STAGE_DEFS: readonly ExplainerStageDef[] = [
  {
    index: 0,
    shortLabel: '1. Geometry',
    title: '1. Sightline & Geometry',
    equation: 'N_ion = Sum_i  n_ion,i  dl_i',
    summary:
      'A distant quasar or bright background star sends a narrow pencil beam through the simulated gas volume at impact parameter b.',
    detail:
      'Every intersected gas cell contributes an exact path segment dl_i along the ray together with its local hydrogen density n_H, temperature T, metallicity Z, and line-of-sight velocity v_LOS.',
    takeaway:
      'Drag Impact b to move the sightline radially from dense inner structures out into diffuse halo or cosmic-web filaments.',
  },
  {
    index: 1,
    shortLabel: '2. CLOUDY',
    title: '2. Gas Phase & CLOUDY c17.03',
    equation: 'n_ion = n_H (X/H)_sun (Z/Z_sun) f_ion(n_H, T, z)',
    summary:
      'Each cell converts total gas density and temperature into a specific ion population using CLOUDY c17.03 ionization equilibrium tables.',
    detail:
      'Under combined collisional ionization (CIE) and Haardt-Madau UV background photoionization (PIE), each ion peaks in a narrow temperature-density island: too cool and electrons recombine; too hot and atoms strip to higher states.',
    takeaway:
      'Because f_ion(T, n_H) is sharply peaked, one sightline simultaneously encodes multiple co-spatial gas phases across different ions.',
  },
  {
    index: 2,
    shortLabel: '3. Optical Depth',
    title: '3. Optical Depth tau(v)',
    equation: 'tau(v) = Sum_i (k_tau N_i / b_i) H(a_i, (v - v_i) / b_i)   ->   F(v) = exp(-tau(v))',
    summary:
      'Each cell stamps a thermally and turbulently broadened Voigt optical-depth shadow centered at its Doppler-shifted velocity v_i.',
    detail:
      'Thermal motion spreads ions by b_th = sqrt(2 k_B T / m_ion) while turbulence adds in quadrature. Optical depths add linearly along the ray, then Beer-Lambert attenuation F(v) = exp(-tau(v)) converts them into normalized flux.',
    takeaway:
      'Moving toward the observer shifts a dip blueward (v < 0); moving away shifts it redward (v > 0). Saturated troughs hit F ~ 0 once tau >> 1.',
  },
  {
    index: 3,
    shortLabel: '4. LSF & Noise',
    title: '4. Telescope LSF & Noise',
    equation: 'F_obs(v) = (F * G_LSF(R))(v) + N(0, 1 / (S/N))',
    summary:
      'Real spectrographs blur intrinsic profiles with an instrumental line-spread function FWHM = c / R and add photon-counting noise.',
    detail:
      'Lower resolving power R widens the Gaussian LSF kernel and merges adjacent narrow velocity clouds into one broad trough. Lower S/N adds statistical fluctuations that can mask weak absorbers or mimic shallow dips.',
    takeaway:
      'Drag Resolving Power R and S/N to compare HST/COS (R ~ 18,000), Keck/HIRES (R ~ 45,000), and X-ray microcalorimeters (R ~ 3,000).',
  },
  {
    index: 4,
    shortLabel: '5. Voigt Fit',
    title: '5. Voigt Fit & Kinematics',
    equation: 'W_r = (lambda_0 / c) Integral (1 - F) dv    |    Delta v_90 = v_95 - v_05',
    summary:
      'Observers invert the noisy spectrum by fitting Voigt components (N, b, v) and integrating Apparent Optical Depth (AOD) kinematics.',
    detail:
      'When multiple spatial clouds share similar line-of-sight velocities or fall inside one LSF resolution element, a single fitted Voigt component blends gas from distinct locations along the sightline.',
    takeaway:
      'A spectrum measures how much ion mass and how fast it moves (log N, W_r, Delta v_90), while 3D simulations reveal where those clouds actually live.',
  },
] as const;

export const EXPLAINER_CASES: readonly ExplainerCaseSpec[] = [
  {
    id: 'ism',
    shortName: 'ISM',
    rangeBadge: 'pc–500 pc',
    title: 'ISM (pc–500 pc)',
    subtitle: 'Turbulent multiphase clouds, supernovae, shattering mist (RTML / STARFORGE / TIGRESS)',
    suites: 'RTML / STARFORGE / TIGRESS',
    targetScale: 'ISM',
    unit: 'pc',
    impactMin: 5,
    impactMax: 500,
    impactDefault: 75,
    impactStep: 5,
    pathLengthPhys: 320,
    velWindowKms: 120,
    defaultR: 45000,
    defaultSnr: 32,
    ionLabel: 'O VI 1032',
    ionSpecies: 'O VI',
    ionMassAmu: 16.0,
    lambda0A: 1031.93,
    fOsc: 0.1325,
    gammaS: 4.15e8,
    logTpeak: 5.45,
    tSigmaDex: 0.28,
    solarAbund: 4.9e-4,
    featuredIons: ['C II 1335', 'Si IV 1394', 'O VI 1032'],
    portalUrl: 'https://ism.tanmaysingh.uk/learn/how-a-spectrum-is-made/',
    portalLabel: 'ism.tanmaysingh.uk Walkthrough',
    stageOverrides: {
      0: {
        detail:
          'At parsec to 500 pc scales, sightlines slice through corrugated radiative turbulent mixing layers (RTML), supernova-carved superbubbles, and shattering cold cloudlets embedded in hot 10^6 K wind.',
        takeaway:
          'Even a 50 pc ray intersects dozens of sub-parsec mixing interfaces with rapid shear velocities.',
      },
      1: {
        detail:
          'Dense molecular and CNM knots sit at 10^2–10^4 K, while sheared mixing layers glow in intermediate ions (Si IV, C IV, O VI at 10^4.8–10^5.5 K) governed by rapid radiative cooling.',
        takeaway:
          'O VI traces the thin cooling sheath where hot supernova plasma mixes into cool turbulent mist.',
      },
    },
    cells: [
      { sNorm: -0.68, radialScale: 0.55, baseLogNh: -1.45, logT: 5.38, zSolar: 1.0, vLosKms: -48, bTurbKms: 11, dlFrac: 0.08, phaseLabel: 'Shear interface' },
      { sNorm: -0.34, radialScale: 0.35, baseLogNh: -1.10, logT: 5.46, zSolar: 1.1, vLosKms: -19, bTurbKms: 9, dlFrac: 0.09, phaseLabel: 'RTML boundary' },
      { sNorm: -0.05, radialScale: 0.28, baseLogNh: -0.95, logT: 5.52, zSolar: 1.2, vLosKms: 4, bTurbKms: 14, dlFrac: 0.11, phaseLabel: 'Cloud wake' },
      { sNorm: 0.24, radialScale: 0.48, baseLogNh: -1.25, logT: 5.42, zSolar: 1.0, vLosKms: 27, bTurbKms: 10, dlFrac: 0.09, phaseLabel: 'Shattered mist' },
      { sNorm: 0.60, radialScale: 0.65, baseLogNh: -1.60, logT: 5.58, zSolar: 0.9, vLosKms: 56, bTurbKms: 15, dlFrac: 0.10, phaseLabel: 'SN shell rim' },
    ],
  },
  {
    id: 'cgm',
    shortName: 'CGM',
    rangeBadge: '10–300 kpc',
    title: 'CGM (10–300 kpc)',
    subtitle: 'Cool clouds & warm-hot coronae around L* galaxies (TNG50-1 / FIRE-2 / SIMBA)',
    suites: 'TNG50-1 / FIRE-2 / SIMBA',
    targetScale: 'CGM',
    unit: 'kpc',
    impactMin: 10,
    impactMax: 300,
    impactDefault: 68,
    impactStep: 2,
    pathLengthPhys: 360,
    velWindowKms: 320,
    defaultR: 18000,
    defaultSnr: 22,
    ionLabel: 'O VI 1032',
    ionSpecies: 'O VI',
    ionMassAmu: 16.0,
    lambda0A: 1031.93,
    fOsc: 0.1325,
    gammaS: 4.15e8,
    logTpeak: 5.45,
    tSigmaDex: 0.28,
    solarAbund: 4.9e-4,
    featuredIons: ['H I 1216', 'Mg II 2796', 'C IV 1548', 'O VI 1032'],
    portalUrl: 'https://galaxies.tanmaysingh.uk/learn/how-a-spectrum-is-made/',
    portalLabel: 'galaxies.tanmaysingh.uk Walkthrough',
    stageOverrides: {
      0: {
        detail:
          'A background quasar pierces the circumgalactic halo of a Milky Way-mass L* galaxy at impact parameter b = 10–300 kpc, sampling inflowing cool streams, galactic outflows, and the volume-filling virial corona.',
        takeaway:
          'Inner sightlines (b < 80 kpc) intercept dense multiphase clumps; outer rays (b > 150 kpc) probe tenuous warm-hot coronal gas.',
      },
      1: {
        detail:
          'CLOUDY c17.03 maps each cell from (n_H, T, Z, z) to ion fractions: H I and Mg II trace photoionized 10^4 K clouds, while O VI peaks around T ~ 3 x 10^5 K in warm-hot transition layers and low-density photoionized gas.',
        takeaway:
          'Halo metallicity drops from ~0.6 Z_sun near the disk to ~0.1 Z_sun near R_200c, directly shaping metal-line column densities.',
      },
    },
    cells: [
      { sNorm: -0.70, radialScale: 0.62, baseLogNh: -4.18, logT: 5.48, zSolar: 0.32, vLosKms: -124, bTurbKms: 20, dlFrac: 0.11, phaseLabel: 'Infall stream' },
      { sNorm: -0.26, radialScale: 0.42, baseLogNh: -3.72, logT: 5.40, zSolar: 0.48, vLosKms: -36, bTurbKms: 17, dlFrac: 0.10, phaseLabel: 'Cloud interface' },
      { sNorm: 0.06, radialScale: 0.36, baseLogNh: -3.55, logT: 5.46, zSolar: 0.56, vLosKms: 18, bTurbKms: 22, dlFrac: 0.13, phaseLabel: 'Outflow shell' },
      { sNorm: 0.38, radialScale: 0.50, baseLogNh: -3.90, logT: 5.56, zSolar: 0.38, vLosKms: 82, bTurbKms: 26, dlFrac: 0.14, phaseLabel: 'Warm corona' },
      { sNorm: 0.72, radialScale: 0.75, baseLogNh: -4.42, logT: 5.65, zSolar: 0.22, vLosKms: 158, bTurbKms: 30, dlFrac: 0.16, phaseLabel: 'Outer halo' },
    ],
  },
  {
    id: 'icm',
    shortName: 'ICM',
    rangeBadge: '0.1–3 Mpc',
    title: 'ICM (0.1–3 Mpc)',
    subtitle: 'Hot virialized 10^7–10^8 K X-ray clusters & cool-core filaments (TNG-Cluster / TNG300)',
    suites: 'TNG-Cluster / TNG300',
    targetScale: 'ICM',
    unit: 'Mpc',
    impactMin: 0.1,
    impactMax: 3.0,
    impactDefault: 0.45,
    impactStep: 0.05,
    pathLengthPhys: 3.4,
    velWindowKms: 880,
    defaultR: 3000,
    defaultSnr: 24,
    ionLabel: 'O VII 21.6',
    ionSpecies: 'O VII',
    ionMassAmu: 16.0,
    lambda0A: 21.602,
    fOsc: 0.696,
    gammaS: 3.31e12,
    logTpeak: 6.32,
    tSigmaDex: 0.42,
    solarAbund: 4.9e-4,
    featuredIons: ['O VII 21.6', 'O VIII 18.97', 'Fe XVII 15.01', 'Fe XXV 1.85'],
    portalUrl: 'https://icm.tanmaysingh.uk/learn/how-a-spectrum-is-made/',
    portalLabel: 'icm.tanmaysingh.uk Walkthrough',
    stageOverrides: {
      0: {
        detail:
          'In 10^14–10^15 M_sun galaxy clusters, a ray spans 3–4 Mpc across a deep gravitational potential well, probing X-ray bright hot plasma, sloshing cold fronts, AGN bubbles, and cool-core filaments.',
        takeaway:
          'Cluster velocity dispersions reach 400–900 km/s, spreading absorption signatures across a wide velocity baseline.',
      },
      1: {
        detail:
          'At virial temperatures of 10^7–10^8 K, collisional ionization strips oxygen and iron to He-like and H-like states (O VII, O VIII, Fe XXV) detectable in soft and hard X-ray absorption and emission.',
        takeaway:
          'In cool cores (b < 0.3 Mpc), radiative cooling lifts O VII and O VIII fractions sharply along condensing filaments.',
      },
      3: {
        detail:
          'X-ray gratings and microcalorimeters (XRISM, LEM, Athena) operate at R ~ 1,500–5,000 (FWHM ~ 60–200 km/s), making instrumental LSF deconvolution critical for measuring intracluster turbulence.',
        takeaway:
          'Raise R from 2,000 to 10,000 to watch turbulent cluster substructure separate out of a single X-ray absorption trough.',
      },
    },
    cells: [
      { sNorm: -0.66, radialScale: 0.60, baseLogNh: -4.45, logT: 6.45, zSolar: 0.30, vLosKms: -360, bTurbKms: 95, dlFrac: 0.14, phaseLabel: 'Infall shock' },
      { sNorm: -0.24, radialScale: 0.35, baseLogNh: -3.65, logT: 6.26, zSolar: 0.55, vLosKms: -115, bTurbKms: 72, dlFrac: 0.12, phaseLabel: 'Cool-core filament' },
      { sNorm: 0.08, radialScale: 0.32, baseLogNh: -3.52, logT: 6.34, zSolar: 0.62, vLosKms: 48, bTurbKms: 88, dlFrac: 0.15, phaseLabel: 'Sloshing front' },
      { sNorm: 0.40, radialScale: 0.52, baseLogNh: -4.08, logT: 6.52, zSolar: 0.38, vLosKms: 235, bTurbKms: 110, dlFrac: 0.16, phaseLabel: 'Virial ICM' },
      { sNorm: 0.74, radialScale: 0.78, baseLogNh: -4.65, logT: 6.68, zSolar: 0.25, vLosKms: 420, bTurbKms: 125, dlFrac: 0.18, phaseLabel: 'Outskirts plasma' },
    ],
  },
  {
    id: 'igm',
    shortName: 'IGM',
    rangeBadge: '10–300 Mpc',
    title: 'IGM (10–300 Mpc)',
    subtitle: 'Cosmic web filaments, Ly-alpha forest & WHIM (TNG / SIMBA / CAMELS)',
    suites: 'TNG / SIMBA / CAMELS',
    targetScale: 'IGM',
    unit: 'Mpc',
    impactMin: 10,
    impactMax: 300,
    impactDefault: 72,
    impactStep: 5,
    pathLengthPhys: 140,
    velWindowKms: 560,
    defaultR: 35000,
    defaultSnr: 26,
    ionLabel: 'H I 1216',
    ionSpecies: 'H I',
    ionMassAmu: 1.008,
    lambda0A: 1215.67,
    fOsc: 0.4164,
    gammaS: 6.265e8,
    logTpeak: 4.15,
    tSigmaDex: 0.38,
    solarAbund: 1.0,
    featuredIons: ['H I 1216', 'O VI 1032', 'O VII 21.6', 'C IV 1548'],
    portalUrl: 'https://igm.tanmaysingh.uk/learn/how-a-spectrum-is-made/',
    portalLabel: 'igm.tanmaysingh.uk Walkthrough',
    stageOverrides: {
      0: {
        detail:
          'Across 10–300 Mpc cosmological boxes, a sightline pierces alternating cosmic voids, photoionized filaments, and accretion-shocked sheets; Hubble expansion Delta v_H = H(z) dl maps distance directly into velocity.',
        takeaway:
          'Each distinct filament along the cosmic web produces its own absorption feature separated by hundreds of km/s.',
      },
      1: {
        detail:
          'In low-density cosmic filaments (n_H ~ 10^-6 to 10^-4 cm^-3), the extragalactic UV background keeps hydrogen highly ionized (x_HI ~ 10^-5), yet over Mpc path lengths even trace neutral hydrogen creates the Ly-alpha forest.',
        takeaway:
          'Shock-heated WHIM filaments (10^5–10^7 K) host the missing baryons traced by broad Ly-alpha and O VI / O VII lines.',
      },
    },
    cells: [
      { sNorm: -0.76, radialScale: 0.72, baseLogNh: -5.45, logT: 4.10, zSolar: 1.0, vLosKms: -315, bTurbKms: 14, dlFrac: 0.10, phaseLabel: 'Ly-alpha filament' },
      { sNorm: -0.36, radialScale: 0.45, baseLogNh: -5.05, logT: 4.22, zSolar: 1.0, vLosKms: -138, bTurbKms: 18, dlFrac: 0.12, phaseLabel: 'Sheet node' },
      { sNorm: 0.02, radialScale: 0.36, baseLogNh: -4.88, logT: 4.30, zSolar: 1.0, vLosKms: 14, bTurbKms: 21, dlFrac: 0.11, phaseLabel: 'Dense filament' },
      { sNorm: 0.38, radialScale: 0.56, baseLogNh: -5.22, logT: 4.55, zSolar: 1.0, vLosKms: 176, bTurbKms: 28, dlFrac: 0.13, phaseLabel: 'Warm WHIM edge' },
      { sNorm: 0.74, radialScale: 0.80, baseLogNh: -5.58, logT: 4.18, zSolar: 1.0, vLosKms: 332, bTurbKms: 16, dlFrac: 0.11, phaseLabel: 'Outer filament' },
    ],
  },
  {
    id: 'voronoi',
    shortName: 'Local Sim',
    rangeBadge: 'SALSA Voronoi',
    title: 'Local Sim (SALSA Voronoi)',
    subtitle: 'Exact mesh-free SALSA Appendix A Voronoi bisector ray-tracing + CLOUDY c17.03',
    suites: 'AREPO / TNG50 HDF5 / cgs-core Rust',
    targetScale: 'CGM',
    unit: 'kpc',
    impactMin: 5,
    impactMax: 250,
    impactDefault: 52,
    impactStep: 2,
    pathLengthPhys: 300,
    velWindowKms: 300,
    defaultR: 20000,
    defaultSnr: 28,
    ionLabel: 'O VI 1032',
    ionSpecies: 'O VI',
    ionMassAmu: 16.0,
    lambda0A: 1031.93,
    fOsc: 0.1325,
    gammaS: 4.15e8,
    logTpeak: 5.45,
    tSigmaDex: 0.28,
    solarAbund: 4.9e-4,
    featuredIons: ['H I 1216', 'C IV 1548', 'O VI 1032', 'Ne VIII 770'],
    portalUrl: 'https://galaxies.tanmaysingh.uk/learn/how-a-spectrum-is-made/?story=multiphase',
    portalLabel: 'SALSA Multiphase Walkthrough',
    stageOverrides: {
      0: {
        detail:
          'When you open a local AREPO/TNG HDF5 snapshot in Cosmic Gas Studio, cgs-core traces rays directly through the native 3D Voronoi mesh using the SALSA Appendix A bisector algorithm: jumping analytically from cell i to neighbor j across their exact perpendicular bisector plane.',
        takeaway:
          'Zero Cartesian voxelization error: every path length dl_i = s_out - s_in is exact to floating-point precision in sub-millisecond Rust.',
      },
      2: {
        detail:
          'Each exact Voronoi chord deposits its own Faddeeva Voigt optical depth profile tau_i(v) onto the velocity grid with zero double-counting or smoothing-kernel smear, preserving sharp multiphase shocks.',
        takeaway:
          'Watch the Voronoi mesh above highlight each bisector crossing as you slide Impact b across cell boundaries.',
      },
    },
    cells: [
      { sNorm: -0.74, radialScale: 0.60, baseLogNh: -4.05, logT: 5.46, zSolar: 0.40, vLosKms: -112, bTurbKms: 15, dlFrac: 0.09, phaseLabel: 'Voronoi cell #14' },
      { sNorm: -0.38, radialScale: 0.40, baseLogNh: -3.62, logT: 5.38, zSolar: 0.55, vLosKms: -44, bTurbKms: 14, dlFrac: 0.08, phaseLabel: 'Voronoi cell #29' },
      { sNorm: -0.06, radialScale: 0.32, baseLogNh: -3.44, logT: 5.47, zSolar: 0.65, vLosKms: 8, bTurbKms: 16, dlFrac: 0.10, phaseLabel: 'Voronoi cell #41' },
      { sNorm: 0.28, radialScale: 0.44, baseLogNh: -3.76, logT: 5.54, zSolar: 0.45, vLosKms: 64, bTurbKms: 19, dlFrac: 0.11, phaseLabel: 'Voronoi cell #58' },
      { sNorm: 0.64, radialScale: 0.70, baseLogNh: -4.25, logT: 5.60, zSolar: 0.30, vLosKms: 132, bTurbKms: 24, dlFrac: 0.12, phaseLabel: 'Voronoi cell #77' },
    ],
  },
] as const;

const CASE_MAP: Readonly<Record<ExplainerCaseId, ExplainerCaseSpec>> = Object.fromEntries(
  EXPLAINER_CASES.map((c) => [c.id, c]),
) as Record<ExplainerCaseId, ExplainerCaseSpec>;

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function unitToCm(unit: 'pc' | 'kpc' | 'Mpc'): number {
  if (unit === 'pc') return 3.085677581e18;
  if (unit === 'kpc') return 3.085677581e21;
  return 3.085677581e24;
}

/**
 * Tepper-Garcia (2006, MNRAS 369, 2025) analytic Voigt-Hjerting function H(a, u).
 * Accurate across thermal core and Lorentzian damping wings.
 */
function voigtH(a: number, u: number): number {
  const u2 = u * u;
  const h0 = Math.exp(-u2);
  if (a <= 0) return h0;
  if (u2 < 1e-6) {
    return h0 * (1 - (2 * a) / Math.sqrt(Math.PI));
  }
  const z = (u2 - 0.855) / (u2 + 3.42);
  const q = z <= 0 ? 0 : z * (1 + 21 / u2) * (a / (Math.PI * (u2 + 1))) * (0.1117 + z * (4.421 + z * (-9.207 + 5.674 * z)));
  const exact = h0 + q;
  if (u2 > 20) {
    const wing = a / (Math.sqrt(Math.PI) * u2) * (1 + 1.5 / u2);
    return Math.max(exact, wing);
  }
  return Math.max(0, exact);
}

/** Deterministic PRNG (Mulberry32) so photon noise never flickers randomly when adjusting b or R. */
function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildSeededNoise(n: number, seed: number): Float64Array {
  const rng = mulberry32(seed);
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 2) {
    const u1 = Math.max(1e-7, rng());
    const u2 = rng();
    const r = Math.sqrt(-2 * Math.log(u1));
    const th = 2 * Math.PI * u2;
    out[i] = r * Math.cos(th);
    if (i + 1 < n) out[i + 1] = r * Math.sin(th);
  }
  return out;
}

/** Analytic approximation to CLOUDY c17.03 CIE+PIE ion fraction curve f_ion(T, n_H). */
function cloudyIonFraction(spec: ExplainerCaseSpec, logT: number, logNh: number): number {
  if (spec.ionSpecies === 'H I') {
    // Photoionized + collisionally ionized neutral hydrogen fraction in IGM/CGM
    const pie = clamp(Math.pow(10, -4.8 + 0.92 * (logNh + 5.0) - 0.72 * (logT - 4.0)), 1e-7, 0.95);
    return pie;
  }
  const dt = (logT - spec.logTpeak) / spec.tSigmaDex;
  const cie = 0.24 * Math.exp(-0.5 * dt * dt);
  // Subtle PIE tail at lower densities and warm temperatures
  const pieT = (logT - (spec.logTpeak - 0.65)) / 0.45;
  const pieN = clamp((-3.4 - logNh) / 1.4, 0, 1);
  const pie = 0.08 * pieN * Math.exp(-0.5 * pieT * pieT);
  return clamp(cie + pie, 1e-5, 0.48);
}

/** Convolve signal with normalized Gaussian kernel of standard deviation sigmaBins. */
function convolveGaussian(src: Float64Array, sigmaBins: number): Float64Array {
  const n = src.length;
  const out = new Float64Array(n);
  if (sigmaBins < 0.35) {
    out.set(src);
    return out;
  }
  const half = Math.min(Math.ceil(sigmaBins * 4.0), Math.floor(n / 2));
  const kernel = new Float64Array(2 * half + 1);
  let kSum = 0;
  for (let k = -half; k <= half; k++) {
    const w = Math.exp(-0.5 * (k / sigmaBins) * (k / sigmaBins));
    kernel[k + half] = w;
    kSum += w;
  }
  for (let i = 0; i < kernel.length; i++) kernel[i] /= kSum;

  for (let i = 0; i < n; i++) {
    let acc = 0;
    for (let k = -half; k <= half; k++) {
      const idx = clamp(i + k, 0, n - 1);
      acc += src[idx] * kernel[k + half];
    }
    out[i] = acc;
  }
  return out;
}

/** Run the complete 5-stage physical radiative-transfer pipeline for the selected case & dials. */
function simulatePipeline(
  spec: ExplainerCaseSpec,
  impactPhys: number,
  resolvingPowerR: number,
  snr: number,
): PipelineSimResult {
  const nBins = 281;
  const vMax = spec.velWindowKms;
  const dv = (2 * vMax) / (nBins - 1);
  const vel = new Float64Array(nBins);
  for (let i = 0; i < nBins; i++) {
    vel[i] = -vMax + i * dv;
  }

  const bNorm = clamp(
    (impactPhys - spec.impactMin) / Math.max(1e-6, spec.impactMax - spec.impactMin),
    0,
    1,
  );

  // K_tau [cm^2 * km/s] = (sqrt(pi) * e^2 / (m_e * c)) * f * lambda0
  const kTau = 1.49736e-15 * spec.fOsc * spec.lambda0A;
  const cmPerUnit = unitToCm(spec.unit);

  const cells: EvaluatedCell[] = spec.cells.map((tpl, idx) => {
    const radialDropDex = (bNorm / Math.max(0.2, tpl.radialScale)) * 0.62;
    const logNh = tpl.baseLogNh - radialDropDex;
    const logT = tpl.logT + (bNorm - 0.3) * 0.14 * (idx % 2 === 0 ? 1 : -0.6);
    const zSolar = Math.max(0.05, tpl.zSolar * Math.pow(10, -0.35 * bNorm));
    const fIon = cloudyIonFraction(spec, logT, logNh);
    const chordFactor = Math.max(0.32, Math.sqrt(Math.max(0.12, 1 - 0.65 * bNorm * bNorm)));
    const dlPhys = spec.pathLengthPhys * tpl.dlFrac * chordFactor;
    const nH = Math.pow(10, logNh);
    const nIon = nH * spec.solarAbund * (spec.ionSpecies === 'H I' ? 1.0 : zSolar) * fIon;
    const nCol = Math.max(1e9, nIon * dlPhys * cmPerUnit);
    const logN = Math.log10(nCol);
    // Thermal + turbulent Doppler parameter b [km/s]
    const bTherm = Math.sqrt((2 * 1.380649e-16 * Math.pow(10, logT)) / (spec.ionMassAmu * 1.660539e-24)) / 1e5;
    const bDopplerKms = Math.sqrt(bTherm * bTherm + tpl.bTurbKms * tpl.bTurbKms);
    // Slight velocity shear modulation with impact parameter
    const vShift = tpl.vLosKms * (1 - 0.24 * bNorm) + (idx - 2) * (bNorm - 0.35) * (spec.velWindowKms * 0.04);
    return {
      sNorm: tpl.sNorm,
      logNh,
      logT,
      zSolar,
      fIon,
      dlPhys,
      logN,
      nCol,
      vLosKms: vShift,
      bDopplerKms,
      phaseLabel: tpl.phaseLabel,
    };
  });

  const tauTotal = new Float64Array(nBins);
  const tauCells: Float64Array[] = [];
  let totalN = 0;

  for (const cell of cells) {
    totalN += cell.nCol;
    const tauI = new Float64Array(nBins);
    const aDamp = (spec.gammaS * spec.lambda0A * 1e-8) / (4 * Math.PI * cell.bDopplerKms * 1e5);
    const coeff = (kTau * cell.nCol) / Math.max(1.0, cell.bDopplerKms);
    for (let j = 0; j < nBins; j++) {
      const u = (vel[j] - cell.vLosKms) / cell.bDopplerKms;
      const tVal = coeff * voigtH(aDamp, u);
      tauI[j] = tVal;
      tauTotal[j] += tVal;
    }
    tauCells.push(tauI);
  }

  let peakTau = 0;
  const fluxIntrinsic = new Float64Array(nBins);
  for (let j = 0; j < nBins; j++) {
    if (tauTotal[j] > peakTau) peakTau = tauTotal[j];
    fluxIntrinsic[j] = Math.exp(-Math.min(tauTotal[j], 40));
  }

  const lsfFwhmKms = C_KMS / Math.max(300, resolvingPowerR);
  const lsfSigmaKms = lsfFwhmKms / 2.354820045;
  const fluxLsf = convolveGaussian(fluxIntrinsic, lsfSigmaKms / dv);

  const seedBase =
    spec.id.charCodeAt(0) * 997 +
    spec.id.charCodeAt(1) * 131 +
    Math.round(spec.lambda0A * 10);
  const zNoise = buildSeededNoise(nBins, seedBase);
  const sigmaF = 1 / Math.max(2, snr);
  const fluxNoisy = new Float64Array(nBins);
  for (let j = 0; j < nBins; j++) {
    fluxNoisy[j] = clamp(fluxLsf[j] + zNoise[j] * sigmaF, -0.08, 1.28);
  }

  // Merge gas cells closer in velocity than 1.15 * LSF FWHM into observable Voigt components
  const sortedCells = [...cells].sort((a, b) => a.vLosKms - b.vLosKms);
  const mergeThresh = Math.max(lsfFwhmKms * 1.15, spec.velWindowKms * 0.08);
  const groups: EvaluatedCell[][] = [];
  for (const c of sortedCells) {
    const prev = groups[groups.length - 1];
    if (prev && Math.abs(c.vLosKms - prev[prev.length - 1].vLosKms) < mergeThresh) {
      prev.push(c);
    } else {
      groups.push([c]);
    }
  }

  const components: MergedVoigtComponent[] = groups.map((grp, idx) => {
    let nSum = 0;
    let vWeighted = 0;
    for (const g of grp) {
      nSum += g.nCol;
      vWeighted += g.nCol * g.vLosKms;
    }
    const vCenter = vWeighted / Math.max(1, nSum);
    let varSum = 0;
    for (const g of grp) {
      const dvC = g.vLosKms - vCenter;
      varSum += g.nCol * (0.5 * g.bDopplerKms * g.bDopplerKms + dvC * dvC);
    }
    const bEff = Math.sqrt(Math.max(4, (2 * varSum) / Math.max(1, nSum)));
    return {
      vCenter,
      logN: Math.log10(Math.max(1e9, nSum)),
      bDoppler: bEff,
      cellCount: grp.length,
      colorIndex: idx,
    };
  });

  const voigtTauTotal = new Float64Array(nBins);
  const voigtCompFlux: Float64Array[] = [];
  for (const comp of components) {
    const nCol = Math.pow(10, comp.logN);
    const aDamp = (spec.gammaS * spec.lambda0A * 1e-8) / (4 * Math.PI * comp.bDoppler * 1e5);
    const coeff = (kTau * nCol) / Math.max(1.0, comp.bDoppler);
    const cFlux = new Float64Array(nBins);
    for (let j = 0; j < nBins; j++) {
      const u = (vel[j] - comp.vCenter) / comp.bDoppler;
      const t = coeff * voigtH(aDamp, u);
      voigtTauTotal[j] += t;
      cFlux[j] = Math.exp(-Math.min(t, 40));
    }
    voigtCompFlux.push(convolveGaussian(cFlux, lsfSigmaKms / dv));
  }
  const rawVoigtFlux = new Float64Array(nBins);
  for (let j = 0; j < nBins; j++) {
    rawVoigtFlux[j] = Math.exp(-Math.min(voigtTauTotal[j], 40));
  }
  const fluxVoigt = convolveGaussian(rawVoigtFlux, lsfSigmaKms / dv);

  // Observational kinematics (W_r, N_AOD, Delta v_90)
  let ewIntegral = 0;
  let aodIntegral = 0;
  let minFlux = 1;
  const cumTau = new Float64Array(nBins);
  let running = 0;
  for (let j = 0; j < nBins; j++) {
    const f = clamp(fluxLsf[j], 0.005, 1.0);
    if (f < minFlux) minFlux = f;
    ewIntegral += (1 - f) * dv;
    const tauApp = -Math.log(f);
    aodIntegral += tauApp * dv;
    running += tauApp * dv;
    cumTau[j] = running;
  }

  const ewMa = (spec.lambda0A / C_KMS) * ewIntegral * 1000;
  const nAod = (AOD_CONST / (spec.fOsc * spec.lambda0A)) * Math.max(1e-9, aodIntegral);
  const logNAod = Math.log10(Math.max(1e9, nAod));

  let v05Kms = -vMax * 0.25;
  let v95Kms = vMax * 0.25;
  if (running > 1e-6) {
    const t05 = running * 0.05;
    const t95 = running * 0.95;
    for (let j = 0; j < nBins; j++) {
      if (cumTau[j] >= t05) {
        v05Kms = vel[j];
        break;
      }
    }
    for (let j = 0; j < nBins; j++) {
      if (cumTau[j] >= t95) {
        v95Kms = vel[j];
        break;
      }
    }
  }

  return {
    vel,
    tauCells,
    tauTotal,
    fluxIntrinsic,
    fluxLsf,
    fluxNoisy,
    fluxVoigt,
    voigtCompFlux,
    cells,
    components,
    totalLogN: Math.log10(Math.max(1e9, totalN)),
    logNAod,
    ewMa,
    dv90Kms: Math.max(0, v95Kms - v05Kms),
    v05Kms,
    v95Kms,
    lsfFwhmKms,
    peakTau,
    saturated: minFlux < 0.05,
  };
}

/** Deterministic 2D Voronoi polygon clipper (Sutherland-Hodgman) for the SALSA Voronoi geometry stage. */
interface Pt2 {
  x: number;
  y: number;
}

function clipPolygonHalfPlane(poly: Pt2[], ax: number, ay: number, bx: number, by: number): Pt2[] {
  // Keep points p closer to A than B: (p - M) dot (B - A) <= 0
  const mx = 0.5 * (ax + bx);
  const my = 0.5 * (ay + by);
  const dx = bx - ax;
  const dy = by - ay;
  const out: Pt2[] = [];
  const n = poly.length;
  if (n === 0) return out;
  for (let i = 0; i < n; i++) {
    const p1 = poly[i];
    const p2 = poly[(i + 1) % n];
    const d1 = (p1.x - mx) * dx + (p1.y - my) * dy;
    const d2 = (p2.x - mx) * dx + (p2.y - my) * dy;
    const in1 = d1 <= 0;
    const in2 = d2 <= 0;
    if (in1 && in2) {
      out.push(p2);
    } else if (in1 && !in2) {
      const t = d1 / (d1 - d2);
      out.push({ x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) });
    } else if (!in1 && in2) {
      const t = d1 / (d1 - d2);
      out.push({ x: p1.x + t * (p2.x - p1.x), y: p1.y + t * (p2.y - p1.y) });
      out.push(p2);
    }
  }
  return out;
}

function generateVoronoiSites(count: number): Pt2[] {
  const rng = mulberry32(488530);
  const sites: Pt2[] = [];
  const cols = 6;
  const rows = Math.ceil(count / cols);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (sites.length >= count) break;
      const x = (c + 0.22 + rng() * 0.56) / cols;
      const y = (r + 0.20 + rng() * 0.60) / rows;
      sites.push({ x, y });
    }
  }
  return sites;
}

const VORONOI_SITES_24: readonly Pt2[] = generateVoronoiSites(24);

function formatResolvingPower(r: number): string {
  if (r >= 1000) return `R = ${Math.round(r).toLocaleString('en-US')}`;
  return `R = ${Math.round(r)}`;
}

function formatImpactPhys(val: number, unit: 'pc' | 'kpc' | 'Mpc'): string {
  if (unit === 'Mpc' && val < 10) return `${val.toFixed(2)} ${unit}`;
  return `${Math.round(val)} ${unit}`;
}

function mapScaleToCase(scale: ScaleId, isLocalSnapshot: boolean): ExplainerCaseId {
  if (isLocalSnapshot) return 'voronoi';
  if (scale === 'ISM') return 'ism';
  if (scale === 'ICM') return 'icm';
  if (scale === 'IGM') return 'igm';
  return 'cgm';
}

function resolveDefaultObjectForScale(scale: ScaleId): CosmicObject {
  if (scale === 'CGM') return NATIVE_BENCHMARK_GALAXY;
  if (scale === 'ICM') return NATIVE_BENCHMARK_CLUSTER;
  return CATALOG_OBJECTS.find((o) => o.scale === scale) ?? NATIVE_BENCHMARK_GALAXY;
}

function ensureExplainerModalStyles(): void {
  if (typeof document === 'undefined' || document.getElementById(STYLE_ELEMENT_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ELEMENT_ID;
  style.textContent = `
    .explainer-modal-backdrop {
      align-items: center;
      padding: 18px;
      z-index: 115;
    }

    .explainer-card {
      width: min(1120px, calc(100vw - 32px));
      height: min(760px, calc(100vh - 36px));
      max-height: calc(100vh - 36px);
      background: var(--bg-glass-strong);
      backdrop-filter: var(--glass-blur);
      -webkit-backdrop-filter: var(--glass-blur);
      border: 1px solid var(--border-strong);
      border-radius: 16px;
      box-shadow: var(--shadow-modal), var(--glass-specular);
      color: var(--text-primary);
      display: flex;
      flex-direction: column;
      overflow: hidden;
      outline: none;
      font-family: var(--font-sans);
    }

    [data-theme='light'] .explainer-card {
      background: rgba(252, 252, 249, 0.96);
      border-color: rgba(17, 19, 24, 0.22);
    }

    .modal-backdrop.open .explainer-card {
      animation: modal-glass-in 210ms var(--ease-flow) both;
    }

    .explainer-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }

    .explainer-title-group {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }

    .explainer-beam-badge {
      width: 30px;
      height: 30px;
      border-radius: 9px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      color: var(--accent-text);
      flex-shrink: 0;
    }

    .explainer-title-text {
      display: flex;
      flex-direction: column;
      min-width: 0;
    }

    .explainer-title {
      margin: 0;
      font-size: 15.5px;
      font-weight: 600;
      letter-spacing: -0.015em;
      color: var(--text-primary);
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .explainer-subtitle {
      font-size: 12px;
      color: var(--text-muted);
      line-height: 1.25;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .explainer-header-actions {
      display: flex;
      align-items: center;
      gap: 8px;
      flex-shrink: 0;
    }

    .explainer-portal-btn {
      height: 30px;
      padding: 0 11px;
      border-radius: 8px;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--text-secondary);
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
    }

    .explainer-portal-btn:hover {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-active);
    }

    .explainer-portal-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-text);
    }

    .explainer-close-btn {
      width: 30px;
      height: 30px;
      border-radius: 8px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 14px;
      color: var(--text-secondary);
      border: 1px solid transparent;
    }

    .explainer-close-btn:hover {
      background: var(--bg-hover);
      border-color: var(--border-hairline);
      color: var(--text-primary);
    }

    .explainer-case-bar {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 6px;
      padding: 9px 16px;
      border-bottom: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-canvas) 68%, transparent);
      flex-shrink: 0;
    }

    [data-theme='light'] .explainer-case-bar {
      background: rgba(238, 238, 232, 0.72);
    }

    .explainer-case-btn {
      padding: 7px 10px;
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 72%, transparent);
      display: flex;
      flex-direction: column;
      align-items: flex-start;
      gap: 2px;
      text-align: left;
      min-width: 0;
      transition: background-color 150ms ease, border-color 150ms ease, box-shadow 150ms ease;
    }

    [data-theme='light'] .explainer-case-btn {
      background: rgba(255, 255, 253, 0.90);
    }

    .explainer-case-btn:hover {
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }

    .explainer-case-btn.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      box-shadow: var(--glass-specular);
    }

    .explainer-case-name {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }

    .explainer-case-btn.active .explainer-case-name {
      color: var(--accent-text);
    }

    .explainer-case-range {
      font-size: 11.5px;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      line-height: 1.15;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }

    .explainer-main {
      flex: 1;
      min-height: 0;
      display: grid;
      grid-template-columns: minmax(0, 1.32fr) minmax(300px, 0.88fr);
      gap: 14px;
      padding: 12px 16px;
      overflow: hidden;
    }

    @media (max-width: 860px) {
      .explainer-case-bar {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
      .explainer-main {
        grid-template-columns: 1fr;
        overflow-y: auto;
      }
    }

    .explainer-lab-col {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
      min-height: 0;
    }

    .explainer-stage-tabs {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: 4px;
      padding: 3px;
      border-radius: 9px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
      flex-shrink: 0;
    }

    .explainer-stage-tab {
      height: 28px;
      padding: 0 6px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 500;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      text-align: center;
    }

    .explainer-stage-tab:hover {
      color: var(--text-primary);
      background: var(--bg-hover);
    }

    .explainer-stage-tab.active {
      background: var(--bg-surface-2);
      color: var(--text-primary);
      font-weight: 600;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.22), var(--glass-specular);
    }

    [data-theme='light'] .explainer-stage-tab.active {
      background: #ffffff;
      color: #111318;
      box-shadow: 0 1px 3px rgba(15, 18, 26, 0.14);
    }

    .explainer-canvas-shell {
      flex: 1;
      min-height: 240px;
      border-radius: 12px;
      border: 1px solid var(--border-hairline);
      background: var(--canvas-bg);
      overflow: hidden;
      position: relative;
      display: flex;
    }

    [data-theme='light'] .explainer-canvas-shell {
      background: #fafaf6;
      border-color: rgba(17, 19, 24, 0.16);
    }

    .explainer-canvas {
      width: 100%;
      height: 100%;
      display: block;
    }

    .explainer-metrics-strip {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 6px;
      flex-shrink: 0;
    }

    .explainer-metric-pill {
      padding: 6px 9px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 70%, transparent);
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }

    [data-theme='light'] .explainer-metric-pill {
      background: rgba(255, 255, 253, 0.92);
    }

    .explainer-metric-label {
      font-size: 11px;
      color: var(--text-muted);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .explainer-metric-val {
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }

    .explainer-sliders-row {
      display: grid;
      grid-template-columns: minmax(0, 1fr) minmax(0, 1.35fr) minmax(0, 1fr);
      gap: 12px;
      padding: 9px 11px;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 74%, transparent);
      flex-shrink: 0;
    }

    [data-theme='light'] .explainer-sliders-row {
      background: rgba(244, 244, 239, 0.92);
    }

    .explainer-slider-field {
      display: flex;
      flex-direction: column;
      gap: 5px;
      min-width: 0;
    }

    .explainer-slider-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 6px;
      font-size: 11.5px;
      color: var(--text-secondary);
      white-space: nowrap;
      line-height: 1.25;
    }

    .explainer-slider-val {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--accent-text);
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
    }

    .explainer-range {
      width: 100%;
      margin: 0;
      accent-color: var(--gold);
      cursor: pointer;
    }

    .explainer-story-col {
      display: flex;
      flex-direction: column;
      gap: 8px;
      min-width: 0;
      min-height: 0;
    }

    .explainer-case-banner {
      padding: 10px 12px;
      border-radius: 10px;
      border: 1px solid var(--accent-border);
      background: var(--accent-soft);
      display: flex;
      flex-direction: column;
      gap: 4px;
      flex-shrink: 0;
    }

    .explainer-case-banner-head {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }

    .explainer-case-banner-title {
      font-size: 13.5px;
      font-weight: 600;
      color: var(--text-primary);
    }

    .explainer-case-suites {
      font-size: 11.5px;
      font-weight: 600;
      color: var(--accent-text);
    }

    .explainer-case-desc {
      font-size: 12.5px;
      color: var(--text-secondary);
      line-height: 1.38;
      margin: 0;
    }

    .explainer-ions-row {
      display: flex;
      align-items: center;
      gap: 5px;
      flex-wrap: wrap;
      margin-top: 2px;
    }

    .explainer-ion-chip {
      font-size: 11px;
      font-weight: 500;
      padding: 2px 7px;
      border-radius: 5px;
      background: color-mix(in srgb, var(--bg-surface-solid) 76%, transparent);
      border: 1px solid var(--border-hairline);
      color: var(--text-secondary);
      font-variant-numeric: tabular-nums;
    }

    .explainer-steps-scroll {
      flex: 1;
      min-height: 0;
      overflow-y: auto;
      display: flex;
      flex-direction: column;
      gap: 8px;
      padding-right: 4px;
      scroll-behavior: smooth;
    }

    .explainer-step-card {
      padding: 11px 12px;
      border-radius: 10px;
      border: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 64%, transparent);
      cursor: pointer;
      display: flex;
      flex-direction: column;
      gap: 6px;
      text-align: left;
      transition: border-color 160ms ease, background-color 160ms ease, box-shadow 160ms ease;
    }

    [data-theme='light'] .explainer-step-card {
      background: rgba(255, 255, 253, 0.92);
    }

    .explainer-step-card:hover {
      border-color: var(--border-strong);
      background: var(--bg-hover);
    }

    .explainer-step-card.active {
      border-color: var(--accent-border);
      background: color-mix(in srgb, var(--accent-soft) 55%, var(--bg-surface));
      box-shadow: var(--glass-specular);
    }

    [data-theme='light'] .explainer-step-card.active {
      background: rgba(250, 244, 232, 0.96);
    }

    .explainer-step-title {
      margin: 0;
      font-size: 13.5px;
      font-weight: 600;
      color: var(--text-primary);
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }

    .explainer-step-card.active .explainer-step-title {
      color: var(--accent-text);
    }

    .explainer-step-eq {
      font-family: var(--font-mono);
      font-size: 11.5px;
      line-height: 1.35;
      padding: 5px 8px;
      border-radius: 6px;
      background: var(--bg-canvas);
      border: 1px solid var(--border-hairline);
      color: var(--text-primary);
      overflow-x: auto;
      white-space: nowrap;
    }

    [data-theme='light'] .explainer-step-eq {
      background: #f1f1eb;
      color: #111318;
    }

    .explainer-step-summary {
      margin: 0;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--text-primary);
      line-height: 1.4;
    }

    .explainer-step-detail {
      margin: 0;
      font-size: 12.5px;
      color: var(--text-secondary);
      line-height: 1.42;
    }

    .explainer-step-takeaway {
      margin: 0;
      font-size: 12px;
      color: var(--text-muted);
      line-height: 1.35;
      padding-left: 8px;
      border-left: 2px solid var(--accent-border);
    }

    .explainer-portal-view {
      flex: 1;
      min-height: 0;
      display: flex;
      flex-direction: column;
      padding: 12px 16px;
      gap: 8px;
    }

    .explainer-portal-bar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 8px 12px;
      border-radius: 9px;
      border: 1px solid var(--border-hairline);
      background: var(--bg-surface);
      font-size: 12.5px;
      color: var(--text-secondary);
      flex-shrink: 0;
    }

    .explainer-portal-link {
      color: var(--accent-text);
      font-weight: 600;
      text-decoration: none;
      white-space: nowrap;
    }

    .explainer-portal-link:hover {
      text-decoration: underline;
    }

    .explainer-portal-frame {
      flex: 1;
      width: 100%;
      min-height: 0;
      border: 1px solid var(--border-hairline);
      border-radius: 12px;
      background: var(--canvas-bg);
    }

    .explainer-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 16px;
      border-top: 1px solid var(--border-hairline);
      background: color-mix(in srgb, var(--bg-surface) 74%, transparent);
      flex-shrink: 0;
    }

    [data-theme='light'] .explainer-footer {
      background: rgba(244, 244, 239, 0.94);
    }

    .explainer-footer-nav {
      display: inline-flex;
      align-items: center;
      gap: 8px;
    }

    .explainer-nav-btn {
      height: 30px;
      padding: 0 10px;
      border-radius: 7px;
      font-size: 12.5px;
      font-weight: 500;
      color: var(--text-secondary);
      background: var(--bg-surface-2);
      border: 1px solid var(--border-hairline);
    }

    .explainer-nav-btn:hover:not(:disabled) {
      color: var(--text-primary);
      border-color: var(--border-strong);
      background: var(--bg-active);
    }

    .explainer-nav-btn:disabled {
      opacity: 0.45;
      cursor: default;
    }

    .explainer-stage-counter {
      font-size: 12px;
      color: var(--text-muted);
      font-variant-numeric: tabular-nums;
      padding: 0 4px;
    }

    .explainer-footer-right {
      display: inline-flex;
      align-items: center;
      gap: 10px;
    }

    .explainer-esc-hint {
      font-size: 12px;
      color: var(--text-muted);
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }

    .explainer-explore-btn {
      height: 32px;
      padding: 0 14px;
      border-radius: 8px;
      font-size: 13px;
      font-weight: 600;
      color: var(--accent-text);
      background: var(--accent-soft);
      border: 1px solid var(--accent-border);
      display: inline-flex;
      align-items: center;
      gap: 6px;
      white-space: nowrap;
    }

    .explainer-explore-btn:hover {
      background: color-mix(in srgb, var(--gold) 26%, transparent);
      border-color: var(--gold);
      color: var(--text-primary);
    }

    .explainer-card button:focus-visible,
    .explainer-card input:focus-visible,
    .explainer-card a:focus-visible {
      outline: 2px solid var(--focus-ring);
      outline-offset: 2px;
    }

    @media (prefers-reduced-motion: reduce) {
      .modal-backdrop.open .explainer-card {
        animation: none !important;
      }
      .explainer-steps-scroll {
        scroll-behavior: auto;
      }
    }
  `;
  document.head.appendChild(style);
}

/**
 * Interactive 5-Case "How Was This Spectrum Made?" Physics Explainer Modal.
 * Features ISM, CGM, ICM, IGM, and Local Sim (SALSA Voronoi) cases, a 5-stage
 * scrollable & clickable radiative-transfer pipeline, live physics sliders
 * (Impact b, Resolving Power R, S/N), real-time Voigt/LSF/noise canvas,
 * optional live portal walkthrough toggle, and full Dark Obsidian + Light Alabaster parity.
 */
export class SpectrumExplainerModal {
  readonly el: HTMLElement;
  private readonly opts: SpectrumExplainerModalOptions;

  private cardEl!: HTMLElement;
  private closeBtnEl!: HTMLButtonElement;
  private portalToggleBtnEl!: HTMLButtonElement;
  private mainBodyEl!: HTMLElement;
  private portalViewEl!: HTMLElement;
  private portalFrameEl!: HTMLIFrameElement;
  private portalLinkEl!: HTMLAnchorElement;
  private portalLabelEl!: HTMLElement;
  private canvasShellEl!: HTMLElement;
  private canvasEl!: HTMLCanvasElement;
  private stepsScrollEl!: HTMLElement;
  private bannerEl!: HTMLElement;
  private metricsEl!: HTMLElement;
  private impactSliderEl!: HTMLInputElement;
  private impactValEl!: HTMLElement;
  private rSliderEl!: HTMLInputElement;
  private rValEl!: HTMLElement;
  private snrSliderEl!: HTMLInputElement;
  private snrValEl!: HTMLElement;
  private prevStageBtnEl!: HTMLButtonElement;
  private nextStageBtnEl!: HTMLButtonElement;
  private stageCounterEl!: HTMLElement;
  private exploreBtnEl!: HTMLButtonElement;

  private openState = false;
  private activeCase: ExplainerCaseId = 'cgm';
  private activeStage = 0;
  private portalMode = false;
  private impactPhys = CASE_MAP.cgm.impactDefault;
  private resolvingPowerR = CASE_MAP.cgm.defaultR;
  private snr = CASE_MAP.cgm.defaultSnr;
  private suppressScrollSpy = false;
  private scrollSpyTimer: number | null = null;
  private previousFocus: HTMLElement | null = null;
  private resizeObserver: ResizeObserver | null = null;
  private themeObserver: MutationObserver | null = null;
  private unsubscribeStore: (() => void) | null = null;
  private readonly onKeyDownBound: (e: KeyboardEvent) => void;

  constructor(opts: SpectrumExplainerModalOptions = {}) {
    this.opts = opts;
    ensureExplainerModalStyles();

    this.el = document.createElement('div');
    this.el.id = 'spectrum-explainer-modal';
    this.el.className = 'modal-backdrop explainer-modal-backdrop';
    this.el.setAttribute('data-explainer-modal', '');
    this.el.setAttribute('aria-hidden', 'true');

    this.onKeyDownBound = (e) => this.handleKeyDown(e);

    this.renderShell();
    this.bindEvents();
    this.loadCaseState('cgm', false);
  }

  private renderShell(): void {
    const caseButtonsHtml = EXPLAINER_CASES.map(
      (c) => `
        <button
          type="button"
          class="explainer-case-btn${c.id === this.activeCase ? ' active' : ''}"
          data-explainer-case="${c.id}"
          aria-pressed="${c.id === this.activeCase ? 'true' : 'false'}"
          title="${escapeHtml(c.title)} — ${escapeHtml(c.suites)}"
        >
          <span class="explainer-case-name">${escapeHtml(c.shortName)}</span>
          <span class="explainer-case-range">${escapeHtml(c.rangeBadge)}</span>
        </button>
      `,
    ).join('');

    const stageTabsHtml = STAGE_DEFS.map(
      (s) => `
        <button
          type="button"
          class="explainer-stage-tab${s.index === 0 ? ' active' : ''}"
          data-explainer-stage="${s.index}"
          aria-pressed="${s.index === 0 ? 'true' : 'false'}"
          title="${escapeHtml(s.title)}"
        >${escapeHtml(s.shortLabel)}</button>
      `,
    ).join('');

    this.el.innerHTML = `
      <div
        class="explainer-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="cgs-explainer-title"
        tabindex="-1"
        data-explainer-dialog
      >
        <div class="explainer-header">
          <div class="explainer-title-group">
            <span class="explainer-beam-badge" aria-hidden="true">
              <svg width="16" height="16" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round">
                <path d="M2 10h11"/>
                <circle cx="15.5" cy="10" r="2.4" fill="currentColor" stroke="none"/>
                <path d="M5.5 6.2v7.6M8.8 7.5v5" opacity="0.65"/>
              </svg>
            </span>
            <div class="explainer-title-text">
              <h2 id="cgs-explainer-title" class="explainer-title">How Was This Spectrum Made?</h2>
              <span class="explainer-subtitle">Interactive 5-case radiative-transfer lab from 3D gas cells to fitted absorption lines</span>
            </div>
          </div>

          <div class="explainer-header-actions">
            <button
              type="button"
              class="explainer-portal-btn"
              data-explainer-portal-toggle
              aria-pressed="false"
            >View Full Portal Walkthrough</button>
            <button
              type="button"
              class="explainer-close-btn"
              data-explainer-close
              aria-label="Close spectrum explainer"
              title="Close (Esc)"
            >✕</button>
          </div>
        </div>

        <div class="explainer-case-bar" role="group" aria-label="Astrophysical scale cases">
          ${caseButtonsHtml}
        </div>

        <div class="explainer-main" data-explainer-main>
          <div class="explainer-lab-col">
            <div class="explainer-stage-tabs" role="tablist" aria-label="Spectrum pipeline stages">
              ${stageTabsHtml}
            </div>

            <div class="explainer-canvas-shell" data-explainer-canvas-shell>
              <canvas
                class="explainer-canvas"
                data-explainer-canvas
                aria-label="Interactive sightline geometry and absorption spectrum synthesis canvas"
              ></canvas>
            </div>

            <div class="explainer-metrics-strip" data-explainer-metrics></div>

            <div class="explainer-sliders-row" aria-label="Live physics controls">
              <label class="explainer-slider-field">
                <span class="explainer-slider-head">
                  <span>Impact b</span>
                  <span class="explainer-slider-val" data-explainer-impact-val>68 kpc</span>
                </span>
                <input
                  type="range"
                  class="explainer-range"
                  data-explainer-slider="impact"
                  min="10"
                  max="300"
                  step="2"
                  value="68"
                  aria-label="Sightline impact parameter b"
                />
              </label>

              <label class="explainer-slider-field">
                <span class="explainer-slider-head">
                  <span>Resolution</span>
                  <span class="explainer-slider-val" data-explainer-r-val>R 18k (17 km/s)</span>
                </span>
                <input
                  type="range"
                  class="explainer-range"
                  data-explainer-slider="resolving-power"
                  min="3.0"
                  max="5.0"
                  step="0.02"
                  value="4.26"
                  aria-label="Spectrograph resolving power R"
                />
              </label>

              <label class="explainer-slider-field">
                <span class="explainer-slider-head">
                  <span>Signal / Noise</span>
                  <span class="explainer-slider-val" data-explainer-snr-val>S/N 22</span>
                </span>
                <input
                  type="range"
                  class="explainer-range"
                  data-explainer-slider="snr"
                  min="5"
                  max="80"
                  step="1"
                  value="22"
                  aria-label="Signal to noise ratio"
                />
              </label>
            </div>
          </div>

          <div class="explainer-story-col">
            <div class="explainer-case-banner" data-explainer-banner></div>
            <div class="explainer-steps-scroll" data-explainer-steps-scroll></div>
          </div>
        </div>

        <div class="explainer-portal-view" data-explainer-portal-view hidden>
          <div class="explainer-portal-bar">
            <span data-explainer-portal-label>Live interactive portal walkthrough</span>
            <a
              class="explainer-portal-link"
              data-explainer-portal-link
              href="https://galaxies.tanmaysingh.uk/learn/how-a-spectrum-is-made/"
              target="_blank"
              rel="noopener noreferrer"
            >Open in Browser ↗</a>
          </div>
          <iframe
            class="explainer-portal-frame"
            data-explainer-portal-frame
            title="Full portal spectrum walkthrough"
            loading="lazy"
            sandbox="allow-scripts allow-same-origin allow-popups"
          ></iframe>
        </div>

        <div class="explainer-footer">
          <div class="explainer-footer-nav">
            <button type="button" class="explainer-nav-btn" data-explainer-prev>← Prev Stage</button>
            <span class="explainer-stage-counter" data-explainer-stage-counter>Stage 1 of 5</span>
            <button type="button" class="explainer-nav-btn" data-explainer-next>Next Stage →</button>
          </div>
          <div class="explainer-footer-right">
            <span class="explainer-esc-hint"><kbd class="kbd">Esc</kbd> to close</span>
            <button type="button" class="explainer-explore-btn" data-explainer-explore>
              Explore This Scale in Studio →
            </button>
          </div>
        </div>
      </div>
    `;

    this.cardEl = this.el.querySelector<HTMLElement>('[data-explainer-dialog]')!;
    this.closeBtnEl = this.el.querySelector<HTMLButtonElement>('[data-explainer-close]')!;
    this.portalToggleBtnEl = this.el.querySelector<HTMLButtonElement>('[data-explainer-portal-toggle]')!;
    this.mainBodyEl = this.el.querySelector<HTMLElement>('[data-explainer-main]')!;
    this.portalViewEl = this.el.querySelector<HTMLElement>('[data-explainer-portal-view]')!;
    this.portalFrameEl = this.el.querySelector<HTMLIFrameElement>('[data-explainer-portal-frame]')!;
    this.portalLinkEl = this.el.querySelector<HTMLAnchorElement>('[data-explainer-portal-link]')!;
    this.portalLabelEl = this.el.querySelector<HTMLElement>('[data-explainer-portal-label]')!;
    this.canvasShellEl = this.el.querySelector<HTMLElement>('[data-explainer-canvas-shell]')!;
    this.canvasEl = this.el.querySelector<HTMLCanvasElement>('[data-explainer-canvas]')!;
    this.stepsScrollEl = this.el.querySelector<HTMLElement>('[data-explainer-steps-scroll]')!;
    this.bannerEl = this.el.querySelector<HTMLElement>('[data-explainer-banner]')!;
    this.metricsEl = this.el.querySelector<HTMLElement>('[data-explainer-metrics]')!;
    this.impactSliderEl = this.el.querySelector<HTMLInputElement>('[data-explainer-slider="impact"]')!;
    this.impactValEl = this.el.querySelector<HTMLElement>('[data-explainer-impact-val]')!;
    this.rSliderEl = this.el.querySelector<HTMLInputElement>('[data-explainer-slider="resolving-power"]')!;
    this.rValEl = this.el.querySelector<HTMLElement>('[data-explainer-r-val]')!;
    this.snrSliderEl = this.el.querySelector<HTMLInputElement>('[data-explainer-slider="snr"]')!;
    this.snrValEl = this.el.querySelector<HTMLElement>('[data-explainer-snr-val]')!;
    this.prevStageBtnEl = this.el.querySelector<HTMLButtonElement>('[data-explainer-prev]')!;
    this.nextStageBtnEl = this.el.querySelector<HTMLButtonElement>('[data-explainer-next]')!;
    this.stageCounterEl = this.el.querySelector<HTMLElement>('[data-explainer-stage-counter]')!;
    this.exploreBtnEl = this.el.querySelector<HTMLButtonElement>('[data-explainer-explore]')!;
  }

  private bindEvents(): void {
    this.el.addEventListener('click', (e) => {
      if (e.target === this.el) {
        this.close();
      }
    });

    this.closeBtnEl.addEventListener('click', () => {
      this.close();
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-explainer-case]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const id = btn.dataset.explainerCase as ExplainerCaseId | undefined;
        if (!id || !CASE_MAP[id]) return;
        this.setCase(id);
      });
    });

    this.el.querySelectorAll<HTMLButtonElement>('[data-explainer-stage]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.explainerStage);
        if (!Number.isFinite(idx)) return;
        this.setStage(idx, true);
      });
    });

    this.impactSliderEl.addEventListener('input', () => {
      this.impactPhys = parseFloat(this.impactSliderEl.value);
      this.updateSliderLabels();
      this.renderPhysicsCanvas();
    });

    this.rSliderEl.addEventListener('input', () => {
      const logR = parseFloat(this.rSliderEl.value);
      this.resolvingPowerR = Math.round(Math.pow(10, logR));
      this.updateSliderLabels();
      this.renderPhysicsCanvas();
    });

    this.snrSliderEl.addEventListener('input', () => {
      this.snr = Math.round(parseFloat(this.snrSliderEl.value));
      this.updateSliderLabels();
      this.renderPhysicsCanvas();
    });

    this.prevStageBtnEl.addEventListener('click', () => {
      if (this.activeStage > 0) {
        this.setStage(this.activeStage - 1, true);
      }
    });

    this.nextStageBtnEl.addEventListener('click', () => {
      if (this.activeStage < STAGE_DEFS.length - 1) {
        this.setStage(this.activeStage + 1, true);
      }
    });

    this.portalToggleBtnEl.addEventListener('click', () => {
      this.setPortalMode(!this.portalMode);
    });

    this.exploreBtnEl.addEventListener('click', () => {
      this.exploreActiveCaseInStudio();
    });

    this.stepsScrollEl.addEventListener(
      'scroll',
      () => {
        if (this.suppressScrollSpy || !this.openState || this.portalMode) return;
        const containerRect = this.stepsScrollEl.getBoundingClientRect();
        const anchorY = containerRect.top + containerRect.height * 0.28;
        let closestIdx = this.activeStage;
        let closestDist = Infinity;
        const cards = this.stepsScrollEl.querySelectorAll<HTMLElement>('[data-explainer-step-card]');
        cards.forEach((card) => {
          const idx = Number(card.dataset.explainerStepCard);
          const r = card.getBoundingClientRect();
          const mid = r.top + Math.min(r.height * 0.35, 50);
          const d = Math.abs(mid - anchorY);
          if (d < closestDist) {
            closestDist = d;
            closestIdx = idx;
          }
        });
        if (closestIdx !== this.activeStage) {
          this.setStage(closestIdx, false);
        }
      },
      { passive: true },
    );

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        if (this.openState && !this.portalMode) {
          this.renderPhysicsCanvas();
        }
      });
      this.resizeObserver.observe(this.canvasShellEl);
    }

    this.unsubscribeStore = store.subscribe((_state, changed) => {
      if (changed.has('theme') && this.openState && !this.portalMode) {
        requestAnimationFrame(() => this.renderPhysicsCanvas());
      }
    });

    if (typeof MutationObserver !== 'undefined' && typeof document !== 'undefined') {
      this.themeObserver = new MutationObserver(() => {
        if (this.openState && !this.portalMode) {
          requestAnimationFrame(() => this.renderPhysicsCanvas());
        }
      });
      this.themeObserver.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ['data-theme'],
      });
    }
  }

  private setPortalMode(enabled: boolean): void {
    this.portalMode = enabled;
    this.portalToggleBtnEl.classList.toggle('active', enabled);
    this.portalToggleBtnEl.setAttribute('aria-pressed', enabled ? 'true' : 'false');
    this.portalToggleBtnEl.textContent = enabled
      ? 'Back to Interactive Lab'
      : 'View Full Portal Walkthrough';

    this.mainBodyEl.hidden = enabled;
    this.portalViewEl.hidden = !enabled;

    const spec = CASE_MAP[this.activeCase];
    this.portalLabelEl.textContent = `${spec.title} — ${spec.portalLabel}`;
    this.portalLinkEl.href = spec.portalUrl;

    if (enabled) {
      const embedUrl = spec.portalUrl.includes('?')
        ? `${spec.portalUrl}&embed=1`
        : `${spec.portalUrl}?embed=1`;
      if (this.portalFrameEl.src !== embedUrl) {
        this.portalFrameEl.src = embedUrl;
      }
      uisfx.play('toggle-on');
    } else {
      uisfx.play('toggle-off');
      requestAnimationFrame(() => this.renderPhysicsCanvas());
    }
  }

  private exploreActiveCaseInStudio(): void {
    const spec = CASE_MAP[this.activeCase];
    uisfx.play('click');

    if (this.opts.onExploreScale) {
      this.opts.onExploreScale(spec.targetScale, spec.id);
    } else {
      const st = store.get();
      if (st.activeScale !== spec.targetScale) {
        store.selectObject(resolveDefaultObjectForScale(spec.targetScale));
      }
      const normB = clamp(
        (this.impactPhys - spec.impactMin) / Math.max(1e-6, spec.impactMax - spec.impactMin),
        0.04,
        0.92,
      );
      store.updateRay({ impactB: normB });
      store.updateSpectraControls({
        rUV: clamp(this.resolvingPowerR, 300, 150000),
        snr: clamp(this.snr, 2, 100),
      });
    }

    this.close({ silent: true });
  }

  private loadCaseState(caseId: ExplainerCaseId, playSound: boolean): void {
    const spec = CASE_MAP[caseId];
    this.activeCase = caseId;
    this.impactPhys = spec.impactDefault;
    this.resolvingPowerR = spec.defaultR;
    this.snr = spec.defaultSnr;

    // Sync case buttons
    this.el.querySelectorAll<HTMLButtonElement>('[data-explainer-case]').forEach((btn) => {
      const isActive = btn.dataset.explainerCase === caseId;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    // Sync slider bounds & values
    this.impactSliderEl.min = String(spec.impactMin);
    this.impactSliderEl.max = String(spec.impactMax);
    this.impactSliderEl.step = String(spec.impactStep);
    this.impactSliderEl.value = String(this.impactPhys);

    this.rSliderEl.value = Math.log10(this.resolvingPowerR).toFixed(2);
    this.snrSliderEl.value = String(this.snr);
    this.updateSliderLabels();

    // Update case banner
    const ionsHtml = spec.featuredIons
      .map((ion) => `<span class="explainer-ion-chip">${escapeHtml(ion)}</span>`)
      .join('');
    this.bannerEl.innerHTML = `
      <div class="explainer-case-banner-head">
        <span class="explainer-case-banner-title">${escapeHtml(spec.title)}</span>
        <span class="explainer-case-suites">${escapeHtml(spec.suites)}</span>
      </div>
      <p class="explainer-case-desc">${escapeHtml(spec.subtitle)}</p>
      <div class="explainer-ions-row" aria-label="Featured diagnostic ions">${ionsHtml}</div>
    `;

    // Render 5 scrollable stage cards
    this.stepsScrollEl.innerHTML = STAGE_DEFS.map((stage) => {
      const ov = spec.stageOverrides[stage.index];
      const detail = ov?.detail ?? stage.detail;
      const takeaway = ov?.takeaway ?? stage.takeaway;
      return `
        <button
          type="button"
          class="explainer-step-card${stage.index === this.activeStage ? ' active' : ''}"
          data-explainer-step-card="${stage.index}"
          aria-pressed="${stage.index === this.activeStage ? 'true' : 'false'}"
        >
          <span class="explainer-step-title">
            <span>${escapeHtml(stage.title)}</span>
          </span>
          <code class="explainer-step-eq">${escapeHtml(stage.equation)}</code>
          <p class="explainer-step-summary">${escapeHtml(stage.summary)}</p>
          <p class="explainer-step-detail">${escapeHtml(detail)}</p>
          <p class="explainer-step-takeaway">${escapeHtml(takeaway)}</p>
        </button>
      `;
    }).join('');

    this.stepsScrollEl
      .querySelectorAll<HTMLButtonElement>('[data-explainer-step-card]')
      .forEach((card) => {
        card.addEventListener('click', () => {
          const idx = Number(card.dataset.explainerStepCard);
          if (Number.isFinite(idx)) {
            this.setStage(idx, true);
          }
        });
      });

    // Update Explore CTA text
    const exploreTarget =
      spec.id === 'voronoi' ? 'Explore CGM / Local Sim in Studio →' : `Explore ${spec.shortName} in Studio →`;
    this.exploreBtnEl.textContent = exploreTarget;

    // Update portal iframe if portal mode is active
    this.portalLabelEl.textContent = `${spec.title} — ${spec.portalLabel}`;
    this.portalLinkEl.href = spec.portalUrl;
    if (this.portalMode) {
      const embedUrl = spec.portalUrl.includes('?')
        ? `${spec.portalUrl}&embed=1`
        : `${spec.portalUrl}?embed=1`;
      this.portalFrameEl.src = embedUrl;
    }

    if (playSound) {
      uisfx.play('scale');
    }

    this.syncStageControls();
    if (this.openState && !this.portalMode) {
      this.renderPhysicsCanvas();
    }
  }

  private setStage(stageIndex: number, scrollIntoView: boolean): void {
    const next = clamp(Math.round(stageIndex), 0, STAGE_DEFS.length - 1);
    const changed = next !== this.activeStage;
    this.activeStage = next;
    this.syncStageControls();

    if (scrollIntoView) {
      const targetCard = this.stepsScrollEl.querySelector<HTMLElement>(
        `[data-explainer-step-card="${next}"]`,
      );
      if (targetCard) {
        this.suppressScrollSpy = true;
        if (this.scrollSpyTimer !== null) window.clearTimeout(this.scrollSpyTimer);
        targetCard.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
        this.scrollSpyTimer = window.setTimeout(() => {
          this.suppressScrollSpy = false;
          this.scrollSpyTimer = null;
        }, 380);
      }
      if (changed) {
        uisfx.play('select');
      }
    }

    if (this.openState && !this.portalMode) {
      this.renderPhysicsCanvas();
    }
  }

  private syncStageControls(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-explainer-stage]').forEach((btn) => {
      const isActive = Number(btn.dataset.explainerStage) === this.activeStage;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-pressed', isActive ? 'true' : 'false');
    });

    this.stepsScrollEl
      .querySelectorAll<HTMLElement>('[data-explainer-step-card]')
      .forEach((card) => {
        const isActive = Number(card.dataset.explainerStepCard) === this.activeStage;
        card.classList.toggle('active', isActive);
        card.setAttribute('aria-pressed', isActive ? 'true' : 'false');
      });

    this.prevStageBtnEl.disabled = this.activeStage <= 0;
    this.nextStageBtnEl.disabled = this.activeStage >= STAGE_DEFS.length - 1;
    this.stageCounterEl.textContent = `Stage ${this.activeStage + 1} of ${STAGE_DEFS.length}`;
  }

  private updateSliderLabels(): void {
    const spec = CASE_MAP[this.activeCase];
    this.impactValEl.textContent = formatImpactPhys(this.impactPhys, spec.unit);
    const fwhm = C_KMS / Math.max(300, this.resolvingPowerR);
    const rCompact =
      this.resolvingPowerR >= 1000
        ? `R ${(this.resolvingPowerR / 1000).toFixed(this.resolvingPowerR >= 10000 ? 0 : 1)}k`
        : `R ${this.resolvingPowerR}`;
    const fwhmStr = fwhm >= 10 ? fwhm.toFixed(0) : fwhm.toFixed(1);
    this.rValEl.textContent = `${rCompact} (${fwhmStr} km/s)`;
    this.snrValEl.textContent = `S/N ${this.snr}`;
  }

  private isLightTheme(): boolean {
    return (
      typeof document !== 'undefined' &&
      document.documentElement.getAttribute('data-theme') === 'light'
    );
  }

  private renderPhysicsCanvas(): void {
    const spec = CASE_MAP[this.activeCase];
    const sim = simulatePipeline(spec, this.impactPhys, this.resolvingPowerR, this.snr);

    // Update live metrics strip
    this.metricsEl.innerHTML = `
      <div class="explainer-metric-pill">
        <span class="explainer-metric-label">Column log N (${escapeHtml(spec.ionSpecies)})</span>
        <span class="explainer-metric-val">${sim.totalLogN.toFixed(2)} cm⁻²${sim.saturated ? ' (sat)' : ''}</span>
      </div>
      <div class="explainer-metric-pill">
        <span class="explainer-metric-label">Equiv. Width W_r</span>
        <span class="explainer-metric-val">${sim.ewMa.toFixed(0)} mÅ</span>
      </div>
      <div class="explainer-metric-pill">
        <span class="explainer-metric-label">Kinematics Delta v_90</span>
        <span class="explainer-metric-val">${sim.dv90Kms.toFixed(0)} km/s</span>
      </div>
      <div class="explainer-metric-pill">
        <span class="explainer-metric-label">Cells to Voigt Comps</span>
        <span class="explainer-metric-val">${sim.cells.length} cells -> ${sim.components.length} fit</span>
      </div>
    `;

    const rect = this.canvasShellEl.getBoundingClientRect();
    const cssW = Math.max(360, Math.floor(rect.width || 600));
    const cssH = Math.max(240, Math.floor(rect.height || 340));
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (this.canvasEl.width !== targetW || this.canvasEl.height !== targetH) {
      this.canvasEl.width = targetW;
      this.canvasEl.height = targetH;
    }

    const ctx = this.canvasEl.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    const light = this.isLightTheme();
    const pal = light
      ? {
          bg: '#fafaf6',
          topBg: '#f3f3ec',
          panelBorder: 'rgba(17, 19, 24, 0.14)',
          grid: 'rgba(17, 19, 24, 0.09)',
          axis: 'rgba(17, 19, 24, 0.36)',
          ink: '#111318',
          inkMuted: '#4b515e',
          gold: '#9a6508',
          goldSoft: 'rgba(154, 101, 8, 0.16)',
          cyan: '#0369a1',
          cyanSoft: 'rgba(3, 105, 161, 0.15)',
          emerald: '#15803d',
          rose: '#b91c1c',
          violet: '#6d28d9',
          rayBeam: '#b45309',
          voronoiEdge: 'rgba(17, 19, 24, 0.22)',
          voronoiFillHit: 'rgba(154, 101, 8, 0.22)',
          voronoiFillIdle: 'rgba(17, 19, 24, 0.03)',
          noiseInk: '#1e293b',
          intrinsicInk: '#64748b',
        }
      : {
          bg: '#080a0f',
          topBg: '#0c1018',
          panelBorder: 'rgba(255, 255, 255, 0.10)',
          grid: 'rgba(255, 255, 255, 0.075)',
          axis: 'rgba(255, 255, 255, 0.28)',
          ink: '#f4f5f7',
          inkMuted: '#9aa3b2',
          gold: '#eab348',
          goldSoft: 'rgba(234, 179, 72, 0.18)',
          cyan: '#38bdf8',
          cyanSoft: 'rgba(56, 189, 248, 0.18)',
          emerald: '#4ade80',
          rose: '#fb7185',
          violet: '#a78bfa',
          rayBeam: '#f5c465',
          voronoiEdge: 'rgba(148, 163, 184, 0.24)',
          voronoiFillHit: 'rgba(234, 179, 72, 0.20)',
          voronoiFillIdle: 'rgba(255, 255, 255, 0.025)',
          noiseInk: '#e2e8f0',
          intrinsicInk: '#94a3b8',
        };

    const compPalette = [pal.cyan, pal.emerald, pal.rose, pal.violet, pal.gold];

    // Background fill
    ctx.fillStyle = pal.bg;
    ctx.fillRect(0, 0, cssW, cssH);

    const padX = 12;
    const topH = Math.round(cssH * 0.37);
    const gapY = 8;
    const botY = topH + gapY;
    const botH = cssH - botY - 8;

    // 1. TOP PANEL: Sightline Geometry / Voronoi / CLOUDY Phase Strip
    this.drawGeometryPanel(ctx, spec, sim, padX, 8, cssW - padX * 2, topH - 8, pal, compPalette);

    // 2. BOTTOM PANEL: Live Radiative Transfer Spectrum
    this.drawSpectrumPanel(ctx, spec, sim, padX, botY, cssW - padX * 2, botH, pal, compPalette);

    ctx.restore();
  }

  private drawGeometryPanel(
    ctx: CanvasRenderingContext2D,
    spec: ExplainerCaseSpec,
    sim: PipelineSimResult,
    x: number,
    y: number,
    w: number,
    h: number,
    pal: Record<string, string>,
    compPalette: readonly string[],
  ): void {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fillStyle = pal.topBg;
    ctx.fill();
    ctx.strokeStyle = pal.panelBorder;
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.clip();

    const bNorm = clamp(
      (this.impactPhys - spec.impactMin) / Math.max(1e-6, spec.impactMax - spec.impactMin),
      0,
      1,
    );
    const cx = x + w * 0.5;
    const cy = y + h * 0.72;
    const rayY = y + h * (0.64 - bNorm * 0.44);

    if (spec.id === 'voronoi') {
      // Exact 2D clipped Voronoi cells around generating sites + SALSA bisector crossings
      const boxPoly: Pt2[] = [
        { x: 0, y: 0 },
        { x: 1, y: 0 },
        { x: 1, y: 1 },
        { x: 0, y: 1 },
      ];
      const rayNormY = (rayY - y) / Math.max(1, h);

      for (let i = 0; i < VORONOI_SITES_24.length; i++) {
        const a = VORONOI_SITES_24[i];
        let poly = boxPoly;
        for (let j = 0; j < VORONOI_SITES_24.length; j++) {
          if (i === j) continue;
          const b = VORONOI_SITES_24[j];
          poly = clipPolygonHalfPlane(poly, a.x, a.y, b.x, b.y);
          if (poly.length < 3) break;
        }
        if (poly.length < 3) continue;

        let minY = 1;
        let maxY = 0;
        for (const pt of poly) {
          if (pt.y < minY) minY = pt.y;
          if (pt.y > maxY) maxY = pt.y;
        }
        const hitRay = rayNormY >= minY && rayNormY <= maxY;

        ctx.beginPath();
        poly.forEach((pt, idx) => {
          const px = x + pt.x * w;
          const py = y + pt.y * h;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.closePath();
        ctx.fillStyle = hitRay ? pal.voronoiFillHit : pal.voronoiFillIdle;
        ctx.fill();
        ctx.strokeStyle = hitRay ? pal.gold : pal.voronoiEdge;
        ctx.lineWidth = hitRay ? 1.15 : 0.8;
        ctx.stroke();

        // Voronoi mesh generator site
        ctx.beginPath();
        ctx.arc(x + a.x * w, y + a.y * h, hitRay ? 2.4 : 1.5, 0, Math.PI * 2);
        ctx.fillStyle = hitRay ? pal.gold : pal.inkMuted;
        ctx.fill();
      }
    } else if (spec.id === 'igm') {
      // Cosmic web filaments & halo nodes across Mpc box
      const nodes: Pt2[] = [
        { x: 0.14, y: 0.28 },
        { x: 0.31, y: 0.66 },
        { x: 0.50, y: 0.34 },
        { x: 0.69, y: 0.68 },
        { x: 0.86, y: 0.30 },
        { x: 0.22, y: 0.82 },
        { x: 0.78, y: 0.84 },
      ];
      const edges: Array<[number, number]> = [
        [0, 1],
        [1, 2],
        [2, 3],
        [3, 4],
        [0, 2],
        [2, 4],
        [1, 5],
        [3, 6],
        [5, 3],
      ];
      ctx.strokeStyle = pal.cyanSoft;
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      for (const [i, j] of edges) {
        ctx.beginPath();
        ctx.moveTo(x + nodes[i].x * w, y + nodes[i].y * h);
        ctx.lineTo(x + nodes[j].x * w, y + nodes[j].y * h);
        ctx.stroke();
      }
      ctx.strokeStyle = pal.cyan;
      ctx.lineWidth = 1.25;
      ctx.globalAlpha = 0.65;
      for (const [i, j] of edges) {
        ctx.beginPath();
        ctx.moveTo(x + nodes[i].x * w, y + nodes[i].y * h);
        ctx.lineTo(x + nodes[j].x * w, y + nodes[j].y * h);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      for (const nd of nodes) {
        ctx.beginPath();
        ctx.arc(x + nd.x * w, y + nd.y * h, 4.2, 0, Math.PI * 2);
        ctx.fillStyle = pal.gold;
        ctx.fill();
      }
    } else if (spec.id === 'ism') {
      // Turbulent multiphase mixing pockets + shock fronts
      const blobs = [
        { fx: 0.22, fy: 0.44, r: 28, c: pal.cyanSoft },
        { fx: 0.40, fy: 0.52, r: 34, c: pal.goldSoft },
        { fx: 0.57, fy: 0.40, r: 30, c: pal.cyanSoft },
        { fx: 0.75, fy: 0.56, r: 26, c: pal.goldSoft },
      ];
      for (const b of blobs) {
        const bx = x + b.fx * w;
        const by = y + b.fy * h;
        const g = ctx.createRadialGradient(bx, by, 2, bx, by, b.r);
        g.addColorStop(0, b.c);
        g.addColorStop(1, 'transparent');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(bx, by, b.r, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // CGM or ICM halo shells + central galaxy/cluster
      const rOuter = Math.min(w * 0.34, h * 0.62);
      const rInner = rOuter * 0.48;
      const haloGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, rOuter);
      haloGrad.addColorStop(0, spec.id === 'icm' ? pal.cyanSoft : pal.goldSoft);
      haloGrad.addColorStop(0.65, spec.id === 'icm' ? pal.goldSoft : pal.cyanSoft);
      haloGrad.addColorStop(1, 'transparent');
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
      ctx.fill();

      // Virial shell rings
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = pal.axis;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(cx, cy, rInner, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();

      // Central galaxy disk (CGM) or BCG core (ICM)
      ctx.save();
      ctx.translate(cx, cy);
      ctx.rotate(spec.id === 'cgm' ? -0.32 : 0);
      ctx.fillStyle = pal.gold;
      ctx.beginPath();
      ctx.ellipse(0, 0, spec.id === 'cgm' ? 14 : 9, spec.id === 'cgm' ? 4.5 : 7, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Impact parameter vertical indicator (for CGM / ICM / Voronoi)
    if (spec.id === 'cgm' || spec.id === 'icm' || spec.id === 'voronoi') {
      ctx.save();
      ctx.setLineDash([2, 3]);
      ctx.strokeStyle = pal.inkMuted;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx, rayY);
      ctx.stroke();
      ctx.restore();
    }

    // Pencil-beam QSO / background sightline ray
    const rayX0 = x + 42;
    const rayX1 = x + w - 64;
    ctx.strokeStyle = pal.rayBeam;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(rayX0, rayY);
    ctx.lineTo(rayX1, rayY);
    ctx.stroke();

    // Background Quasar / Star marker (left) and Observer Telescope marker (right)
    ctx.fillStyle = pal.gold;
    ctx.beginPath();
    ctx.arc(rayX0, rayY, 4.5, 0, Math.PI * 2);
    ctx.fill();

    // Arrowhead toward observer
    ctx.fillStyle = pal.rayBeam;
    ctx.beginPath();
    ctx.moveTo(rayX1 + 6, rayY);
    ctx.lineTo(rayX1 - 2, rayY - 4);
    ctx.lineTo(rayX1 - 2, rayY + 4);
    ctx.closePath();
    ctx.fill();

    // Draw intersected gas cells along the ray
    sim.cells.forEach((cell, idx) => {
      const px = rayX0 + ((cell.sNorm + 1) * 0.5) * (rayX1 - rayX0);
      const col = compPalette[idx % compPalette.length];
      const rad = clamp(4.5 + (cell.logN - 12.2) * 1.6, 4.5, 10.5);
      ctx.beginPath();
      ctx.arc(px, rayY, rad, 0, Math.PI * 2);
      ctx.fillStyle = col;
      ctx.globalAlpha = this.activeStage <= 2 ? 0.36 : 0.24;
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = col;
      ctx.lineWidth = this.activeStage <= 2 ? 1.8 : 1.2;
      ctx.stroke();

      // Velocity tick showing Doppler direction
      const vDir = cell.vLosKms >= 0 ? 1 : -1;
      const vLen = clamp(Math.abs(cell.vLosKms) / (spec.velWindowKms * 0.05), 4, 15) * vDir;
      ctx.beginPath();
      ctx.moveTo(px, rayY - rad - 3);
      ctx.lineTo(px + vLen, rayY - rad - 3);
      ctx.strokeStyle = col;
      ctx.lineWidth = 1.4;
      ctx.stroke();
    });

    // Stage-aware top-panel header caption
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillStyle = pal.ink;
    ctx.textAlign = 'left';
    const topTitle =
      spec.id === 'voronoi'
        ? `SALSA Voronoi Bisector Ray-Trace  |  b = ${formatImpactPhys(this.impactPhys, spec.unit)}`
        : `${spec.shortName} Sightline Cross-Section  |  b = ${formatImpactPhys(this.impactPhys, spec.unit)}`;
    ctx.fillText(topTitle, x + 10, y + 16);

    ctx.font = '500 10.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillStyle = pal.inkMuted;
    ctx.fillText('QSO', x + 10, rayY + 3.5);
    ctx.textAlign = 'right';
    ctx.fillText('Observer', x + w - 8, rayY + 3.5);

    // Stage 2 inset: mini CLOUDY f_ion(T) ionization curve indicator on top-right
    if (this.activeStage === 1) {
      const iw = Math.min(148, w * 0.28);
      const ih = Math.min(46, h * 0.48);
      const ix = x + w - iw - 10;
      const iy = y + 8;
      ctx.fillStyle = pal.bg;
      ctx.globalAlpha = 0.92;
      ctx.beginPath();
      ctx.roundRect(ix, iy, iw, ih, 6);
      ctx.fill();
      ctx.globalAlpha = 1;
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1;
      ctx.stroke();

      ctx.font = '600 9.5px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      ctx.fillStyle = pal.ink;
      ctx.textAlign = 'left';
      ctx.fillText(`CLOUDY f(${spec.ionSpecies}) vs log T`, ix + 6, iy + 12);

      // Draw peaked f_ion(T) curve
      ctx.beginPath();
      const tMin = spec.logTpeak - 1.1;
      const tMax = spec.logTpeak + 1.1;
      for (let k = 0; k <= 40; k++) {
        const frac = k / 40;
        const lt = tMin + frac * (tMax - tMin);
        const f = cloudyIonFraction(spec, lt, spec.cells[1].baseLogNh);
        const fNorm = clamp(f / 0.35, 0, 1);
        const px = ix + 8 + frac * (iw - 16);
        const py = iy + ih - 7 - fNorm * (ih - 22);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 1.6;
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawSpectrumPanel(
    ctx: CanvasRenderingContext2D,
    spec: ExplainerCaseSpec,
    sim: PipelineSimResult,
    x: number,
    y: number,
    w: number,
    h: number,
    pal: Record<string, string>,
    compPalette: readonly string[],
  ): void {
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 8);
    ctx.fillStyle = pal.bg;
    ctx.fill();
    ctx.strokeStyle = pal.panelBorder;
    ctx.lineWidth = 1;
    ctx.stroke();

    const ml = 46;
    const mr = 14;
    const mt = 24;
    const mb = 28;
    const pw = Math.max(80, w - ml - mr);
    const ph = Math.max(60, h - mt - mb);
    const px0 = x + ml;
    const py0 = y + mt;

    const vMin = -spec.velWindowKms;
    const vMax = spec.velWindowKms;
    const mapX = (v: number) => px0 + ((v - vMin) / (vMax - vMin)) * pw;

    const isTauStage = this.activeStage === 2;
    const yMaxTau = Math.max(1.8, Math.min(8.0, sim.peakTau * 1.18));
    const mapYFlux = (f: number) => py0 + (1 - (f + 0.05) / 1.2) * ph;
    const mapYTau = (t: number) => py0 + (1 - clamp(t, 0, yMaxTau) / yMaxTau) * ph;

    // Horizontal grid lines
    ctx.strokeStyle = pal.grid;
    ctx.lineWidth = 1;
    const yTicks = isTauStage ? [0, yMaxTau * 0.5, yMaxTau] : [0, 0.5, 1.0];
    ctx.font = '500 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillStyle = pal.inkMuted;
    ctx.textAlign = 'right';
    for (const yt of yTicks) {
      const py = isTauStage ? mapYTau(yt) : mapYFlux(yt);
      ctx.beginPath();
      ctx.moveTo(px0, py);
      ctx.lineTo(px0 + pw, py);
      ctx.stroke();
      ctx.fillText(isTauStage ? yt.toFixed(1) : yt.toFixed(1), px0 - 6, py + 3.5);
    }

    // Vertical velocity grid lines + x-axis tick labels
    const vTicks = [-spec.velWindowKms, -spec.velWindowKms * 0.5, 0, spec.velWindowKms * 0.5, spec.velWindowKms];
    ctx.textAlign = 'center';
    for (const vt of vTicks) {
      const px = mapX(vt);
      ctx.beginPath();
      ctx.moveTo(px, py0);
      ctx.lineTo(px, py0 + ph);
      ctx.stroke();
      const lbl = vt === 0 ? '0' : `${vt > 0 ? '+' : ''}${Math.round(vt)}`;
      ctx.fillText(lbl, px, py0 + ph + 13);
    }

    // Continuum dashed reference line (flux modes)
    if (!isTauStage) {
      ctx.save();
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = pal.axis;
      ctx.lineWidth = 1;
      const y1 = mapYFlux(1.0);
      ctx.beginPath();
      ctx.moveTo(px0, y1);
      ctx.lineTo(px0 + pw, y1);
      ctx.stroke();
      ctx.restore();
    }

    // Clip curves to plot box
    ctx.save();
    ctx.beginPath();
    ctx.rect(px0, py0, pw, ph);
    ctx.clip();

    if (isTauStage) {
      // Stage 3: Per-cell optical depths tau_i(v) + Total tau(v)
      sim.tauCells.forEach((tauI, idx) => {
        const col = compPalette[idx % compPalette.length];
        ctx.beginPath();
        for (let j = 0; j < sim.vel.length; j++) {
          const sx = mapX(sim.vel[j]);
          const sy = mapYTau(tauI[j]);
          if (j === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.45;
        ctx.globalAlpha = 0.82;
        ctx.stroke();
      });
      ctx.globalAlpha = 1;

      // Summed total tau(v)
      ctx.beginPath();
      for (let j = 0; j < sim.vel.length; j++) {
        const sx = mapX(sim.vel[j]);
        const sy = mapYTau(sim.tauTotal[j]);
        if (j === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    } else if (this.activeStage === 0 || this.activeStage === 1) {
      // Stages 1 & 2: Individual cell shadows + total intrinsic F(v) = exp(-tau)
      sim.tauCells.forEach((tauI, idx) => {
        const col = compPalette[idx % compPalette.length];
        ctx.beginPath();
        for (let j = 0; j < sim.vel.length; j++) {
          const sx = mapX(sim.vel[j]);
          const sy = mapYFlux(Math.exp(-Math.min(tauI[j], 30)));
          if (j === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.3;
        ctx.globalAlpha = 0.72;
        ctx.stroke();
      });
      ctx.globalAlpha = 1;

      // Total intrinsic spectrum
      ctx.beginPath();
      for (let j = 0; j < sim.vel.length; j++) {
        const sx = mapX(sim.vel[j]);
        const sy = mapYFlux(sim.fluxIntrinsic[j]);
        if (j === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = pal.ink;
      ctx.lineWidth = 2.0;
      ctx.stroke();
    } else if (this.activeStage === 3) {
      // Stage 4: Intrinsic dashed vs LSF-blurred vs noisy observed flux + 1-sigma band
      const sigmaF = 1 / Math.max(2, this.snr);

      // 1-sigma photon-noise error envelope around F_LSF
      ctx.beginPath();
      for (let j = 0; j < sim.vel.length; j++) {
        const sx = mapX(sim.vel[j]);
        const sy = mapYFlux(clamp(sim.fluxLsf[j] + sigmaF, -0.05, 1.15));
        if (j === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      for (let j = sim.vel.length - 1; j >= 0; j--) {
        const sx = mapX(sim.vel[j]);
        const sy = mapYFlux(clamp(sim.fluxLsf[j] - sigmaF, -0.05, 1.15));
        ctx.lineTo(sx, sy);
      }
      ctx.closePath();
      ctx.fillStyle = pal.cyanSoft;
      ctx.fill();

      // Intrinsic (unblurred) dashed
      ctx.save();
      ctx.setLineDash([4, 3]);
      ctx.beginPath();
      for (let j = 0; j < sim.vel.length; j++) {
        const sx = mapX(sim.vel[j]);
        const sy = mapYFlux(sim.fluxIntrinsic[j]);
        if (j === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = pal.intrinsicInk;
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.restore();

      // Step-plot noisy observed spectrum
      ctx.beginPath();
      for (let j = 0; j < sim.vel.length; j++) {
        const sx = mapX(sim.vel[j]);
        const sy = mapYFlux(sim.fluxNoisy[j]);
        if (j === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = pal.noiseInk;
      ctx.lineWidth = 1.15;
      ctx.globalAlpha = 0.85;
      ctx.stroke();
      ctx.globalAlpha = 1;

      // LSF-convolved smooth curve
      ctx.beginPath();
      for (let j = 0; j < sim.vel.length; j++) {
        const sx = mapX(sim.vel[j]);
        const sy = mapYFlux(sim.fluxLsf[j]);
        if (j === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 2.0;
      ctx.stroke();

      // LSF FWHM width bar in top-left of plot
      const fwhmPx = Math.max(4, (sim.lsfFwhmKms / (vMax - vMin)) * pw);
      const bx = px0 + 10;
      const by = py0 + ph - 12;
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + fwhmPx, by);
      ctx.moveTo(bx, by - 4);
      ctx.lineTo(bx, by + 4);
      ctx.moveTo(bx + fwhmPx, by - 4);
      ctx.lineTo(bx + fwhmPx, by + 4);
      ctx.stroke();
      ctx.font = '600 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
      ctx.fillStyle = pal.gold;
      ctx.textAlign = 'left';
      ctx.fillText(`LSF FWHM ${sim.lsfFwhmKms.toFixed(1)} km/s`, bx + fwhmPx + 6, by + 3.5);
    } else {
      // Stage 5: Noisy observed flux + decomposed Voigt components + total Voigt fit + Delta v_90 bracket
      const x05 = mapX(sim.v05Kms);
      const x95 = mapX(sim.v95Kms);
      ctx.fillStyle = pal.goldSoft;
      ctx.fillRect(x05, py0, Math.max(2, x95 - x05), ph);

      // Noisy observed data
      ctx.beginPath();
      for (let j = 0; j < sim.vel.length; j++) {
        const sx = mapX(sim.vel[j]);
        const sy = mapYFlux(sim.fluxNoisy[j]);
        if (j === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = pal.noiseInk;
      ctx.lineWidth = 1.1;
      ctx.globalAlpha = 0.72;
      ctx.stroke();
      ctx.globalAlpha = 1;

      // Decomposed Voigt components (dashed colored)
      sim.voigtCompFlux.forEach((cFlux, idx) => {
        const col = compPalette[idx % compPalette.length];
        ctx.save();
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        for (let j = 0; j < sim.vel.length; j++) {
          const sx = mapX(sim.vel[j]);
          const sy = mapYFlux(cFlux[j]);
          if (j === 0) ctx.moveTo(sx, sy);
          else ctx.lineTo(sx, sy);
        }
        ctx.strokeStyle = col;
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.restore();

        // Component centroid tick at top of plot
        const cxTick = mapX(sim.components[idx].vCenter);
        ctx.strokeStyle = col;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cxTick, py0 + 2);
        ctx.lineTo(cxTick, py0 + 10);
        ctx.stroke();
      });

      // Total Voigt model fit
      ctx.beginPath();
      for (let j = 0; j < sim.vel.length; j++) {
        const sx = mapX(sim.vel[j]);
        const sy = mapYFlux(sim.fluxVoigt[j]);
        if (j === 0) ctx.moveTo(sx, sy);
        else ctx.lineTo(sx, sy);
      }
      ctx.strokeStyle = pal.gold;
      ctx.lineWidth = 2.2;
      ctx.stroke();
    }

    ctx.restore();

    // Plot axes border
    ctx.strokeStyle = pal.axis;
    ctx.lineWidth = 1;
    ctx.strokeRect(px0, py0, pw, ph);

    // Plot header & legend
    const stageTitles = [
      `${spec.ionLabel} — Per-Cell Absorption Shadows & Intrinsic F(v)`,
      `${spec.ionLabel} — CLOUDY c17.03 Ion-Weighted Spectrum`,
      `${spec.ionLabel} — Stacked Optical Depth tau(v) = Sum tau_i(v)`,
      `${spec.ionLabel} — Telescope LSF Blur (${formatResolvingPower(this.resolvingPowerR)}) & Noise (S/N = ${this.snr})`,
      `${spec.ionLabel} — Fitted Voigt Components (${sim.components.length}) & Delta v_90 = ${sim.dv90Kms.toFixed(0)} km/s`,
    ];
    ctx.font = '600 11px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillStyle = pal.ink;
    ctx.textAlign = 'left';
    ctx.fillText(stageTitles[this.activeStage], px0, y + 16);

    // Axis titles
    ctx.font = '500 10px -apple-system, BlinkMacSystemFont, system-ui, sans-serif';
    ctx.fillStyle = pal.inkMuted;
    ctx.textAlign = 'center';
    ctx.fillText('Line-of-Sight Velocity v [km/s]   (<- Toward Observer  |  Away ->)', px0 + pw * 0.5, y + h - 4);

    ctx.save();
    ctx.translate(x + 12, py0 + ph * 0.5);
    ctx.rotate(-Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.fillText(isTauStage ? 'Optical Depth tau(v)' : 'Normalized Flux F(v)', 0, 0);
    ctx.restore();

    ctx.restore();
  }

  isOpen(): boolean {
    return this.openState;
  }

  getActiveCase(): ExplainerCaseId {
    return this.activeCase;
  }

  setCase(caseId: ExplainerCaseId): void {
    if (!CASE_MAP[caseId]) return;
    this.loadCaseState(caseId, true);
  }

  open(initialCase?: ExplainerCaseId): void {
    const st = store.get();
    const isLocal = Boolean(st.activeObject.hdf5Path) || st.activeObject.id.startsWith('native-');
    const targetCase: ExplainerCaseId =
      initialCase && CASE_MAP[initialCase]
        ? initialCase
        : mapScaleToCase(st.activeScale, isLocal);

    if (!this.el.isConnected && typeof document !== 'undefined' && document.body) {
      document.body.appendChild(this.el);
    }

    if (this.portalMode) {
      this.setPortalMode(false);
    }

    this.loadCaseState(targetCase, false);

    if (this.openState) {
      this.renderPhysicsCanvas();
      return;
    }

    this.previousFocus =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;

    this.openState = true;
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');

    uisfx.play('popover-open');
    document.addEventListener('keydown', this.onKeyDownBound, true);

    requestAnimationFrame(() => {
      if (!this.openState) return;
      this.renderPhysicsCanvas();
      const activeBtn = this.el.querySelector<HTMLButtonElement>(
        `[data-explainer-case="${this.activeCase}"]`,
      );
      (activeBtn ?? this.closeBtnEl ?? this.cardEl).focus({ preventScroll: true });
    });
  }

  close(opts: { silent?: boolean } = {}): void {
    if (!this.openState) return;

    this.openState = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    document.removeEventListener('keydown', this.onKeyDownBound, true);

    if (this.portalMode) {
      this.portalMode = false;
      this.portalToggleBtnEl.classList.remove('active');
      this.portalToggleBtnEl.setAttribute('aria-pressed', 'false');
      this.portalToggleBtnEl.textContent = 'View Full Portal Walkthrough';
      this.mainBodyEl.hidden = false;
      this.portalViewEl.hidden = true;
    }

    if (!opts.silent) {
      uisfx.play('popover-close');
    }

    const target = this.previousFocus;
    this.previousFocus = null;
    if (target && target.isConnected) {
      requestAnimationFrame(() => {
        if (!this.openState && target.isConnected) {
          target.focus({ preventScroll: true });
        }
      });
    }

    this.opts.onClose?.();
  }

  toggle(initialCase?: ExplainerCaseId): void {
    if (this.openState) {
      this.close();
    } else {
      this.open(initialCase);
    }
  }

  dispose(): void {
    document.removeEventListener('keydown', this.onKeyDownBound, true);
    if (this.scrollSpyTimer !== null) {
      window.clearTimeout(this.scrollSpyTimer);
      this.scrollSpyTimer = null;
    }
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.unsubscribeStore?.();
    this.unsubscribeStore = null;
    this.el.remove();
  }

  private handleKeyDown(e: KeyboardEvent): void {
    if (!this.openState) return;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      this.close();
      return;
    }

    if (e.key === 'Tab') {
      const focusables = this.getFocusableElements();
      if (focusables.length === 0) {
        e.preventDefault();
        this.cardEl.focus({ preventScroll: true });
        return;
      }

      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null;

      if (!active || !this.cardEl.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
        return;
      }

      if (focusables.length === 1) {
        e.preventDefault();
        first.focus();
        return;
      }

      if (e.shiftKey && active === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    }
  }

  private getFocusableElements(): HTMLElement[] {
    return Array.from(this.cardEl.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
      (el) => {
        if (!el.isConnected || el.hidden || el.closest('[hidden]')) return false;
        const style = window.getComputedStyle(el);
        return style.display !== 'none' && style.visibility !== 'hidden' && el.tabIndex >= 0;
      },
    );
  }
}
