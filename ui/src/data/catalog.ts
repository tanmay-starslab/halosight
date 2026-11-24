import type {
  CosmicObject,
  EmissionLineId,
  EmissionLineSpec,
  FieldMeta,
  IonTransition,
  ScaleId,
  ScaleMeta,
} from '../types';

export const EMISSION_LINES_12: EmissionLineSpec[] = [
  { id: 'Ha_6563', label: 'Hα 6563 Å', short: 'Hα', wave_a: 6562.81, band: 'Optical', sb_min: -21.5, sb_max: -14.5, colormap: 'inferno' },
  { id: 'Lya_1216', label: 'Lyα 1216 Å', short: 'Lyα', wave_a: 1215.67, band: 'FUV', sb_min: -21.0, sb_max: -14.0, colormap: 'plasma' },
  { id: 'OII_3727', label: '[O II] 3727/29 Å', short: '[O II]', wave_a: 3727.42, band: 'Optical', sb_min: -22.0, sb_max: -15.0, colormap: 'viridis' },
  { id: 'OIII_5007', label: '[O III] 5007 Å', short: '[O III]', wave_a: 5006.84, band: 'Optical', sb_min: -22.0, sb_max: -15.0, colormap: 'cyan-gold' },
  { id: 'NII_6583', label: '[N II] 6583 Å', short: '[N II]', wave_a: 6583.45, band: 'Optical', sb_min: -22.5, sb_max: -15.5, colormap: 'inferno' },
  { id: 'MgII_2798', label: 'Mg II 2796/03 Å', short: 'Mg II', wave_a: 2798.0, band: 'NUV', sb_min: -22.5, sb_max: -15.5, colormap: 'cyan-gold' },
  { id: 'CIII_977', label: 'C III 977 Å', short: 'C III', wave_a: 977.02, band: 'FUV', sb_min: -22.5, sb_max: -16.0, colormap: 'plasma' },
  { id: 'CIV_1548', label: 'C IV 1548/51 Å', short: 'C IV', wave_a: 1549.06, band: 'FUV', sb_min: -23.0, sb_max: -16.5, colormap: 'plasma' },
  { id: 'OVI_1032', label: 'O VI 1032/38 Å', short: 'O VI', wave_a: 1033.82, band: 'FUV', sb_min: -23.0, sb_max: -16.5, colormap: 'inferno' },
  { id: 'OVII_21.6', label: 'O VII 21.6 Å', short: 'O VII', wave_a: 21.602, band: 'X-ray', sb_min: -24.0, sb_max: -17.5, colormap: 'magma' },
  { id: 'OVIII_18.97', label: 'O VIII 18.97 Å', short: 'O VIII', wave_a: 18.971, band: 'X-ray', sb_min: -24.0, sb_max: -17.0, colormap: 'cyan-gold' },
  { id: 'FeXXV_1.85', label: 'Fe XXV 1.85 Å', short: 'Fe XXV', wave_a: 1.8504, band: 'X-ray', sb_min: -24.5, sb_max: -16.5, colormap: 'inferno' },
];

export const EMISSION_LINE_MAP: Record<EmissionLineId, EmissionLineSpec> = Object.fromEntries(
  EMISSION_LINES_12.map((l) => [l.id, l]),
) as Record<EmissionLineId, EmissionLineSpec>;

