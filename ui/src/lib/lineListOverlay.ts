/**
 * Specviz-Style Rest-Frame Spectral Line-List Overlay & Snap-Back Redshift Engine
 *
 * Curated vacuum rest-frame atomic transition catalogs grounded in:
 *   - Morton (2003, ApJS 149, 205) for UV/Optical resonance transitions
 *   - Verner, Verner & Ferland (1996, ADNDT 64, 1) for EUV/FUV transitions
 *   - NIST / SDSS vacuum wavelengths for Optical nebular emission lines
 *   - AtomDB / XRISM reference wavelengths for Soft X-ray CGM/ICM lines
 *
 * Relativistic Doppler projection onto the active ion's velocity grid:
 *   lambda_obs = lambda_0 * (1 + z_list) * sqrt((1 + beta) / (1 - beta))
 *   v_rel      = c * (lambda_obs - lambda_ion * (1 + z_sys)) / (lambda_ion * (1 + z_sys))
 * where beta = dv / c. When dv = 0 this reduces identically to
 *   v_rel = c * (lambda_0 * (1 + z_list) - lambda_ion * (1 + z_sys)) / (lambda_ion * (1 + z_sys)).
 */

export const C_KMS = 299792.458;

export type LineListPresetId =
  | 'cgm-uv'
  | 'optical-nebular'
  | 'mw-foreground'
  | 'xray-xrism';

export type LineListAnchorMode = 'host' | 'mw' | 'custom';

export type SpectralLineKind = 'absorption' | 'nebular' | 'xray';

export interface SpectralLineEntry {
  /** Stable unique identifier within the catalog. */
  id: string;
  /** Human-readable transition label (no dot separators). */
  label: string;
  /** Compact tick label rendered along the top of the spectrum canvas. */
  shortLabel: string;
  /** Ion species name (e.g. "O VI", "C II", "[O III]"). */
  species: string;
  /** Vacuum rest-frame wavelength [Angstrom]. */
  lambda0A: number;
  /** Oscillator strength f_osc (for absorption transitions). */
  fOsc?: number;
  /** Transition category for styling. */
  kind: SpectralLineKind;
  /** Collision-avoidance priority: 1 = primary/strongest, 2 = secondary, 3 = weak. */
  priority: 1 | 2 | 3;
}

export interface LineListPreset {
  id: LineListPresetId;
  label: string;
  shortLabel: string;
  defaultAnchor: LineListAnchorMode;
  reference: string;
  lines: ReadonlyArray<SpectralLineEntry>;
}

/**
 * Curated vacuum rest-frame line-list presets (Morton 2003 / Verner+96 / NIST / AtomDB).
 */
