import {
  findNearestRungIndex,
  formatDominantPhysicalSpan,
  formatLightTravelTime,
  formatSciValue,
  logPcToUnits,
  SCALE_LOG_MAX,
  SCALE_LOG_MIN,
  toUnicodeSupInt,
} from '../lib/scaleUnits';
import { store } from '../state/store';
import type { ScaleId, UiMode } from '../types';
import { drawMathText, escapeHtml } from '../utils/mathFormat';
import { uisfx } from '../utils/uisfx';
import { iconSvg } from './IconSprite';

import { ModalFocusTrap } from '../lib/modalFocusTrap';
import { UI_SANS, UI_MONO } from '../utils/typography';
import { bindRovingTablist, syncRovingTablistState } from '../lib/rovingTablist';
import { renderSkeletonCardStack, renderSkeletonLines } from '../lib/skeletonMarkup';
export type ScaleLadderLabAction =
  | 'exoplanetSpec'
  | 'protoDisk'
  | 'starforgeGmc'
  | 'dustPolarization'
  | 'transients'
  | 'mockSps'
  | 'diskIsm'
  | 'agnSmbh'
  | 'gwSmbh'
  | 'load3dCgmHalo'
  | 'bayesianLab'
  | 'adaptiveLod'
  | 'workflowWorkbench'
  | 'xrismSz'
  | 'lensingPhaseSpace'
  | 'lssBao'
  | 'reionization'
  | 'frbTomography';

export interface ScaleLadderModalOptions {
  onLaunchLab: (action: ScaleLadderLabAction) => void;
  onJumpScale?: (scale: ScaleId) => void;
  onNotify?: (message: string, sub?: string) => void;
  onClose?: () => void;
}

interface ScaleLaunchButton {
  action: ScaleLadderLabAction;
  label: string;
  primary?: boolean;
  badge?: string;
}

interface CosmicScaleRung {
  id: string;
  index: number;
  shortLabel: string;
  title: string;
  scaleRangeLabel: string;
  parsecTag: string;
  log10Pc: number;
  log10PcMin: number;
  log10PcMax: number;
  accentDark: string;
  accentLight: string;
  explorerSummary: string;
  explorerAnalogy: string;
  researchSummary: string;
  regimeMetrics: ReadonlyArray<{ label: string; value: string }>;
  equationsHtml: ReadonlyArray<{ name: string; formula: string }>;
  suites: readonly string[];
  telescopes: readonly string[];
  launches: readonly ScaleLaunchButton[];
}

const LOG_MIN = SCALE_LOG_MIN;
const LOG_MAX = SCALE_LOG_MAX;
const DEFAULT_LOG_PC = 5.2;

function clampLogPc(value: number, fallback = DEFAULT_LOG_PC): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.max(LOG_MIN, Math.min(LOG_MAX, value));
}