export const SCALES: Record<ScaleId, ScaleMeta> = {
  ISM: {
    id: 'ISM',
    name: 'Interstellar Medium',
    rangeLabel: '31 AU – 1 kpc',
    statsLabel: '6 regimes · 720 rays',
    objectCount: 6,
    unit: 'pc',
    defaultBoxSize: 250,
    defaultImpactMax: 120,
    accentHex: '#38bdf8',
  },
  CGM: {
    id: 'CGM',
    name: 'Circumgalactic Medium',
    rangeLabel: '12 pc – 400 kpc',
    statsLabel: '507 galaxies · 9 suites',
    objectCount: 507,
    unit: 'kpc',
    defaultBoxSize: 320,
    defaultImpactMax: 150,
    accentHex: '#818cf8',
  },
  ICM: {
    id: 'ICM',
    name: 'Intracluster Medium',
    rangeLabel: '15 kpc – 4 Mpc',
    statsLabel: '382 clusters',
    objectCount: 382,
    unit: 'Mpc',
    defaultBoxSize: 3.2,
    defaultImpactMax: 1.5,
    accentHex: '#f59e0b',
  },
  IGM: {
    id: 'IGM',
    name: 'Intergalactic Medium',
    rangeLabel: '25 kpc – 303 Mpc',
    statsLabel: '6 whole-box volumes',
    objectCount: 6,
    unit: 'Mpc',
    defaultBoxSize: 100,
    defaultImpactMax: 45,
    accentHex: '#34d399',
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
  { id: 'K', label: 'Entropy (K)', shortLabel: 'K Entropy', group: 'TEMET Thermodynamics', unit: 'keV cm²', logMin: 0.2, logMax: 3.4, colormap: 'cyan-gold' },
  { id: 'EM', label: 'X-Ray Emission Measure', shortLabel: 'EM X-Ray', group: 'TEMET Thermodynamics', unit: 'cm⁻⁶ pc', logMin: -6.5, logMax: -1.0, colormap: 'magma' },
  { id: 'tcool', label: 'Cooling Time (tcool)', shortLabel: 'tcool', group: 'TEMET Thermodynamics', unit: 'Gyr', logMin: -2.0, logMax: 2.0, colormap: 'viridis' },
  { id: 'Mach', label: 'Shock Mach Number', shortLabel: 'Mach', group: 'TEMET Thermodynamics', unit: 'M', logMin: 0.0, logMax: 1.4, colormap: 'plasma' },
  // Ions
  { id: 'HI', label: 'Neutral Hydrogen (HI)', shortLabel: 'HI', group: 'Ions', unit: 'cm⁻³', logMin: -9.0, logMax: -1.5, colormap: 'viridis' },
  { id: 'MgII', label: 'Magnesium II (MgII)', shortLabel: 'MgII', group: 'Ions', unit: 'cm⁻³', logMin: -12.0, logMax: -6.0, colormap: 'cyan-gold' },
  { id: 'CIV', label: 'Carbon IV (CIV)', shortLabel: 'CIV', group: 'Ions', unit: 'cm⁻³', logMin: -11.5, logMax: -6.5, colormap: 'plasma' },
  { id: 'OVI', label: 'Oxygen VI (OVI)', shortLabel: 'OVI', group: 'Ions', unit: 'cm⁻³', logMin: -11.0, logMax: -6.2, colormap: 'inferno' },
  { id: 'NeVIII', label: 'Neon VIII (NeVIII)', shortLabel: 'NeVIII', group: 'Ions', unit: 'cm⁻³', logMin: -11.8, logMax: -7.0, colormap: 'magma' },
  { id: 'OVII', label: 'Oxygen VII (OVII)', shortLabel: 'OVII', group: 'Ions', unit: 'cm⁻³', logMin: -10.5, logMax: -5.8, colormap: 'inferno' },
  { id: 'OVIII', label: 'Oxygen VIII (OVIII)', shortLabel: 'OVIII', group: 'Ions', unit: 'cm⁻³', logMin: -10.8, logMax: -6.0, colormap: 'cyan-gold' },
];

export const FIELD_MAP: Record<string, FieldMeta> = Object.fromEntries(
  FIELDS.map((f) => [f.id, f]),
);

export const IONS_16: IonTransition[] = [
  { id: 'HI_1216', ion: 'HI', wavelengthA: 1215.67, label: 'HI 1216', band: 'UV', logTpeak: 4.1, fOsc: 0.4164, gamma: 6.265e8, defaultEnabled: true },
  { id: 'MgII_2796', ion: 'MgII', wavelengthA: 2796.35, label: 'MgII 2796', band: 'UV', logTpeak: 4.2, fOsc: 0.6155, gamma: 2.625e8, defaultEnabled: true },
  { id: 'SiII_1260', ion: 'SiII', wavelengthA: 1260.42, label: 'SiII 1260', band: 'UV', logTpeak: 4.25, fOsc: 1.18, gamma: 2.57e9, defaultEnabled: true },
  { id: 'CII_1335', ion: 'CII', wavelengthA: 1334.53, label: 'CII 1335', band: 'UV', logTpeak: 4.35, fOsc: 0.1278, gamma: 2.88e8, defaultEnabled: true },
  { id: 'SiIII_1206', ion: 'SiIII', wavelengthA: 1206.50, label: 'SiIII 1206', band: 'UV', logTpeak: 4.55, fOsc: 1.63, gamma: 2.55e9, defaultEnabled: true },
  { id: 'CIII_977', ion: 'CIII', wavelengthA: 977.02, label: 'CIII 977', band: 'UV', logTpeak: 4.85, fOsc: 0.757, gamma: 1.77e9, defaultEnabled: true },
  { id: 'SiIV_1394', ion: 'SiIV', wavelengthA: 1393.76, label: 'SiIV 1394', band: 'UV', logTpeak: 4.9, fOsc: 0.513, gamma: 8.80e8, defaultEnabled: true },
  { id: 'CIV_1548', ion: 'CIV', wavelengthA: 1548.20, label: 'CIV 1548', band: 'UV', logTpeak: 5.05, fOsc: 0.1899, gamma: 2.64e8, defaultEnabled: true },
  { id: 'NV_1239', ion: 'NV', wavelengthA: 1238.82, label: 'NV 1239', band: 'UV', logTpeak: 5.25, fOsc: 0.156, gamma: 3.40e8, defaultEnabled: true },
  { id: 'OVI_1032', ion: 'OVI', wavelengthA: 1031.93, label: 'OVI 1032', band: 'UV', logTpeak: 5.45, fOsc: 0.1325, gamma: 4.15e8, defaultEnabled: true },
  { id: 'NeVIII_770', ion: 'NeVIII', wavelengthA: 770.41, label: 'NeVIII 770', band: 'EUV', logTpeak: 5.8, fOsc: 0.103, gamma: 5.79e8, defaultEnabled: true },
  { id: 'MgX_610', ion: 'MgX', wavelengthA: 609.79, label: 'MgX 610', band: 'EUV', logTpeak: 6.05, fOsc: 0.084, gamma: 7.56e8, defaultEnabled: true },
  { id: 'OVII_21.6', ion: 'OVII', wavelengthA: 21.602, label: 'OVII 21.6', band: 'X-ray', logTpeak: 6.3, fOsc: 0.696, gamma: 3.31e12, defaultEnabled: true },
  { id: 'OVIII_18.97', ion: 'OVIII', wavelengthA: 18.969, label: 'OVIII 18.97', band: 'X-ray', logTpeak: 6.5, fOsc: 0.416, gamma: 2.57e12, defaultEnabled: true },
  { id: 'NeIX_13.45', ion: 'NeIX', wavelengthA: 13.447, label: 'NeIX 13.45', band: 'X-ray', logTpeak: 6.6, fOsc: 0.724, gamma: 8.87e12, defaultEnabled: true },
  { id: 'FeXVII_15.01', ion: 'FeXVII', wavelengthA: 15.014, label: 'FeXVII 15.01', band: 'X-ray', logTpeak: 6.75, fOsc: 2.49, gamma: 2.70e13, defaultEnabled: true },
];

export const CATALOG_OBJECTS: CosmicObject[] = [
  // ISM (6 regimes)
  { id: 'ism-tigress-solar', name: 'TIGRESS Solar-Neighborhood', scale: 'ISM', suite: 'TIGRESS-NCR', redshift: 0.0, massLabel: 'Σ=12 M☉/pc²', boxSize: 1024, unit: 'pc', cells: 16_777_216 },
  { id: 'ism-cloud-crushing', name: 'Turbulent Cloud-Crushing M4', scale: 'ISM', suite: 'Athena++', redshift: 0.0, massLabel: 'Rcl=50 pc', boxSize: 400, unit: 'pc', cells: 8_388_608 },
  { id: 'ism-superbubble', name: 'OB Superbubble Breakout', scale: 'ISM', suite: 'SILCC-Zoom', redshift: 0.0, massLabel: 'ESN=10⁵² erg', boxSize: 500, unit: 'pc', cells: 12_450_000 },
  { id: 'ism-mol-filament', name: 'GMC Molecular Filament', scale: 'ISM', suite: 'STARFORGE', redshift: 0.0, massLabel: 'M=2×10⁴ M☉', boxSize: 40, unit: 'pc', cells: 6_291_456 },
  { id: 'ism-sn-remnant', name: 'Sedov-Taylor SNR Shell', scale: 'ISM', suite: 'RAMSES-MHD', redshift: 0.0, massLabel: 'n0=1 cm⁻³', boxSize: 120, unit: 'pc', cells: 4_194_304 },
  { id: 'ism-proto-wind', name: 'Disk-Halo Fountain Chimney', scale: 'ISM', suite: 'TIGRESS-Classic', redshift: 0.0, massLabel: 'Σ=50 M☉/pc²', boxSize: 750, unit: 'pc', cells: 10_485_760 },

  // CGM (representative curated entries from 507 galaxies across 9 suites)
  { id: 'cgm-tng50-halo472', name: 'TNG50-1 Milky Way Halo #472', scale: 'CGM', suite: 'TNG50-1', redshift: 0.0, massLabel: '10¹²·¹ M☉', boxSize: 320, unit: 'kpc', cells: 4_812_900, isNativeBenchmark: true },
  { id: 'cgm-tng50-halo198', name: 'TNG50-1 Starburst Disk #198', scale: 'CGM', suite: 'TNG50-1', redshift: 0.2, massLabel: '10¹¹·⁸ M☉', boxSize: 280, unit: 'kpc', cells: 3_940_210 },
  { id: 'cgm-fire2-m12i', name: 'FIRE-2 Latte m12i', scale: 'CGM', suite: 'FIRE-2', redshift: 0.0, massLabel: '10¹²·⁰ M☉', boxSize: 300, unit: 'kpc', cells: 5_210_440 },
  { id: 'cgm-fire2-m12f', name: 'FIRE-2 Latte m12f (CR)', scale: 'CGM', suite: 'FIRE-2 CR', redshift: 0.0, massLabel: '10¹²·² M☉', boxSize: 340, unit: 'kpc', cells: 6_120_880 },
  { id: 'cgm-foggie-tempest', name: 'FOGGIE Tempest (z=0.5)', scale: 'CGM', suite: 'FOGGIE', redshift: 0.5, massLabel: '10¹¹·⁷ M☉', boxSize: 240, unit: 'kpc', cells: 9_840_120 },
  { id: 'cgm-foggie-hurricane', name: 'FOGGIE Hurricane (z=1.0)', scale: 'CGM', suite: 'FOGGIE', redshift: 1.0, massLabel: '10¹¹·⁹ M☉', boxSize: 260, unit: 'kpc', cells: 11_020_500 },
  { id: 'cgm-eagle-l100-g042', name: 'EAGLE RefL100 Halo #042', scale: 'CGM', suite: 'EAGLE', redshift: 0.1, massLabel: '10¹²·⁴ M☉', boxSize: 400, unit: 'kpc', cells: 2_650_300 },
  { id: 'cgm-simba-m100-s119', name: 'SIMBA m100n1024 Quenched #119', scale: 'CGM', suite: 'SIMBA', redshift: 0.0, massLabel: '10¹²·⁶ M☉', boxSize: 380, unit: 'kpc', cells: 2_190_000 },
  { id: 'cgm-auriga-au6', name: 'Auriga Au-6 Magnetized Halo', scale: 'CGM', suite: 'Auriga', redshift: 0.0, massLabel: '10¹²·⁰ M☉', boxSize: 310, unit: 'kpc', cells: 7_420_000 },
  { id: 'cgm-tng100-group14', name: 'TNG100-1 Massive Group #14', scale: 'CGM', suite: 'TNG100-1', redshift: 0.0, massLabel: '10¹³·¹ M☉', boxSize: 400, unit: 'kpc', cells: 3_410_900 },
  { id: 'cgm-camels-lh412', name: 'CAMELS-TNG LH_412 (High AGN)', scale: 'CGM', suite: 'CAMELS', redshift: 0.0, massLabel: '10¹²·² M☉', boxSize: 300, unit: 'kpc', cells: 1_980_400 },
  { id: 'cgm-illustris-h88', name: 'Illustris-1 L* Halo #88', scale: 'CGM', suite: 'Illustris-1', redshift: 0.25, massLabel: '10¹²·¹ M☉', boxSize: 320, unit: 'kpc', cells: 2_890_100 },

  // ICM (representative curated entries from 382 clusters)
  { id: 'icm-tngcluster-h001', name: 'TNG-Cluster Halo #001 (Cool-Core)', scale: 'ICM', suite: 'TNG-Cluster', redshift: 0.0, massLabel: '10¹⁵·¹ M☉', boxSize: 3.6, unit: 'Mpc', cells: 14_280_000, isNativeBenchmark: true },
  { id: 'icm-tngcluster-h019', name: 'TNG-Cluster Halo #019 (Merger)', scale: 'ICM', suite: 'TNG-Cluster', redshift: 0.05, massLabel: '10¹⁴·⁹ M☉', boxSize: 3.2, unit: 'Mpc', cells: 11_940_200 },
  { id: 'icm-tngcluster-h084', name: 'TNG-Cluster Halo #084 (Sloshing)', scale: 'ICM', suite: 'TNG-Cluster', redshift: 0.1, massLabel: '10¹⁴·⁷ M☉', boxSize: 2.8, unit: 'Mpc', cells: 9_620_400 },
  { id: 'icm-tng300-c004', name: 'TNG300-1 Coma-Analog #004', scale: 'ICM', suite: 'TNG300-1', redshift: 0.0, massLabel: '10¹⁵·⁰ M☉', boxSize: 4.0, unit: 'Mpc', cells: 8_750_000 },
  { id: 'icm-tng300-c027', name: 'TNG300-1 Perseus-Analog #027', scale: 'ICM', suite: 'TNG300-1', redshift: 0.0, massLabel: '10¹⁴·⁸ M☉', boxSize: 3.0, unit: 'Mpc', cells: 7_410_300 },
  { id: 'icm-flamingo-c112', name: 'FLAMINGO L1_m8 Cluster #112', scale: 'ICM', suite: 'FLAMINGO', redshift: 0.15, massLabel: '10¹⁴·⁹ M☉', boxSize: 3.5, unit: 'Mpc', cells: 6_890_000 },
  { id: 'icm-magneticum-b09', name: 'Magneticum Box2b Relic #09', scale: 'ICM', suite: 'Magneticum', redshift: 0.2, massLabel: '10¹⁴·⁶ M☉', boxSize: 2.6, unit: 'Mpc', cells: 5_920_100 },

  // IGM (6 whole-box volumes)
  { id: 'igm-tng300-box', name: 'TNG300-1 Full Cosmic Web (303 Mpc)', scale: 'IGM', suite: 'TNG300-1', redshift: 0.0, massLabel: 'L=303 Mpc', boxSize: 303, unit: 'Mpc', cells: 38_500_000 },
  { id: 'igm-tng100-z0', name: 'TNG100-1 WHIM Filaments (z=0)', scale: 'IGM', suite: 'TNG100-1', redshift: 0.0, massLabel: 'L=111 Mpc', boxSize: 111, unit: 'Mpc', cells: 24_100_000 },
  { id: 'igm-tng100-z2', name: 'TNG100-1 Lyα Forest (z=2.0)', scale: 'IGM', suite: 'TNG100-1', redshift: 2.0, massLabel: 'L=111 Mpc', boxSize: 111, unit: 'Mpc', cells: 24_100_000 },
  { id: 'igm-tng50-z3', name: 'TNG50-1 High-z IGM (z=3.0)', scale: 'IGM', suite: 'TNG50-1', redshift: 3.0, massLabel: 'L=51.7 Mpc', boxSize: 51.7, unit: 'Mpc', cells: 19_800_000 },
  { id: 'igm-simba-100', name: 'SIMBA-100 Jet-Heated WHIM', scale: 'IGM', suite: 'SIMBA', redshift: 0.0, massLabel: 'L=147 Mpc', boxSize: 147, unit: 'Mpc', cells: 16_400_000 },
  { id: 'igm-nyx-lya', name: 'Nyx Hydro Lyα Forest Box', scale: 'IGM', suite: 'Nyx', redshift: 2.4, massLabel: 'L=100 Mpc', boxSize: 100, unit: 'Mpc', cells: 33_554_432 },
];

export const NATIVE_BENCHMARK_GALAXY: CosmicObject = CATALOG_OBJECTS.find(
  (o) => o.id === 'cgm-tng50-halo472',
)!;

export const NATIVE_BENCHMARK_CLUSTER: CosmicObject = CATALOG_OBJECTS.find(
  (o) => o.id === 'icm-tngcluster-h001',
)!;
