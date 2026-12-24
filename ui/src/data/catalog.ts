import { cssGradient } from '../engine/colormaps';
import { NELSON16, PRESET_LABELS, THOR } from '../engine/tf';
import type {
  ColormapId,
  CosmicObject,
  DustLawId,
  EmissionLineId,
  EmissionLineSpec,
  FieldMeta,
  IonTransition,
  ObjectProvenance,
  ScaleId,
  ScaleMeta,
  TransferPresetId,
} from '../types';

export const APP_VERSION = '0.9.4';

export const EMISSION_LINES_12: EmissionLineSpec[] = [
  { id: 'Ha_6563', label: 'Hα 6563 Å', short: 'Hα', wave_a: 6562.81, band: 'Optical', sb_min: -21.5, sb_max: -14.5, colormap: 'inferno' },
  { id: 'Lya_1216', label: 'Lyα 1216 Å', short: 'Lyα', wave_a: 1215.67, band: 'FUV', sb_min: -21.0, sb_max: -14.0, colormap: 'plasma' },
  { id: 'OII_3727', label: '[O II] 3727/29 Å', short: '[O II]', wave_a: 3727.42, band: 'Optical', sb_min: -22.0, sb_max: -15.0, colormap: 'viridis' },
  { id: 'OIII_5007', label: '[O III] 5007 Å', short: '[O III]', wave_a: 5006.84, band: 'Optical', sb_min: -22.0, sb_max: -15.0, colormap: 'cividis' },
  { id: 'NII_6583', label: '[N II] 6583 Å', short: '[N II]', wave_a: 6583.45, band: 'Optical', sb_min: -22.5, sb_max: -15.5, colormap: 'inferno' },
  { id: 'MgII_2798', label: 'Mg II 2796/03 Å', short: 'Mg II', wave_a: 2798.0, band: 'NUV', sb_min: -22.5, sb_max: -15.5, colormap: 'cividis' },
  { id: 'CIII_977', label: 'C III 977 Å', short: 'C III', wave_a: 977.02, band: 'FUV', sb_min: -22.5, sb_max: -16.0, colormap: 'plasma' },
  { id: 'CIV_1548', label: 'C IV 1548/51 Å', short: 'C IV', wave_a: 1549.06, band: 'FUV', sb_min: -23.0, sb_max: -16.5, colormap: 'plasma' },
  { id: 'OVI_1032', label: 'O VI 1032/38 Å', short: 'O VI', wave_a: 1033.82, band: 'FUV', sb_min: -23.0, sb_max: -16.5, colormap: 'inferno' },
  { id: 'OVII_21.6', label: 'O VII 21.6 Å', short: 'O VII', wave_a: 21.602, band: 'X-ray', sb_min: -24.0, sb_max: -17.5, colormap: 'magma' },
  { id: 'OVIII_18.97', label: 'O VIII 18.97 Å', short: 'O VIII', wave_a: 18.971, band: 'X-ray', sb_min: -24.0, sb_max: -17.0, colormap: 'cividis' },
  { id: 'FeXXV_1.85', label: 'Fe XXV 1.85 Å', short: 'Fe XXV', wave_a: 1.8504, band: 'X-ray', sb_min: -24.5, sb_max: -16.5, colormap: 'inferno' },
];

export const EMISSION_LINE_MAP: Record<EmissionLineId, EmissionLineSpec> = Object.fromEntries(
  EMISSION_LINES_12.map((l) => [l.id, l]),
) as Record<EmissionLineId, EmissionLineSpec>;

export const TRANSFER_PRESETS: Record<
  TransferPresetId,
  { label: string; densityGain: number; floor: number; gamma: number; shade: number; gmax: number; forceField?: 'T' }
> = {
  ramp: { label: PRESET_LABELS.ramp, densityGain: 1.55, floor: 0.04, gamma: 1.0, shade: 0.0, gmax: 0.5 },
  thor: { label: PRESET_LABELS.thor, densityGain: 2.1, floor: 0.0, gamma: 1.0, shade: 0.25, gmax: 0.5, forceField: 'T' },
  nelson16: { label: PRESET_LABELS.nelson16, densityGain: 2.3, floor: 0.0, gamma: 1.0, shade: 0.35, gmax: 0.5, forceField: 'T' },
  iso: { label: PRESET_LABELS.iso, densityGain: 2.15, floor: 0.02, gamma: 1.0, shade: 0.6, gmax: 0.5 },
  clouds: { label: PRESET_LABELS.clouds, densityGain: 2.4, floor: 0.02, gamma: 1.0, shade: 0.6, gmax: 0.45 },
};

export interface DustLawSpec {
  id: DustLawId;
  label: string;
  shortLabel: string;
  vec: [number, number, number]; // Wavelength-dependent extinction A_i/A_V, A_r/A_V, A_g/A_V at SDSS (0.748, 0.617, 0.469) um
  scat: number;                  // Henyey-Greenstein forward scattering weight (0 for pure extinction or effective attenuation)
  source: string;                // Literature provenance for vec and scat
}