function clampAlpha(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

const VALID_LAUNCH_ACTIONS = new Set<ScaleLadderLabAction>([
  'exoplanetSpec',
  'protoDisk',
  'starforgeGmc',
  'dustPolarization',
  'transients',
  'mockSps',
  'diskIsm',
  'agnSmbh',
  'gwSmbh',
  'load3dCgmHalo',
  'bayesianLab',
  'adaptiveLod',
  'workflowWorkbench',
  'xrismSz',
  'lensingPhaseSpace',
  'lssBao',
  'reionization',
  'frbTomography',
]);

const VALID_WORKBENCH_SCALES = new Set<ScaleId>(['ISM', 'CGM', 'ICM', 'IGM']);

const COSMIC_RUNGS: readonly CosmicScaleRung[] = [
  {
    id: 'exoplanets',
    index: 1,
    shortLabel: 'Exoplanets',
    title: 'Exoplanet Atmospheres',
    scaleRangeLabel: '10⁴ km ,  10⁻⁹ pc',
    parsecTag: '10⁻⁹ pc',
    log10Pc: -9.0,
    log10PcMin: -9.5,
    log10PcMax: -7.5,
    accentDark: '#38bdf8',
    accentLight: '#0369a1',
    explorerSummary:
      'When a distant planet crosses in front of its star, a sliver of starlight filters through its atmosphere. Astronomers read those tiny dips in color to spot water vapor, clouds, methane, and carbon dioxide across alien skies.',
    explorerAnalogy: 'Comparable to Earth or Jupiter — a beam of light crosses in under half a second.',
    researchSummary:
      '1D Guillot radiative-convective T(P) atmospheres, hydrostatic scale heights, and transmission / secondary-eclipse radiative transfer probing H2O, CO2 (4.3 μm), SO2 (4.05 μm), CH4, and O3 biosignatures.',
    regimeMetrics: [
      { label: 'Typical Temperature', value: '250 – 2,200 K' },
      { label: 'Scale Height H', value: '10 – 800 km' },
      { label: 'Dominant Band', value: '0.6 – 14 μm IR' },
    ],
    equationsHtml: [
      {
        name: 'Scale Height',
        formula: '<i>H</i> = <i>k</i><sub>B</sub><i>T</i> / (<i>μ</i> <i>m</i><sub>p</sub> <i>g</i>)',
      },
      {
        name: 'Transit Signal',
        formula: 'Δ<i>F</i> / <i>F</i> ≈ (<i>R</i><sub>p</sub> / <i>R</i><sub>★</sub>)<sup>2</sup> + 2 <i>R</i><sub>p</sub> <i>N</i><sub>H</sub> <i>H</i> / <i>R</i><sub>★</sub><sup>2</sup>',
      },
    ],
    suites: ['Guillot 1D RT', 'WASP-39b', 'K2-18b', 'TRAPPIST-1e'],
    telescopes: ['JWST NIRSpec', 'JWST MIRI', 'HST WFC3'],
    launches: [
      {
        action: 'exoplanetSpec',
        label: 'Exoplanet Spectroscopy & JWST Biosignatures',
        primary: true,
        badge: 'JWST RT',
      },
    ],
  },
  {
    id: 'protodisks',
    index: 2,
    shortLabel: 'Proto-Disks',
    title: 'Protoplanetary Disks',
    scaleRangeLabel: '10–300 AU ,  10⁻⁴ pc',
    parsecTag: '10⁻⁴ pc',
    log10Pc: -3.5,
    log10PcMin: -4.4,
    log10PcMax: -2.6,
    accentDark: '#f59e0b',
    accentLight: '#b45309',
    explorerSummary:
      'Newborn stars are ringed by wide, swirling disks of gas and cosmic dust. As infant planets grow, their gravity sweeps open dark concentric gaps and bright icy snowline rings captured in sharp detail by ALMA.',
    explorerAnalogy: 'Spans from Neptune’s orbit out to ten times the size of our entire Solar System.',
    researchSummary:
      'Flared Keplerian gas-and-dust disks (0.1–300 AU) governed by H2O/CO2/CO/N2 snowline chemistry (C/O gradients), pebble radial drift, Kanagawa+15 planet-carved gaps, and Pinte+18 CO velocity kinks.',
    regimeMetrics: [
      { label: 'Midplane Temperature', value: '15 – 400 K' },
      { label: 'Gas Surface Density', value: '1 – 10³ g cm⁻²' },
      { label: 'Dominant Band', value: '0.8 – 1.3 mm Sub-mm' },
    ],
    equationsHtml: [
      {
        name: 'Kanagawa+15 Gap Depth',
        formula: 'Σ<sub>min</sub> / Σ<sub>0</sub> = (1 + 0.04 <i>K</i>)<sup>−1</sup>',
      },
      {
        name: 'Toomre Disk Stability',
        formula: '<i>Q</i> = <i>c</i><sub>s</sub> Ω<sub>K</sub> / (π <i>G</i> Σ)',
      },
    ],
    suites: ['ALMA DSHARP', 'ALMA MAPS', 'HL Tau', 'AS 209'],
    telescopes: ['ALMA Band 6/7', 'JWST MIRI', 'VLT SPHERE'],
    launches: [
      {
        action: 'protoDisk',
        label: 'Protoplanetary Disks & ALMA DSHARP/MAPS',
        primary: true,
        badge: 'ALMA',
      },
    ],
  },
  {
    id: 'gmcs',
    index: 3,
    shortLabel: 'GMCs',
    title: 'Giant Molecular Clouds & Protostars',
    scaleRangeLabel: '0.01–20 pc ,  10⁰ pc',
    parsecTag: '10⁰ pc',
    log10Pc: 0.0,
    log10PcMin: -2.0,
    log10PcMax: 1.4,
    accentDark: '#a78bfa',
    accentLight: '#6d28d9',
    explorerSummary:
      'Colossal, freezing clouds of molecular hydrogen collapse into dense filaments threaded by magnetic fields, igniting clusters of newborn stars that shoot twin supersonic jets into surrounding interstellar space.',
    explorerAnalogy: 'Starlight takes 3 to 60 years to cross a single stellar nursery like the Orion Nebula.',
    researchSummary:
      'Sub-parsec radiation-MHD star formation resolving individual protostellar sinks (PartType5), supersonic turbulence (N-PDF), Chabrier/Kroupa IMF assembly, Zeeman magnetic fields, and bipolar outflows.',
    regimeMetrics: [
      { label: 'Cloud Temperature', value: '10 – 50 K' },
      { label: 'Core Number Density', value: '10² – 10⁶ cm⁻³' },
      { label: 'Magnetic Field', value: '10 – 500 μG' },
    ],
    equationsHtml: [
      {
        name: 'Virial Parameter',
        formula: '<i>α</i><sub>vir</sub> = 5 <i>σ</i><sub>v</sub><sup>2</sup> <i>R</i> / (<i>G</i> <i>M</i>)',
      },
      {
        name: 'Jeans Instability Scale',
        formula: '<i>λ</i><sub>J</sub> = <i>c</i><sub>s</sub> (π / <i>G</i> <i>ρ</i>)<sup>1/2</sup>',
      },
    ],
    suites: ['STARFORGE', 'GIZMO MHD', 'FIRE-2'],
    telescopes: ['ALMA', 'JWST NIRCam', 'Planck 353 GHz', 'SOFIA'],
    launches: [
      {
        action: 'starforgeGmc',
        label: 'STARFORGE GMC & Star-Formation Lab',
        primary: true,
        badge: 'MHD',
      },
      {
        action: 'dustPolarization',
        label: 'Dust Polarization & Zeeman Lab',
      },
    ],
  },
  {
    id: 'ism',
    index: 4,
    shortLabel: 'ISM & Transients',
    title: 'Stellar Remnants, Transients & Galactic ISM',
    scaleRangeLabel: '0.1–10 kpc ,  10³ pc',
    parsecTag: '10³ pc',
    log10Pc: 2.7,
    log10PcMin: 1.8,
    log10PcMax: 3.5,
    accentDark: '#fb7185',
    accentLight: '#be123c',
    explorerSummary:
      'Inside a spiral galaxy’s luminous disk, exploding supernovae and colliding neutron stars forge heavy elements like gold and oxygen while sculpting glowing superbubbles across thousands of light-years.',
    explorerAnalogy: 'Stretches across entire spiral arms — light takes thousands of years to traverse.',
    researchSummary:
      'Multiphase galactic disks bridging atomic HI to molecular H2 transitions, resolved Kennicutt-Schmidt star formation, Sedov-Taylor supernova momentum injection, AT2017gfo r-process kilonovae, TDEs, and spatially resolved SPS.',
    regimeMetrics: [
      { label: 'Multiphase ISM', value: '10² – 10⁶ K' },
      { label: 'Rotation Speed', value: '120 – 260 km s⁻¹' },
      { label: 'Dominant Band', value: 'UV / Optical / NIR' },
    ],
    equationsHtml: [
      {
        name: 'Kennicutt-Schmidt Law',
        formula: 'Σ<sub>SFR</sub> ∝ Σ<sub>gas</sub><sup>1.4</sup>',
      },
      {
        name: 'Sedov-Taylor Blastwave',
        formula: '<i>R</i><sub>s</sub>(<i>t</i>) ≈ (<i>E</i><sub>SN</sub> / <i>ρ</i><sub>0</sub>)<sup>1/5</sup> <i>t</i><sup>2/5</sup>',
      },
    ],
    suites: ['FIRE-2', 'TNG50', 'TIGRESS', 'AURIGA'],
    telescopes: ['JWST', 'HST', 'Rubin LSST', 'ALMA'],
    launches: [
      {
        action: 'transients',
        label: 'Transients, Kilonovae & TDEs',
        primary: true,
        badge: 'LSST',
      },
      {
        action: 'mockSps',
        label: 'Mock SPS & JWST Imaging',
      },
      {
        action: 'diskIsm',
        label: 'ISM Disk Lab',
      },
    ],
  },
  {
    id: 'smbh',
    index: 5,
    shortLabel: 'SMBH & AGN',
    title: 'Supermassive Black Holes & Active Nuclei',
    scaleRangeLabel: '10⁻⁴–1 kpc ,  Nucleus',
    parsecTag: '10⁻⁴–1 kpc',
    log10Pc: 3.9,
    log10PcMin: 3.3,
    log10PcMax: 4.4,
    accentDark: '#fb923c',
    accentLight: '#c2410c',
    explorerSummary:
      'At the heart of nearly every large galaxy lurks a supermassive black hole millions to billions of times heavier than the Sun. Feeding black holes power brilliant quasars and launch kpc-scale jets that regulate their host galaxy.',
    explorerAnalogy: 'An engine smaller than the Solar System that outshines a trillion stars across a galaxy.',
    researchSummary:
      'Shakura-Sunyaev Kerr accretion disks, clumpy dusty tori, DRW/ICCF broad-line-region reverberation mapping, black-hole mass scaling (including JWST Little Red Dots), and LISA/NANOGrav SMBH binary gravitational-wave mergers.',
    regimeMetrics: [
      { label: 'Black Hole Mass', value: '10⁶ – 10¹⁰ M☉' },
      { label: 'Relativistic Jets', value: '10⁻⁴ – 1+ kpc' },
      { label: 'GW Band', value: 'nHz PTA to mHz LISA' },
    ],
    equationsHtml: [
      {
        name: 'Eddington Luminosity',
        formula: '<i>L</i><sub>Edd</sub> = 4π <i>G</i> <i>M</i><sub>BH</sub> <i>m</i><sub>p</sub> <i>c</i> / <i>σ</i><sub>T</sub>',
      },
      {
        name: 'BLR Reverberation Lag',
        formula: '<i>R</i><sub>BLR</sub> = <i>c</i> <i>τ</i><sub>lag</sub> ∝ <i>L</i><sub>5100</sub><sup>0.53</sup>',
      },
    ],
    suites: ['TNG50', 'TNG100', 'SIMBA', 'EAGLE'],
    telescopes: ['JWST', 'EHT', 'LISA', 'NANOGrav'],
    launches: [
      {
        action: 'agnSmbh',
        label: 'AGN & SMBH Reverberation Lab',
        primary: true,
        badge: 'AGN',
      },
      {
        action: 'gwSmbh',
        label: 'GW SMBH Merger',
      },
    ],
  },
  {
    id: 'cgm',
    index: 6,
    shortLabel: 'CGM Halos',
    title: 'Circumgalactic Medium (CGM) Halos',
    scaleRangeLabel: '10–350 kpc ,  10⁵ pc',
    parsecTag: '10⁵ pc',
    log10Pc: 5.2,
    log10PcMin: 4.5,
    log10PcMax: 5.8,
    accentDark: '#eab308',
    accentLight: '#9a6508',
    explorerSummary:
      'Every galaxy swims inside a vast, invisible atmosphere of gas extending ten times wider than its visible stars. Astronomers pierce these halos with distant quasar sightlines to trace inflowing fuel and supernova winds.',
    explorerAnalogy: 'A million light-years wide — spanning almost half the distance from the Milky Way to Andromeda.',
    researchSummary:
      'Multiphase 10⁴–10⁶ K circumgalactic gas halos probed via SALSA Voronoi QSO sightlines, CLOUDY c17.03 / c23.01 16-ion Voigt absorption (H I, Mg II, C IV, O VI, O VII), cosmic-ray pressure support, and Bayesian MCMC inference.',
    regimeMetrics: [
      { label: 'Halo Temperature', value: '10⁴ – 3 × 10⁶ K' },
      { label: 'Virial Radius R200c', value: '100 – 350 kpc' },
      { label: 'Key UV/X-Ray Ions', value: 'HI, MgII, CIV, OVI' },
    ],
    equationsHtml: [
      {
        name: 'Voigt Optical Depth',
        formula: '<i>τ</i>(<i>v</i>) = (π <i>e</i><sup>2</sup> / <i>m</i><sub>e</sub> <i>c</i>) <i>f</i> <i>λ</i><sub>0</sub> <i>N</i><sub>ion</sub> <i>φ</i>(<i>v</i>; <i>b</i>)',
      },
      {
        name: 'Precipitation Criterion',
        formula: '<i>t</i><sub>cool</sub> / <i>t</i><sub>ff</sub> ≲ 10',
      },
    ],
    suites: ['FIRE-2', 'TNG50', 'SIMBA', 'EAGLE'],
    telescopes: ['HST/COS', 'Keck HIRES', 'MUSE', 'JWST'],
    launches: [
      {
        action: 'load3dCgmHalo',
        label: 'Load 3D CGM Halo',
        primary: true,
        badge: '3D Stage',
      },
      {
        action: 'bayesianLab',
        label: 'Bayesian Absorber MCMC',
      },
      {
        action: 'adaptiveLod',
        label: 'Adaptive SVO LOD',
      },
      {
        action: 'workflowWorkbench',
        label: 'Guided Workflows',
      },
    ],
  },
  {
    id: 'icm',
    index: 7,
    shortLabel: 'Clusters / ICM',
    title: 'Galaxy Clusters & Intracluster Medium (ICM)',
    scaleRangeLabel: '0.5–5 Mpc ,  10⁶ pc',
    parsecTag: '10⁶ pc',
    log10Pc: 6.5,
    log10PcMin: 5.9,
    log10PcMax: 7.3,
    accentDark: '#2dd4bf',
    accentLight: '#0f766e',
    explorerSummary:
      'Hundreds to thousands of galaxies orbit inside the largest gravitationally bound halos in nature, immersed in 50-million-degree X-ray plasma whose immense gravity warps background galaxies into shimmering lensing arcs.',
    explorerAnalogy: 'Ten million light-years across — home to a thousand galaxies moving at 1,000 km per second.',
    researchSummary:
      'XRISM Resolve 5 eV Fe-K microcalorimeter turbulence diagnostics, thermal and kinetic Sunyaev-Zel’dovich Compton-y maps, hydrostatic mass bias 1 − b(r), and strong/weak gravitational lensing arcs.',
    regimeMetrics: [
      { label: 'ICM Temperature', value: '2 – 12 keV (~10⁸ K)' },
      { label: 'Halo Mass M500c', value: '10¹⁴ – 2 × 10¹⁵ M☉' },
      { label: 'Dominant Band', value: 'X-Ray / mm-SZ / Optical' },
    ],
    equationsHtml: [
      {
        name: 'Thermal SZ Compton-y',
        formula: '<i>y</i> = (<i>σ</i><sub>T</sub> / <i>m</i><sub>e</sub> <i>c</i><sup>2</sup>) ∫ <i>n</i><sub>e</sub> <i>k</i><sub>B</sub> <i>T</i><sub>e</sub> d<i>l</i>',
      },
      {
        name: 'Einstein Lensing Radius',
        formula: '<i>θ</i><sub>E</sub> = [4 <i>G</i> <i>M</i> / <i>c</i><sup>2</sup> × <i>D</i><sub>LS</sub> / (<i>D</i><sub>L</sub> <i>D</i><sub>S</sub>)]<sup>1/2</sup>',
      },
    ],
    suites: ['TNG-Cluster', 'TNG300', 'FLAMINGO', 'SIMBA'],
    telescopes: ['XRISM', 'Chandra', 'eROSITA', 'Planck / ACT', 'JWST'],
    launches: [
      {
        action: 'xrismSz',
        label: 'XRISM & SZ Cluster Lab',
        primary: true,
        badge: '5 eV Fe-K',
      },
      {
        action: 'lensingPhaseSpace',
        label: 'Gravitational Lensing',
      },
    ],
  },
  {
    id: 'cosmicweb',
    index: 8,
    shortLabel: 'Cosmic Web',
    title: 'Cosmic Web, IGM & Large-Scale Structure',
    scaleRangeLabel: '10 Mpc–1 Gpc ,  10⁸–10⁹ pc',
    parsecTag: '10⁸–10⁹ pc',
    log10Pc: 8.6,
    log10PcMin: 7.4,
    log10PcMax: 9.0,
    accentDark: '#818cf8',
    accentLight: '#4338ca',
    explorerSummary:
      'Zoomed all the way out, galaxies trace a glowing spiderweb of filaments and vast empty voids. Subtle rings 480 million light-years wide preserve the echo of sound waves from the infant universe and track dark energy.',
    explorerAnalogy: 'A billion parsecs (3.26 billion light-years) — a substantial slice of the observable universe.',
    researchSummary:
      'Matter power spectrum P(k) with baryonic feedback suppression (TNG300/SIMBA/FLAMINGO), 147 Mpc BAO sound horizon, Kaiser + FoG redshift-space distortions fσ8(z), Lyα forest P1D(k), and FRB Macquart missing baryons.',
    regimeMetrics: [
      { label: 'BAO Sound Horizon', value: '147.09 Mpc' },
      { label: 'Growth Rate fσ8', value: '0.42 – 0.48 (z ~ 0.5)' },
      { label: 'Baryon Density', value: '0.0224 h⁻²' },
    ],
    equationsHtml: [
      {
        name: 'BAO Sound Horizon',
        formula: '<i>r</i><sub>d</sub> = ∫<sub><i>z</i><sub>d</sub></sub><sup>∞</sup> <i>c</i><sub>s</sub>(<i>z</i>) / <i>H</i>(<i>z</i>) d<i>z</i> ≈ 147 Mpc',
      },
      {
        name: 'Kaiser + FoG RSD',
        formula: '<i>P</i><sub>s</sub>(<i>k</i>, <i>μ</i>) = (<i>b</i><sub>1</sub> + <i>f</i> <i>μ</i><sup>2</sup>)<sup>2</sup> <i>P</i><sub>m</sub>(<i>k</i>) <i>D</i><sub>FoG</sub>(<i>k</i> <i>μ</i> <i>σ</i><sub>v</sub>)',
      },
    ],
    suites: ['TNG300', 'SIMBA', 'FLAMINGO', 'EAGLE'],
    telescopes: ['DESI', 'Euclid', 'Planck', 'Rubin LSST'],
    launches: [
      {
        action: 'lssBao',
        label: 'Large-Scale Structure, BAO & RSD Observatory',
        primary: true,
        badge: 'DESI / Euclid',
      },
      {
        action: 'reionization',
        label: 'Cosmic Dawn & Reionization',
      },
      {
        action: 'frbTomography',
        label: 'FRB Missing-Baryons Lab',
      },
    ],
  },
];

function findNearestRung(log10Pc: number): CosmicScaleRung {
  const safeLog = clampLogPc(log10Pc);
  const rawIdx = findNearestRungIndex(safeLog, COSMIC_RUNGS);
  const idx = Number.isFinite(rawIdx)
    ? Math.max(0, Math.min(COSMIC_RUNGS.length - 1, Math.trunc(rawIdx)))
    : 0;
  return COSMIC_RUNGS[idx];
}

const RUNG_TO_WORKBENCH_SCALE: Readonly<Partial<Record<string, ScaleId>>> = {
  ism: 'ISM',
  cgm: 'CGM',
  icm: 'ICM',
  cosmicweb: 'IGM',
};

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}


