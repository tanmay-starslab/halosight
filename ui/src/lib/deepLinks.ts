/**
 * Pure URL deep-link parameter validation and formatting helpers for HaloSight.
 *
 * Covers the Wave 60C query contract (`?mode=&theme=&dataset=&layer=&palette=&lab=&preset=`)
 * shared across studio hydration and reproducible `.cgsproj.json` project bundles.
 */

import type { ColormapId, FieldId, ThemeMode, UiMode } from '../types';

export type DeepLinkExplorerLayerId =
  | 'density'
  | 'temperature'
  | 'starlight'
  | 'metals'
  | 'velocity'
  | 'magnetic';

export const VALID_DEEP_LINK_MODES: ReadonlySet<UiMode> = new Set(['explorer', 'research']);

export const VALID_DEEP_LINK_THEMES: ReadonlySet<ThemeMode> = new Set(['dark', 'light']);

export const VALID_DEEP_LINK_EXPLORER_LAYERS: ReadonlySet<DeepLinkExplorerLayerId> = new Set([
  'density',
  'temperature',
  'starlight',
  'metals',
  'velocity',
  'magnetic',
]);

export const VALID_DEEP_LINK_FIELD_LAYERS: ReadonlyArray<FieldId> = [
  'nH',
  'T',
  'Z',
  'Pth',
  'K',
  'EM',
  'tcool',
  'Mach',
  'HI',
  'MgII',
  'CIV',
  'OVI',
  'NeVIII',
  'OVII',
  'OVIII',
];

export const VALID_DEEP_LINK_PALETTES: ReadonlySet<ColormapId> = new Set([
  'inferno',
  'viridis',
  'plasma',
  'magma',
  'cividis',
  'tng_dusk',
  'ice',
  'coolwarm',
  'grayscale',
]);

const FIELD_BY_LOWER = new Map<string, FieldId>(
  VALID_DEEP_LINK_FIELD_LAYERS.map((field) => [field.toLowerCase(), field]),
);