export const LINE_LIST_PRESETS: ReadonlyArray<LineListPreset> = [
  {
    id: 'cgm-uv',
    label: 'CGM UV',
    shortLabel: 'CGM UV',
    defaultAnchor: 'host',
    reference: 'Morton (2003) / Verner et al. (1996)',
    lines: [
      { id: 'HI_1216', label: 'H I Lyα 1215.67', shortLabel: 'H I Lyα', species: 'H I', lambda0A: 1215.6701, fOsc: 0.4164, kind: 'absorption', priority: 1 },
      { id: 'HI_1026', label: 'H I Lyβ 1025.72', shortLabel: 'H I Lyβ', species: 'H I', lambda0A: 1025.7223, fOsc: 0.0791, kind: 'absorption', priority: 1 },
      { id: 'HI_973', label: 'H I Lyγ 972.54', shortLabel: 'H I Lyγ', species: 'H I', lambda0A: 972.5368, fOsc: 0.0290, kind: 'absorption', priority: 2 },
      { id: 'HI_950', label: 'H I Lyδ 949.74', shortLabel: 'H I Lyδ', species: 'H I', lambda0A: 949.7431, fOsc: 0.0139, kind: 'absorption', priority: 3 },
      { id: 'OVI_1032', label: 'O VI 1031.93', shortLabel: 'O VI 1032', species: 'O VI', lambda0A: 1031.9261, fOsc: 0.1325, kind: 'absorption', priority: 1 },
      { id: 'OVI_1038', label: 'O VI 1037.62', shortLabel: 'O VI 1038', species: 'O VI', lambda0A: 1037.6167, fOsc: 0.0658, kind: 'absorption', priority: 1 },
      { id: 'CII_1036', label: 'C II 1036.34', shortLabel: 'C II 1036', species: 'C II', lambda0A: 1036.3367, fOsc: 0.1180, kind: 'absorption', priority: 1 },
      { id: 'CII_1335', label: 'C II 1334.53', shortLabel: 'C II 1335', species: 'C II', lambda0A: 1334.5323, fOsc: 0.1278, kind: 'absorption', priority: 1 },
      { id: 'CIII_977', label: 'C III 977.02', shortLabel: 'C III 977', species: 'C III', lambda0A: 977.0201, fOsc: 0.7570, kind: 'absorption', priority: 1 },
      { id: 'CIV_1548', label: 'C IV 1548.20', shortLabel: 'C IV 1548', species: 'C IV', lambda0A: 1548.2040, fOsc: 0.1899, kind: 'absorption', priority: 1 },
      { id: 'CIV_1551', label: 'C IV 1550.78', shortLabel: 'C IV 1551', species: 'C IV', lambda0A: 1550.7810, fOsc: 0.0948, kind: 'absorption', priority: 1 },
      { id: 'NV_1239', label: 'N V 1238.82', shortLabel: 'N V 1239', species: 'N V', lambda0A: 1238.8210, fOsc: 0.1560, kind: 'absorption', priority: 1 },
      { id: 'NV_1243', label: 'N V 1242.80', shortLabel: 'N V 1243', species: 'N V', lambda0A: 1242.8040, fOsc: 0.0777, kind: 'absorption', priority: 1 },
      { id: 'SiII_1190', label: 'Si II 1190.42', shortLabel: 'Si II 1190', species: 'Si II', lambda0A: 1190.4158, fOsc: 0.2920, kind: 'absorption', priority: 2 },
      { id: 'SiII_1193', label: 'Si II 1193.29', shortLabel: 'Si II 1193', species: 'Si II', lambda0A: 1193.2897, fOsc: 0.5820, kind: 'absorption', priority: 2 },
      { id: 'SiII_1260', label: 'Si II 1260.42', shortLabel: 'Si II 1260', species: 'Si II', lambda0A: 1260.4221, fOsc: 1.1800, kind: 'absorption', priority: 1 },
      { id: 'SiII_1527', label: 'Si II 1526.71', shortLabel: 'Si II 1527', species: 'Si II', lambda0A: 1526.7070, fOsc: 0.1330, kind: 'absorption', priority: 2 },
      { id: 'SiIII_1206', label: 'Si III 1206.50', shortLabel: 'Si III 1206', species: 'Si III', lambda0A: 1206.5000, fOsc: 1.6300, kind: 'absorption', priority: 1 },
      { id: 'SiIV_1394', label: 'Si IV 1393.76', shortLabel: 'Si IV 1394', species: 'Si IV', lambda0A: 1393.7602, fOsc: 0.5130, kind: 'absorption', priority: 1 },
      { id: 'SiIV_1403', label: 'Si IV 1402.77', shortLabel: 'Si IV 1403', species: 'Si IV', lambda0A: 1402.7729, fOsc: 0.2540, kind: 'absorption', priority: 1 },
      { id: 'OI_1302', label: 'O I 1302.17', shortLabel: 'O I 1302', species: 'O I', lambda0A: 1302.1685, fOsc: 0.0480, kind: 'absorption', priority: 2 },
      { id: 'AlII_1671', label: 'Al II 1670.79', shortLabel: 'Al II 1671', species: 'Al II', lambda0A: 1670.7886, fOsc: 1.7400, kind: 'absorption', priority: 2 },
      { id: 'FeII_2344', label: 'Fe II 2344.21', shortLabel: 'Fe II 2344', species: 'Fe II', lambda0A: 2344.2139, fOsc: 0.1140, kind: 'absorption', priority: 2 },
      { id: 'FeII_2383', label: 'Fe II 2382.77', shortLabel: 'Fe II 2383', species: 'Fe II', lambda0A: 2382.7652, fOsc: 0.3200, kind: 'absorption', priority: 2 },
      { id: 'FeII_2587', label: 'Fe II 2586.65', shortLabel: 'Fe II 2587', species: 'Fe II', lambda0A: 2586.6500, fOsc: 0.0691, kind: 'absorption', priority: 3 },
      { id: 'FeII_2600', label: 'Fe II 2600.17', shortLabel: 'Fe II 2600', species: 'Fe II', lambda0A: 2600.1729, fOsc: 0.2390, kind: 'absorption', priority: 2 },
      { id: 'MgII_2796', label: 'Mg II 2796.35', shortLabel: 'Mg II 2796', species: 'Mg II', lambda0A: 2796.3543, fOsc: 0.6155, kind: 'absorption', priority: 1 },
      { id: 'MgII_2804', label: 'Mg II 2803.53', shortLabel: 'Mg II 2804', species: 'Mg II', lambda0A: 2803.5315, fOsc: 0.3058, kind: 'absorption', priority: 1 },
      { id: 'NeVIII_770', label: 'Ne VIII 770.41', shortLabel: 'Ne VIII 770', species: 'Ne VIII', lambda0A: 770.4090, fOsc: 0.1030, kind: 'absorption', priority: 2 },
      { id: 'NeVIII_780', label: 'Ne VIII 780.32', shortLabel: 'Ne VIII 780', species: 'Ne VIII', lambda0A: 780.3240, fOsc: 0.0505, kind: 'absorption', priority: 2 },
      { id: 'MgX_610', label: 'Mg X 609.79', shortLabel: 'Mg X 610', species: 'Mg X', lambda0A: 609.7930, fOsc: 0.0842, kind: 'absorption', priority: 2 },
      { id: 'MgX_625', label: 'Mg X 624.94', shortLabel: 'Mg X 625', species: 'Mg X', lambda0A: 624.9410, fOsc: 0.0410, kind: 'absorption', priority: 2 },
    ],
  },
  {
    id: 'optical-nebular',
    label: 'Optical Nebular',
    shortLabel: 'Optical',
    defaultAnchor: 'host',
    reference: 'NIST / SDSS Vacuum Rest Wavelengths',
    lines: [
      { id: 'MgII_2796_opt', label: 'Mg II 2796.35', shortLabel: 'Mg II 2796', species: 'Mg II', lambda0A: 2796.3543, fOsc: 0.6155, kind: 'absorption', priority: 1 },
      { id: 'MgII_2804_opt', label: 'Mg II 2803.53', shortLabel: 'Mg II 2804', species: 'Mg II', lambda0A: 2803.5315, fOsc: 0.3058, kind: 'absorption', priority: 1 },
      { id: 'OII_3727', label: '[O II] 3727.09', shortLabel: '[O II] 3727', species: '[O II]', lambda0A: 3727.0920, kind: 'nebular', priority: 1 },
      { id: 'OII_3730', label: '[O II] 3729.88', shortLabel: '[O II] 3730', species: '[O II]', lambda0A: 3729.8750, kind: 'nebular', priority: 1 },
      { id: 'CaII_K_opt', label: 'Ca II K 3934.78', shortLabel: 'Ca II K', species: 'Ca II', lambda0A: 3934.7770, fOsc: 0.6267, kind: 'absorption', priority: 2 },
      { id: 'CaII_H_opt', label: 'Ca II H 3969.59', shortLabel: 'Ca II H', species: 'Ca II', lambda0A: 3969.5910, fOsc: 0.3116, kind: 'absorption', priority: 2 },
      { id: 'Hdelta_4103', label: 'Hδ 4102.89', shortLabel: 'Hδ 4103', species: 'H I', lambda0A: 4102.8920, kind: 'nebular', priority: 3 },
      { id: 'Hgamma_4342', label: 'Hγ 4341.68', shortLabel: 'Hγ 4342', species: 'H I', lambda0A: 4341.6840, kind: 'nebular', priority: 2 },
      { id: 'Hbeta_4863', label: 'Hβ 4862.68', shortLabel: 'Hβ 4863', species: 'H I', lambda0A: 4862.6830, kind: 'nebular', priority: 1 },
      { id: 'OIII_4960', label: '[O III] 4960.30', shortLabel: '[O III] 4960', species: '[O III]', lambda0A: 4960.2950, kind: 'nebular', priority: 1 },
      { id: 'OIII_5008', label: '[O III] 5008.24', shortLabel: '[O III] 5008', species: '[O III]', lambda0A: 5008.2400, kind: 'nebular', priority: 1 },
      { id: 'NaI_D2_opt', label: 'Na I D2 5891.58', shortLabel: 'Na I D2', species: 'Na I', lambda0A: 5891.5830, fOsc: 0.6405, kind: 'absorption', priority: 2 },
      { id: 'NaI_D1_opt', label: 'Na I D1 5897.56', shortLabel: 'Na I D1', species: 'Na I', lambda0A: 5897.5580, fOsc: 0.3199, kind: 'absorption', priority: 2 },
      { id: 'NII_6550', label: '[N II] 6549.86', shortLabel: '[N II] 6550', species: '[N II]', lambda0A: 6549.8600, kind: 'nebular', priority: 2 },
      { id: 'Halpha_6565', label: 'Hα 6564.61', shortLabel: 'Hα 6565', species: 'H I', lambda0A: 6564.6140, kind: 'nebular', priority: 1 },
      { id: 'NII_6585', label: '[N II] 6585.27', shortLabel: '[N II] 6585', species: '[N II]', lambda0A: 6585.2700, kind: 'nebular', priority: 1 },
      { id: 'SII_6718', label: '[S II] 6718.29', shortLabel: '[S II] 6718', species: '[S II]', lambda0A: 6718.2900, kind: 'nebular', priority: 1 },
      { id: 'SII_6733', label: '[S II] 6732.67', shortLabel: '[S II] 6733', species: '[S II]', lambda0A: 6732.6700, kind: 'nebular', priority: 1 },
    ],
  },
  {
    id: 'mw-foreground',
    label: 'Milky Way Foreground (z=0)',
    shortLabel: 'MW z=0',
    defaultAnchor: 'mw',
    reference: 'Morton (2003) Galactic ISM Foreground',
    lines: [
      { id: 'MW_HI_1216', label: 'MW H I Lyα 1215.67', shortLabel: 'MW Lyα', species: 'H I', lambda0A: 1215.6701, fOsc: 0.4164, kind: 'absorption', priority: 1 },
      { id: 'MW_CII_1036', label: 'MW C II 1036.34', shortLabel: 'MW C II 1036', species: 'C II', lambda0A: 1036.3367, fOsc: 0.1180, kind: 'absorption', priority: 1 },
      { id: 'MW_SiII_1190', label: 'MW Si II 1190.42', shortLabel: 'MW Si II 1190', species: 'Si II', lambda0A: 1190.4158, fOsc: 0.2920, kind: 'absorption', priority: 2 },
      { id: 'MW_SiII_1193', label: 'MW Si II 1193.29', shortLabel: 'MW Si II 1193', species: 'Si II', lambda0A: 1193.2897, fOsc: 0.5820, kind: 'absorption', priority: 2 },
      { id: 'MW_NI_1200', label: 'MW N I 1199.55', shortLabel: 'MW N I 1200', species: 'N I', lambda0A: 1199.5496, fOsc: 0.1320, kind: 'absorption', priority: 3 },
      { id: 'MW_SiIII_1206', label: 'MW Si III 1206.50', shortLabel: 'MW Si III 1206', species: 'Si III', lambda0A: 1206.5000, fOsc: 1.6300, kind: 'absorption', priority: 1 },
      { id: 'MW_SII_1251', label: 'MW S II 1250.58', shortLabel: 'MW S II 1251', species: 'S II', lambda0A: 1250.5780, fOsc: 0.0054, kind: 'absorption', priority: 3 },
      { id: 'MW_SII_1254', label: 'MW S II 1253.81', shortLabel: 'MW S II 1254', species: 'S II', lambda0A: 1253.8050, fOsc: 0.0109, kind: 'absorption', priority: 3 },
      { id: 'MW_SII_1260', label: 'MW S II 1259.52', shortLabel: 'MW S II 1260', species: 'S II', lambda0A: 1259.5180, fOsc: 0.0166, kind: 'absorption', priority: 2 },
      { id: 'MW_SiII_1260', label: 'MW Si II 1260.42', shortLabel: 'MW Si II 1260', species: 'Si II', lambda0A: 1260.4221, fOsc: 1.1800, kind: 'absorption', priority: 1 },
      { id: 'MW_OI_1302', label: 'MW O I 1302.17', shortLabel: 'MW O I 1302', species: 'O I', lambda0A: 1302.1685, fOsc: 0.0480, kind: 'absorption', priority: 1 },
      { id: 'MW_CII_1335', label: 'MW C II 1334.53', shortLabel: 'MW C II 1335', species: 'C II', lambda0A: 1334.5323, fOsc: 0.1278, kind: 'absorption', priority: 1 },
      { id: 'MW_SiII_1527', label: 'MW Si II 1526.71', shortLabel: 'MW Si II 1527', species: 'Si II', lambda0A: 1526.7070, fOsc: 0.1330, kind: 'absorption', priority: 1 },
      { id: 'MW_FeII_1608', label: 'MW Fe II 1608.45', shortLabel: 'MW Fe II 1608', species: 'Fe II', lambda0A: 1608.4511, fOsc: 0.0577, kind: 'absorption', priority: 2 },
      { id: 'MW_AlII_1671', label: 'MW Al II 1670.79', shortLabel: 'MW Al II 1671', species: 'Al II', lambda0A: 1670.7886, fOsc: 1.7400, kind: 'absorption', priority: 2 },
      { id: 'MW_FeII_2383', label: 'MW Fe II 2382.77', shortLabel: 'MW Fe II 2383', species: 'Fe II', lambda0A: 2382.7652, fOsc: 0.3200, kind: 'absorption', priority: 2 },
      { id: 'MW_FeII_2600', label: 'MW Fe II 2600.17', shortLabel: 'MW Fe II 2600', species: 'Fe II', lambda0A: 2600.1729, fOsc: 0.2390, kind: 'absorption', priority: 2 },
      { id: 'MW_MgII_2796', label: 'MW Mg II 2796.35', shortLabel: 'MW Mg II 2796', species: 'Mg II', lambda0A: 2796.3543, fOsc: 0.6155, kind: 'absorption', priority: 1 },
      { id: 'MW_MgII_2804', label: 'MW Mg II 2803.53', shortLabel: 'MW Mg II 2804', species: 'Mg II', lambda0A: 2803.5315, fOsc: 0.3058, kind: 'absorption', priority: 1 },
      { id: 'MW_CaII_K', label: 'MW Ca II K 3934.78', shortLabel: 'MW Ca II K', species: 'Ca II', lambda0A: 3934.7770, fOsc: 0.6267, kind: 'absorption', priority: 1 },
      { id: 'MW_CaII_H', label: 'MW Ca II H 3969.59', shortLabel: 'MW Ca II H', species: 'Ca II', lambda0A: 3969.5910, fOsc: 0.3116, kind: 'absorption', priority: 1 },
      { id: 'MW_NaI_D2', label: 'MW Na I D2 5891.58', shortLabel: 'MW Na I D2', species: 'Na I', lambda0A: 5891.5830, fOsc: 0.6405, kind: 'absorption', priority: 1 },
      { id: 'MW_NaI_D1', label: 'MW Na I D1 5897.56', shortLabel: 'MW Na I D1', species: 'Na I', lambda0A: 5897.5580, fOsc: 0.3199, kind: 'absorption', priority: 1 },
    ],
  },
  {
    id: 'xray-xrism',
    label: 'X-ray / XRISM',
    shortLabel: 'X-ray',
    defaultAnchor: 'host',
    reference: 'AtomDB / XRISM Soft X-ray CGM/ICM',
    lines: [
      { id: 'FeXXV_1.85', label: 'Fe XXV Heα 1.850', shortLabel: 'Fe XXV 1.85', species: 'Fe XXV', lambda0A: 1.8504, fOsc: 0.798, kind: 'xray', priority: 1 },
      { id: 'MgXI_9.17', label: 'Mg XI Heα 9.169', shortLabel: 'Mg XI 9.17', species: 'Mg XI', lambda0A: 9.1688, fOsc: 0.742, kind: 'xray', priority: 2 },
      { id: 'NeX_12.13', label: 'Ne X Lyα 12.134', shortLabel: 'Ne X 12.13', species: 'Ne X', lambda0A: 12.1339, fOsc: 0.416, kind: 'xray', priority: 1 },
      { id: 'NeIX_13.45', label: 'Ne IX Heα 13.447', shortLabel: 'Ne IX 13.45', species: 'Ne IX', lambda0A: 13.4473, fOsc: 0.724, kind: 'xray', priority: 1 },
      { id: 'FeXVII_15.01', label: 'Fe XVII 15.014', shortLabel: 'Fe XVII 15.01', species: 'Fe XVII', lambda0A: 15.0140, fOsc: 2.31, kind: 'xray', priority: 1 },
      { id: 'FeXVII_15.26', label: 'Fe XVII 15.261', shortLabel: 'Fe XVII 15.26', species: 'Fe XVII', lambda0A: 15.2610, fOsc: 0.614, kind: 'xray', priority: 2 },
      { id: 'FeXVII_16.78', label: 'Fe XVII 16.780', shortLabel: 'Fe XVII 16.78', species: 'Fe XVII', lambda0A: 16.7800, fOsc: 0.104, kind: 'xray', priority: 2 },
      { id: 'FeXVII_17.05', label: 'Fe XVII 17.051', shortLabel: 'Fe XVII 17.05', species: 'Fe XVII', lambda0A: 17.0510, fOsc: 0.126, kind: 'xray', priority: 2 },
      { id: 'OVIII_18.97', label: 'O VIII Lyα 18.969', shortLabel: 'O VIII 18.97', species: 'O VIII', lambda0A: 18.9689, fOsc: 0.416, kind: 'xray', priority: 1 },
      { id: 'OVII_21.60', label: 'O VII Heα(r) 21.602', shortLabel: 'O VII 21.60', species: 'O VII', lambda0A: 21.6019, fOsc: 0.696, kind: 'xray', priority: 1 },
      { id: 'OVII_21.80', label: 'O VII Heα(i) 21.804', shortLabel: 'O VII 21.80', species: 'O VII', lambda0A: 21.8040, kind: 'xray', priority: 2 },
      { id: 'OVII_22.10', label: 'O VII Heα(f) 22.098', shortLabel: 'O VII 22.10', species: 'O VII', lambda0A: 22.0980, kind: 'xray', priority: 2 },
    ],
  },
];