export const DUST_LAWS: DustLawSpec[] = [
  {
    id: 'skirt',
    label: 'SKIRT (THEMIS + HG)',
    shortLabel: 'SKIRT THEMIS',
    vec: [0.58, 0.78, 1.15],
    scat: 0.45,
    source: 'Jones et al. (2017) A&A 602, A46 / Camps & Baes (2020) A&C 31, 100381 (THEMIS diffuse-ISM 3-band WebGL effective approximation + HG scattering)',
  },
  {
    id: 'temet',
    label: 'Temet MW (Cardelli+89)',
    shortLabel: 'Temet MW',
    vec: [0.673, 0.887, 1.224],
    scat: 0.25,
    source: 'Cardelli, Clayton & Mathis (1989) ApJ 345, 245 (R_V = 3.1) via Schlegel, Finkbeiner & Davis (1998) ApJ 500, 525 Table 6 (A_{i,r,g}/E(B-V) = 2.086, 2.751, 3.793; A_lambda/A_V = A_lambda/3.1) + HG scattering',
  },
  {
    id: 'calzetti',
    label: 'Calzetti+00 starburst',
    shortLabel: 'Calzetti+00',
    vec: [0.694, 0.880, 1.176],
    scat: 0.0,
    source: 'Calzetti et al. (2000) ApJ 533, 682 Eq. (4) (R_V = 4.05) at SDSS i,r,g (0.748, 0.617, 0.469 um); effective attenuation curve (scattering already included, scat = 0)',
  },
  {
    id: 'cardelli',
    label: 'Milky Way (CCM89)',
    shortLabel: 'CCM89 MW',
    vec: [0.673, 0.887, 1.224],
    scat: 0.0,
    source: 'Cardelli, Clayton & Mathis (1989) ApJ 345, 245 (R_V = 3.1) via Schlegel, Finkbeiner & Davis (1998) ApJ 500, 525 Table 6 (A_{i,r,g}/E(B-V) = 2.086, 2.751, 3.793; A_lambda/A_V = A_lambda/3.1)',
  },
  {
    id: 'pei',
    label: 'FIRE Studio (Pei+92)',
    shortLabel: 'Pei+92',
    vec: [0.658, 0.863, 1.202],
    scat: 0.0,
    source: 'Pei (1992) ApJ 395, 130 Eq. (20) & Table 4 Milky Way (R_V = 3.08), xi(lambda)/xi(0.55 um) at SDSS i,r,g (0.748, 0.617, 0.469 um)',
  },
];

export const DUST_LAW_MAP: Record<DustLawId, DustLawSpec> = Object.fromEntries(
  DUST_LAWS.map((d) => [d.id, d]),
) as Record<DustLawId, DustLawSpec>;

export const COLORMAP_OPTIONS: Array<{ id: ColormapId; label: string; gradient: string }> = [
  { id: 'inferno', label: 'Inferno', gradient: cssGradient('inferno') },
  { id: 'viridis', label: 'Viridis', gradient: cssGradient('viridis') },
  { id: 'plasma', label: 'Plasma', gradient: cssGradient('plasma') },
  { id: 'magma', label: 'Magma', gradient: cssGradient('magma') },
  { id: 'cividis', label: 'Cividis', gradient: cssGradient('cividis') },
  { id: 'tng_dusk', label: 'TNG Dusk', gradient: cssGradient('tng_dusk') },
  { id: 'ice', label: 'Ice', gradient: cssGradient('ice') },
  { id: 'coolwarm', label: 'Coolwarm', gradient: cssGradient('coolwarm') },
  { id: 'grayscale', label: 'Grayscale', gradient: cssGradient('grayscale') },
];

export const COLORMAP_GRADIENTS: Record<ColormapId, string> = Object.fromEntries(
  COLORMAP_OPTIONS.map((c) => [c.id, c.gradient]),
) as Record<ColormapId, string>;

export const COLORMAP_INDEX: Record<ColormapId, number> = {
  inferno: 0,
  viridis: 1,
  plasma: 2,
  magma: 3,
  cividis: 4,
  tng_dusk: 5,
  ice: 6,
  coolwarm: 7,
  grayscale: 8,
};

export const SCALES: Record<ScaleId, ScaleMeta> = {
  ISM: {
    id: 'ISM',
    name: 'Interstellar Medium',
    rangeLabel: '0.009 pc – 40 kpc',
    statsLabel: '38 volumes',
    pluralNoun: 'volumes',
    singularNoun: 'volume',
    unit: 'pc',
    defaultBoxSize: 250,
    defaultImpactMax: 120,
    accentHex: '#d9a441',
  },
  CGM: {
    id: 'CGM',
    name: 'Circumgalactic Medium',
    rangeLabel: '12 pc – 400 kpc',
    statsLabel: '519 galaxies, 17 suites',
    pluralNoun: 'galaxies',
    singularNoun: 'galaxy',
    unit: 'kpc',
    defaultBoxSize: 320,
    defaultImpactMax: 150,
    accentHex: '#d9a441',
  },
  ICM: {
    id: 'ICM',
    name: 'Intracluster Medium',
    rangeLabel: '15 kpc – 4 Mpc',
    statsLabel: '382 clusters',
    pluralNoun: 'clusters',
    singularNoun: 'cluster',
    unit: 'Mpc',
    defaultBoxSize: 3.2,
    defaultImpactMax: 1.5,
    accentHex: '#d9a441',
  },
  IGM: {
    id: 'IGM',
    name: 'Intergalactic Medium',
    rangeLabel: '25 kpc – 303 Mpc',
    statsLabel: '6 whole-box volumes',
    pluralNoun: 'volumes',
    singularNoun: 'volume',
    unit: 'Mpc',
    defaultBoxSize: 100,
    defaultImpactMax: 45,
    accentHex: '#d9a441',
  },
};

export const SCALE_ORDER: ScaleId[] = ['ISM', 'CGM', 'ICM', 'IGM'];

