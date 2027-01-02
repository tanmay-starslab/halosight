export type ScaleId = 'ISM' | 'CGM' | 'ICM' | 'IGM';

export type EngineMode = 'rust-local' | 'hf-cloud';

export type LayoutMode = 'split' | '3d' | 'spectra';

export type UiMode = 'research' | 'explorer';

export type ExperienceMode = 'guided' | 'advanced';

export type ThemeMode = 'dark' | 'light';

export type RenderMode = 'absorption' | 'emission' | 'volume' | 'slice';

export type ColormapId =
  | 'inferno'
  | 'viridis'
  | 'plasma'
  | 'magma'
  | 'cividis'
  | 'tng_dusk'
  | 'ice'
  | 'coolwarm'
  | 'grayscale';

export type TransferPresetId =
  | 'ramp'
  | 'thor'
  | 'nelson16'
  | 'iso'
  | 'clouds';

export type DustLawId =
  | 'skirt'
  | 'temet'
  | 'calzetti'
  | 'cardelli'
  | 'pei';

export type CameraPresetId = 'iso' | 'face' | 'edge' | 'top';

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

export type Hdf5ModalTabId = 'local' | 'tng' | 'catalogs' | 'dreams';

export type HelpTabId =
  | 'quickstart'
  | 'catalog'
  | 'layers'
  | 'transfer'
  | 'cloudy'
  | 'spectra'
  | 'hdf5'
  | 'shortcuts'
  | 'credits';

export type CatalogSortId = 'default' | 'mass-desc' | 'mass-asc' | 'redshift-desc' | 'name-asc';

export interface ScaleMeta {
  id: ScaleId;
  name: string;
  rangeLabel: string;
  statsLabel: string;
  pluralNoun: string;
  singularNoun: string;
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
  colormap: ColormapId;
}

/** What a hosted real simulation object is, in its release's own terms (shown in the picker). */
export interface ObjectProvenance {
  family: string;
  code: string;
  physics: string;
  /** Simulation time, snapshot or redshift, as released. */
  time: string;
  paper: string;
  licence: string;
}

export interface CosmicObject {
  id: string;
  rawId?: string;
  name: string;
  scale: ScaleId;
  suite: string;
  redshift: number;
  massLabel: string;
  m200c?: number;
  mstar?: number;
  r200c?: number;
  sfr?: number;
  central?: boolean;
  nRays?: number;
  boxSize: number;
  unit: 'AU' | 'pc' | 'kpc' | 'Mpc';
  cells: number;
  isNativeBenchmark?: boolean;
  hdf5Path?: string;
  /** How the opened file was thinned by the cell budget; absent for a full load. */
  loadSampling?: string;
  /** Region and cell limit a local file was opened with; absent when it cannot be opened again the same way. */
  openedWith?: { center_kpc?: [number, number, number]; radius_kpc?: number; max_cells?: number };
  /** Bridge reader string when opened via an external reader (e.g. `"yt 4.4.0 (flash_hdf5)"`). */
  reader?: string;
  /** Centre of a local file's view in the file's own coordinates, and how it was chosen. */
  centerKpc?: [number, number, number];
  centerSource?: string;
  /** Hosted catalog & spectra base URL (HF repo or local `/portals/{scale}/data/`). */
  baseUrl?: string;
  /** Hosted gas-cell bundle or bricked pack base URL (when hosted separately from `baseUrl`). */
  cellsBaseUrl?: string;
  provenance?: ObjectProvenance;
  /** Hosted 3D cube base URL (always ends in `/`). */
  vizBaseUrl?: string;
  /** Hosted `manifest_v2.json` URL for `unified3d`. */
  vizManifestUrl?: string;
}

export type SpectralBand = 'UV' | 'EUV' | 'X-ray';

export type SpectraViewMode = 'spectra' | 'detectability' | 'analysis';

export type AnalysisSubMode = 'radial-phase' | 'fc-ion' | 'los' | 'azimuthal' | 'profiles' | 'map';

export interface LosProfileSample {
  s_kpc: number;
  log_nh: number;
  log_t: number;
  log_z: number;
  v_los_kms: number;
  dm_cum?: number;
  rm_cum?: number;
  y_cum?: number;
  dl_kpc?: number;
  ionTag?: string;
  isCloudPeak?: boolean;
}