function ensureScaleLadderStyles(): void {
  if (typeof document === 'undefined' || !document.head) return;
  if (document.getElementById('cgs-scale-ladder-styles')) return;

  const style = document.createElement('style');
  style.id = 'cgs-scale-ladder-styles';
  style.textContent = `
    .sl-backdrop {
      z-index: var(--z-modal, 200);
      padding: 18px;
    }
    .sl-card {
      width: min(1160px, calc(100vw - 36px));
      max-height: calc(var(--vh, 100vh) - 36px);
      display: flex;
      flex-direction: column;
      background: var(--bg-panel, #11151d);
      color: var(--text-primary, #f4f5f7);
      border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.14));
      border-radius: 16px;
      box-shadow: 0 28px 80px rgba(0, 0, 0, 0.58);
      overflow: hidden;
    }
    [data-theme='light'] .sl-card {
      background: #f8f9fc;
      color: #111827;
      border-color: rgba(15, 23, 42, 0.14);
      box-shadow: 0 24px 64px rgba(15, 23, 42, 0.18);
    }
    .sl-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
      background: var(--bg-surface, rgba(255, 255, 255, 0.02));
      flex-shrink: 0;
    }
    [data-theme='light'] .sl-header {
      background: #ffffff;
      border-bottom-color: rgba(15, 23, 42, 0.1);
    }
    .sl-header-left {
      display: flex;
      align-items: center;
      gap: 10px;
      min-width: 0;
    }
    .sl-header-icon {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      background: rgba(234, 179, 8, 0.14);
      color: var(--gold, #eab308);
      border: 1px solid rgba(234, 179, 8, 0.34);
      flex-shrink: 0;
    }
    [data-theme='light'] .sl-header-icon {
      background: rgba(154, 101, 8, 0.1);
      color: #9a6508;
      border-color: rgba(154, 101, 8, 0.3);
    }
    .sl-title-wrap {
      display: flex;
      flex-direction: column;
      gap: 1px;
      min-width: 0;
    }
    .sl-title {
      margin: 0;
      font-size: 15.5px;
      font-weight: 650;
      letter-spacing: -0.01em;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .sl-subtitle {
      font-size: 11.5px;
      color: var(--text-muted, #94a3b8);
    }
    .sl-header-right {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-shrink: 0;
    }
    .sl-mode-toggle {
      display: inline-flex;
      align-items: center;
      padding: 2px;
      border-radius: 8px;
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.05));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
    }
    [data-theme='light'] .sl-mode-toggle {
      background: #eef1f6;
      border-color: rgba(15, 23, 42, 0.12);
    }
    .sl-mode-btn {
      height: 25px;
      padding: 0 10px;
      border: 0;
      border-radius: 6px;
      background: transparent;
      color: var(--text-secondary, #cbd5e1);
      font-size: 11.5px;
      font-weight: 560;
      cursor: pointer;
    }
    [data-theme='light'] .sl-mode-btn {
      color: #475569;
    }
    .sl-mode-btn.active {
      background: var(--gold, #eab308);
      color: #090b10;
      font-weight: 640;
    }
    [data-theme='light'] .sl-mode-btn.active {
      background: #9a6508;
      color: #ffffff;
    }
    .sl-close-btn {
      width: 28px;
      height: 28px;
      border-radius: 8px;
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.12));
      background: transparent;
      color: var(--text-secondary, #cbd5e1);
      display: inline-flex;
      align-items: center;
      justify-content: center;
      cursor: pointer;
    }
    .sl-close-btn:hover {
      background: var(--bg-hover, rgba(255, 255, 255, 0.08));
      color: var(--text-primary, #ffffff);
    }
    [data-theme='light'] .sl-close-btn {
      color: #334155;
      border-color: rgba(15, 23, 42, 0.14);
    }
    [data-theme='light'] .sl-close-btn:hover {
      background: rgba(15, 23, 42, 0.06);
      color: #0f172a;
    }

    /* Top Logarithmic Ruler & Scrubber */
    .sl-ruler-section {
      padding: 12px 18px 10px;
      border-bottom: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
      background: linear-gradient(180deg, rgba(255, 255, 255, 0.025) 0%, rgba(255, 255, 255, 0.005) 100%);
      flex-shrink: 0;
    }
    [data-theme='light'] .sl-ruler-section {
      background: linear-gradient(180deg, #f1f4fa 0%, #f8f9fc 100%);
      border-bottom-color: rgba(15, 23, 42, 0.1);
    }
    .sl-ruler-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-bottom: 8px;
      flex-wrap: wrap;
    }
    .sl-ruler-readout {
      display: inline-flex;
      align-items: baseline;
      gap: 8px;
      font-size: 12px;
      color: var(--text-secondary, #cbd5e1);
    }
    [data-theme='light'] .sl-ruler-readout {
      color: #334155;
    }
    .sl-ruler-primary {
      font-size: 14px;
      font-weight: 700;
      color: var(--gold, #eab308);
    }
    [data-theme='light'] .sl-ruler-primary {
      color: #9a6508;
    }
    .sl-ruler-step-btns {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .sl-step-btn {
      height: 24px;
      padding: 0 9px;
      border-radius: 6px;
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.12));
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.04));
      color: var(--text-secondary, #cbd5e1);
      font-size: 11px;
      font-weight: 560;
      cursor: pointer;
    }
    .sl-step-btn:hover {
      border-color: var(--gold, #eab308);
      color: var(--text-primary, #fff);
    }
    [data-theme='light'] .sl-step-btn {
      background: #ffffff;
      color: #334155;
      border-color: rgba(15, 23, 42, 0.14);
    }
    [data-theme='light'] .sl-step-btn:hover {
      border-color: #9a6508;
      color: #0f172a;
    }

    .sl-nodes-bar {
      display: grid;
      grid-template-columns: repeat(8, minmax(0, 1fr));
      gap: 6px;
      margin-bottom: 9px;
    }
    .sl-rung-node {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 2px;
      padding: 6px 5px;
      border-radius: 9px;
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
      background: var(--bg-surface, rgba(255, 255, 255, 0.03));
      color: var(--text-secondary, #cbd5e1);
      cursor: pointer;
      transition: border-color 140ms ease, background 140ms ease, transform 140ms ease, box-shadow 140ms ease;
      text-align: center;
    }
    [data-theme='light'] .sl-rung-node {
      background: #ffffff;
      color: #334155;
      border-color: rgba(15, 23, 42, 0.12);
    }
    .sl-rung-node:hover {
      border-color: var(--rung-accent, var(--gold));
      transform: translateY(-1px);
    }
    .sl-rung-node.active {
      border-color: var(--rung-accent, var(--gold));
      background: color-mix(in srgb, var(--rung-accent, #eab308) 14%, transparent);
      color: var(--text-primary, #ffffff);
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--rung-accent, #eab308) 38%, transparent), 0 6px 18px rgba(0, 0, 0, 0.22);
    }
    [data-theme='light'] .sl-rung-node.active {
      color: #0f172a;
      background: color-mix(in srgb, var(--rung-accent, #9a6508) 11%, #ffffff);
      box-shadow: 0 0 0 1px color-mix(in srgb, var(--rung-accent, #9a6508) 32%, transparent), 0 4px 12px rgba(15, 23, 42, 0.08);
    }
    .sl-node-dot-row {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .sl-node-dot {
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: var(--rung-accent, var(--gold));
      box-shadow: 0 0 8px var(--rung-accent, var(--gold));
      flex-shrink: 0;
    }
    .sl-node-idx {
      font-size: 10px;
      font-weight: 700;
      color: var(--text-muted, #94a3b8);
    }
    .sl-node-name {
      font-size: 11px;
      font-weight: 620;
      line-height: 1.2;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      max-width: 100%;
    }
    .sl-node-scale {
      font-size: 10px;
      color: var(--text-muted, #94a3b8);
    }
    [data-theme='light'] .sl-node-scale,
    [data-theme='light'] .sl-node-idx {
      color: #64748b;
    }

    .sl-scrubber-wrap {
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .sl-scrubber {
      width: 100%;
      height: 6px;
      accent-color: var(--gold, #eab308);
      cursor: pointer;
    }
    [data-theme='light'] .sl-scrubber {
      accent-color: #9a6508;
    }
    .sl-decade-ticks {
      display: flex;
      justify-content: space-between;
      font-size: 10px;
      color: var(--text-muted, #8d96a8);
      padding: 0 2px;
    }
    [data-theme='light'] .sl-decade-ticks {
      color: #64748b;
    }

    /* Main Split Body: Left Animated Canvas + Unit Converter, Right Detail Card */
    .sl-body {
      display: grid;
      grid-template-columns: minmax(340px, 1.05fr) minmax(380px, 1.15fr);
      gap: 14px;
      padding: 14px 18px 16px;
      overflow-y: auto;
      min-height: 0;
      flex: 1 1 auto;
    }
    @media (max-width: 900px) {
      .sl-body {
        grid-template-columns: 1fr;
      }
      .sl-nodes-bar {
        grid-template-columns: repeat(4, minmax(0, 1fr));
      }
    }

    .sl-visual-col {
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .sl-canvas-frame {
      position: relative;
      border-radius: 12px;
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.12));
      background: #080a0f;
      overflow: hidden;
      min-height: 292px;
      flex: 1 1 auto;
    }
    [data-theme='light'] .sl-canvas-frame {
      background: #eef2f8;
      border-color: rgba(15, 23, 42, 0.13);
    }
    .sl-canvas {
      display: block;
      width: 100%;
      height: 100%;
    }

    /* Live Unit Converter Grid */
    .sl-converter-card {
      border-radius: 11px;
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
      background: var(--bg-surface, rgba(255, 255, 255, 0.025));
      padding: 10px 12px;
    }
    [data-theme='light'] .sl-converter-card {
      background: #ffffff;
      border-color: rgba(15, 23, 42, 0.11);
    }
    .sl-kicker {
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--text-muted, #8d96a8);
      margin-bottom: 7px;
    }
    [data-theme='light'] .sl-kicker {
      color: #64748b;
    }
    .sl-unit-grid {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 6px;
    }
    .sl-unit-cell {
      padding: 6px 7px;
      border-radius: 7px;
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.035));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.07));
      min-width: 0;
    }
    [data-theme='light'] .sl-unit-cell {
      background: #f4f6fa;
      border-color: rgba(15, 23, 42, 0.08);
    }
    .sl-unit-cell.sl-unit-highlight {
      border-color: rgba(234, 179, 8, 0.42);
      background: rgba(234, 179, 8, 0.09);
    }
    [data-theme='light'] .sl-unit-cell.sl-unit-highlight {
      border-color: rgba(154, 101, 8, 0.36);
      background: rgba(154, 101, 8, 0.08);
    }
    .sl-unit-label {
      font-size: 9.5px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--text-muted, #8d96a8);
      margin-bottom: 2px;
    }
    [data-theme='light'] .sl-unit-label {
      color: #64748b;
    }
    .sl-unit-val {
      font-size: 11.5px;
      font-weight: 650;
      color: var(--text-primary, #f4f5f7);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    [data-theme='light'] .sl-unit-val {
      color: #0f172a;
    }

    /* Right Detail Card */
    .sl-detail-col {
      display: flex;
      flex-direction: column;
      gap: 10px;
      border-radius: 12px;
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
      background: var(--bg-surface, rgba(255, 255, 255, 0.025));
      padding: 14px 16px;
      min-width: 0;
    }
    [data-theme='light'] .sl-detail-col {
      background: #ffffff;
      border-color: rgba(15, 23, 42, 0.11);
    }
    .sl-detail-top {
      display: flex;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
    }
    .sl-rung-badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 10.5px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      padding: 3px 8px;
      border-radius: 999px;
      border: 1px solid var(--rung-accent, var(--gold));
      color: var(--rung-accent, var(--gold));
      background: color-mix(in srgb, var(--rung-accent, #eab308) 12%, transparent);
      margin-bottom: 5px;
    }
    .sl-rung-title {
      margin: 0;
      font-size: 18px;
      font-weight: 700;
      letter-spacing: -0.015em;
      line-height: 1.2;
    }
    .sl-scale-pill {
      padding: 4px 9px;
      border-radius: 7px;
      font-size: 11px;
      font-weight: 600;
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.05));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
      color: var(--text-secondary, #cbd5e1);
      white-space: nowrap;
      flex-shrink: 0;
    }
    [data-theme='light'] .sl-scale-pill {
      background: #f1f5f9;
      color: #334155;
      border-color: rgba(15, 23, 42, 0.12);
    }

    .sl-summary-text {
      margin: 0;
      font-size: 13px;
      line-height: 1.52;
      color: var(--text-secondary, #cbd5e1);
    }
    [data-theme='light'] .sl-summary-text {
      color: #334155;
    }
    .sl-analogy-box {
      padding: 8px 11px;
      border-radius: 8px;
      border-left: 3px solid var(--rung-accent, var(--gold));
      background: color-mix(in srgb, var(--rung-accent, #eab308) 9%, transparent);
      font-size: 12px;
      line-height: 1.45;
      color: var(--text-primary, #f4f5f7);
    }
    [data-theme='light'] .sl-analogy-box {
      color: #1e293b;
      background: color-mix(in srgb, var(--rung-accent, #9a6508) 8%, #ffffff);
    }

    .sl-metrics-row {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 7px;
    }
    .sl-metric-box {
      padding: 7px 9px;
      border-radius: 8px;
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.035));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.08));
    }
    [data-theme='light'] .sl-metric-box {
      background: #f8fafc;
      border-color: rgba(15, 23, 42, 0.09);
    }
    .sl-metric-label {
      font-size: 10px;
      color: var(--text-muted, #8d96a8);
      margin-bottom: 2px;
    }
    [data-theme='light'] .sl-metric-label {
      color: #64748b;
    }
    .sl-metric-value {
      font-size: 12px;
      font-weight: 650;
      color: var(--text-primary, #f4f5f7);
    }
    [data-theme='light'] .sl-metric-value {
      color: #0f172a;
    }

    .sl-eq-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 8px;
    }
    .sl-eq-card {
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.035));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
    }
    [data-theme='light'] .sl-eq-card {
      background: #f4f6fa;
      border-color: rgba(15, 23, 42, 0.1);
    }
    .sl-eq-name {
      font-size: 10px;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--text-muted, #8d96a8);
      margin-bottom: 3px;
    }
    [data-theme='light'] .sl-eq-name {
      color: #64748b;
    }
    .sl-eq-formula {
      font-size: 12.5px;
      font-weight: 560;
      color: var(--text-primary, #f4f5f7);
      line-height: 1.35;
    }
    [data-theme='light'] .sl-eq-formula {
      color: #0f172a;
    }

    .sl-chips-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
    }
    .sl-chip-group {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .sl-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 5px;
    }
    .sl-chip {
      font-size: 11px;
      font-weight: 560;
      padding: 2.5px 8px;
      border-radius: 6px;
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.05));
      border: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.1));
      color: var(--text-secondary, #cbd5e1);
    }
    [data-theme='light'] .sl-chip {
      background: #f1f5f9;
      color: #334155;
      border-color: rgba(15, 23, 42, 0.11);
    }

    .sl-launch-section {
      margin-top: auto;
      padding-top: 10px;
      border-top: 1px solid var(--border-hairline, rgba(255, 255, 255, 0.09));
    }
    [data-theme='light'] .sl-launch-section {
      border-top-color: rgba(15, 23, 42, 0.1);
    }
    .sl-launch-row {
      display: flex;
      flex-wrap: wrap;
      gap: 8px;
    }
    .sl-launch-btn {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      height: 34px;
      padding: 0 13px;
      border-radius: 9px;
      font-size: 12px;
      font-weight: 620;
      cursor: pointer;
      border: 1px solid var(--border-strong, rgba(255, 255, 255, 0.16));
      background: var(--bg-surface-2, rgba(255, 255, 255, 0.05));
      color: var(--text-primary, #f4f5f7);
      transition: transform 120ms ease, filter 120ms ease, border-color 120ms ease;
    }
    .sl-launch-btn:hover {
      transform: translateY(-1px);
      border-color: var(--rung-accent, var(--gold));
    }
    [data-theme='light'] .sl-launch-btn {
      background: #ffffff;
      color: #0f172a;
      border-color: rgba(15, 23, 42, 0.18);
    }
    .sl-launch-btn.is-primary {
      background: var(--gold, #eab308);
      color: #090b10;
      border-color: rgba(255, 255, 255, 0.22);
      box-shadow: 0 6px 18px rgba(234, 179, 8, 0.22);
    }
    .sl-launch-btn.is-primary:hover {
      filter: brightness(1.06);
    }
    [data-theme='light'] .sl-launch-btn.is-primary {
      background: #9a6508;
      color: #ffffff;
      border-color: rgba(154, 101, 8, 0.45);
      box-shadow: 0 6px 16px rgba(154, 101, 8, 0.2);
    }
    .sl-launch-badge {
      font-size: 10px;
      font-weight: 700;
      padding: 1.5px 6px;
      border-radius: 5px;
      background: rgba(0, 0, 0, 0.18);
      color: inherit;
    }
    [data-theme='light'] .sl-launch-btn.is-primary .sl-launch-badge {
      background: rgba(255, 255, 255, 0.22);
    }
  
    @media (prefers-reduced-motion: reduce) {
      .sl-rung-node,
      .sl-launch-btn {
        animation: none !important;
        transition: none !important;
      }
    }
`;
  document.head.appendChild(style);
}