export const FIELDS: FieldMeta[] = [
  // Base
  { id: 'nH', label: 'Hydrogen Density (nH)', shortLabel: 'nH', group: 'Base', unit: 'cm⁻³', logMin: -6.0, logMax: 0.5, colormap: 'viridis' },
  { id: 'T', label: 'Gas Temperature (T)', shortLabel: 'T', group: 'Base', unit: 'K', logMin: 3.5, logMax: 8.2, colormap: 'inferno' },
  { id: 'Z', label: 'Metallicity (Z)', shortLabel: 'Z', group: 'Base', unit: 'Z☉', logMin: -3.0, logMax: 0.5, colormap: 'plasma' },
  // TEMET Thermodynamics
  { id: 'Pth', label: 'Thermal Pressure (Pth)', shortLabel: 'Pth Pressure', group: 'TEMET Thermodynamics', unit: 'K cm⁻³', logMin: 0.5, logMax: 5.5, colormap: 'inferno' },
  { id: 'K', label: 'Entropy (K)', shortLabel: 'K Entropy', group: 'TEMET Thermodynamics', unit: 'keV cm²', logMin: 0.2, logMax: 3.4, colormap: 'cividis' },
  { id: 'EM', label: 'X-Ray Emission Measure', shortLabel: 'EM X-Ray', group: 'TEMET Thermodynamics', unit: 'cm⁻⁶ pc', logMin: -6.5, logMax: -1.0, colormap: 'magma' },
  { id: 'tcool', label: 'Cooling Time (tcool)', shortLabel: 'tcool', group: 'TEMET Thermodynamics', unit: 'Gyr', logMin: -2.0, logMax: 2.0, colormap: 'viridis' },
  { id: 'Mach', label: 'Shock Mach Number', shortLabel: 'Mach', group: 'TEMET Thermodynamics', unit: 'M', logMin: 0.0, logMax: 1.4, colormap: 'plasma' },
  // Ions
  { id: 'HI', label: 'Neutral Hydrogen (HI)', shortLabel: 'HI', group: 'Ions', unit: 'cm⁻³', logMin: -9.0, logMax: -1.5, colormap: 'viridis' },
  { id: 'MgII', label: 'Magnesium II (MgII)', shortLabel: 'MgII', group: 'Ions', unit: 'cm⁻³', logMin: -12.0, logMax: -6.0, colormap: 'cividis' },
  { id: 'CIV', label: 'Carbon IV (CIV)', shortLabel: 'CIV', group: 'Ions', unit: 'cm⁻³', logMin: -11.5, logMax: -6.5, colormap: 'plasma' },
  { id: 'OVI', label: 'Oxygen VI (OVI)', shortLabel: 'OVI', group: 'Ions', unit: 'cm⁻³', logMin: -11.0, logMax: -6.2, colormap: 'inferno' },
  { id: 'NeVIII', label: 'Neon VIII (NeVIII)', shortLabel: 'NeVIII', group: 'Ions', unit: 'cm⁻³', logMin: -11.8, logMax: -7.0, colormap: 'magma' },
  { id: 'OVII', label: 'Oxygen VII (OVII)', shortLabel: 'OVII', group: 'Ions', unit: 'cm⁻³', logMin: -10.5, logMax: -5.8, colormap: 'inferno' },
  { id: 'OVIII', label: 'Oxygen VIII (OVIII)', shortLabel: 'OVIII', group: 'Ions', unit: 'cm⁻³', logMin: -10.8, logMax: -6.0, colormap: 'cividis' },
];

export const FIELD_MAP: Record<string, FieldMeta> = Object.fromEntries(
  FIELDS.map((f) => [f.id, f]),
);

/**
 * Resolves the active 3D field's quantitative value window `[lo, hi]` and physical unit
 * for publication colorbars. Prefers the live renderer's active shader window when
 * available, otherwise uses the active transfer-function preset window (e.g., THOR
 * `[3.9, 6.3]`, Nelson+16 `[4.4, 6.3]`), emission line surface-brightness bounds, or
 * catalog field bounds.
 */
export function resolveActiveFieldWindow(opts: {
  renderMode: string;
  activeField: string;
  activeEmissionLine?: string;
  transferPreset?: string;
  liveRange?: [number, number] | null;
}): { fieldRange: [number, number]; fieldUnit: string } {
  const validLive =
    opts.liveRange &&
    Number.isFinite(opts.liveRange[0]) &&
    Number.isFinite(opts.liveRange[1]) &&
    opts.liveRange[1] > opts.liveRange[0]
      ? ([opts.liveRange[0], opts.liveRange[1]] as [number, number])
      : null;

  if (opts.renderMode === 'emission') {
    const line = opts.activeEmissionLine
      ? EMISSION_LINE_MAP[opts.activeEmissionLine as EmissionLineId]
      : undefined;
    const range: [number, number] = validLive
      ? validLive
      : line
        ? [line.sb_min, line.sb_max]
        : [-22.0, -15.0];
    return {
      fieldRange: range,
      fieldUnit: 'log₁₀ SB (erg s⁻¹ cm⁻² arcsec⁻²)',
    };
  }

  const meta = FIELD_MAP[opts.activeField];
  const fieldUnit = meta
    ? meta.id === 'Z'
      ? 'log₁₀ (Z/Z☉)'
      : meta.id === 'Pth'
        ? 'log₁₀ (P/k_B) (K cm⁻³)'
        : `log₁₀ ${meta.id} (${meta.unit})`
    : 'log₁₀ n_H (cm⁻³)';

  if (validLive) {
    return { fieldRange: validLive, fieldUnit };
  }
  if (opts.transferPreset === 'thor') {
    return { fieldRange: [THOR.win[0], THOR.win[1]], fieldUnit: 'log₁₀ T (K)' };
  }
  if (opts.transferPreset === 'nelson16') {
    return { fieldRange: [NELSON16.win[0], NELSON16.win[1]], fieldUnit: 'log₁₀ T (K)' };
  }
  if (meta) {
    return { fieldRange: [meta.logMin, meta.logMax], fieldUnit };
  }
  return { fieldRange: [-5.0, 0.0], fieldUnit };
}