const LAB_ALIAS_MAP: Readonly<Record<string, string>> = {
  'scale-ladder': 'scale-ladder',
  scaleladder: 'scale-ladder',
  'project-bundler': 'project-bundler',
  'project-bundle': 'project-bundler',
  projectbundle: 'project-bundler',
  projects: 'project-bundler',
  reionization: 'reionization',
  'cosmic-dawn': 'reionization',
  'exoplanet-spec': 'exoplanet-spec',
  exoplanet: 'exoplanet-spec',
  'lss-bao': 'lss-bao',
  lss: 'lss-bao',
  'neutron-star': 'neutron-star',
  neutronstar: 'neutron-star',
  tov: 'neutron-star',
  'stellar-evo': 'stellar-evo',
  stellarevo: 'stellar-evo',
  isochrone: 'stellar-evo',
  'starforge-gmc': 'starforge-gmc',
  starforge: 'starforge-gmc',
  'outflows-lab': 'outflows-lab',
  outflows: 'outflows-lab',
  'adaptive-lod': 'adaptive-lod',
  svo: 'adaptive-lod',
  'bayesian-lab': 'bayesian-lab',
  bayesian: 'bayesian-lab',
  'voigt-lab': 'voigt-lab',
  voigt: 'voigt-lab',
  'agn-smbh': 'agn-smbh',
  agn: 'agn-smbh',
  'gw-smbh': 'gw-smbh',
  gw: 'gw-smbh',
  'proto-disk': 'proto-disk',
  protodisk: 'proto-disk',
  transients: 'transients',
  'xrism-sz': 'xrism-sz',
  xrism: 'xrism-sz',
  'dust-polarization': 'dust-polarization',
  'dust-pol': 'dust-polarization',
  'mhd-topology': 'mhd-topology',
  mhd: 'mhd-topology',
  'frb-tomography': 'frb-tomography',
  frb: 'frb-tomography',
  'workflow-workbench': 'workflow-workbench',
  workflows: 'workflow-workbench',
  'disk-ism': 'disk-ism',
  'mock-sps': 'mock-sps',
  lensing: 'lensing',
  'lensing-phase-space': 'lensing',
  'igm-eor': 'igm-eor',
  'dm-halos': 'dm-halos',
  'dm-halo-lab': 'dm-halos',
  substructure: 'substructure',
  'substructure-lab': 'substructure',
  'cosmic-rays': 'cosmic-rays',
  'chem-evo': 'chem-evo',
  'ml-phase-space': 'ml-phase-space',
  'blind-finder': 'blind-finder',
  'lya-mcrt': 'lya-mcrt',
  'multisim-compare': 'multisim-compare',
  // Additional science labs
  'cmb-spectra': 'cmb-spectra',
  cmb: 'cmb-spectra',
  'jwst-nebular': 'jwst-nebular',
  'jwst-bpt': 'jwst-nebular',
  'xray-binary': 'xray-binary',
  bhxrb: 'xray-binary',
  'cosmo-evo': 'cosmo-evo',
  'cosmo-evolution': 'cosmo-evo',
  'galactic-dynamics': 'galactic-dynamics',
  'mw-orbits': 'galactic-dynamics',
  'spectrum-explainer': 'spectrum-explainer',
  explainer: 'spectrum-explainer',
  'morph-env': 'morph-env',
  morph: 'morph-env',
  'gaia-cmd': 'stellar-evo',
  // All Dual-Engine Toolkits (canonical IDs + deep-link aliases)
  prospector: 'prospector',
  'prospector-toolkit': 'prospector',
  cloudy: 'cloudy',
  'cloudy-toolkit': 'cloudy',
  'cloudy-studio': 'cloudy',
  'trident-yt': 'trident-yt',
  trident: 'trident-yt',
  tridentyt: 'trident-yt',
  'trident-yt-toolkit': 'trident-yt',
  'yt-workbench': 'yt-workbench',
  yt: 'yt-workbench',
  'yt-studio': 'yt-workbench',
  'yt-gui': 'yt-workbench',
  'yt-workbench-toolkit': 'yt-workbench',
  galfit: 'galfit',
  'galfit-toolkit': 'galfit',
  statmorph: 'galfit',
  vpfit: 'vpfit',
  'vpfit-toolkit': 'vpfit',
  voigtfit: 'voigtfit',
  'voigtfit-toolkit': 'voigtfit',
  'voigtfit-studio': 'voigtfit',
  ppxf: 'ppxf',
  'ppxf-toolkit': 'ppxf',
  radex: 'radex',
  'radex-toolkit': 'radex',
  despotic: 'radex',
  'eazy-sextractor': 'eazy-sextractor',
  eazy: 'eazy-sextractor',
  sextractor: 'eazy-sextractor',
  'eazy-sep': 'eazy-sextractor',
  'eazy-sextractor-toolkit': 'eazy-sextractor',
  eazysextractor: 'eazy-sextractor',
  pyneb: 'pyneb',
  'pyneb-toolkit': 'pyneb',
  cigale: 'cigale',
  'cigale-toolkit': 'cigale',
  pcigale: 'cigale',
  'enzo-grackle': 'enzo-grackle',
  'enzo-grackle-toolkit': 'enzo-grackle',
  enzo: 'enzo-grackle',
  grackle: 'enzo-grackle',
  ramses: 'ramses',
  'ramses-toolkit': 'ramses',
  pymses: 'ramses',
  'camb-class': 'camb-class',
  'camb-class-toolkit': 'camb-class',
  camb: 'camb-class',
  class: 'camb-class',
  classy: 'camb-class',
  lenstronomy: 'lenstronomy',
  'lenstronomy-toolkit': 'lenstronomy',
  xspec: 'xspec',
  'xspec-toolkit': 'xspec',
  sherpa: 'xspec',
  skirt: 'skirt',
  'skirt-toolkit': 'skirt',
  'skirt-radmc3d': 'skirt',
  'skirt-radmc3d-toolkit': 'skirt',
  radmc3d: 'skirt',
  'emcee-dynesty': 'emcee-dynesty',
  'emcee-dynesty-toolkit': 'emcee-dynesty',
  emcee: 'emcee-dynesty',
  dynesty: 'emcee-dynesty',
  'arepo-sublink': 'arepo-sublink',
  'arepo-sublink-toolkit': 'arepo-sublink',
  arepo: 'arepo-sublink',
  sublink: 'arepo-sublink',
  bagpipes: 'bagpipes',
  'bagpipes-toolkit': 'bagpipes',
  rockstar: 'rockstar',
  'rockstar-toolkit': 'rockstar',
  'rockstar-trees': 'rockstar',
  'consistent-trees': 'rockstar',
  'pynbody-tangos': 'pynbody-tangos',
  pynbody: 'pynbody-tangos',
  tangos: 'pynbody-tangos',
  'pynbody-toolkit': 'pynbody-tangos',
  'galpy-gala': 'galpy-gala',
  galpy: 'galpy-gala',
  gala: 'galpy-gala',
  'galpy-toolkit': 'galpy-gala',
  rbcodes: 'rbcodes',
  'rbcodes-toolkit': 'rbcodes',
  rb_spec: 'rbcodes',
  galax: 'galax',
  'galax-toolkit': 'galax',
  'galax-jax': 'galax',
  pyigm: 'pyigm',
  'pyigm-toolkit': 'pyigm',
  linetools: 'linetools',
  'linetools-toolkit': 'linetools',
  'pypeit-linetools': 'linetools',
  rascas: 'rascas',
  'rascas-toolkit': 'rascas',
  'rascas-colt': 'rascas',
  colt: 'rascas',
  smart: 'smart',
  'smart-toolkit': 'smart',
  'smart-sed': 'smart',
  'ch-var-smart': 'smart',
  galapy: 'galapy',
  'galapy-toolkit': 'galapy',
  'galapy-sed': 'galapy',
  thor: 'thor',
  'thor-toolkit': 'thor',
  'thor-mcrt': 'thor',
  colossus: 'colossus',
  'colossus-toolkit': 'colossus',
  'colossus-studio': 'colossus',
  halotools: 'halotools',
  halomod: 'halotools',
  'halotools-toolkit': 'halotools',
  halox: 'halox',
  'halox-toolkit': 'halox',
  'halox-jax': 'halox',
  powderday: 'powderday',
  'powderday-toolkit': 'powderday',
  'powderday-firefly': 'powderday',
  firefly: 'powderday',
  grizli: 'grizli',
  'grizli-toolkit': 'grizli',
  'grizli-grism': 'grizli',
  rebound: 'rebound',
  'rebound-toolkit': 'rebound',
  'rebound-studio': 'rebound',
  athena: 'athena',
  'athena-toolkit': 'athena',
  'athena-pluto': 'athena',
  pluto: 'athena',
  phoebe: 'phoebe',
  'phoebe-toolkit': 'phoebe',
  'gizmo-fire': 'gizmo-fire',
  'gizmo-fire-toolkit': 'gizmo-fire',
  mesa: 'mesa',
  'mesa-toolkit': 'mesa',
  'mesa-studio': 'mesa',
  msaexp: 'msaexp',
  'msaexp-toolkit': 'msaexp',
  'nirspec-msa': 'msaexp',
  nirspec: 'msaexp',
  swift: 'swift',
  swiftsimio: 'swift',
  'swift-simio': 'swift',
  'swift-toolkit': 'swift',
  pianistpy: 'pianistpy',
  'pianistpy-toolkit': 'pianistpy',
  'pianistpy-studio': 'pianistpy',
  pianist: 'pianistpy',
  dsps: 'dsps',
  'dsps-toolkit': 'dsps',
  'dsps-diffstar': 'dsps',
  diffstar: 'dsps',
  agama: 'agama',
  'agama-toolkit': 'agama',
  'agama-studio': 'agama',
  'upstream-rt': 'upstream-rt',
  'upstream-rt-workbench': 'upstream-rt',
};