export const LINE_LIST_PRESETS_BY_ID: Readonly<Record<LineListPresetId, LineListPreset>> = {
  'cgm-uv': LINE_LIST_PRESETS[0],
  'optical-nebular': LINE_LIST_PRESETS[1],
  'mw-foreground': LINE_LIST_PRESETS[2],
  'xray-xrism': LINE_LIST_PRESETS[3],
};

const LINE_LIST_PRESETS_MAP = new Map<string, LineListPreset>(
  LINE_LIST_PRESETS.map((preset) => [preset.id, preset]),
);

export function getLineListPreset(id: LineListPresetId): LineListPreset {
  if (typeof id === 'string') {
    const preset = LINE_LIST_PRESETS_MAP.get(id);
    if (preset) return preset;
  }
  return LINE_LIST_PRESETS[0];
}

export function recommendedPresetForBand(band: 'UV' | 'EUV' | 'X-ray'): LineListPresetId {
  return band === 'X-ray' ? 'xray-xrism' : 'cgm-uv';
}

function normalizeRedshift(z: number): number {
  if (!Number.isFinite(z) || 1 + z <= 0) return 0;
  const clamped = Math.max(-0.99, z);
  return clamped === 0 ? 0 : clamped;
}

/**
 * Resolve the reference anchor redshift z_anchor for the active anchor mode:
 *   - 'mw'     -> 0
 *   - 'custom' -> customAnchorZ
 *   - 'host'   -> hostZ
 */