export const IONS_16: IonTransition[] = [
  { id: 'HI_1216', ion: 'HI', wavelengthA: 1215.6701, label: 'HI 1216', band: 'UV', logTpeak: 4.1, fOsc: 0.4164, gamma: 6.265e8, defaultEnabled: true },
  { id: 'MgII_2796', ion: 'MgII', wavelengthA: 2796.3543, label: 'MgII 2796', band: 'UV', logTpeak: 4.2, fOsc: 0.6155, gamma: 2.625e8, defaultEnabled: true },
  { id: 'SiII_1260', ion: 'SiII', wavelengthA: 1260.4221, label: 'SiII 1260', band: 'UV', logTpeak: 4.25, fOsc: 1.18, gamma: 2.95e9, defaultEnabled: true },
  { id: 'CII_1335', ion: 'CII', wavelengthA: 1334.5323, label: 'CII 1335', band: 'UV', logTpeak: 4.35, fOsc: 0.1278, gamma: 2.88e8, defaultEnabled: true },
  { id: 'SiIII_1206', ion: 'SiIII', wavelengthA: 1206.500, label: 'SiIII 1206', band: 'UV', logTpeak: 4.55, fOsc: 1.63, gamma: 2.48e9, defaultEnabled: true },
  { id: 'CIII_977', ion: 'CIII', wavelengthA: 977.0201, label: 'CIII 977', band: 'UV', logTpeak: 4.85, fOsc: 0.757, gamma: 1.76e9, defaultEnabled: true },
  { id: 'SiIV_1394', ion: 'SiIV', wavelengthA: 1393.7602, label: 'SiIV 1394', band: 'UV', logTpeak: 4.9, fOsc: 0.513, gamma: 8.80e8, defaultEnabled: true },
  { id: 'CIV_1548', ion: 'CIV', wavelengthA: 1548.2040, label: 'CIV 1548', band: 'UV', logTpeak: 5.05, fOsc: 0.1899, gamma: 2.643e8, defaultEnabled: true },
  { id: 'NV_1239', ion: 'NV', wavelengthA: 1238.821, label: 'NV 1239', band: 'UV', logTpeak: 5.25, fOsc: 0.156, gamma: 3.40e8, defaultEnabled: true },
  { id: 'OVI_1032', ion: 'OVI', wavelengthA: 1031.9261, label: 'OVI 1032', band: 'UV', logTpeak: 5.45, fOsc: 0.1325, gamma: 4.149e8, defaultEnabled: true },
  { id: 'NeVIII_770', ion: 'NeVIII', wavelengthA: 770.409, label: 'NeVIII 770', band: 'EUV', logTpeak: 5.8, fOsc: 0.103, gamma: 5.79e8, defaultEnabled: true },
  { id: 'MgX_610', ion: 'MgX', wavelengthA: 609.79, label: 'MgX 610', band: 'EUV', logTpeak: 6.05, fOsc: 0.084, gamma: 7.56e8, defaultEnabled: true },
  { id: 'OVII_21.6', ion: 'OVII', wavelengthA: 21.6019, label: 'OVII 21.6', band: 'X-ray', logTpeak: 6.3, fOsc: 0.696, gamma: 3.31e12, defaultEnabled: true },
  { id: 'OVIII_18.97', ion: 'OVIII', wavelengthA: 18.9689, label: 'OVIII 18.97', band: 'X-ray', logTpeak: 6.5, fOsc: 0.416, gamma: 2.57e12, defaultEnabled: true },
  { id: 'NeIX_13.45', ion: 'NeIX', wavelengthA: 13.447, label: 'NeIX 13.45', band: 'X-ray', logTpeak: 6.6, fOsc: 0.724, gamma: 8.87e12, defaultEnabled: true },
  { id: 'FeXVII_15.01', ion: 'FeXVII', wavelengthA: 15.014, label: 'FeXVII 15.01', band: 'X-ray', logTpeak: 6.75, fOsc: 2.31, gamma: 2.28e13, defaultEnabled: true },
];

/**
 * The two engine ions (`ION_SPECS` in crates/cgs-core/src/ionization.rs) that `IONS_16` lacks.
 * Kept out of `IONS_16` so the map fields and the offline preview built from it stay at 16.
 */
export const ENGINE_ONLY_LINES: IonTransition[] = [
  { id: 'OI_1302', ion: 'OI', wavelengthA: 1302.1685, label: 'OI 1302', band: 'UV', logTpeak: 3.7, fOsc: 0.0480, gamma: 5.65e8, defaultEnabled: true },
  { id: 'FeII_2600', ion: 'FeII', wavelengthA: 2600.1729, label: 'FeII 2600', band: 'UV', logTpeak: 4.12, fOsc: 0.2394, gamma: 2.70e8, defaultEnabled: true },
];

/** The Si IV member the sightline library holds; the engine's own Si IV line is 1394. */
export const LIBRARY_SIIV_LINE: IonTransition = {
  id: 'SiIV_1403', ion: 'SiIV', wavelengthA: 1402.7729, label: 'SiIV 1403', band: 'UV', logTpeak: 4.9, fOsc: 0.254, gamma: 8.63e8, defaultEnabled: true,
};

/** Turbulent broadening of a new spectrum unless the user sets one [km/s]; same as cgs-core's. */
export const DEFAULT_B_TURB_KMS = 0;

/** The sightline library's spectra carry thermal widths only: neither pipeline that made them (Trident, THOR) adds a turbulent term. */
export const LIBRARY_B_TURB_KMS = 0;