const FORBIDDEN_DEEP_LINK_KEYS: ReadonlySet<string> = new Set([
  '__proto__',
  'constructor',
  'prototype',
]);

const MAX_DEEP_LINK_SEARCH_LEN = 16 * 1024;
const MAX_DEEP_LINK_DATASET_LEN = 256;
const MAX_DEEP_LINK_PRESET_LEN = 128;
const MAX_DEEP_LINK_CAM_LEN = 512;
const MAX_DEEP_LINK_PIVOT_LEN = 256;

const LAB_ALIAS_LOOKUP: ReadonlyMap<string, string> = new Map(Object.entries(LAB_ALIAS_MAP));

function isSafeDatasetToken(raw: string): boolean {
  return (
    raw.length > 0 &&
    raw.length <= MAX_DEEP_LINK_DATASET_LEN &&
    !FORBIDDEN_DEEP_LINK_KEYS.has(raw.toLowerCase()) &&
    /^[A-Za-z0-9._:/-]+$/.test(raw)
  );
}

function isSafePresetToken(raw: string): boolean {
  return (
    raw.length > 0 &&
    raw.length <= MAX_DEEP_LINK_PRESET_LEN &&
    !FORBIDDEN_DEEP_LINK_KEYS.has(raw.toLowerCase()) &&
    /^[A-Za-z0-9._-]+$/.test(raw)
  );
}

function parseStrictQueryNumber(raw: string | null): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 64 || /^0[xXbBoO]/.test(trimmed)) return null;
  const num = Number(trimmed);
  return Number.isFinite(num) ? num : null;
}