export class ScaleLadderModal {
  private _rovingTablistCleanups: Array<() => void> = [];
  private _bindRovingTablists(): void {
    this._unbindRovingTablists();
    if (typeof this.el?.querySelectorAll !== 'function') return;
    this._rovingTablistCleanups = Array.from(
      this.el.querySelectorAll<HTMLElement>('[role="tablist"]'),
    ).map((tl) => bindRovingTablist(tl));
  }
  private _unbindRovingTablists(): void {
    if (Array.isArray(this._rovingTablistCleanups)) {
      for (const fn of this._rovingTablistCleanups) fn();
    }
    this._rovingTablistCleanups = [];
  }
  private _focusTrap: ModalFocusTrap | null = null;
  private _unsubStore: (() => void) | null = null;
  private _listenerAbort: AbortController | null = null;
  private destroyed = false;
  readonly el: HTMLElement;
  private openFlag = false;
  private openerEl: HTMLElement | null = null;
  private currentLogPc = DEFAULT_LOG_PC; // Starts on Rung 6: Circumgalactic Medium (CGM) Halos
  private targetLogPc = DEFAULT_LOG_PC;
  private displayMode: UiMode = 'research';
  private rafId: number | null = null;
  private animPhase = 0;
  private lastDetailKey = '';

  private scrubberInput!: HTMLInputElement;
  private readoutPrimaryEl!: HTMLElement;
  private readoutSecondaryEl!: HTMLElement;
  private canvas!: HTMLCanvasElement;
  private unitGridEl!: HTMLElement;
  private detailColEl!: HTMLElement;
  private prevRungBtn: HTMLButtonElement | null = null;
  private nextRungBtn: HTMLButtonElement | null = null;
  private rungButtons = new Map<string, HTMLButtonElement>();
  private modeButtons = new Map<UiMode, HTMLButtonElement>();

  constructor(private opts: ScaleLadderModalOptions) {
    ensureScaleLadderStyles();
    this.el = document.createElement('div');
    this.el.className = 'modal-backdrop sl-backdrop';
    this.el.setAttribute('aria-hidden', 'true');
    this.renderShell();
    this.bindEvents();

    this._unsubStore = store.subscribe((state, changed) => {
      if (this.destroyed || !this.openFlag) return;
      if (changed.has('theme') || changed.has('colorblindSafe')) {
        this.renderActiveRungDetail();
        this.drawViewport();
      }
      if (changed.has('uiMode')) {
        this.setDisplayMode(state.uiMode);
      }
    });
  }