/** Every line the Spectra pane can name: the line picker reads labels and atomic data from here. */
export const SPECTRA_LINE_CATALOG: IonTransition[] = [...IONS_16, ...ENGINE_ONLY_LINES];

interface RawCatalogEntry {
  id: string;
  rawId?: string;
  name: string;
  scale: ScaleId;
  suite: string;
  redshift?: number;
  massLabel?: string;
  m200c?: number;
  mstar?: number;
  r200c?: number;
  sfr?: number;
  central?: boolean;
  boxSize?: number;
  unit?: 'AU' | 'pc' | 'kpc' | 'Mpc';
  nRays?: number;
  baseUrl?: string | null;
  cellsUrl?: string | null;
  vizUrl?: string | null;
  /** Real cell count of the hosted bundle (otherwise estimated from the mass). */
  cells?: number;
  provenance?: ObjectProvenance;
}

function ensureTrailingSlash(u: string): string {
  return u.endsWith('/') ? u : `${u}/`;
}

function resolveHostedPack(raw: RawCatalogEntry): {
  baseUrl?: string;
  cellsBaseUrl?: string;
  vizBaseUrl?: string;
  vizManifestUrl?: string;
} {
  const rawId = raw.rawId ?? raw.id.replace(/^(ism|cgm|icm|igm)-/i, '');
  const expand = (tpl: string) => ensureTrailingSlash(tpl.replace(/\{id\}/g, rawId));

  if (raw.scale === 'ISM') {
    // Real cell bundles: gas.cgs1, the upload manifest and viz/ all live in the object's own hosted directory.
    const baseUrl =
      raw.baseUrl && raw.baseUrl.startsWith('http')
        ? ensureTrailingSlash(raw.baseUrl)
        : `/portals/ism/data/gal/${rawId}/`;
    const vizBaseUrl = raw.vizUrl ? expand(raw.vizUrl) : `${baseUrl}viz/`;
    // The default object's manifest is bundled (a byte-identical copy of the hosted one).
    const vizManifestUrl =
      raw.id === ISM_DEFAULT_ID ? '/portals/ism/data/viz/manifest_v2.json' : `${vizBaseUrl}manifest_v2.json`;
    return { baseUrl, vizBaseUrl, vizManifestUrl };
  }

  if (raw.scale === 'CGM') {
    if (raw.id === 'cgm-488530') {
      return {
        baseUrl: '/portals/cgm/data/',
        vizBaseUrl: 'https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main/',
        vizManifestUrl: '/portals/cgm/data/viz/manifest_v2.json',
      };
    }
    const baseUrl =
      raw.baseUrl && raw.baseUrl.startsWith('http')
        ? ensureTrailingSlash(raw.baseUrl)
        : `/portals/cgm/data/gal/${rawId}/`;
    const vizBaseUrl = raw.vizUrl ? expand(raw.vizUrl) : `${baseUrl}viz/`;
    return { baseUrl, vizBaseUrl, vizManifestUrl: `${vizBaseUrl}manifest_v2.json` };
  }

  if (raw.scale === 'ICM') {
    const cellsBaseUrl =
      raw.cellsUrl && raw.cellsUrl.startsWith('http')
        ? expand(raw.cellsUrl)
        : undefined;
    if (raw.id === 'icm-tngc_h14258311') {
      const vizBaseUrl = raw.vizUrl
        ? expand(raw.vizUrl)
        : 'https://huggingface.co/datasets/tanmay-starslab/icm-atlas-3d-0/resolve/main/tngc_h14258311/viz/';
      return {
        baseUrl: '/portals/icm/data/',
        cellsBaseUrl,
        vizBaseUrl,
        vizManifestUrl: '/portals/icm/data/viz/manifest_v2.json',
      };
    }
    const baseUrl =
      raw.baseUrl && raw.baseUrl.startsWith('http')
        ? ensureTrailingSlash(raw.baseUrl)
        : `/portals/icm/data/gal/${rawId}/`;
    const vizBaseUrl = raw.vizUrl ? expand(raw.vizUrl) : `${baseUrl}viz/`;
    return { baseUrl, cellsBaseUrl, vizBaseUrl, vizManifestUrl: `${baseUrl}viz/manifest_v2.json` };
  }

  // IGM
  const vizBaseUrl = raw.vizUrl
    ? expand(raw.vizUrl)
    : `https://huggingface.co/datasets/tanmay-starslab/igm-atlas-data/resolve/main/${rawId}/viz/`;
  if (raw.id === 'igm-simba100_cosmic_web') {
    return {
      baseUrl: '/portals/igm/data/',
      vizBaseUrl,
      vizManifestUrl: '/portals/igm/data/viz/manifest_v2.json',
    };
  }
  const baseUrl =
    raw.baseUrl && raw.baseUrl.startsWith('http')
      ? ensureTrailingSlash(raw.baseUrl)
      : vizBaseUrl.replace(/viz\/$/, '');
  return { baseUrl, vizBaseUrl, vizManifestUrl: `${vizBaseUrl}manifest_v2.json` };
}

function toSuperscript(numStr: string): string {
  const map: Record<string, string> = {
    '0': '⁰',
    '1': '¹',
    '2': '²',
    '3': '³',
    '4': '⁴',
    '5': '⁵',
    '6': '⁶',
    '7': '⁷',
    '8': '⁸',
    '9': '⁹',
    '.': '˙',
    '-': '⁻',
  };
  return numStr
    .split('')
    .map((ch) => map[ch] ?? ch)
    .join('');
}

function formatLogMass(val: number | undefined, prefix: string): string | null {
  if (!val || !Number.isFinite(val) || val <= 0) return null;
  const logVal = val > 100 ? Math.log10(val) : val;
  if (!Number.isFinite(logVal) || logVal < 1 || logVal > 20) return null;
  return `${prefix} 10${toSuperscript(logVal.toFixed(1))} M☉`;
}