export interface ParsedDeepLinkParams {
  mode?: UiMode;
  theme?: ThemeMode;
  dataset?: string;
  layer?: DeepLinkExplorerLayerId | FieldId;
  palette?: ColormapId;
  lab?: string;
  preset?: string;
  cam?: string;
  pv?: string;
  proj?: 'persp' | 'ortho';
  fov?: number;
  oz?: number;
  ot?: number;
}

export function normalizeDeepLinkCam(rawCam: string | null | undefined): string | null {
  if (typeof rawCam !== 'string' || rawCam.length > MAX_DEEP_LINK_CAM_LEN) return null;
  const parts = rawCam.split(',').map((x) => x.trim());
  if (parts.length !== 6 || parts.some((x) => x === '')) return null;
  const nums = parts.map(Number);
  if (!nums.every(Number.isFinite)) return null;
  const uLen = Math.hypot(nums[3], nums[4], nums[5]);
  if (!Number.isFinite(uLen) || uLen < 1e-6) return null;
  const r2 = (x: number) => {
    const v = Math.round(x * 100) / 100;
    return Object.is(v, -0) ? 0 : v;
  };
  const normalized = [
    ...nums.slice(0, 3).map(r2),
    ...nums.slice(3, 6).map((x) => r2(x / uLen)),
  ];
  if (!normalized.every(Number.isFinite)) return null;
  return normalized.join(',');
}

export function normalizeDeepLinkPivot(rawPv: string | null | undefined): string | null {
  if (typeof rawPv !== 'string' || rawPv.length > MAX_DEEP_LINK_PIVOT_LEN) return null;
  const parts = rawPv.split(',').map((x) => x.trim());
  if (parts.length !== 3 || parts.some((x) => x === '')) return null;
  const nums = parts.map(Number);
  if (!nums.every(Number.isFinite)) return null;
  const r1 = (x: number) => {
    const v = Math.round(x * 10) / 10;
    return Object.is(v, -0) ? 0 : v;
  };
  const normalized = nums.map(r1);
  if (!normalized.every(Number.isFinite)) return null;
  return normalized.join(',');
}

/** Normalize a lab deep-link identifier (or alias) to its canonical slug, or null if unsupported. */
export function normalizeDeepLinkLabId(rawLab: string | null | undefined): string | null {
  if (typeof rawLab !== 'string') return null;
  const key = rawLab.trim().toLowerCase();
  if (!key || FORBIDDEN_DEEP_LINK_KEYS.has(key)) return null;
  return LAB_ALIAS_LOOKUP.get(key) ?? null;
}

/** Validate a `?layer=` / `?field=` parameter against Explorer layers and Research physical fields. */
export function normalizeDeepLinkLayer(
  rawLayer: string | null | undefined,
): DeepLinkExplorerLayerId | FieldId | null {
  if (typeof rawLayer !== 'string') return null;
  const clean = rawLayer.trim();
  if (!clean) return null;
  const lower = clean.toLowerCase();
  if (VALID_DEEP_LINK_EXPLORER_LAYERS.has(lower as DeepLinkExplorerLayerId)) {
    return lower as DeepLinkExplorerLayerId;
  }
  return FIELD_BY_LOWER.get(lower) ?? null;
}

/**
 * Parse and validate deep-link URL query parameters (`?mode=&theme=&dataset=&layer=&palette=&lab=&preset=`).
 * Unknown or malformed enum values are omitted cleanly rather than throwing.
 */