export function resolveLineOverlayAnchorRedshift(
  anchor: LineListAnchorMode,
  hostZ: number,
  customAnchorZ: number,
): number {
  if (anchor === 'mw') return 0;
  if (anchor === 'custom') {
    return normalizeRedshift(customAnchorZ);
  }
  return normalizeRedshift(hostZ);
}

/**
 * Exact relativistic Doppler factor D(beta) = sqrt((1 + beta) / (1 - beta)),
 * with beta = dvKms / C_KMS clamped safely away from +/- 1.
 */
export function relativisticDopplerFactor(dvKms: number): number {
  if (!Number.isFinite(dvKms) || dvKms === 0) return 1.0;
  const beta = Math.max(-0.999999, Math.min(0.999999, dvKms / C_KMS));
  return Math.sqrt((1 + beta) / (1 - beta));
}

/**
 * Effective redshift combining cosmological/list redshift zList and
 * relativistic peculiar velocity shift dvKms:
 *   1 + z_eff = (1 + z_list) * sqrt((1 + beta) / (1 - beta))
 */
export function effectiveLineRedshift(zList: number, dvKms = 0): number {
  const z = normalizeRedshift(zList);
  const doppler = relativisticDopplerFactor(dvKms);
  if (doppler === 1.0) return z;
  const next = (1 + z) * doppler - 1;
  return Number.isFinite(next) ? next : Number.MAX_VALUE;
}