function estimateCells(scale: ScaleId, m200c?: number): number {
  if (scale === 'ISM') return 8_388_608;
  if (scale === 'IGM') return 24_000_000;
  if (scale === 'ICM') {
    const logM = m200c && m200c > 100 ? Math.log10(m200c) : 14.8;
    return Math.round(6_500_000 + Math.max(0, logM - 14.0) * 6_200_000);
  }
  const logM = m200c && m200c > 100 ? Math.log10(m200c) : 12.0;
  return Math.round(2_400_000 + Math.max(0, logM - 11.0) * 1_900_000);
}

function cleanDisplayName(raw: RawCatalogEntry): string {
  const name = raw.name.trim();
  if (raw.scale === 'ICM') {
    // Strip redundant suite prefix and trailing "(FoF ..., log M200c = ...)" metadata
    const tngc = name.match(/tngc_h\d+/i);
    if (tngc) return `Cluster ${tngc[0]}`;
    const simba = name.match(/simba100_c\d+_h\d+/i);
    if (simba) return `Cluster ${simba[0]}`;
    const tng300 = name.match(/Halo\s*#(\d+)\s*\(subhalo\s*(\d+)/i);
    if (tng300) return `Halo #${tng300[1]} (sub ${tng300[2]})`;
    return name
      .replace(new RegExp(`^${raw.suite.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+`, 'i'), '')
      .replace(/\s*\([^)]*log\s*M200c[^)]*\)\s*$/i, '')
      .trim();
  }
  if (raw.scale === 'IGM') {
    const base = name.replace(/\s*\([^)]*Mpc\s+box[^)]*\)\s*$/i, '').trim();
    if (/^CAMELS-IllustrisTNG-L50n512$/i.test(base)) return 'CAMELS-TNG L50n512';
    return `${base} Cosmic Web`;
  }
  return name;
}