  isOpen(): boolean {
    return this.openFlag && !this.destroyed;
  }

  open(initialRungId?: string): void {
    if (this.destroyed) return;
    const wasOpen = this.openFlag;
    if (!wasOpen) {
      this.openerEl =
        typeof document !== 'undefined' && document.activeElement instanceof HTMLElement
          ? document.activeElement
          : null;
    }
    (this._focusTrap ??= new ModalFocusTrap(this.el, {
      onEscape: () => this.close(),
    })).activate();
    this.openFlag = true;
    const st = store.get();
    this.displayMode = st.uiMode === 'explorer' ? 'explorer' : 'research';
    if (typeof initialRungId === 'string' && initialRungId.trim().length > 0) {
      const targetId = initialRungId.trim();
      const found = COSMIC_RUNGS.find((r) => r.id === targetId);
      if (found) {
        this.currentLogPc = clampLogPc(found.log10Pc);
        this.targetLogPc = clampLogPc(found.log10Pc);
      }
    } else {
      this.currentLogPc = clampLogPc(this.currentLogPc);
      this.targetLogPc = clampLogPc(this.targetLogPc);
    }
    this.el.classList.add('open');
    this.el.setAttribute('aria-hidden', 'false');
    if (!wasOpen) {
      try {
        this.el.querySelector<HTMLElement>('.sl-card')?.focus({ preventScroll: true });
      } catch {
        // Ignore focus errors in minimal DOM environments
      }
    }
    uisfx.play('popover-open');
    this.syncModeButtons();
    this.syncScrubberAndReadout();
    this.renderActiveRungDetail();
    this.startAnimationLoop();
    this._bindRovingTablists();
  }

  close(opts?: { silent?: boolean }): void {
    this._unbindRovingTablists();
    this._focusTrap?.deactivate({ restoreFocus: false });
    if (!this.openFlag) {
      this.stopAnimationLoop();
      this.openerEl = null;
      return;
    }
    this.openFlag = false;
    this.el.classList.remove('open');
    this.el.setAttribute('aria-hidden', 'true');
    this.stopAnimationLoop();
    if (!opts?.silent && !this.destroyed) uisfx.play('popover-close');
    const opener = this.openerEl;
    this.openerEl = null;
    if (
      !opts?.silent &&
      !this.destroyed &&
      opener &&
      typeof document !== 'undefined' &&
      document.contains(opener) &&
      opener.isConnected
    ) {
      try {
        opener.focus();
      } catch {
        // Ignore focus errors in minimal DOM environments
      }
    }
    if (!this.destroyed) {
      this.opts?.onClose?.();
    }
  }