/**
 * Observed wavelength [Å] of a rest-frame line at redshift zList with optional
 * relativistic velocity offset dvKms:
 *   lambda_obs = lambda_0 * (1 + z_list) * sqrt((1 + beta) / (1 - beta))
 */
export function observedLineWavelengthA(
  lambda0A: number,
  zList: number,
  dvKms = 0,
): number {
  if (!Number.isFinite(lambda0A) || lambda0A <= 0 || !Number.isFinite(zList) || 1 + zList <= 0) {
    return 0;
  }
  const z = normalizeRedshift(zList);
  const doppler = relativisticDopplerFactor(dvKms);
  const lamObs = lambda0A * ((1 + z) * doppler);
  return Number.isFinite(lamObs) && lamObs > 0 ? lamObs : 0;
}

/**
 * Project a catalog line (lambda0A at redshift zList + relativistic shift dvKms)
 * onto the active ion's systemic velocity frame (activeIonLambda0A at zSys):
 *   v_rel = c * (lambda_obs - lambda_ion * (1 + z_sys)) / (lambda_ion * (1 + z_sys))
 */
export function projectLineVelocityKms(
  lambda0A: number,
  zList: number,
  activeIonLambda0A: number,
  zSys: number,
  dvKms = 0,
): number {
  if (
    !Number.isFinite(lambda0A) ||
    lambda0A <= 0 ||
    !Number.isFinite(activeIonLambda0A) ||
    activeIonLambda0A <= 0 ||
    !Number.isFinite(zList) ||
    1 + zList <= 0 ||
    !Number.isFinite(zSys) ||
    1 + zSys <= 0
  ) {
    return Number.NaN;
  }
  const zHost = normalizeRedshift(zSys);
  const lamObs = observedLineWavelengthA(lambda0A, zList, dvKms);
  const lamRef = activeIonLambda0A * (1 + zHost);
  if (!Number.isFinite(lamObs) || lamObs <= 0 || !Number.isFinite(lamRef) || lamRef <= 0) {
    return Number.NaN;
  }
  const vRel = C_KMS * ((lamObs - lamRef) / lamRef);
  return Number.isFinite(vRel) ? vRel : Number.NaN;
}

