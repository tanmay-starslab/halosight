export type ScaleId = 'ISM' | 'CGM' | 'ICM' | 'IGM';

export type EngineMode = 'rust-local' | 'hf-cloud';

export type LayoutMode = 'split' | '3d' | 'spectra';

export type ThemeMode = 'dark' | 'light';

export type RenderMode = 'absorption' | 'emission' | 'volume';

export type FieldGroup = 'Base' | 'TEMET Thermodynamics' | 'Ions';

export type FieldId =
  | 'nH'
  | 'T'
  | 'Z'
  | 'Pth'
  | 'K'
  | 'EM'
  | 'tcool'
  | 'Mach'
  | 'HI'
  | 'MgII'
  | 'CIV'
  | 'OVI'
  | 'NeVIII'
  | 'OVII'
  | 'OVIII';

export interface ScaleMeta {
  id: ScaleId;
  name: string;
  rangeLabel: string;
  statsLabel: string;
  objectCount: number;
  unit: 'AU' | 'pc' | 'kpc' | 'Mpc';
  defaultBoxSize: number;
  defaultImpactMax: number;
  accentHex: string;
}

export interface FieldMeta {
  id: FieldId;
  label: string;
  shortLabel: string;
  group: FieldGroup;
  unit: string;
  logMin: number;
  logMax: number;
  colormap: 'inferno' | 'viridis' | 'plasma' | 'cyan-gold' | 'magma';
}

export interface CosmicObject {
  id: string;
  name: string;
  scale: ScaleId;
  suite: string;
  redshift: number;
  massLabel: string;
  boxSize: number;
  unit: 'AU' | 'pc' | 'kpc' | 'Mpc';
  cells: number;
  isNativeBenchmark?: boolean;
  hdf5Path?: string;
}

export type SpectralBand = 'UV' | 'EUV' | 'X-ray';

export interface IonTransition {
  id: string;
  ion: string;
  wavelengthA: number;
  label: string;
  band: SpectralBand;
  logTpeak: number;
  fOsc: number;
  gamma: number;
  defaultEnabled: boolean;
}

export interface VoigtComponent {
  vCenter: number;
  logN: number;
  bDoppler: number;
}

export interface IonSpectrum {
  ionId: string;
  label: string;
  band: SpectralBand;
  wavelengthA: number;
  velocity: Float32Array;
  intrinsic: Float32Array;
  noisy: Float32Array;
  voigtFit: Float32Array;
  logNTotal: number;
  ewMilliA: number;
  components: VoigtComponent[];
}

export interface RayGeometry {
  impactB: number;     // normalized fraction of half-box [0..0.95] or physical units
  azimuthDeg: number;  // 0..360
  inclinationDeg: number; // 0..180
}

export interface SpectraControls {
  rUV: number;       // 300..150000
  rEUV: number;      // 300..150000
  rXray: number;     // 300..150000
  snr: number;       // 2..100
  velWindow: number; // 200..1500 km/s
  showIntrinsic: boolean;
  showNoise: boolean;
  showVoigtFit: boolean;
  bandFilter: 'ALL' | SpectralBand;
}

export type EmissionLineId =
  | 'Ha_6563'
  | 'Lya_1216'
  | 'OII_3727'
  | 'OIII_5007'
  | 'NII_6583'
  | 'MgII_2798'
  | 'CIII_977'
  | 'CIV_1548'
  | 'OVI_1032'
  | 'OVII_21.6'
  | 'OVIII_18.97'
  | 'FeXXV_1.85';

export type EmissionBand = 'Optical' | 'NUV' | 'FUV' | 'X-ray';

export interface EmissionLineSpec {
  id: EmissionLineId;
  label: string;
  short: string;
  wave_a: number;
  band: EmissionBand;
  sb_min: number;
  sb_max: number;
  colormap: 'inferno' | 'viridis' | 'plasma' | 'cyan-gold' | 'magma';
}

export interface VolumeCube {
  dim: number;
  data: Float32Array<ArrayBuffer>;
  field: string;
  center: [number, number, number];
  halfExtent: number;
  unit: string;
  lodLevel: number; // 2, 3, 4
  minVal: number;
  maxVal: number;
  latencyMs: number;
  source: 'rust-local' | 'hf-cloud' | 'synthetic';
  isPhysicalEmission?: boolean;
  sbMin?: number;
  sbMax?: number;
}

export interface TelemetryState {
  connected: boolean;
  cores: number;
  rayLatencyMs: number;
  voxelizeLatencyMs: number;
  memoryMb: number;
  activeCells: number;
  snapshotLabel: string;
  lastError: string | null;
}

export interface StudioState {
  engineMode: EngineMode;
  layoutMode: LayoutMode;
  theme: ThemeMode;
  railCollapsed: boolean;
  activeScale: ScaleId;
  activeObject: CosmicObject;
  renderMode: RenderMode;
  activeField: FieldId;
  activeEmissionLine: EmissionLineId;
  ray: RayGeometry;
  spectraControls: SpectraControls;
  zoomCenter: [number, number, number];
  zoomHalfExtent: number;
  lodLevel: number;
  telemetry: TelemetryState;
  paletteOpen: boolean;
  hdf5ModalOpen: boolean;
  searchQuery: string;
  nativeSnapshots: CosmicObject[];
}