export interface MultiMessengerIntegrals {
  dm_pc_cm3: number;
  rm_rad_m2: number;
  compton_y: number;
  ksz_b: number;
  ksz_dt_uk: number;
  has_bfield: boolean;
  path_length_kpc: number;
}

export type AnalysisIonKey =
  | 'HI'
  | 'MgII'
  | 'SiII'
  | 'SiIII'
  | 'CIV'
  | 'OVI'
  | 'NeVIII'
  | 'OVII'
  | 'OVIII'
  | 'FeXVII';

export type PhaseColorMode = 'metallicity' | 'phase';

export interface RadialSightlinePoint {
  id: string;
  index: number;
  bPhys: number;
  bKpc: number;
  logN: number;
  azimuthDeg: number;
  inclinationDeg: number;
  orientation: string;
  isActive: boolean;
  isStarred: boolean;
  nComp: number;
}

export interface PhaseParcelPoint {
  logNh: number;
  logT: number;
  logZ: number;
  dlKpc: number;
  vLosKms: number;
  weight: number;
  ionTag?: string;
  isComponent?: boolean;
}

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
  /** Column of the simulated gas; absent when `logNTotal` is measured from the spectrum. */
  gasLogN?: number;
  ewMilliA: number;
  components: VoigtComponent[];
  /** 1 sigma per pixel that `noisy` was drawn with (the automatic Voigt fit uses it). */
  fluxErr?: Float32Array;
  /** Atomic data the spectrum was synthesized with, when it differs from the app table. */
  atom?: { lam0_A: number; f: number; gamma_s: number };
  /** Sightline estimator the server reports (`kernel_integral`, `grid_cell_intersection`, `nearest_cell`, ...). */
  estimator?: string;
  /** Rule the server followed for star-forming gas on an effective equation of state (`cold_phase` of the reply). */
  coldPhase?: string;
  /** Set on a line generated on the fly (`POST` ray routes with `lines`). */
  line?: import('./lib/lineCatalog').LineProvenance;
  /** Instrument the flux was made with: R of a Gaussian (0: none), and the tabulated COS LSF when that was used instead. */
  lsf?: { r: number; cos?: NonNullable<SpectraControls['uvLsf']> };
  /** Turbulent broadening the spectrum was made with [km/s], as its source records it. */
  bTurbKms?: number;
}

export interface RayGeometry {
  impactB: number;        // normalized fraction of half-box [0..0.95]
  azimuthDeg: number;     // 0..360
  inclinationDeg: number; // 0..180
}

export interface SpectraControls {
  rUV: number;       // 300..150000
  uvLsf?: 'cos_g130m_lp4' | 'cos_g160m_lp4'; // tabulated HST/COS LSF replacing the Gaussian rUV kernel
  rEUV: number;      // 300..150000
  rXray: number;     // 300..150000
  snr: number;       // 2..100
  velWindow: number; // 200..1500 km/s
  /** Turbulent broadening of new spectra, 0..500 km/s; absent means DEFAULT_B_TURB_KMS. */
  bTurbKms?: number;
  showIntrinsic: boolean;
  showNoise: boolean;
  showVoigtFit: boolean;
  /** Automatic Rust Voigt fit of the noisy spectrum ("Fitted components"). */
  showFitComponents?: boolean;
  bandFilter: 'ALL' | SpectralBand;
  /** Line ids to show (`lib/lineSelection.ts`). Absent or null shows every available line. */
  selectedLineIds?: string[] | null;
  /** Unset: kernel integral for particle data that records its kernel, box intersection for recorded grid cells, nearest cell otherwise. */
  estimator?: 'nearest_cell';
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
  colormap: ColormapId;
}

export interface LayerState {
  gas: boolean;
  stars: boolean;
  starMix: number;       // 0.0..1.0 Lupton starlight mix
  starMu0: number;       // 14.0..28.0 mag/arcsec^2 Lupton asinh base (STAR_MU0_RANGE)
  dust: boolean;
  dustLaw: DustLawId;    // SKIRT, Temet MW, Calzetti+00, CCM89, Pei+92
  dustOpacity: number;   // 0.0..2.0 (DUST_OPACITY_RANGE)
  virialShell: boolean;
  sightline: boolean;
  boundingBox: boolean;
}