function normalizeEntry(raw: RawCatalogEntry): CosmicObject {
  const scale = raw.scale;
  const unit: CosmicObject['unit'] =
    raw.unit ?? (scale === 'ISM' ? 'pc' : scale === 'CGM' ? 'kpc' : 'Mpc');

  // ISM boxSize is the true box length in `unit` (2 pc to 40 kpc); nothing is rescaled.
  let boxSize = Number(raw.boxSize ?? SCALES[scale].defaultBoxSize);
  if (scale === 'IGM') {
    // JSON stored r200c/1000 (1/8 of box) in boxSize; restore true whole-box length in Mpc
    const mpcMatch = raw.name.match(/\((\d+(?:\.\d+)?)\s*Mpc\s+box/i);
    if (mpcMatch) {
      boxSize = Number(mpcMatch[1]);
    } else if (boxSize > 0 && boxSize < 45) {
      boxSize = Number((boxSize * 8).toFixed(1));
    }
  }

  let massLabel = raw.massLabel ?? '';
  if (scale === 'ISM') {
    massLabel = `L = ${boxSize >= 1000 ? `${(boxSize / 1000).toFixed(1)} kpc` : `${Math.round(boxSize)} pc`}`;
  } else if (scale === 'IGM') {
    massLabel = `L = ${boxSize.toFixed(1)} Mpc`;
  } else if (scale === 'ICM') {
    massLabel = formatLogMass(raw.m200c, 'M₂₀₀') ?? formatLogMass(raw.mstar, 'M★') ?? 'Cluster';
  } else {
    massLabel = formatLogMass(raw.mstar, 'M★') ?? formatLogMass(raw.m200c, 'M₂₀₀') ?? 'Galaxy';
  }

  const displayName = cleanDisplayName(raw);
  const hosted = resolveHostedPack(raw);
  return {
    id: raw.id,
    rawId: raw.rawId,
    name: displayName,
    scale,
    suite: raw.suite,
    redshift: Number(raw.redshift ?? 0.0),
    massLabel,
    m200c: raw.m200c,
    mstar: raw.mstar,
    r200c: raw.r200c,
    sfr: raw.sfr,
    central: raw.central,
    nRays: raw.nRays,
    boxSize,
    unit,
    cells: raw.cells ?? estimateCells(scale, raw.m200c),
    isNativeBenchmark: raw.id === 'cgm-488530' || raw.id === 'icm-tngc_h14258311',
    baseUrl: hosted.baseUrl,
    ...(hosted.cellsBaseUrl ? { cellsBaseUrl: hosted.cellsBaseUrl } : {}),
    vizBaseUrl: hosted.vizBaseUrl,
    vizManifestUrl: hosted.vizManifestUrl,
    ...(raw.provenance ? { provenance: raw.provenance } : {}),
  };
}

/**
 * Compact inline seed covering the default benchmark galaxy/cluster, one default object
 * per physical scale (ISM/CGM/ICM/IGM), and Explorer tour stops. The full 945-object
 * catalog (`catalog_901.json`, ~422 KB) is dynamically code-split and hydrated on demand
 * via `ensureFullCatalogLoaded()` so initial boot avoids both the payload and synchronous
 * normalization of all 945 entries.
 */
const SEED_CATALOG_RAW: RawCatalogEntry[] = [
  {
    id: 'ism-supernova_explosion_64_t29',
    rawId: 'supernova_explosion_64_t29',
    name: '60 pc SN Blast t=0.10 Myr',
    scale: 'ISM',
    suite: 'TheWell-supernova_explosion_64',
    redshift: 0.0,
    r200c: 0.03,
    boxSize: 60.0,
    unit: 'pc',
    nRays: 0,
    cells: 262144,
    baseUrl: 'https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/supernova_explosion_64_t29/',
    vizUrl: 'https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/{id}/viz/',
    provenance: {
      family: "The Well: supernova_explosion_64",
      code: "ASURA-FDPS (SPH), released on a uniform 64^3 grid",
      physics: "supernova blast wave in turbulent Milky Way-like ISM",
      time: "t = 0.10 Myr",
      paper: "Hirashima et al. (2023), MNRAS 526:4054, doi:10.1093/mnras/stad2864 (arXiv:2302.00026)",
      licence: "CC-BY-4.0",
    },
  },
  {
    id: 'ism-bundle_dhandha_m57_s1000',
    rawId: 'bundle_dhandha_m57_s1000',
    name: '2.0 pc Decaying Molecular Cloud Hub (Dhandha+24 AREPO M57) t=3.80 Myr',
    scale: 'ISM',
    suite: 'Dhandha2024-AREPO-M57',
    redshift: 0.0,
    r200c: 0.001,
    boxSize: 2.0,
    unit: 'pc',
    nRays: 0,
    cells: 278717,
    baseUrl: 'https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/bundle_dhandha_m57_s1000/',
    vizUrl: 'https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main/{id}/viz/',
    provenance: {
      family: "Dhandha, Faes & Smith (2024)",
      code: "AREPO moving mesh",
      physics: "decaying molecular-cloud turbulence (mixed 2:1 turbulent modes), SGChem chemistry, sink particles",
      time: "t = 3.80 Myr",
      paper: "Dhandha, J., Faes, Z., & Smith, R. J. (2024), 'Decaying turbulence in molecular clouds: how does it affect filament networks and star formation?', MNRAS 529(4), 4699-4718, doi:10.1093/mnras/stae862, arXiv:2307.12428; Dataset: Zenodo 8176097, doi:10.5281/zenodo.8176097 (concept doi:10.5281/zenodo.7946648, published 2023-07-19, CC-BY-4.0).",
      licence: "CC-BY-4.0",
    },
  },
  {
    id: 'cgm-488530',
    rawId: '488530',
    name: 'Subhalo 488530',
    scale: 'CGM',
    suite: 'TNG50-1',
    redshift: 0,
    massLabel: 'M★ 10¹¹˙⁰ M☉',
    m200c: 1595000000000,
    mstar: 111400000000,
    r200c: 246.4,
    sfr: 7.08,
    central: true,
    boxSize: 492.8,
    unit: 'kpc',
    nRays: 672,
    baseUrl: 'data/gal/',
    vizUrl: null,
  },
  {
    id: 'cgm-m12f',
    rawId: 'm12f',
    name: 'Halo m12f',
    scale: 'CGM',
    suite: 'FIRE-2',
    redshift: 0,
    massLabel: 'M★ 10¹¹˙⁰ M☉',
    m200c: 1076096794624,
    mstar: 93138547065.2,
    r200c: 211,
    sfr: 15.7724,
    central: true,
    boxSize: 422,
    unit: 'kpc',
    nRays: 120,
    baseUrl: 'https://huggingface.co/datasets/tanmay-starslab/fire2-core-web-3/resolve/main/m12f/',
    vizUrl: null,
  },
  {
    id: 'cgm-AuD9',
    rawId: 'AuD9',
    name: 'Auriga AuD9 (L4 Dwarf 1e11 Msun, z=0)',
    scale: 'CGM',
    suite: 'Auriga',
    redshift: 0,
    massLabel: 'M★ 10⁸˙⁶ M☉',
    m200c: 47869877212.3,
    mstar: 366052814.2,
    r200c: 103.6,
    sfr: 0.3125,
    central: true,
    boxSize: 207.2,
    unit: 'kpc',
    nRays: 120,
    baseUrl: 'https://huggingface.co/datasets/tanmay-starslab/auriga-z0-web-0/resolve/main/AuD9/',
    vizUrl: null,
  },
  {
    id: 'icm-tngc_h14258311',
    rawId: 'tngc_h14258311',
    name: 'TNG-Cluster tngc_h14258311 (FoF 14258311, log M200c = 14.85)',
    scale: 'ICM',
    suite: 'TNG-Cluster',
    redshift: 0,
    massLabel: 'M₂₀₀ 10¹⁴˙⁸ M☉',
    m200c: 705475958167257.1,
    mstar: 2998331857100.7,
    r200c: 1877.1,
    sfr: 0,
    central: true,
    boxSize: 8,
    unit: 'Mpc',
    nRays: 120,
    baseUrl: 'https://huggingface.co/datasets/tanmay-starslab/icm-atlas-web-0/resolve/main/tngc_h14258311/',
    cellsUrl: 'https://huggingface.co/datasets/tanmay-starslab/icm-cells-0/resolve/main/tngc_h14258311/',
    vizUrl: 'https://huggingface.co/datasets/tanmay-starslab/icm-atlas-3d-0/resolve/main/tngc_h14258311/viz/',
  },
  {
    id: 'igm-simba100_cosmic_web',
    rawId: 'simba100_cosmic_web',
    name: 'SIMBA-100 (147.1 Mpc box, z=0)',
    scale: 'IGM',
    suite: 'SIMBA-100',
    redshift: 0,
    massLabel: 'L = 147.1 Mpc',
    m200c: 1444000000000000,
    mstar: 35000000000000,
    r200c: 18382.35,
    sfr: 180,
    central: true,
    boxSize: 18.38235,
    unit: 'Mpc',
    nRays: 160,
    baseUrl: 'data/gal/',
    vizUrl: 'https://huggingface.co/datasets/tanmay-starslab/igm-atlas-data/resolve/main/{id}/viz/',
  },
  {
    id: 'igm-tng100_cosmic_web',
    rawId: 'tng100_cosmic_web',
    name: 'TNG100-1 (110.7 Mpc box, z=0)',
    scale: 'IGM',
    suite: 'TNG100-1',
    redshift: 0,
    massLabel: 'L = 110.7 Mpc',
    m200c: 770200000000000,
    mstar: 19200000000000,
    r200c: 13839.68,
    sfr: 95,
    central: true,
    boxSize: 13.83968,
    unit: 'Mpc',
    nRays: 160,
    baseUrl: 'data/gal/',
    vizUrl: 'https://huggingface.co/datasets/tanmay-starslab/igm-atlas-data/resolve/main/{id}/viz/',
  },
];

export const CATALOG_TOTAL_COUNT = 945;

/** Default ISM object: a real simulation bundle whose viz manifest is bundled with the app. */
export const ISM_DEFAULT_ID = 'ism-supernova_explosion_64_t29';

/**
 * Synthetic ISM presets retired from the app on 2026-12-21 (generated procedurally and named after simulation projects; never simulation outputs).
 * Old links and Recent entries that name one open the default real ISM object, with a plain note.
 */
export const RETIRED_ISM_PRESET_IDS: readonly string[] = [
  'RTML_50pc',
  'CloudCrush_200pc',
  'GMC_STARFORGE_20pc',
  'Superbubble_500pc',
  'ShatteringMist_10pc',
  'ISM_1kpc',
];
export const RETIRED_PRESET_EVENT = 'cgs:retired-preset';
let pendingRetiredPresetNote: string | null = null;

export function isRetiredPresetId(id: string | null | undefined): boolean {
  const raw = (id ?? '').trim().replace(/^ism-/i, '').toLowerCase();
  return RETIRED_ISM_PRESET_IDS.some((p) => p.toLowerCase() === raw);
}

/** The object a retired preset id opens (null for any other id); queues the note for the toast. */
export function resolveRetiredPreset(id: string | null | undefined): CosmicObject | null {
  if (!isRetiredPresetId(id)) return null;
  const obj = CATALOG_OBJECTS.find((o) => o.id === ISM_DEFAULT_ID) ?? null;
  if (obj) {
    queueOpenNote(`This preset was retired; showing ${obj.name}`);
  }
  return obj;
}

/** Queue one plain sentence about what a link or a saved entry really opened (shown once, as a toast). */
export function queueOpenNote(note: string): void {
  pendingRetiredPresetNote = note;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(RETIRED_PRESET_EVENT));
}