/**
 * Snap-back slider commit step: absorbs a scrubbed velocity delta (km/s)
 * into cumulative zList via relativistic Doppler composition so the slider
 * thumb can snap cleanly back to 0.
 */
export function snapBackAccumulateRedshift(zList: number, scrubDvKms: number): number {
  const next = effectiveLineRedshift(zList, scrubDvKms);
  return Math.max(-0.5, Math.min(15.0, next));
}

/**
 * Compute the relativistic velocity offset [km/s] between zList and zAnchor:
 *   r = (1 + z_list) / (1 + z_anchor)
 *   beta = (r^2 - 1) / (r^2 + 1)
 *   dv = c * beta
 */
export function velocityOffsetFromRedshiftKms(zList: number, zAnchor: number): number {
  if (
    !Number.isFinite(zList) ||
    1 + zList <= 0 ||
    !Number.isFinite(zAnchor) ||
    1 + zAnchor <= 0
  ) {
    return Number.NaN;
  }
  const z1 = normalizeRedshift(zList);
  const z0 = normalizeRedshift(zAnchor);
  const r = (1 + z1) / (1 + z0);
  if (!Number.isFinite(r) || r <= 0) {
    return r === Number.POSITIVE_INFINITY ? C_KMS : Number.NaN;
  }
  if (r > 1) {
    const inv = 1 / r;
    const inv2 = inv * inv;
    return C_KMS * ((1 - inv2) / (1 + inv2));
  }
  const r2 = r * r;
  const beta = (r2 - 1) / (r2 + 1);
  return C_KMS * beta;
}