export function parseDeepLinkParams(search: string): ParsedDeepLinkParams {
  if (typeof search !== 'string') return {};
  const cleaned = search.trim().replace(/^\?+/, '').split('#', 1)[0];
  if (!cleaned || cleaned.length > MAX_DEEP_LINK_SEARCH_LEN) return {};

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(cleaned);
  } catch {
    return {};
  }
  const out: ParsedDeepLinkParams = {};

  const rawMode = (params.get('mode') ?? params.get('uiMode') ?? '').trim().toLowerCase();
  if (VALID_DEEP_LINK_MODES.has(rawMode as UiMode)) {
    out.mode = rawMode as UiMode;
  }

  const rawTheme = (params.get('theme') ?? '').trim().toLowerCase();
  if (VALID_DEEP_LINK_THEMES.has(rawTheme as ThemeMode)) {
    out.theme = rawTheme as ThemeMode;
  }

  const rawDataset = (
    params.get('dataset') ??
    params.get('obj') ??
    params.get('object') ??
    params.get('objectId') ??
    ''
  ).trim();
  if (isSafeDatasetToken(rawDataset)) {
    out.dataset = rawDataset;
  }

  const layer = normalizeDeepLinkLayer(params.get('layer') ?? params.get('field'));
  if (layer) {
    out.layer = layer;
  }

  const rawPalette = (params.get('palette') ?? params.get('colormap') ?? '').trim().toLowerCase();
  if (VALID_DEEP_LINK_PALETTES.has(rawPalette as ColormapId)) {
    out.palette = rawPalette as ColormapId;
  }

  const lab = normalizeDeepLinkLabId(params.get('lab'));
  if (lab) {
    out.lab = lab;
    const rawPreset = (params.get('preset') ?? '').trim();
    if (isSafePresetToken(rawPreset)) {
      out.preset = rawPreset;
    }
  }

  const cam = normalizeDeepLinkCam(params.get('cam'));
  if (cam) {
    out.cam = cam;
  }
  const pv = normalizeDeepLinkPivot(params.get('pv'));
  if (pv) {
    out.pv = pv;
  }
  const rawProj = (params.get('proj') ?? '').trim().toLowerCase();
  if (rawProj === 'ortho' || rawProj === 'orthographic') {
    out.proj = 'ortho';
  } else if (rawProj === 'persp' || rawProj === 'perspective') {
    out.proj = 'persp';
  }
  const fov = parseStrictQueryNumber(params.get('fov'));
  if (fov !== null && fov >= 15 && fov <= 90) {
    out.fov = Math.round(fov);
  }
  const oz = parseStrictQueryNumber(params.get('oz'));
  if (oz !== null && oz >= 0.05 && oz <= 200) {
    out.oz = Number(oz.toFixed(4));
  }
  const ot = parseStrictQueryNumber(params.get('ot'));
  if (ot !== null && ot > 0 && ot <= 1e7) {
    const roundedOt = Number(ot.toFixed(4));
    if (roundedOt > 0) {
      out.ot = roundedOt;
    }
  }

  return out;
}

/**
 * Format validated deep-link parameters into a canonical `?mode=...` query string.
 */
export function formatDeepLinkQuery(input: ParsedDeepLinkParams): string {
  if (!input || typeof input !== 'object') return '';
  const sp = new URLSearchParams();
  if (typeof input.mode === 'string' && VALID_DEEP_LINK_MODES.has(input.mode)) {
    sp.set('mode', input.mode);
  }
  if (typeof input.theme === 'string' && VALID_DEEP_LINK_THEMES.has(input.theme)) {
    sp.set('theme', input.theme);
  }
  const layer = normalizeDeepLinkLayer(input.layer);
  if (layer) {
    sp.set('layer', layer);
  }
  if (typeof input.palette === 'string' && VALID_DEEP_LINK_PALETTES.has(input.palette)) {
    sp.set('palette', input.palette);
  }
  if (typeof input.dataset === 'string') {
    const cleanDataset = input.dataset.trim();
    if (isSafeDatasetToken(cleanDataset)) {
      sp.set('dataset', cleanDataset);
    }
  }
  const lab = normalizeDeepLinkLabId(input.lab);
  if (lab) {
    sp.set('lab', lab);
    if (typeof input.preset === 'string') {
      const cleanPreset = input.preset.trim();
      if (isSafePresetToken(cleanPreset)) {
        sp.set('preset', cleanPreset);
      }
    }
  }
  const cam = normalizeDeepLinkCam(input.cam);
  if (cam) {
    sp.set('cam', cam);
  }
  const pv = normalizeDeepLinkPivot(input.pv);
  if (pv) {
    sp.set('pv', pv);
  }
  if (input.proj === 'ortho' || input.proj === 'persp') {
    sp.set('proj', input.proj);
  }
  if (typeof input.fov === 'number' && Number.isFinite(input.fov) && input.fov >= 15 && input.fov <= 90) {
    sp.set('fov', String(Math.round(input.fov)));
  }
  if (typeof input.oz === 'number' && Number.isFinite(input.oz) && input.oz >= 0.05 && input.oz <= 200) {
    sp.set('oz', String(Number(input.oz.toFixed(4))));
  }
  if (typeof input.ot === 'number' && Number.isFinite(input.ot) && input.ot > 0 && input.ot <= 1e7) {
    const roundedOt = Number(input.ot.toFixed(4));
    if (roundedOt > 0) {
      sp.set('ot', String(roundedOt));
    }
  }
  const serialized = sp.toString();
  return serialized ? `?${serialized}` : '';
}