export interface TransferState {
  preset: TransferPresetId;
  densityGain: number;   // 0.2..4.0
  floor: number;         // 0.0..0.6
  gamma: number;         // 0.4..2.5
  shade: number;         // 0.0..1.0 Blinn-Phong headlight shading
  gmax: number;          // 0.1..2.0 2D gradient normalizer (dex/voxel)
  colormap: ColormapId;
  stretch?: 'log' | 'asinh' | 'linear' | 'sqrt';
  sliceEnabled: boolean;
  slicePos: number;      // -0.5..0.5
}

export interface UpdateAsset {
  name: string;
  /** Direct download URL, as returned by GET /api/check-update. */
  url: string;
}

export interface UpdateCheckResult {
  current_version: string;
  latest_version: string;
  update_available: boolean;
  release_url: string;
  notes: string;
  assets: UpdateAsset[];
  platform: string;
  arch: string;
  status: string;
}

export type CloudyModelId = 'c17-fg11' | 'c23-fg20';

export interface VolumeCube {
  dim: number;
  dims?: [number, number, number];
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
  /** CLOUDY ionization grid ID used to compute ion fields (`c17-fg11` or `c23-fg20`). */
  ionizationModel?: string;
  /** H I source (`snapshot_x_HI` or `cloudy_table`) reported by the server. */
  hiSource?: string;
  /** True when voxel values represent linear physical quantities (e.g. velocity in km/s) rather than log10. */
  isLinear?: boolean;
}

export interface MultiLevelVolume {
  l0: VolumeCube;
  l1: VolumeCube | null;
  l2: VolumeCube | null;
  totalLatencyMs: number;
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

export interface LutOutOfRange {
  z_clamped: boolean;
  frac_path_z: number;
  frac_path_nh_low: number;
  frac_path_nh_high: number;
  frac_path_t_low: number;
  frac_path_t_high: number;
  frac_path_z_met_low: number;
  frac_path_z_met_high: number;
  frac_path_any: number;
}

export interface SightlineProvenanceCapsule {
  cloudy_table: string;
  stars_source: 'parttype4' | 'gas-proxy' | string;
  eeos_applied: boolean;
  eeos_sightline_fraction: number;
  lut_clamped_fraction: number;
  lut_z_clamped?: boolean;
  lut_out_of_range?: LutOutOfRange;
  median_log_nh: number | null;
  median_log_nh_reason?: string | null;
  median_log_t: number | null;
  median_log_t_reason?: string | null;
  log10_total_nh_cm2: number | null;
  log10_total_nh_reason?: string | null;
  redshift: number | null;
  num_cells_intersected: number;
  snapshot_format: string;
}

export type SightlineAnomalyKind =
  | 'HiddenSaturation'
  | 'EeosDominated'
  | 'MultiphaseKinematicOffset'
  | 'HighVelocityCloud'
  | 'VoigtPoorFit'
  | 'LutBoundaryClamped'
  | 'NonFiniteIonDensity'
  | 'PartialCutoutCoverage';

export interface SightlineAnomalyFlag {
  kind: SightlineAnomalyKind;
  severity: 'info' | 'warning' | 'critical';
  ion?: string | null;
  metric_value?: number | null;
  summary: string;
}

export interface StudioState {
  engineMode: EngineMode;
  uiMode: UiMode;
  experienceMode: ExperienceMode;
  layoutMode: LayoutMode;
  swapPanes: boolean;
  theme: ThemeMode;
  colorblindSafe: boolean;
  railCollapsed: boolean;
  activeScale: ScaleId;
  activeObject: CosmicObject;
  renderMode: RenderMode;
  activeField: FieldId;
  activeEmissionLine: EmissionLineId;
  cloudyModel: CloudyModelId;
  layers: LayerState;
  transfer: TransferState;
  autoOrbit: boolean;
  handsFree: boolean;
  ray: RayGeometry;
  spectraControls: SpectraControls;
  zoomCenter: [number, number, number];
  zoomHalfExtent: number;
  lodLevel: number;
  telemetry: TelemetryState;
  paletteOpen: boolean;
  hdf5ModalOpen: boolean;
  hdf5ModalTab: Hdf5ModalTabId;
  helpModalOpen: boolean;
  helpTab: HelpTabId;
  searchQuery: string;
  suiteFilter: string;
  sortBy: CatalogSortId;
  nativeSnapshots: CosmicObject[];
}