export interface ProjectedLineTick {
  entry: SpectralLineEntry;
  /** Projected velocity [km/s] on the active ion's velocity grid. */
  vRelKms: number;
  /** Effective observed wavelength [Å]. */
  lambdaObsA: number;
  /** True when this tick matches the active ion's own rest transition near v = 0. */
  isActiveIonMatch: boolean;
}

export interface LineProjectionParams {
  activeIonLambda0A: number;
  zSys: number;
  zList: number;
  dvKms?: number;
  vMin: number;
  vMax: number;
}

/**
 * Project all lines in `presetId` onto the active ion's velocity window `[vMin, vMax]`.
 */
export function projectPresetLinesInWindow(
  presetId: LineListPresetId,
  params: LineProjectionParams,
): ProjectedLineTick[] {
  if (!params || !Number.isFinite(params.vMin) || !Number.isFinite(params.vMax)) {
    return [];
  }
  const preset = getLineListPreset(presetId);
  if (!Array.isArray(preset.lines) || preset.lines.length === 0) {
    return [];
  }
  const dvKms = params.dvKms ?? 0;
  const vLo = Math.min(params.vMin, params.vMax);
  const vHi = Math.max(params.vMin, params.vMax);
  const out: ProjectedLineTick[] = [];

  for (const entry of preset.lines) {
    if (!entry || !Number.isFinite(entry.lambda0A) || entry.lambda0A <= 0) continue;
    const vRelKms = projectLineVelocityKms(
      entry.lambda0A,
      params.zList,
      params.activeIonLambda0A,
      params.zSys,
      dvKms,
    );
    if (!Number.isFinite(vRelKms) || vRelKms < vLo || vRelKms > vHi) continue;
    const lambdaObsA = observedLineWavelengthA(entry.lambda0A, params.zList, dvKms);
    if (!Number.isFinite(lambdaObsA) || lambdaObsA <= 0) continue;
    const isActiveIonMatch =
      Math.abs(entry.lambda0A - params.activeIonLambda0A) < 0.08 &&
      Math.abs(vRelKms) < 5.0;
    out.push({ entry, vRelKms, lambdaObsA, isActiveIonMatch });
  }

  out.sort((a, b) => a.vRelKms - b.vRelKms);
  return out;
}

export interface LineTickLayoutInput {
  id: string;
  label: string;
  /** Exact screen X coordinate of the vertical tick line [px]. */
  tickX: number;
  /** Measured or estimated pill/label width [px]. */
  widthPx: number;
  /** Priority: 1 = highest, 3 = lowest. */
  priority: 1 | 2 | 3;
}

export interface PositionedLineTick<T extends LineTickLayoutInput = LineTickLayoutInput> {
  item: T;
  /** Clamped center X of the rendered label [px]. */
  labelX: number;
  /** Stagger row index (0 = top row, 1 = second row, ...). */
  row: number;
  /** True when placed without overlapping any previously placed label. */
  visible: boolean;
}