  private renderShell(): void {
    const rungNodesHtml = COSMIC_RUNGS.map((rung) => {
      return `
        <button
          type="button"
          id="sl-tab-${escapeHtml(rung.id)}"
          class="sl-rung-node"
          role="tab"
          aria-selected="false"
          aria-controls="sl-detail-panel"
          tabindex="-1"
          data-rung-id="${escapeHtml(rung.id)}"
          data-cursor="pointer"
          style="--rung-accent: ${escapeHtml(rung.accentDark)};"
          data-tooltip="${escapeHtml(rung.title)} (${escapeHtml(rung.scaleRangeLabel)})"
        >
          <span class="sl-node-dot-row">
            <span class="sl-node-dot" aria-hidden="true"></span>
            <span class="sl-node-idx mono">0${rung.index}</span>
          </span>
          <span class="sl-node-name">${escapeHtml(rung.shortLabel)}</span>
          <span class="sl-node-scale mono">${escapeHtml(rung.parsecTag)}</span>
        </button>
      `;
    }).join('');

    const initialUnits = logPcToUnits(this.currentLogPc);
    const initialRung = findNearestRung(this.targetLogPc);
    const initialValueText = `${initialUnits.dominantSpanLabel}, ${initialRung.shortLabel}, light travel ${initialUnits.lightTravelLabel}`;

    this.el.innerHTML = `
      <div class="sl-card" role="dialog" aria-modal="true" aria-labelledby="cgs-scale-ladder-title" tabindex="-1">
        <header class="sl-header">
          <div class="sl-header-left">
            <span class="sl-header-icon" aria-hidden="true">${iconSvg('morph-web', 15)}</span>
            <div class="sl-title-wrap">
              <h2 id="cgs-scale-ladder-title" class="sl-title">Cosmic Scale Ladder (18 Orders of Magnitude)</h2>
              <span class="sl-subtitle">Interactive physical ruler spanning 10<sup>4</sup> km exoplanet atmospheres to 1 Gpc cosmic web</span>
            </div>
          </div>
          <div class="sl-header-right">
            <div class="sl-mode-toggle" role="group" aria-label="Explanation detail level">
              <button type="button" class="sl-mode-btn" data-sl-mode="explorer" data-cursor="pointer" aria-pressed="false">Explorer</button>
              <button type="button" class="sl-mode-btn active" data-sl-mode="research" data-cursor="pointer" aria-pressed="true">Research</button>
            </div>
            <button type="button" class="sl-close-btn" data-action="close" data-cursor="pointer" aria-label="Close Cosmic Scale Ladder">
              ${iconSvg('close', 14)}
            </button>
          </div>
        </header>

        <section class="sl-ruler-section" aria-label="Logarithmic cosmic scale ruler">
          <div class="sl-ruler-header">
            <div class="sl-ruler-readout">
              <span>Current Scale:</span>
              <span class="sl-ruler-primary mono" data-slot="readout-primary" role="status" aria-live="polite">158 kpc</span>
              <span class="mono" data-slot="readout-secondary">10<sup>5.2</sup> pc, Light travel: 517 kyr</span>
            </div>
            <div class="sl-ruler-step-btns">
              <button type="button" class="sl-step-btn" data-action="prev-rung" data-cursor="pointer" data-tooltip="Zoom inward one cosmic rung">← Zoom In</button>
              <button type="button" class="sl-step-btn" data-action="next-rung" data-cursor="pointer" data-tooltip="Zoom outward one cosmic rung">Zoom Out →</button>
            </div>
          </div>

          <div class="sl-nodes-bar" role="tablist" aria-label="Cosmic scale rungs">
            ${rungNodesHtml}
          </div>

          <div class="sl-scrubber-wrap">
            <input
              type="range"
              class="sl-scrubber"
              data-slot="scrubber"
              data-cursor="pointer"
              min="${LOG_MIN}"
              max="${LOG_MAX}"
              step="0.05"
              value="${this.currentLogPc}"
              aria-valuemin="${LOG_MIN}"
              aria-valuemax="${LOG_MAX}"
              aria-valuenow="${this.currentLogPc.toFixed(2)}"
              aria-valuetext="${escapeHtml(initialValueText)}"
              aria-label="Logarithmic cosmic scale scrubber from 10⁻⁹ parsec to 10⁹ parsec"
            />
            <div class="sl-decade-ticks mono" aria-hidden="true">
              <span>10⁻⁹ pc (10⁴ km)</span>
              <span>10⁻⁶ pc</span>
              <span>10⁻³ pc (200 AU)</span>
              <span>1 pc</span>
              <span>1 kpc</span>
              <span>1 Mpc</span>
              <span>1 Gpc (10⁹ pc)</span>
            </div>
          </div>
        </section>

        <div class="sl-body">
          <div class="sl-visual-col">
            <div class="sl-canvas-frame">
              <canvas role="img" class="sl-canvas" data-slot="viewport-canvas" data-cursor="crosshair" aria-label="Animated nested cosmic scale schematic"></canvas>
            </div>

            <div class="sl-converter-card" aria-label="Live astronomical unit converter">
              <div class="sl-kicker">Live Unit &amp; Light-Travel Converter</div>
              <div class="sl-unit-grid" data-slot="unit-grid"><div style="grid-column:1/-1;">${renderSkeletonLines({ label: 'Loading astronomical unit conversions', widths: [64, 82], compact: true })}</div></div>
            </div>
          </div>

          <section id="sl-detail-panel" class="sl-detail-col" role="tabpanel" aria-labelledby="sl-tab-cgm" data-slot="detail-col">${renderSkeletonCardStack({ label: 'Loading cosmic scale regime details', cards: [{ titleWidth: 52, lineWidths: [88, 76] }, { titleWidth: 44, lineWidths: [72, 64], compact: true }] })}</section>
        </div>
      </div>
    `;

    this.scrubberInput = this.el.querySelector('[data-slot="scrubber"]')!;
    this.readoutPrimaryEl = this.el.querySelector('[data-slot="readout-primary"]')!;
    this.readoutSecondaryEl = this.el.querySelector('[data-slot="readout-secondary"]')!;
    this.canvas = this.el.querySelector('[data-slot="viewport-canvas"]')!;
    this.unitGridEl = this.el.querySelector('[data-slot="unit-grid"]')!;
    this.detailColEl = this.el.querySelector('[data-slot="detail-col"]')!;
    this.prevRungBtn = this.el.querySelector<HTMLButtonElement>('[data-action="prev-rung"]');
    this.nextRungBtn = this.el.querySelector<HTMLButtonElement>('[data-action="next-rung"]');

    this.el.querySelectorAll<HTMLButtonElement>('[data-rung-id]').forEach((btn) => {
      const id = btn.dataset.rungId;
      if (id) this.rungButtons.set(id, btn);
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-sl-mode]').forEach((btn) => {
      const mode = btn.dataset.slMode;
      if (mode === 'explorer' || mode === 'research') {
        this.modeButtons.set(mode, btn);
      }
    });
  }

  private bindEvents(): void {
    this._listenerAbort?.abort();
    const ctrl = new AbortController();
    this._listenerAbort = ctrl;
    const listenerOpts = { signal: ctrl.signal };

    this.el.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        if (e.target === this.el) {
          this.close();
        }
      },
      listenerOpts,
    );

    this.el.querySelector('[data-action="close"]')?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        this.close();
      },
      listenerOpts,
    );

    this.prevRungBtn?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        const active = findNearestRung(this.targetLogPc);
        const curIdx = Math.max(0, COSMIC_RUNGS.indexOf(active));
        const prevIdx = Math.max(0, curIdx - 1);
        if (prevIdx === curIdx) return;
        uisfx.play('click');
        this.selectRung(COSMIC_RUNGS[prevIdx]);
      },
      listenerOpts,
    );

    this.nextRungBtn?.addEventListener(
      'click',
      () => {
        if (this.destroyed) return;
        const active = findNearestRung(this.targetLogPc);
        const curIdx = Math.max(0, COSMIC_RUNGS.indexOf(active));
        const nextIdx = Math.min(COSMIC_RUNGS.length - 1, curIdx + 1);
        if (nextIdx === curIdx) return;
        uisfx.play('click');
        this.selectRung(COSMIC_RUNGS[nextIdx]);
      },
      listenerOpts,
    );

    for (const [id, btn] of this.rungButtons) {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          const rung = COSMIC_RUNGS.find((r) => r.id === id);
          if (!rung) return;
          uisfx.play('select');
          this.selectRung(rung);
        },
        listenerOpts,
      );
    }

    for (const [mode, btn] of this.modeButtons) {
      btn.addEventListener(
        'click',
        () => {
          if (this.destroyed) return;
          uisfx.play('click');
          this.setDisplayMode(mode);
        },
        listenerOpts,
      );
    }

    this.scrubberInput?.addEventListener(
      'input',
      () => {
        if (this.destroyed || !this.scrubberInput) return;
        const raw = this.scrubberInput.value;
        if (typeof raw !== 'string' || raw.trim().length === 0) return;
        const val = Number(raw);
        if (!Number.isFinite(val)) return;
        const clamped = clampLogPc(val);
        this.currentLogPc = clamped;
        this.targetLogPc = clamped;
        this.syncScrubberAndReadout();
        this.renderActiveRungDetail();
        this.drawViewport();
      },
      listenerOpts,
    );

    this.detailColEl?.addEventListener(
      'click',
      (e) => {
        if (this.destroyed) return;
        const targetEl = e.target instanceof Element ? e.target : null;
        if (!targetEl) return;
        const jumpBtn = targetEl.closest<HTMLButtonElement>('[data-jump-scale]');
        if (jumpBtn) {
          const scale = jumpBtn.dataset.jumpScale as ScaleId | undefined;
          if (!scale || !VALID_WORKBENCH_SCALES.has(scale)) return;
          const rung = findNearestRung(this.targetLogPc);
          uisfx.play('select');
          this.close({ silent: true });
          this.opts?.onJumpScale?.(scale);
          this.opts?.onNotify?.(`Switched to ${scale} scale`, rung.title);
          return;
        }
        const btn = targetEl.closest<HTMLButtonElement>('[data-launch-action]');
        if (!btn) return;
        const action = btn.dataset.launchAction as ScaleLadderLabAction | undefined;
        if (!action || !VALID_LAUNCH_ACTIONS.has(action)) return;
        uisfx.play('select');
        this.close({ silent: true });
        if (typeof this.opts?.onLaunchLab === 'function') {
          this.opts.onLaunchLab(action);
        }
      },
      listenerOpts,
    );
  }

  private setDisplayMode(mode: UiMode): void {
    if (this.destroyed) return;
    this.displayMode = mode === 'explorer' ? 'explorer' : 'research';
    this.syncModeButtons();
    this.renderActiveRungDetail();
  }

  private syncModeButtons(): void {
    for (const [mode, btn] of this.modeButtons) {
      const active = mode === this.displayMode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    }
  }

  private selectRung(rung: CosmicScaleRung): void {
    if (this.destroyed || !rung || !Number.isFinite(rung.log10Pc)) return;
    const clamped = clampLogPc(rung.log10Pc);
    this.currentLogPc = clamped;
    this.targetLogPc = clamped;
    if (this.scrubberInput) {
      this.scrubberInput.value = String(clamped);
    }
    this.syncScrubberAndReadout();
    this.renderActiveRungDetail();
    this.drawViewport();
  }

  private syncScrubberAndReadout(): void {
    if (this.destroyed) return;
    const logPc = clampLogPc(this.currentLogPc);
    this.currentLogPc = logPc;
    this.targetLogPc = clampLogPc(this.targetLogPc, logPc);
    const units = logPcToUnits(logPc);
    const { pc, km, au, kpc, mpc, gpc, ly, dominantUnit } = units;
    const lightTime = units.lightTravelLabel;
    const active = findNearestRung(this.targetLogPc);
    const activeIdx = Math.max(0, COSMIC_RUNGS.indexOf(active));
    const isLight = store.get().theme === 'light';

    if (this.scrubberInput) {
      this.scrubberInput.value = logPc.toFixed(2);
      this.scrubberInput.setAttribute('aria-valuenow', logPc.toFixed(2));
      this.scrubberInput.setAttribute(
        'aria-valuetext',
        `${units.dominantSpanLabel}, ${active.shortLabel}, light travel ${lightTime}`,
      );
    }
    if (this.prevRungBtn) {
      this.prevRungBtn.setAttribute('aria-disabled', String(activeIdx <= 0));
    }
    if (this.nextRungBtn) {
      this.nextRungBtn.setAttribute('aria-disabled', String(activeIdx >= COSMIC_RUNGS.length - 1));
    }
    if (this.readoutPrimaryEl) {
      this.readoutPrimaryEl.textContent = units.dominantSpanLabel;
    }
    if (this.readoutSecondaryEl) {
      this.readoutSecondaryEl.innerHTML = `10<sup>${escapeHtml(logPc.toFixed(1))}</sup> pc, Light travel: ${escapeHtml(lightTime)}`;
    }
    if (this.canvas) {
      this.canvas.setAttribute(
        'aria-label',
        `Animated nested cosmic scale schematic: ${active.title} (${units.dominantSpanLabel})`,
      );
    }

    const rungTabs: HTMLButtonElement[] = [];
    for (const rung of COSMIC_RUNGS) {
      const btn = this.rungButtons.get(rung.id);
      if (!btn) continue;
      btn.style.setProperty('--rung-accent', isLight ? rung.accentLight : rung.accentDark);
      rungTabs.push(btn);
    }
    syncRovingTablistState(rungTabs, (btn) => btn.dataset.rungId === active.id);

    const cells: Array<{ key: string; label: string; value: string; highlight?: boolean }> = [
      { key: 'km', label: 'Kilometers', value: `${formatSciValue(km)} km`, highlight: dominantUnit === 'km' },
      { key: 'au', label: 'Astron. Units', value: `${formatSciValue(au)} AU`, highlight: dominantUnit === 'au' },
      { key: 'pc', label: 'Parsecs', value: `${formatSciValue(pc)} pc`, highlight: dominantUnit === 'pc' },
      { key: 'kpc', label: 'Kiloparsecs', value: `${formatSciValue(kpc)} kpc`, highlight: dominantUnit === 'kpc' },
      { key: 'mpc', label: 'Megaparsecs', value: `${formatSciValue(mpc)} Mpc`, highlight: dominantUnit === 'mpc' },
      { key: 'gpc', label: 'Gigaparsecs', value: `${formatSciValue(gpc)} Gpc`, highlight: dominantUnit === 'gpc' },
      { key: 'ly', label: 'Light-Years', value: `${formatSciValue(ly)} ly` },
      { key: 'ct', label: 'Light Travel', value: lightTime, highlight: true },
    ];

    if (this.unitGridEl) {
      this.unitGridEl.innerHTML = cells
        .map(
          (c) => `
            <div class="sl-unit-cell${c.highlight ? ' sl-unit-highlight' : ''}">
              <div class="sl-unit-label">${escapeHtml(c.label)}</div>
              <div class="sl-unit-val mono">${escapeHtml(c.value)}</div>
            </div>
          `,
        )
        .join('');
    }
  }

  private renderActiveRungDetail(): void {
    if (this.destroyed || !this.detailColEl) return;
    const rung = findNearestRung(this.targetLogPc);
    const isLight = store.get().theme === 'light';
    const hasJumpScale = typeof this.opts?.onJumpScale === 'function';
    const detailKey = `${rung.id}|${this.displayMode}|${isLight ? 'light' : 'dark'}|${hasJumpScale}`;
    if (detailKey === this.lastDetailKey) return;
    this.lastDetailKey = detailKey;
    const accent = isLight ? rung.accentLight : rung.accentDark;
    const isExplorer = this.displayMode === 'explorer';

    const scaleDisplayHtml = escapeHtml(rung.scaleRangeLabel)
      .replace(/10\^(-?\d+)/g, '10<sup>$1</sup>')
      .replace(/-/g, '−');

    const metricsHtml = rung.regimeMetrics
      .map(
        (m) => `
          <div class="sl-metric-box">
            <div class="sl-metric-label">${escapeHtml(m.label)}</div>
            <div class="sl-metric-value mono">${escapeHtml(m.value)}</div>
          </div>
        `,
      )
      .join('');

    const equationsHtml = rung.equationsHtml
      .map(
        (eq) => `
          <div class="sl-eq-card">
            <div class="sl-eq-name">${escapeHtml(eq.name)}</div>
            <div class="sl-eq-formula">${eq.formula}</div>
          </div>
        `,
      )
      .join('');

    const suiteChips = rung.suites
      .map((s) => `<span class="sl-chip mono">${escapeHtml(s)}</span>`)
      .join('');

    const telescopeChips = rung.telescopes
      .map((t) => `<span class="sl-chip">${escapeHtml(t)}</span>`)
      .join('');

    const workbenchScale = this.opts.onJumpScale ? RUNG_TO_WORKBENCH_SCALE[rung.id] : undefined;
    const jumpScaleHtml = workbenchScale
      ? `
          <button
            type="button"
            class="sl-launch-btn"
            data-jump-scale="${workbenchScale}"
            data-cursor="pointer"
          >
            <span>Switch 3D Viewport to ${workbenchScale}</span>
            <span class="sl-launch-badge mono">${workbenchScale}</span>
            <span aria-hidden="true">→</span>
          </button>
        `
      : '';

    const launchButtonsHtml =
      rung.launches
      .map(
        (btn) => `
          <button
            type="button"
            class="sl-launch-btn${btn.primary ? ' is-primary' : ''}"
            data-launch-action="${escapeHtml(btn.action)}"
            data-cursor="pointer"
          >
            <span>${escapeHtml(btn.label)}</span>
            ${btn.badge ? `<span class="sl-launch-badge mono">${escapeHtml(btn.badge)}</span>` : ''}
            <span aria-hidden="true">→</span>
          </button>
        `,
      )
      .join('') + jumpScaleHtml;

    this.detailColEl.setAttribute('aria-labelledby', `sl-tab-${rung.id}`);
    this.detailColEl.style.setProperty('--rung-accent', accent);
    this.detailColEl.innerHTML = `
      <div class="sl-detail-top">
        <div>
          <div class="sl-rung-badge mono">Rung 0${rung.index} of 08, ${isExplorer ? 'Explorer View' : 'Research View'}</div>
          <h3 class="sl-rung-title">${escapeHtml(rung.title)}</h3>
        </div>
        <div class="sl-scale-pill mono">${scaleDisplayHtml}</div>
      </div>

      <p class="sl-summary-text">${escapeHtml(isExplorer ? rung.explorerSummary : rung.researchSummary)}</p>

      ${
        isExplorer
          ? `<div class="sl-analogy-box"><strong>Scale Sense:</strong> ${escapeHtml(rung.explorerAnalogy)}</div>`
          : `
            <div class="sl-metrics-row">${metricsHtml}</div>
            <div>
              <div class="sl-kicker">Dominant Physics Equations</div>
              <div class="sl-eq-grid">${equationsHtml}</div>
            </div>
          `
      }

      <div class="sl-chips-grid">
        <div class="sl-chip-group">
          <div class="sl-kicker">Supported Simulation Suites</div>
          <div class="sl-chips">${suiteChips}</div>
        </div>
        <div class="sl-chip-group">
          <div class="sl-kicker">Telescopes &amp; Surveys</div>
          <div class="sl-chips">${telescopeChips}</div>
        </div>
      </div>

      <div class="sl-launch-section">
        <div class="sl-kicker">1-Click Science Lab Launch</div>
        <div class="sl-launch-row">${launchButtonsHtml}</div>
      </div>
    `;
  }

  private startAnimationLoop(): void {
    this.stopAnimationLoop();
    if (this.destroyed || !this.openFlag) return;
    if (prefersReducedMotion() || typeof requestAnimationFrame !== 'function') {
      this.currentLogPc = clampLogPc(this.targetLogPc);
      this.syncScrubberAndReadout();
      this.drawViewport();
      return;
    }
    const tick = () => {
      if (this.destroyed || !this.openFlag) {
        this.rafId = null;
        return;
      }
      if (prefersReducedMotion()) {
        this.rafId = null;
        this.currentLogPc = clampLogPc(this.targetLogPc);
        this.syncScrubberAndReadout();
        this.drawViewport();
        return;
      }
      const phase = Number.isFinite(this.animPhase) ? this.animPhase : 0;
      this.animPhase = (phase + 0.018) % (Math.PI * 200);
      const target = clampLogPc(this.targetLogPc);
      const current = clampLogPc(this.currentLogPc, target);
      const diff = target - current;
      if (Math.abs(diff) > 0.004) {
        this.currentLogPc = clampLogPc(current + diff * 0.16, target);
        this.syncScrubberAndReadout();
      } else if (diff !== 0) {
        this.currentLogPc = target;
        this.syncScrubberAndReadout();
      }
      this.drawViewport();
      this.rafId = requestAnimationFrame(tick);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stopAnimationLoop(): void {
    if (this.rafId !== null) {
      if (typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(this.rafId);
      }
      this.rafId = null;
    }
  }

  private drawViewport(): void {
    if (this.destroyed || !this.canvas || typeof this.canvas.getBoundingClientRect !== 'function') return;
    const rect = this.canvas.getBoundingClientRect();
    const rawW = Number.isFinite(rect?.width) && rect.width > 0 ? rect.width : this.canvas.clientWidth || 480;
    const rawH = Number.isFinite(rect?.height) && rect.height > 0 ? rect.height : this.canvas.clientHeight || 292;
    const w = Math.max(300, Math.floor(rawW));
    const h = Math.max(220, Math.floor(rawH));
    const rawDpr = typeof window !== 'undefined' ? window.devicePixelRatio : 1;
    const dpr = Number.isFinite(rawDpr) && rawDpr > 0 ? Math.min(2, rawDpr) : 1;
    if (this.canvas.width !== Math.round(w * dpr) || this.canvas.height !== Math.round(h * dpr)) {
      this.canvas.width = Math.round(w * dpr);
      this.canvas.height = Math.round(h * dpr);
    }
    const ctx = this.canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const safeLogPc = clampLogPc(this.currentLogPc);
    this.currentLogPc = safeLogPc;
    const isLight = store.get().theme === 'light';
    const rung = findNearestRung(safeLogPc);
    const accent = isLight ? rung.accentLight : rung.accentDark;
    const cx = w * 0.5;
    const cy = h * 0.48;
    const maxR = Math.min(w * 0.44, h * 0.42);

    // Background radial field
    const bgGrad = ctx.createRadialGradient(cx, cy, 8, cx, cy, Math.max(w, h) * 0.72);
    if (isLight) {
      bgGrad.addColorStop(0, '#ffffff');
      bgGrad.addColorStop(0.55, '#eef3fa');
      bgGrad.addColorStop(1, '#dfe7f2');
    } else {
      bgGrad.addColorStop(0, '#131928');
      bgGrad.addColorStop(0.55, '#0b0e16');
      bgGrad.addColorStop(1, '#06080d');
    }
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, w, h);

    // Subtle polar crosshair grid
    ctx.save();
    ctx.strokeStyle = isLight ? 'rgba(15, 23, 42, 0.08)' : 'rgba(255, 255, 255, 0.07)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(cx - maxR * 1.15, cy);
    ctx.lineTo(cx + maxR * 1.15, cy);
    ctx.moveTo(cx, cy - maxR * 1.05);
    ctx.lineTo(cx, cy + maxR * 1.05);
    ctx.stroke();

    // Animated nested logarithmic decade rings (Powers-of-Ten zoom feel)
    const frac = ((this.currentLogPc % 1) + 1) % 1;
    const baseDecade = Math.floor(this.currentLogPc);
    ctx.font = `500 10px ${UI_MONO}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';

    for (let k = -2; k <= 3; k += 1) {
      const u = (k - frac + 2.2) / 4.2;
      if (u <= 0.06 || u >= 1.15) continue;
      const r = u * maxR;
      const alpha = clampAlpha(Math.sin(Math.min(1, u) * Math.PI) * (isLight ? 0.34 : 0.3));
      ctx.strokeStyle = isLight
        ? `rgba(15, 23, 42, ${alpha.toFixed(3)})`
        : `rgba(196, 208, 228, ${alpha.toFixed(3)})`;
      ctx.setLineDash(k % 2 === 0 ? [] : [4, 4]);
      ctx.beginPath();
      ctx.arc(cx, cy, r, 0, Math.PI * 2);
      ctx.stroke();

      const decadeExp = baseDecade + k;
      if (decadeExp >= -9 && decadeExp <= 9 && r > 28 && r < maxR * 0.98) {
        const textAlpha = clampAlpha(alpha * 2.1);
        ctx.fillStyle = isLight
          ? `rgba(51, 65, 85, ${textAlpha.toFixed(3)})`
          : `rgba(180, 194, 218, ${textAlpha.toFixed(3)})`;
        ctx.fillText(`10${toUnicodeSupInt(decadeExp)} pc`, cx + r * 0.72 + 4, cy - r * 0.69);
      }
    }
    ctx.setLineDash([]);
    ctx.restore();

    // Regime-specific animated astrophysical illustration in the center
    this.drawRegimeIllustration(ctx, rung.id, cx, cy, maxR * 0.74, accent, isLight);

    // Top-left regime pill label on canvas
    ctx.save();
    ctx.font = `600 11px ${UI_SANS}`;
    ctx.fillStyle = isLight ? '#0f172a' : '#f1f5f9';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(`0${rung.index}  ${rung.title}`, 14, 12);

    ctx.font = `500 10.5px ${UI_MONO}`;
    ctx.fillStyle = accent;
    drawMathText(
      ctx,
      `log_{10}(L / pc) = ${this.currentLogPc.toFixed(2)}`,
      14,
      28,
    );
    ctx.font = `500 10.5px ${UI_SANS}`;
    ctx.fillStyle = isLight ? '#334155' : '#cbd5e1';
    ctx.fillText('Schematic, not data', 14, 46);

    // Bottom physical scale bar
    const barW = Math.min(168, w * 0.34);
    const barX = 14;
    const barY = h - 20;
    ctx.strokeStyle = isLight ? '#334155' : '#cbd5e1';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(barX, barY - 4);
    ctx.lineTo(barX, barY);
    ctx.lineTo(barX + barW, barY);
    ctx.lineTo(barX + barW, barY - 4);
    ctx.stroke();

    const pc = Math.pow(10, this.currentLogPc);
    ctx.font = `600 10.5px ${UI_MONO}`;
    ctx.fillStyle = isLight ? '#1e293b' : '#e2e8f0';
    ctx.textBaseline = 'bottom';
    ctx.fillText(formatDominantPhysicalSpan(pc), barX, barY - 6);

    ctx.textAlign = 'right';
    ctx.fillStyle = isLight ? '#475569' : '#94a3b8';
    ctx.fillText(`c t = ${formatLightTravelTime(pc)}`, w - 14, barY - 2);
    ctx.restore();
  }

  private drawRegimeIllustration(
    ctx: CanvasRenderingContext2D,
    rungId: string,
    cx: number,
    cy: number,
    rad: number,
    accent: string,
    isLight: boolean,
  ): void {
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(rad) || rad <= 0) return;
    ctx.save();
    const t = Number.isFinite(this.animPhase) ? this.animPhase : 0;

    if (rungId === 'exoplanets') {
      // Glowing stellar limb + transiting exoplanet with atmospheric terminator halo
      const starR = rad * 0.92;
      const starGrad = ctx.createRadialGradient(cx - rad * 0.35, cy, 4, cx - rad * 0.35, cy, starR);
      starGrad.addColorStop(0, isLight ? 'rgba(245, 158, 11, 0.34)' : 'rgba(253, 224, 71, 0.42)');
      starGrad.addColorStop(0.6, isLight ? 'rgba(217, 119, 6, 0.14)' : 'rgba(245, 158, 11, 0.16)');
      starGrad.addColorStop(1, 'rgba(245, 158, 11, 0)');
      ctx.fillStyle = starGrad;
      ctx.beginPath();
      ctx.arc(cx - rad * 0.35, cy, starR, 0, Math.PI * 2);
      ctx.fill();

      const px = cx + Math.sin(t * 0.7) * rad * 0.22;
      const py = cy + Math.cos(t * 0.7) * rad * 0.05;
      const pR = rad * 0.34;
      const atmoGrad = ctx.createRadialGradient(px, py, pR * 0.85, px, py, pR * 1.48);
      atmoGrad.addColorStop(0, accent);
      atmoGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = atmoGrad;
      ctx.beginPath();
      ctx.arc(px, py, pR * 1.48, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = isLight ? '#1e293b' : '#090c14';
      ctx.beginPath();
      ctx.arc(px, py, pR, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.stroke();
    } else if (rungId === 'protodisks') {
      // Inclined ALMA concentric dust rings + snowline + orbiting protoplanet in carved gap
      ctx.translate(cx, cy);
      ctx.rotate(-0.26);
      const rings = [0.94, 0.76, 0.56, 0.36];
      rings.forEach((f, idx) => {
        ctx.beginPath();
        ctx.ellipse(0, 0, rad * f, rad * f * 0.48, 0, 0, Math.PI * 2);
        ctx.strokeStyle =
          idx === 1
            ? isLight
              ? 'rgba(3, 105, 161, 0.75)'
              : 'rgba(56, 189, 248, 0.8)'
            : accent;
        ctx.lineWidth = idx === 1 ? 1.5 : 4.2 - idx * 0.6;
        ctx.globalAlpha = idx === 1 ? 0.85 : 0.45 + idx * 0.12;
        if (idx === 1) ctx.setLineDash([4, 4]);
        else ctx.setLineDash([]);
        ctx.stroke();
      });
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
      // Central protostar
      ctx.fillStyle = isLight ? '#b45309' : '#fef08a';
      ctx.beginPath();
      ctx.arc(0, 0, 5.5, 0, Math.PI * 2);
      ctx.fill();
      // Orbiting protoplanet inside gap
      const ang = t * 1.1;
      ctx.fillStyle = isLight ? '#0369a1' : '#38bdf8';
      ctx.beginPath();
      ctx.arc(Math.cos(ang) * rad * 0.66, Math.sin(ang) * rad * 0.66 * 0.48, 4.2, 0, Math.PI * 2);
      ctx.fill();
    } else if (rungId === 'gmcs') {
      // Magnetized filamentary molecular cloud + glowing protostellar cores + twin jets
      for (let i = 0; i < 6; i += 1) {
        const a0 = (i / 6) * Math.PI * 2 + Math.sin(t * 0.3 + i) * 0.08;
        ctx.beginPath();
        ctx.moveTo(cx, cy);
        ctx.quadraticCurveTo(
          cx + Math.cos(a0 + 0.4) * rad * 0.55,
          cy + Math.sin(a0 + 0.4) * rad * 0.55,
          cx + Math.cos(a0) * rad * 0.95,
          cy + Math.sin(a0) * rad * 0.95,
        );
        ctx.strokeStyle = accent;
        ctx.globalAlpha = isLight ? 0.34 : 0.42;
        ctx.lineWidth = 3.2;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      // Bipolar protostellar jet
      ctx.strokeStyle = isLight ? '#0369a1' : '#38bdf8';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.moveTo(cx - rad * 0.55, cy - rad * 0.62);
      ctx.lineTo(cx + rad * 0.55, cy + rad * 0.62);
      ctx.stroke();
      // Protostellar cores
      const cores = [
        [0, 0, 5.5],
        [-0.36, 0.22, 3.4],
        [0.42, -0.18, 3.6],
        [0.14, 0.46, 3.0],
      ];
      for (const [ox, oy, cr] of cores) {
        ctx.fillStyle = isLight ? '#6d28d9' : '#f5d0fe';
        ctx.beginPath();
        ctx.arc(cx + ox * rad, cy + oy * rad, cr, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (rungId === 'ism') {
      // Spiral disk arms + expanding Sedov-Taylor supernova remnant shell
      ctx.translate(cx, cy);
      for (let arm = 0; arm < 2; arm += 1) {
        ctx.beginPath();
        for (let s = 0; s <= 55; s += 1) {
          const frac = s / 55;
          const theta = arm * Math.PI + frac * 3.8 + t * 0.25;
          const rr = frac * rad * 0.95;
          const x = Math.cos(theta) * rr;
          const y = Math.sin(theta) * rr * 0.68;
          if (s === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }
        ctx.strokeStyle = accent;
        ctx.globalAlpha = isLight ? 0.48 : 0.58;
        ctx.lineWidth = 3.2;
        ctx.stroke();
      }
      ctx.globalAlpha = 1;
      // Expanding supernova shell pulse
      const pulse = ((t * 0.45) % 1) * rad * 0.36 + 6;
      const sx = rad * 0.38;
      const sy = -rad * 0.14;
      ctx.strokeStyle = isLight ? '#d97706' : '#fde047';
      ctx.lineWidth = 2;
      ctx.globalAlpha = clampAlpha(1 - pulse / Math.max(1e-6, rad * 0.42));
      ctx.beginPath();
      ctx.arc(sx, sy, pulse, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      ctx.fillStyle = isLight ? '#be123c' : '#fda4af';
      ctx.beginPath();
      ctx.arc(sx, sy, 3.5, 0, Math.PI * 2);
      ctx.fill();
    } else if (rungId === 'smbh') {
      // Relativistic accretion disk + black hole shadow + twin jets + GW spiral ripples
      ctx.translate(cx, cy);
      for (let k = 1; k <= 3; k += 1) {
        const rr = ((t * 0.35 + k / 3) % 1) * rad;
        ctx.strokeStyle = isLight ? 'rgba(194, 65, 12, 0.25)' : 'rgba(251, 146, 60, 0.28)';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(0, 0, rr, 0, Math.PI * 2);
        ctx.stroke();
      }
      // Twin relativistic jets
      ctx.strokeStyle = isLight ? '#0369a1' : '#38bdf8';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(0, -rad * 0.92);
      ctx.lineTo(0, rad * 0.92);
      ctx.stroke();
      // Tilted glowing accretion disk
      ctx.strokeStyle = accent;
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.ellipse(0, 0, rad * 0.72, rad * 0.22, -0.18, 0, Math.PI * 2);
      ctx.stroke();
      // Event horizon + photon ring
      ctx.fillStyle = '#050609';
      ctx.beginPath();
      ctx.arc(0, 0, rad * 0.21, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = isLight ? '#ea580c' : '#fef08a';
      ctx.lineWidth = 2.2;
      ctx.stroke();
    } else if (rungId === 'cgm') {
      // Virial shell R_200c + multiphase clouds + central disk + piercing QSO sightline ray
      const haloGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, rad * 0.96);
      haloGrad.addColorStop(0, isLight ? 'rgba(154, 101, 8, 0.24)' : 'rgba(234, 179, 8, 0.28)');
      haloGrad.addColorStop(0.55, isLight ? 'rgba(3, 105, 161, 0.11)' : 'rgba(56, 189, 248, 0.14)');
      haloGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
      ctx.fillStyle = haloGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, rad * 0.96, 0, Math.PI * 2);
      ctx.fill();

      // Virial R200c dashed circle
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = accent;
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cx, cy, rad * 0.84, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      // Cool multiphase clouds orbiting halo
      for (let i = 0; i < 8; i += 1) {
        const ang = (i / 8) * Math.PI * 2 + t * 0.18;
        const rr = rad * (0.34 + (i % 3) * 0.18);
        ctx.fillStyle = i % 2 === 0 ? (isLight ? '#0369a1' : '#38bdf8') : accent;
        ctx.globalAlpha = 0.72;
        ctx.beginPath();
        ctx.arc(cx + Math.cos(ang) * rr, cy + Math.sin(ang) * rr, 3.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;

      // Central galaxy disk
      ctx.fillStyle = isLight ? '#9a6508' : '#fef08a';
      ctx.beginPath();
      ctx.ellipse(cx, cy, rad * 0.22, rad * 0.08, -0.35, 0, Math.PI * 2);
      ctx.fill();

      // Piercing QSO sightline ray
      const rayY = cy - rad * 0.34;
      ctx.strokeStyle = isLight ? '#be123c' : '#fb7185';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - rad * 1.08, rayY);
      ctx.lineTo(cx + rad * 1.08, rayY);
      ctx.stroke();
      ctx.fillStyle = isLight ? '#be123c' : '#fda4af';
      ctx.beginPath();
      ctx.arc(cx - rad * 1.05, rayY, 4, 0, Math.PI * 2);
      ctx.fill();
    } else if (rungId === 'icm') {
      // Diffuse X-ray cluster plasma + member galaxies + strong lensing Einstein arcs
      const icmGrad = ctx.createRadialGradient(cx, cy, 4, cx, cy, rad * 0.98);
      icmGrad.addColorStop(0, isLight ? 'rgba(15, 118, 110, 0.32)' : 'rgba(45, 212, 191, 0.36)');
      icmGrad.addColorStop(0.65, isLight ? 'rgba(15, 118, 110, 0.1)' : 'rgba(45, 212, 191, 0.12)');
      icmGrad.addColorStop(1, 'rgba(45, 212, 191, 0)');
      ctx.fillStyle = icmGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, rad * 0.98, 0, Math.PI * 2);
      ctx.fill();

      // Gravitational lensing arcs
      ctx.strokeStyle = isLight ? '#0369a1' : '#38bdf8';
      ctx.lineWidth = 2.8;
      ctx.lineCap = 'round';
      const arcOffsets = [0.2, 2.35, 4.2];
      arcOffsets.forEach((a, idx) => {
        ctx.beginPath();
        ctx.arc(cx, cy, rad * (0.58 + idx * 0.08), a + Math.sin(t * 0.4) * 0.06, a + 0.72);
        ctx.stroke();
      });

      // BCG + member galaxies
      const gals = [
        [0, 0, 7],
        [-0.32, -0.24, 3.8],
        [0.36, 0.18, 4.0],
        [-0.22, 0.36, 3.2],
        [0.28, -0.35, 3.4],
        [0.52, -0.06, 3.0],
      ];
      for (const [gx, gy, gr] of gals) {
        ctx.fillStyle = isLight ? '#9a6508' : '#fde68a';
        ctx.beginPath();
        ctx.ellipse(cx + gx * rad, cy + gy * rad, gr, gr * 0.65, gx, 0, Math.PI * 2);
        ctx.fill();
      }
    } else {
      // Cosmic web filaments + cluster nodes + 147 Mpc BAO acoustic ring
      const nodes: Array<[number, number]> = [
        [cx, cy],
        [cx - rad * 0.62, cy - rad * 0.44],
        [cx + rad * 0.58, cy - rad * 0.48],
        [cx + rad * 0.74, cy + rad * 0.24],
        [cx - rad * 0.12, cy + rad * 0.66],
        [cx - rad * 0.72, cy + rad * 0.32],
      ];
      const edges: Array<[number, number]> = [
        [0, 1],
        [0, 2],
        [0, 3],
        [0, 4],
        [0, 5],
        [1, 2],
        [2, 3],
        [3, 4],
        [4, 5],
        [5, 1],
      ];
      ctx.strokeStyle = accent;
      ctx.lineWidth = 2;
      ctx.globalAlpha = isLight ? 0.5 : 0.6;
      for (const [a, b] of edges) {
        ctx.beginPath();
        ctx.moveTo(nodes[a][0], nodes[a][1]);
        ctx.lineTo(nodes[b][0], nodes[b][1]);
        ctx.stroke();
      }
      ctx.globalAlpha = 1;

      // BAO 147 Mpc acoustic ring
      const baoR = rad * (0.64 + Math.sin(t * 0.8) * 0.03);
      ctx.setLineDash([6, 4]);
      ctx.strokeStyle = isLight ? '#9a6508' : '#eab308';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, baoR, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);

      for (let i = 0; i < nodes.length; i += 1) {
        ctx.fillStyle = i === 0 ? (isLight ? '#9a6508' : '#fef08a') : accent;
        ctx.beginPath();
        ctx.arc(nodes[i][0], nodes[i][1], i === 0 ? 5.5 : 3.8, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this._listenerAbort?.abort();
    this._listenerAbort = null;
    this._unbindRovingTablists();
    this.close({ silent: true });
    this._focusTrap?.destroy();
    this._focusTrap = null;
    this._unsubStore?.();
    this._unsubStore = null;
    this.openerEl = null;
    this.prevRungBtn = null;
    this.nextRungBtn = null;
    this.rungButtons.clear();
    this.modeButtons.clear();
    this.lastDetailKey = '';
    this.el.remove();
  }
}