/** Read and clear the queued "preset was retired" note (shown once, as a toast). */
export function takeRetiredPresetNote(): string | null {
  const note = pendingRetiredPresetNote;
  pendingRetiredPresetNote = null;
  return note;
}

/** "1 cluster", "3 galaxies": count label for a scale, with the correct singular. */
export function scaleObjectLabel(scale: ScaleId, n: number): string {
  const meta = SCALES[scale];
  return `${n} ${n === 1 ? meta.singularNoun : meta.pluralNoun}`;
}

export const CATALOG_OBJECTS: CosmicObject[] = SEED_CATALOG_RAW.map(normalizeEntry);

let fullCatalogLoaded = false;
let fullCatalogPromise: Promise<CosmicObject[]> | null = null;
const catalogListeners = new Set<(objects: CosmicObject[]) => void>();

export function isFullCatalogLoaded(): boolean {
  return fullCatalogLoaded;
}

export function subscribeCatalogLoaded(fn: (objects: CosmicObject[]) => void): () => void {
  if (fullCatalogLoaded) {
    fn(CATALOG_OBJECTS);
    return () => {};
  }
  catalogListeners.add(fn);
  return () => {
    catalogListeners.delete(fn);
  };
}

export function ensureFullCatalogLoaded(): Promise<CosmicObject[]> {
  if (fullCatalogLoaded) return Promise.resolve(CATALOG_OBJECTS);
  if (!fullCatalogPromise) {
    fullCatalogPromise = import('./catalog_901.json')
      .then((mod) => {
        const rawEntries = ((mod as { default?: RawCatalogEntry[] }).default ?? mod) as RawCatalogEntry[];
        const normalized = rawEntries.map(normalizeEntry);
        CATALOG_OBJECTS.splice(0, CATALOG_OBJECTS.length, ...normalized);
        fullCatalogLoaded = true;
        for (const listener of catalogListeners) {
          try {
            listener(CATALOG_OBJECTS);
          } catch {
            // Isolate subscriber errors during catalog hydration
          }
        }
        catalogListeners.clear();
        return CATALOG_OBJECTS;
      })
      .catch((err) => {
        fullCatalogPromise = null;
        throw err;
      });
  }
  return fullCatalogPromise;
}

export async function findCatalogObjectAsync(
  predicate: (o: CosmicObject) => boolean,
): Promise<CosmicObject | undefined> {
  const hit = CATALOG_OBJECTS.find(predicate);
  if (hit || fullCatalogLoaded) return hit;
  await ensureFullCatalogLoaded();
  return CATALOG_OBJECTS.find(predicate);
}

export const NATIVE_BENCHMARK_GALAXY: CosmicObject =
  CATALOG_OBJECTS.find((o) => o.id === 'cgm-488530') ??
  CATALOG_OBJECTS.find((o) => o.scale === 'CGM') ??
  CATALOG_OBJECTS[0];

export const NATIVE_BENCHMARK_CLUSTER: CosmicObject =
  CATALOG_OBJECTS.find((o) => o.id === 'icm-tngc_h14258311') ??
  CATALOG_OBJECTS.find((o) => o.scale === 'ICM') ??
  CATALOG_OBJECTS[0];