export interface LineTickLayoutOptions {
  /** Maximum number of vertical stagger rows (default: 2). */
  maxRows?: number;
  /** Minimum horizontal clearance between adjacent labels on the same row [px] (default: 6). */
  minGapPx?: number;
  /** Padding from plot left/right inner edges [px] (default: 4). */
  edgePadPx?: number;
}

/**
 * Deterministic collision-avoided multi-row placement for spectral line-list tick labels.
 *
 * Places higher-priority lines first (breaking ties left-to-right), assigning each label
 * to the topmost row where its clamped horizontal span does not collide with any
 * already-placed label (including `minGapPx` clearance). Labels that cannot fit in
 * `maxRows` rows have `visible: false` so tick marks remain crisp without illegible pileups.
 */
export function layoutLineTickLabels<T extends LineTickLayoutInput>(
  items: ReadonlyArray<T>,
  plotX: number,
  plotW: number,
  opts: LineTickLayoutOptions = {},
): PositionedLineTick<T>[] {
  const requestedMaxRows = Number.isFinite(opts?.maxRows) ? Math.max(1, Math.floor(opts.maxRows!)) : 2;
  const minGapPx = Number.isFinite(opts?.minGapPx) ? Math.max(0, opts.minGapPx!) : 6;
  const edgePadPx = Number.isFinite(opts?.edgePadPx) ? Math.max(0, opts.edgePadPx!) : 4;

  if (
    !Array.isArray(items) ||
    items.length === 0 ||
    !Number.isFinite(plotX) ||
    !Number.isFinite(plotW) ||
    plotW <= 2 * edgePadPx
  ) {
    return [];
  }

  const maxRows = Math.min(requestedMaxRows, items.length);
  const minLeft = plotX + edgePadPx;
  const maxRight = plotX + plotW - edgePadPx;
  const placed = Array.from<PositionedLineTick<T>>({ length: items.length });

  // Order finite items by priority ascending (1 before 2 before 3), then left-to-right by tickX.
  const ordered: Array<{ item: T; origIdx: number; priority: number }> = [];
  for (let origIdx = 0; origIdx < items.length; origIdx++) {
    const item = items[origIdx];
    if (!item || !Number.isFinite(item.tickX)) {
      placed[origIdx] = {
        item,
        labelX: minLeft,
        row: 0,
        visible: false,
      };
      continue;
    }
    const priority = Number.isFinite(item.priority) ? item.priority : 3;
    ordered.push({ item, origIdx, priority });
  }
  ordered.sort((a, b) => a.priority - b.priority || a.item.tickX - b.item.tickX);

  // Occupied intervals [left, right] per row.
  const rowSpans: Array<Array<[number, number]>> = Array.from({ length: maxRows }, () => []);

  for (const { item, origIdx } of ordered) {
    const rawW = Number.isFinite(item.widthPx) ? item.widthPx : 12;
    const w = Math.max(12, Math.min(plotW - 2 * edgePadPx, rawW));
    const half = w * 0.5;
    const clampedCenter = Math.max(minLeft + half, Math.min(maxRight - half, item.tickX));
    const left = clampedCenter - half;
    const right = clampedCenter + half;

    let assignedRow = -1;
    for (let r = 0; r < maxRows; r++) {
      let overlaps = false;
      for (const [oLeft, oRight] of rowSpans[r]) {
        if (left < oRight + minGapPx && right + minGapPx > oLeft) {
          overlaps = true;
          break;
        }
      }
      if (!overlaps) {
        assignedRow = r;
        rowSpans[r].push([left, right]);
        break;
      }
    }

    placed[origIdx] = {
      item,
      labelX: clampedCenter,
      row: assignedRow >= 0 ? assignedRow : 0,
      visible: assignedRow >= 0,
    };
  }

  return placed;
}

/** Format signed velocity offset [km/s] without dot separators. */
export function formatDeltaVelocityKms(dvKms: number): string {
  if (!Number.isFinite(dvKms) || Math.abs(dvKms) < 0.05) return '0 km/s';
  const sign = dvKms > 0 ? '+' : '-';
  const mag = Math.abs(dvKms);
  const digits = mag >= 100 ? 0 : 1;
  return `${sign}${mag.toFixed(digits)} km/s`;
}

/** Format redshift readout cleanly (4 decimal places). */
export function formatRedshiftReadout(z: number): string {
  if (!Number.isFinite(z) || Math.abs(z) < 0.00005) return 'z = 0.0000';
  return `z = ${z.toFixed(4)}`;
}
